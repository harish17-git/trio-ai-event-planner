import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { runDeterministicPlan, runDeterministicRescue } from '../server/deterministicPlanner.ts';
import { deriveActiveScheduleAdjustments, parseTimeToMinutes } from '../src/shared/calculations.ts';
import { SAMPLE_EVENT_BRIEF } from '../src/shared/sampleData.ts';
import type { EventBrief, EventPlan } from '../src/shared/types.ts';

function cloneBrief(overrides?: Partial<EventBrief>): EventBrief {
  return {
    ...structuredClone(SAMPLE_EVENT_BRIEF),
    ...overrides,
  };
}

function stripVolatileFields(plan: EventPlan) {
  return {
    mode: plan.mode,
    modelLabel: plan.modelLabel,
    venueSetting: plan.venueSetting,
    revisionCount: plan.revisionCount,
    engagementStrategy: plan.engagementStrategy,
    programAndBreakMinutes: plan.programAndBreakMinutes,
    transitionMinutesTotal: plan.transitionMinutesTotal,
    totalPlannedMinutes: plan.totalPlannedMinutes,
    availableWindowMinutes: plan.availableWindowMinutes,
    remainingOrOverrunMinutes: plan.remainingOrOverrunMinutes,
    unusedWindowMinutes: plan.unusedWindowMinutes,
    unusedWindowExplanation: plan.unusedWindowExplanation,
    overlapMinutesTotal: plan.overlapMinutesTotal,
    curfewTime: plan.curfewTime,
    curfewOverrunMinutes: plan.curfewOverrunMinutes,
    schedule: plan.schedule.map((s) => ({
      sourceId: s.sourceId,
      title: s.title,
      startTime: s.startTime,
      endTime: s.endTime,
      durationMinutes: s.durationMinutes,
      originalDurationMinutes: s.originalDurationMinutes,
      transitionAfterMinutes: s.transitionAfterMinutes,
      fixedStartTime: s.fixedStartTime,
      placementRationale: s.placementRationale,
      predictedEngagement: s.predictedEngagement,
    })),
    proposedChanges: plan.proposedChanges.map((c) => ({
      title: c.title,
      originalValue: c.originalValue,
      newValue: c.newValue,
      minutesSaved: c.minutesSaved,
      constraintReason: c.constraintReason,
    })),
    budget: {
      currency: plan.budget.currency,
      totalBudget: plan.budget.totalBudget,
      allocatedTotal: plan.budget.allocatedTotal,
      remainingBalance: plan.budget.remainingBalance,
      categories: plan.budget.categories.map((c) => ({
        category: c.category,
        allocatedAmount: c.allocatedAmount,
        percentage: c.percentage,
        rationale: c.rationale,
      })),
    },
    checklist: plan.checklist.map((t) => ({
      task: t.task,
      ownerRole: t.ownerRole,
      dueTiming: t.dueTiming,
      category: t.category,
    })),
    weatherReport: {
      status: plan.weatherReport.status,
      riskLevel: plan.weatherReport.riskLevel,
      statusNotice: plan.weatherReport.statusNotice,
      adjustments: plan.weatherReport.adjustments.map((a) => ({
        area: a.area,
        triggerCondition: a.triggerCondition,
        changeMade: a.changeMade,
      })),
    },
    audit: {
      planStatus: plan.audit.planStatus,
      overallVerdict: plan.audit.overallVerdict,
      fixesMade: plan.audit.fixesMade,
      unresolvedWarnings: plan.audit.unresolvedWarnings,
    },
  };
}

describe('Demo Mode deterministic behavior', () => {
  it('produces identical plans across repeated runs for the same inputs and labels output as Demo Mode', async () => {
    const brief = cloneBrief();
    const run1 = await runDeterministicPlan(brief);
    const run2 = await runDeterministicPlan(brief);

    assert.equal(run1.mode, 'demo');
    assert.match(run1.modelLabel, /Demo Mode/i);
    assert.deepEqual(stripVolatileFields(run1), stripVolatileFields(run2));
  });

  it('builds plans strictly from custom user inputs without leaking sample event data', async () => {
    const customBrief: EventBrief = {
      eventName: 'Nordic Robotics Colloquium',
      eventType: 'Technical Symposium',
      venueSetting: 'indoor',
      venueLocation: 'Helsinki Design Hall',
      eventDate: '2026-11-15',
      startTime: '09:00',
      endTime: '12:30',
      audienceType: 'Graduate researchers and engineers',
      audienceSize: 120,
      desiredMood: 'Focused, collaborative, and energetic',
      totalBudget: 12345,
      currency: 'EUR',
      transitionBufferMinutes: 5,
      programs: [
        {
          id: 'u1',
          title: 'Keynote: Autonomous Swarms',
          category: 'Keynote',
          durationMinutes: 40,
          priority: 'essential',
          energyLevel: 'high',
          fixedStartTime: '09:00',
        },
        {
          id: 'u2',
          title: 'Sensor Calibration Workshop',
          category: 'Workshop',
          durationMinutes: 45,
          priority: 'high',
          energyLevel: 'low',
        },
        {
          id: 'u3',
          title: 'Hardware Lightning Demos',
          category: 'Live Demo',
          durationMinutes: 45,
          priority: 'essential',
          energyLevel: 'high',
        },
      ],
      breaks: [
        {
          id: 'ub1',
          title: 'Nordic Coffee & Poster Walk',
          kind: 'break',
          durationMinutes: 20,
          preferredTime: '10:30',
        },
      ],
      notes: 'Strict 12:30 hall checkout.',
      restrictions: 'No lithium battery charging inside main auditorium; safety exits must remain clear.',
      preferences: 'Keep coffee break near mid-morning.',
      weather: { enabled: false, source: 'none', status: 'idle' },
    };

    const plan = await runDeterministicPlan(customBrief);

    assert.equal(plan.mode, 'demo');
    assert.equal(plan.venueSetting, 'indoor');
    assert.equal(plan.budget.currency, 'EUR');
    assert.equal(plan.budget.totalBudget, 12345);
    assert.equal(plan.budget.allocatedTotal, 12345);
    assert.equal(plan.budget.remainingBalance, 0);
    assert.equal(plan.weatherReport.status, 'not_requested');
    assert.equal(plan.overlapMinutesTotal, 0);
    assert.equal(plan.audit.planStatus, 'ready');

    const titles = plan.schedule.map((s) => s.title);
    assert.ok(titles.includes('Keynote: Autonomous Swarms'));
    assert.ok(titles.includes('Sensor Calibration Workshop'));
    assert.ok(titles.includes('Hardware Lightning Demos'));
    assert.ok(titles.includes('Nordic Coffee & Poster Walk'));
    assert.ok(!titles.some((t) => /Westridge|Drumline|Startup Pitch/i.test(t)));
  });

  it('solves constrained schedules (14:00–18:30, 18:00 curfew, fixed anchors, 3m buffers) with synchronized adjustments and valid alternatives', async () => {
    const constrainedBrief = cloneBrief({
      startTime: '14:00',
      endTime: '18:30',
      totalBudget: 75000,
      currency: 'INR',
      transitionBufferMinutes: 3,
      programs: [
        { ...SAMPLE_EVENT_BRIEF.programs[0], fixedStartTime: '14:00', durationMinutes: 20 },
        { ...SAMPLE_EVENT_BRIEF.programs[1], durationMinutes: 40 },
        { ...SAMPLE_EVENT_BRIEF.programs[2], durationMinutes: 40 },
        { ...SAMPLE_EVENT_BRIEF.programs[3], durationMinutes: 30 },
        { ...SAMPLE_EVENT_BRIEF.programs[4], durationMinutes: 45 },
        { ...SAMPLE_EVENT_BRIEF.programs[5], durationMinutes: 25 },
        { ...SAMPLE_EVENT_BRIEF.programs[6], fixedStartTime: '17:20', durationMinutes: 25 },
      ],
      breaks: [
        { ...SAMPLE_EVENT_BRIEF.breaks[0], durationMinutes: 25, preferredTime: '15:10' },
      ],
      notes: 'Strict campus noise curfew at 18:00.',
    });

    const plan = await runDeterministicPlan(constrainedBrief);

    // Fixed anchors & curfew strictly honored
    assert.equal(plan.schedule[0].startTime, '14:00');
    const awards = plan.schedule.find((s) => s.sourceId === 'prog_7');
    assert.equal(awards?.startTime, '17:20');
    assert.equal(plan.overlapMinutesTotal, 0);
    assert.equal(plan.curfewTime, '18:00');
    assert.equal(plan.curfewOverrunMinutes, 0);
    assert.equal(plan.windowOverrunMinutes ?? 0, 0);

    // Every adjacent gap is at least 3 min (including refreshments -> next block)
    for (let i = 0; i < plan.schedule.length - 1; i++) {
      const gap =
        parseTimeToMinutes(plan.schedule[i + 1].startTime) -
        parseTimeToMinutes(plan.schedule[i].endTime);
      assert.ok(
        gap >= 3,
        `expected >= 3m gap between "${plan.schedule[i].title}" and "${plan.schedule[i + 1].title}", got ${gap}m`
      );
    }

    // Active adjustments & audit fixes match the live schedule exactly
    const derived = deriveActiveScheduleAdjustments(constrainedBrief, plan.schedule);
    assert.deepEqual(plan.audit.fixesMade, derived.fixesMade);

    // Exact budget parity (₹75,000, 10% contingency = ₹7,500)
    assert.equal(plan.budget.allocatedTotal, 75000);
    assert.equal(plan.budget.remainingBalance, 0);
    const contingency = plan.budget.categories.find((c) => /Contingency/i.test(c.category));
    assert.equal(contingency?.allocatedAmount, 7500);
    assert.equal(contingency?.percentage, 10);

    // Every feasible alternative has zero overlap & zero curfew overrun
    assert.ok((plan.feasibleAlternatives?.length ?? 0) >= 1);
    for (const alt of plan.feasibleAlternatives ?? []) {
      assert.equal(alt.overlapMinutesTotal, 0, `alternative "${alt.label}" must have 0 overlap`);
      assert.equal(alt.curfewOverrunMinutes, 0, `alternative "${alt.label}" must meet curfew`);
      assert.ok(alt.schedule.length > 0);
    }
  });

  it('applies weather adjustments in Demo Mode only when weather is enabled and valid', async () => {
    const offPlan = await runDeterministicPlan(
      cloneBrief({ weather: { enabled: false, source: 'none', status: 'idle' } })
    );
    assert.equal(offPlan.weatherReport.status, 'not_requested');
    assert.equal(offPlan.weatherReport.adjustments.length, 0);

    const stormPlan = await runDeterministicPlan(
      cloneBrief({
        weather: {
          enabled: true,
          source: 'live_forecast',
          status: 'loaded',
          requestedLocation: SAMPLE_EVENT_BRIEF.venueLocation,
          locationMatched: 'Austin, TX',
          forecastDate: SAMPLE_EVENT_BRIEF.eventDate,
          checkedAt: new Date().toISOString(),
          summary: 'Heavy rain storm, 85% precip (16 mm), 40 km/h wind',
          conditionLabel: 'Thunderstorm',
          weatherCode: 95,
          tempMaxC: 26,
          tempMinC: 19,
          precipitationProbability: 85,
          precipitationMm: 16,
          windMaxKmh: 40,
        },
      })
    );
    assert.equal(stormPlan.weatherReport.status, 'applied_live_forecast');
    assert.equal(stormPlan.weatherReport.riskLevel, 'high');
    assert.ok(stormPlan.weatherReport.adjustments.length > 0);
    assert.equal(stormPlan.venueSetting, 'outdoor');
    assert.equal(stormPlan.budget.allocatedTotal, SAMPLE_EVENT_BRIEF.totalBudget);
  });

  it('handles deterministic Event Rescue scenarios (budget cut, weather disruption, performer delay)', async () => {
    const brief = cloneBrief({ totalBudget: 10000, currency: 'USD' });
    const basePlan = await runDeterministicPlan(brief);

    // 20% budget cut -> new budget 8000, exact sum
    const budgetRescue = await runDeterministicRescue(brief, basePlan, {
      type: 'budget_cut',
      budgetReductionType: 'percent',
      budgetReductionValue: 20,
    });
    assert.equal(budgetRescue.revisedPlan.budget.totalBudget, 8000);
    assert.equal(budgetRescue.revisedPlan.budget.allocatedTotal, 8000);
    assert.equal(budgetRescue.revisedPlan.budget.remainingBalance, 0);

    // Severe storm without indoor backup -> honestly reports infeasible with actionable choices
    const noBackupRescue = await runDeterministicRescue(brief, basePlan, {
      type: 'weather',
      weatherSeverity: 'heavy_storm',
      hasIndoorBackup: false,
    });
    assert.equal(noBackupRescue.feasible, false);
    assert.ok(noBackupRescue.choices.length >= 2);
    assert.ok(noBackupRescue.conflictExplanation);

    // Severe storm with indoor backup -> switches to indoor and adds relocation block
    const backupRescue = await runDeterministicRescue(brief, basePlan, {
      type: 'weather',
      weatherSeverity: 'heavy_storm',
      hasIndoorBackup: true,
    });
    assert.equal(backupRescue.revisedPlan.venueSetting, 'indoor');
    assert.ok(backupRescue.revisedPlan.schedule.some((s) => /Relocation/i.test(s.title)));

    // Performer delay -> updates schedule and adds MC cue task
    const delayRescue = await runDeterministicRescue(brief, basePlan, {
      type: 'delay',
      delayedItemId: basePlan.schedule[1].id,
      delayMinutes: 15,
    });
    assert.ok(delayRescue.changes.some((c) => c.area === 'schedule'));
    assert.ok(delayRescue.revisedPlan.checklist.some((t) => /delay/i.test(t.task)));
  });
});
