import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import {
  deriveActiveScheduleAdjustments,
  doesScheduleMatchSnapshot,
  normalizeBudgetAllocations,
  recomputeScheduleTimes,
  runCurrentScheduleAudit,
  syncContingencyRationale,
} from '../src/shared/calculations.ts';
import { SAMPLE_EVENT_BRIEF } from '../src/shared/sampleData.ts';
import type {
  BudgetCategoryItem,
  ChecklistTask,
  EventBrief,
  ScheduledItem,
} from '../src/shared/types.ts';

function cloneBrief(overrides?: Partial<EventBrief>): EventBrief {
  return {
    ...structuredClone(SAMPLE_EVENT_BRIEF),
    ...overrides,
  };
}

function makeChecklistWithCompliance(): ChecklistTask[] {
  return [
    {
      id: 'chk_1',
      task: 'Check safety & restrictions: 85 dB sound limit, ramp access, and 18:00 curfew',
      ownerRole: 'Safety Lead',
      dueTiming: '90 min before',
      category: 'Logistics',
      completed: false,
    },
  ];
}

function makeBalancedBudget(total: number): BudgetCategoryItem[] {
  return normalizeBudgetAllocations(
    [
      { category: 'Venue & Staging', allocatedAmount: 40, rationale: 'Stage & chairs.' },
      { category: 'Audio / Visual', allocatedAmount: 25, rationale: 'Mics & speakers.' },
      { category: 'Refreshments', allocatedAmount: 25, rationale: 'Snacks & drinks.' },
      { category: 'Contingency Reserve', allocatedAmount: 10, rationale: '10% reserve.' },
    ],
    total
  ).categories;
}

describe('Budget total calculation & normalization', () => {
  it('allocates integer and decimal budgets to sum exactly to totalBudget with zero balance', () => {
    const intResult = normalizeBudgetAllocations(
      [
        { category: 'Venue', allocatedAmount: 33.33, rationale: 'Hall rental.' },
        { category: 'AV & Tech', allocatedAmount: 33.33, rationale: 'Sound rig.' },
        { category: 'Catering', allocatedAmount: 23.34, rationale: 'Snacks.' },
        { category: 'Contingency Reserve', allocatedAmount: 10, rationale: '10% reserve.' },
      ],
      75000
    );
    assert.equal(intResult.allocatedTotal, 75000);
    assert.equal(intResult.remainingBalance, 0);
    const contingency = intResult.categories.find((c) => /Contingency/i.test(c.category));
    assert.equal(contingency?.allocatedAmount, 7500);
    assert.equal(contingency?.percentage, 10);
    assert.match(contingency?.rationale ?? '', /\b10%/);

    const decimalResult = normalizeBudgetAllocations(
      [
        { category: 'Venue', allocatedAmount: 1, rationale: 'Space.' },
        { category: 'AV', allocatedAmount: 1, rationale: 'Mics.' },
        { category: 'Catering', allocatedAmount: 1, rationale: 'Food.' },
      ],
      1234.57
    );
    assert.equal(decimalResult.allocatedTotal, 1234.57);
    assert.equal(decimalResult.remainingBalance, 0);
  });

  it('synchronizes Contingency Reserve rationale percentage when its actual share changes', () => {
    const updated = syncContingencyRationale({
      id: 'cat_c',
      category: 'Contingency Reserve',
      allocatedAmount: 7212,
      percentage: 9.6,
      rationale: '10% reserve for emergencies.',
    });
    assert.equal(updated.rationale, '9.6% reserve for emergencies.');

    // Non-contingency categories remain untouched
    const venue = syncContingencyRationale({
      id: 'cat_v',
      category: 'Venue Setup',
      allocatedAmount: 20000,
      percentage: 26.7,
      rationale: 'Includes 10% early-bird discount.',
    });
    assert.equal(venue.rationale, 'Includes 10% early-bird discount.');
  });

  it('handles edge cases: empty categories, zero budget, and negative/NaN raw values safely', () => {
    const emptyRes = normalizeBudgetAllocations([], 5000);
    assert.equal(emptyRes.allocatedTotal, 5000);
    assert.equal(emptyRes.remainingBalance, 0);
    assert.equal(emptyRes.categories.length, 1);

    const zeroRes = normalizeBudgetAllocations(
      [{ category: 'Venue', allocatedAmount: 100, rationale: 'Test' }],
      0
    );
    assert.equal(zeroRes.allocatedTotal, 0);
    assert.equal(zeroRes.remainingBalance, 0);

    const invalidAmounts = normalizeBudgetAllocations(
      [
        { category: 'Venue', allocatedAmount: -50, rationale: 'Negative' },
        { category: 'AV', allocatedAmount: Number.NaN, rationale: 'NaN' },
      ],
      1000
    );
    assert.equal(invalidAmounts.allocatedTotal, 1000);
    assert.equal(invalidAmounts.remainingBalance, 0);
    assert.ok(invalidAmounts.categories.every((c) => c.allocatedAmount >= 0 && Number.isFinite(c.allocatedAmount)));
  });
});

describe('Over-budget, under-budget & contingency audit validation', () => {
  const brief = cloneBrief({
    startTime: '14:00',
    endTime: '17:00',
    totalBudget: 10000,
    currency: 'USD',
    transitionBufferMinutes: 5,
    restrictions: 'Safety ramp required.',
    notes: '',
    programs: [
      { id: 'p1', title: 'Opener', category: 'Opening', durationMinutes: 30, priority: 'essential', energyLevel: 'high', fixedStartTime: '14:00' },
      { id: 'p2', title: 'Showcase', category: 'Demo', durationMinutes: 45, priority: 'high', energyLevel: 'medium' },
    ],
    breaks: [],
  });

  const cleanSchedule = recomputeScheduleTimes(
    [
      {
        id: 's1',
        sourceId: 'p1',
        title: 'Opener',
        category: 'Opening',
        kind: 'program',
        durationMinutes: 30,
        originalDurationMinutes: 30,
        priority: 'essential',
        energyLevel: 'high',
        fixedStartTime: '14:00',
        placementRationale: '',
        predictedEngagement: 85,
        transitionAfterMinutes: 5,
      },
      {
        id: 's2',
        sourceId: 'p2',
        title: 'Showcase',
        category: 'Demo',
        kind: 'program',
        durationMinutes: 45,
        originalDurationMinutes: 45,
        priority: 'high',
        energyLevel: 'medium',
        placementRationale: '',
        predictedEngagement: 78,
        transitionAfterMinutes: 0,
      },
    ],
    brief.startTime,
    brief.endTime,
    brief.transitionBufferMinutes
  );

  it('passes audit when budget sums exactly to totalBudget with >= 5% contingency', () => {
    const audit = runCurrentScheduleAudit(
      brief,
      cleanSchedule,
      makeBalancedBudget(10000),
      makeChecklistWithCompliance()
    );
    assert.equal(audit.planStatus, 'ready');
    assert.equal(audit.hasCriticalErrors, false);
    assert.equal(audit.unresolvedWarnings.length, 0);
  });

  it('flags critical action_required error when allocations exceed totalBudget (over-budget)', () => {
    const overBudget = makeBalancedBudget(10000).map((c, idx) =>
      idx === 0 ? { ...c, allocatedAmount: c.allocatedAmount + 250 } : c
    );
    const audit = runCurrentScheduleAudit(
      brief,
      cleanSchedule,
      overBudget,
      makeChecklistWithCompliance()
    );
    assert.equal(audit.planStatus, 'action_required');
    assert.equal(audit.hasCriticalErrors, true);
    assert.ok(audit.findings.some((f) => f.area === 'budget' && f.severity === 'critical' && f.status === 'unresolved'));
  });

  it('flags critical action_required error when allocations are under totalBudget beyond 1-cent tolerance', () => {
    const underBudget = makeBalancedBudget(10000).map((c, idx) =>
      idx === 0 ? { ...c, allocatedAmount: c.allocatedAmount - 0.05 } : c
    );
    const audit = runCurrentScheduleAudit(
      brief,
      cleanSchedule,
      underBudget,
      makeChecklistWithCompliance()
    );
    assert.equal(audit.planStatus, 'action_required');
    assert.ok(audit.findings.some((f) => f.area === 'budget' && f.severity === 'critical'));
  });

  it('warns when contingency reserve is below 5%', () => {
    const lowContingency: BudgetCategoryItem[] = [
      { id: 'c1', category: 'Venue', allocatedAmount: 9700, percentage: 97, rationale: 'Venue' },
      { id: 'c2', category: 'Contingency Reserve', allocatedAmount: 300, percentage: 3, rationale: '3% reserve' },
    ];
    const audit = runCurrentScheduleAudit(
      brief,
      cleanSchedule,
      lowContingency,
      makeChecklistWithCompliance()
    );
    assert.ok(audit.findings.some((f) => f.area === 'budget' && f.severity === 'warning' && /under 5%/i.test(f.issue)));
  });
});

describe('Audit updates after schedule edits & clearing conflicts', () => {
  it('clears a critical fixed-time overlap finding completely once the preceding block is shortened', () => {
    const brief = cloneBrief({
      startTime: '14:00',
      endTime: '17:00',
      totalBudget: 5000,
      transitionBufferMinutes: 5,
      restrictions: 'Safety exit access required.',
      notes: '',
      programs: [
        { id: 'p1', title: 'Opening', category: 'Opening', durationMinutes: 30, priority: 'essential', energyLevel: 'high', fixedStartTime: '14:00' },
        { id: 'p2', title: 'Demo', category: 'Demo', durationMinutes: 35, priority: 'high', energyLevel: 'medium' },
        { id: 'p3', title: 'Keynote', category: 'Talk', durationMinutes: 30, priority: 'essential', energyLevel: 'high', fixedStartTime: '15:00' },
      ],
      breaks: [],
    });

    const baseItems: Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[] = [
      { id: 's1', sourceId: 'p1', title: 'Opening', category: 'Opening', kind: 'program', durationMinutes: 30, originalDurationMinutes: 30, priority: 'essential', energyLevel: 'high', fixedStartTime: '14:00', placementRationale: '', predictedEngagement: 86, transitionAfterMinutes: 5 },
      { id: 's2', sourceId: 'p2', title: 'Demo', category: 'Demo', kind: 'program', durationMinutes: 35, originalDurationMinutes: 35, priority: 'high', energyLevel: 'medium', placementRationale: '', predictedEngagement: 78, transitionAfterMinutes: 5 },
      { id: 's3', sourceId: 'p3', title: 'Keynote', category: 'Talk', kind: 'program', durationMinutes: 30, originalDurationMinutes: 30, priority: 'essential', energyLevel: 'high', fixedStartTime: '15:00', placementRationale: '', predictedEngagement: 88, transitionAfterMinutes: 0 },
    ];

    // Before edit: 14:00+30+5=14:35, 14:35+35+5=15:15 -> 15 min overlap with fixed 15:00 Keynote
    const beforeComputed = recomputeScheduleTimes(baseItems, brief.startTime, brief.endTime, 5);
    const beforeAudit = runCurrentScheduleAudit(
      brief,
      beforeComputed,
      makeBalancedBudget(5000),
      makeChecklistWithCompliance()
    );
    assert.equal(beforeComputed.overlapMinutesTotal, 15);
    assert.equal(beforeAudit.planStatus, 'action_required');
    assert.equal(beforeAudit.hasCriticalErrors, true);
    assert.ok(beforeAudit.findings.some((f) => f.severity === 'critical' && /overlaps/i.test(f.issue)));

    // Organizer edits Demo duration from 35 min -> 20 min (now 14:35+20+5 = 15:00 exact fit!)
    const editedItems = baseItems.map((item) =>
      item.id === 's2' ? { ...item, durationMinutes: 20 } : item
    );
    const afterComputed = recomputeScheduleTimes(editedItems, brief.startTime, brief.endTime, 5);
    const activeAdj = deriveActiveScheduleAdjustments(brief, afterComputed.schedule);
    const afterAudit = runCurrentScheduleAudit(
      brief,
      afterComputed,
      makeBalancedBudget(5000),
      makeChecklistWithCompliance(),
      { proposedChangesCount: activeAdj.proposedChanges.length }
    );

    assert.equal(afterComputed.overlapMinutesTotal, 0);
    assert.equal(afterAudit.hasCriticalErrors, false);
    assert.equal(afterAudit.planStatus, 'ready');
    assert.equal(afterAudit.unresolvedWarnings.length, 0);
    assert.ok(!afterAudit.findings.some((f) => /overlap/i.test(f.issue)), 'stale overlap finding must be removed');
    assert.equal(activeAdj.proposedChanges.length, 1);
    assert.equal(activeAdj.proposedChanges[0].title, 'Demo');
    assert.equal(activeAdj.proposedChanges[0].originalValue, '35 min');
    assert.equal(activeAdj.proposedChanges[0].newValue, '20 min');
    assert.equal(activeAdj.proposedChanges[0].minutesSaved, 15);
  });

  it('clears missing transition buffer, curfew overrun, consecutive low-energy, and compliance findings after edits', () => {
    const brief = cloneBrief({
      startTime: '14:00',
      endTime: '18:30',
      totalBudget: 5000,
      transitionBufferMinutes: 5,
      restrictions: 'Strict campus noise curfew at 18:00; accessible seating ramp required.',
      notes: '',
      programs: [
        { id: 'p1', title: 'Talk A', category: 'Panel', durationMinutes: 30, priority: 'high', energyLevel: 'low', fixedStartTime: '14:00' },
        { id: 'p2', title: 'Talk B', category: 'Lecture', durationMinutes: 30, priority: 'medium', energyLevel: 'low' },
        { id: 'p3', title: 'Closing Show', category: 'Closing', durationMinutes: 50, priority: 'essential', energyLevel: 'high', fixedStartTime: '17:20' },
      ],
      breaks: [],
    });

    const curfewOpts = { curfewTime: '18:00', curfewLabel: '18:00 campus noise curfew' };

    // Broken state: 0m buffer between Talk A & Talk B, back-to-back low energy, Closing ends 18:10 (past 18:00 curfew), missing compliance task
    const brokenItems: Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[] = [
      { id: 's1', sourceId: 'p1', title: 'Talk A', category: 'Panel', kind: 'program', durationMinutes: 30, priority: 'high', energyLevel: 'low', fixedStartTime: '14:00', placementRationale: '', predictedEngagement: 58, transitionAfterMinutes: 0 },
      { id: 's2', sourceId: 'p2', title: 'Talk B', category: 'Lecture', kind: 'program', durationMinutes: 30, priority: 'medium', energyLevel: 'low', placementRationale: '', predictedEngagement: 55, transitionAfterMinutes: 5 },
      { id: 's3', sourceId: 'p3', title: 'Closing Show', category: 'Closing', kind: 'program', durationMinutes: 50, priority: 'essential', energyLevel: 'high', fixedStartTime: '17:20', placementRationale: '', predictedEngagement: 92, transitionAfterMinutes: 0 },
    ];
    const brokenComputed = recomputeScheduleTimes(brokenItems, brief.startTime, brief.endTime, 5, curfewOpts);
    const brokenAudit = runCurrentScheduleAudit(brief, brokenComputed, makeBalancedBudget(5000), [
      { id: 'c1', task: 'Print name badges', ownerRole: 'Admin', dueTiming: '1 day before', category: 'Logistics', completed: false },
    ]);

    assert.equal(brokenAudit.planStatus, 'action_required');
    assert.ok(brokenAudit.findings.some((f) => f.area === 'transitions' && f.status === 'unresolved'));
    assert.ok(brokenAudit.findings.some((f) => f.area === 'energy' && f.status === 'unresolved'));
    assert.ok(brokenAudit.findings.some((f) => f.area === 'constraints' && /18:00/.test(f.issue)));
    assert.ok(brokenAudit.findings.some((f) => f.area === 'tasks' && f.status === 'unresolved'));

    // Fixed state: add 5m buffer, change Talk B to high-energy / break contrast, trim Closing to 40m (ends 18:00), add compliance checklist task
    const fixedItems: Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[] = [
      { ...brokenItems[0], transitionAfterMinutes: 5 },
      { ...brokenItems[1], energyLevel: 'high', transitionAfterMinutes: 5 },
      { ...brokenItems[2], durationMinutes: 40 },
    ];
    const fixedComputed = recomputeScheduleTimes(fixedItems, brief.startTime, brief.endTime, 5, curfewOpts);
    const fixedAudit = runCurrentScheduleAudit(
      brief,
      fixedComputed,
      makeBalancedBudget(5000),
      makeChecklistWithCompliance()
    );

    assert.equal(fixedAudit.planStatus, 'ready');
    assert.equal(fixedAudit.hasCriticalErrors, false);
    assert.equal(fixedAudit.unresolvedWarnings.length, 0);
    assert.equal(doesScheduleMatchSnapshot(brokenComputed.schedule, fixedComputed.schedule), false);
    assert.equal(doesScheduleMatchSnapshot(fixedComputed.schedule, [...fixedComputed.schedule]), true);
  });
});
