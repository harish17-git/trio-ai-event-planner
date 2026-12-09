import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  Square,
  Plus,
  Trash2,
  Scale,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  RotateCcw,
  CloudSun,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  ChecklistTask,
  EventBrief,
  EventPlan,
  FeasibleScheduleAlternative,
  RescueChoiceOption,
  ScheduledItem,
} from '../shared/types.ts';
import {
  buildEngagementCurve,
  deriveActiveScheduleAdjustments,
  doesScheduleMatchSnapshot,
  extractCurfewConstraint,
  formatCurrency,
  formatDuration,
  formatMinutesToTime,
  normalizeBudgetAllocations,
  parseTimeToMinutes,
  recomputeScheduleTimes,
  runCurrentScheduleAudit,
  syncContingencyRationale,
  type ActiveScheduleAdjustmentsResult,
  type ScheduleComputationResult,
} from '../shared/calculations.ts';
import {
  MAX_PROGRAM_DURATION_MINUTES,
  MIN_PROGRAM_DURATION_MINUTES,
} from '../shared/constants.ts';
import { EngagementCurveChart } from './EngagementCurveChart.tsx';

interface PlanOutputViewProps {
  brief: EventBrief;
  plan: EventPlan | null;
  isRevising: boolean;
  onUpdatePlan: (nextPlan: EventPlan) => void;
  onRevisePlan: (instructions: string) => void;
}

function deriveEffectiveEndTime(startTime: string, availableWindowMinutes: number, fallbackEnd: string): string {
  const startMin = parseTimeToMinutes(startTime);
  if (!Number.isNaN(startMin) && availableWindowMinutes > 0) {
    return formatMinutesToTime(startMin + availableWindowMinutes);
  }
  return fallbackEnd;
}

function buildLocalOrganizerChoices(
  computed: ScheduleComputationResult,
  effectiveEndTime: string,
  defaultBufferMinutes: number
): RescueChoiceOption[] {
  if (!computed.hasCriticalTimingErrors) return [];
  const deficit = Math.max(
    Math.max(0, -computed.remainingOrOverrunMinutes),
    computed.overlapMinutesTotal,
    computed.curfewOverrunMinutes,
    computed.windowOverrunMinutes
  );
  const choices: RescueChoiceOption[] = [];

  const removable = computed.schedule.filter(
    (item) => item.kind === 'program' && !item.fixedStartTime && item.priority !== 'essential'
  );
  if (removable.length > 0) {
    const lowest = [...removable].sort((a, b) => {
      const rank = { optional: 0, medium: 1, high: 2, essential: 3 };
      return rank[a.priority] - rank[b.priority] || b.durationMinutes - a.durationMinutes;
    })[0];
    choices.push({
      id: 'local_drop_optional',
      label: `Drop "${lowest.title}" (${lowest.durationMinutes}m)`,
      description: `Frees ${lowest.durationMinutes + lowest.transitionAfterMinutes}m; keeps fixed times.`,
      tradeoff: 'Removes one non-essential item.',
      actionType: 'drop_optional',
      actionPayload: { itemId: lowest.id },
    });
  }

  const flexibleCount = computed.schedule.filter((s) => !s.fixedStartTime).length;
  if (flexibleCount > 0) {
    choices.push({
      id: 'local_trim_flexible',
      label: `Trim ${deficit}m across flexible items`,
      description: 'Shortens flexible blocks evenly to meet hard limits.',
      tradeoff: 'Shorter flexible segments; keeps full lineup.',
      actionType: 'trim_flexible',
      actionPayload: { neededMinutes: deficit },
    });
  }

  if (defaultBufferMinutes > 3) {
    const gapCount = Math.max(0, computed.schedule.length - 1);
    choices.push({
      id: 'local_tighten_buf',
      label: `Set buffers to 3m`,
      description: `Frees up to ${gapCount * (defaultBufferMinutes - 3)}m across transitions.`,
      tradeoff: 'Tighter stage changeovers.',
      actionType: 'tighten_buffers',
      actionPayload: { targetBufferMinutes: 3 },
    });
  } else {
    const endMin = parseTimeToMinutes(effectiveEndTime);
    if (!Number.isNaN(endMin)) {
      const extra = Math.max(10, deficit);
      const newEnd = formatMinutesToTime(endMin + extra);
      choices.push({
        id: 'local_extend_end',
        label: `Extend window to ${newEnd} (+${extra}m)`,
        description: 'Keeps current durations if venue allows later end.',
        tradeoff: 'Requires venue approval (separate from noise curfew).',
        actionType: 'extend_end_time',
        actionPayload: { extraMinutes: extra, newEndTime: newEnd },
      });
    }
  }

  return choices;
}

/**
 * Re-runs the single authoritative Devil's Advocate audit directly from the CURRENT schedule,
 * current active adjustments, budget, checklist, and weatherReport.
 * Never retains stale pre-revision overlaps or stale fixesMade from an earlier revision/alternative.
 */
function buildSyncedAuditFromCurrentState(
  basePlan: EventPlan,
  brief: EventBrief,
  computed: ScheduleComputationResult,
  activeAdj: ActiveScheduleAdjustmentsResult,
  budget: EventPlan['budget'],
  checklist: ChecklistTask[],
  effectiveEndTime: string
): EventPlan['audit'] {
  const currentAudit = runCurrentScheduleAudit(
    brief,
    computed,
    budget.categories,
    checklist,
    {
      effectiveEndTime,
      totalBudget: budget.totalBudget,
      weatherReport: basePlan.weatherReport,
      proposedChangesCount: activeAdj.proposedChanges.length,
    }
  );

  const organizerChoices = computed.hasCriticalTimingErrors
    ? buildLocalOrganizerChoices(computed, effectiveEndTime, brief.transitionBufferMinutes)
    : undefined;

  return {
    planStatus: currentAudit.planStatus,
    overallVerdict: currentAudit.overallVerdict,
    revisionTriggered: activeAdj.hasActiveAdjustments,
    findings: currentAudit.findings,
    fixesMade: activeAdj.fixesMade,
    unresolvedWarnings: currentAudit.unresolvedWarnings,
    organizerChoices,
  };
}

/**
 * Renders the generated event plan with synchronized live schedule calculations,
 * engagement curve, budget allocation, checklist, weather adjustments, and Devil's Advocate audit.
 */
export const PlanOutputView: React.FC<PlanOutputViewProps> = React.memo(({
  brief,
  plan,
  isRevising,
  onUpdatePlan,
  onRevisePlan,
}) => {
  const [revisionInstructions, setRevisionInstructions] = useState('');
  const [checklistFilter, setChecklistFilter] = useState<string>('All');
  const [newTaskText, setNewTaskText] = useState('');
  const [newTaskOwner, setNewTaskOwner] = useState('Event Coordinator');
  const [newTaskDue, setNewTaskDue] = useState('3 days before');
  const [expandedAltIds, setExpandedAltIds] = useState<Record<string, boolean>>({});
  const [showAuditNotes, setShowAuditNotes] = useState(false);

  // Single-source live derivations computed STRICTLY from the currently applied plan.schedule
  // Memoized before the early return so hook order is stable and typing in inputs skips recomputation.
  const curfewInfo = useMemo(() => extractCurfewConstraint(brief), [brief]);
  const curfewTime = plan?.curfewTime ?? curfewInfo.curfewTime;
  const curfewLabel = curfewInfo.label || (curfewTime ? `${curfewTime} campus noise curfew` : undefined);

  const effectiveEndTime = useMemo(
    () =>
      plan
        ? deriveEffectiveEndTime(brief.startTime, plan.availableWindowMinutes, brief.endTime)
        : brief.endTime,
    [brief.startTime, brief.endTime, plan]
  );

  const liveComputed = useMemo(() => {
    if (!plan) return null;
    return recomputeScheduleTimes(
      plan.schedule,
      brief.startTime,
      effectiveEndTime,
      brief.transitionBufferMinutes,
      {
        curfewTime,
        curfewLabel,
        enforceAllAdjacentBuffers: false,
      }
    );
  }, [plan, brief.startTime, brief.transitionBufferMinutes, effectiveEndTime, curfewTime, curfewLabel]);

  const liveAdj = useMemo(() => {
    if (!plan || !liveComputed) return null;
    return deriveActiveScheduleAdjustments(brief, liveComputed.schedule, plan.proposedChanges);
  }, [brief, plan, liveComputed]);

  const liveAudit = useMemo(() => {
    if (!plan || !liveComputed || !liveAdj) return null;
    return buildSyncedAuditFromCurrentState(
      plan,
      brief,
      liveComputed,
      liveAdj,
      plan.budget,
      plan.checklist,
      effectiveEndTime
    );
  }, [plan, brief, liveComputed, liveAdj, effectiveEndTime]);

  const engagementCurvePoints = useMemo(
    () => (liveComputed ? buildEngagementCurve(liveComputed.schedule) : []),
    [liveComputed]
  );

  const filteredChecklist = useMemo(() => {
    if (!plan) return [];
    return checklistFilter === 'All'
      ? plan.checklist
      : plan.checklist.filter((t) => t.category === checklistFilter);
  }, [plan, checklistFilter]);

  const completedCount = useMemo(
    () => (plan ? plan.checklist.filter((t) => t.completed).length : 0),
    [plan]
  );

  if (!plan || !liveComputed || !liveAdj || !liveAudit) {
    return (
      <div className="bg-white border border-[#E6E1D9] rounded-xl p-10 text-center space-y-2">
        <h1 className="text-xl font-bold text-[#1C1917]">No event plan yet</h1>
        <p className="text-sm text-[#665E57] max-w-md mx-auto">
          Go to <strong>Event Brief</strong> and click <strong>Generate plan</strong> to create your schedule, budget, and checklist.
        </p>
      </div>
    );
  }

  const venueSetting = plan.venueSetting ?? brief.venueSetting;
  const weatherReport = plan.weatherReport ?? {
    status: 'not_requested' as const,
    sourceLabel: 'Not requested',
    riskLevel: 'none' as const,
    statusNotice: 'Weather not requested — standard plan.',
    adjustments: [],
  };
  const hasSeparateCurfew = Boolean(curfewTime && curfewTime !== effectiveEndTime);

  const buildComputeOpts = (enforceAllAdjacentBuffers = false) => ({
    curfewTime,
    curfewLabel,
    enforceAllAdjacentBuffers,
  });

  const programAndBreakMinutes = liveComputed.programAndBreakMinutes;
  const transitionMinutesTotal = liveComputed.transitionMinutesTotal;
  const totalPlannedMinutes = liveComputed.totalPlannedMinutes;
  const remainingOrOverrunMinutes = liveComputed.remainingOrOverrunMinutes;
  const overlapMinutesTotal = liveComputed.overlapMinutesTotal;
  const curfewOverrunMinutes = liveComputed.curfewOverrunMinutes;
  const curfewBufferMinutes = liveComputed.curfewBufferMinutes;
  const windowOverrunMinutes = liveComputed.windowOverrunMinutes;
  const unusedWindowMinutes = liveComputed.unusedWindowMinutes;
  const unusedWindowExplanation = liveComputed.unusedWindowExplanation;
  const lastEndTime =
    liveComputed.schedule.length > 0
      ? liveComputed.schedule[liveComputed.schedule.length - 1].endTime
      : brief.startTime;
  const proposedChanges = liveAdj.proposedChanges;
  const feasibleAlternatives = plan.feasibleAlternatives ?? [];
  const feasibleChoices = plan.feasibleChoices ?? [];

  const getShortPlacementNote = (rationale?: string): string => {
    const text = (rationale ?? '').trim();
    if (!text) return '';
    // Keep only short, genuinely informative notes (e.g. glare, weather cover, relocation/delay); drop generic pacing filler
    const isGenericFiller =
      /^(Fixed |Reset break|Mid-event meal|Short breather|Calm contrast|Lifts energy|Builds momentum|Adds .* variety|High-energy |Medium-energy |Low-energy |Placed for |Kept from |Anchored at |Serves as |Positioned )/i.test(
        text
      );
    if (isGenericFiller) return '';
    const hasPracticalSignal =
      /glare|cover|canopy|tent|shade|water|rain|indoor|backup|delay|storm|relocat|wait|mic|av|sound|power/i.test(
        text
      );
    if (!hasPracticalSignal && text.length > 60) return '';
    return text;
  };

  // Schedule inline edit helpers — immediately recalculate timestamps, buffers, adjustments & Devil's Advocate audit locally (zero API calls)
  const applyScheduleEdit = (
    nextItems: ScheduledItem[],
    overrideEndTime?: string,
    options?: {
      clearProposedChanges?: boolean;
      clearFeasibleChoices?: boolean;
      enforceAllAdjacentBuffers?: boolean;
    }
  ) => {
    const targetEnd = overrideEndTime ?? effectiveEndTime;
    const computed = recomputeScheduleTimes(
      nextItems,
      brief.startTime,
      targetEnd,
      brief.transitionBufferMinutes,
      buildComputeOpts(options?.enforceAllAdjacentBuffers ?? false)
    );
    const activeAdj = deriveActiveScheduleAdjustments(
      brief,
      computed.schedule,
      options?.clearProposedChanges ? [] : plan.proposedChanges
    );
    const syncedAudit = buildSyncedAuditFromCurrentState(
      plan,
      brief,
      computed,
      activeAdj,
      plan.budget,
      plan.checklist,
      targetEnd
    );

    onUpdatePlan({
      ...plan,
      schedule: computed.schedule,
      programAndBreakMinutes: computed.programAndBreakMinutes,
      transitionMinutesTotal: computed.transitionMinutesTotal,
      idleGapMinutes: computed.idleGapMinutes,
      totalPlannedMinutes: computed.totalPlannedMinutes,
      availableWindowMinutes: computed.availableWindowMinutes,
      remainingOrOverrunMinutes: computed.remainingOrOverrunMinutes,
      unusedWindowMinutes: computed.unusedWindowMinutes,
      unusedWindowExplanation: computed.unusedWindowExplanation,
      overlapMinutesTotal: computed.overlapMinutesTotal,
      curfewTime: computed.curfewTime,
      curfewOverrunMinutes: computed.curfewOverrunMinutes,
      windowOverrunMinutes: computed.windowOverrunMinutes,
      proposedChanges: activeAdj.proposedChanges,
      feasibleAlternatives: plan.feasibleAlternatives?.map((alt) => ({
        ...alt,
        isApplied: doesScheduleMatchSnapshot(computed.schedule, alt.schedule),
      })),
      feasibleChoices: options?.clearFeasibleChoices ? undefined : plan.feasibleChoices,
      audit: syncedAudit,
      engagementCurve: buildEngagementCurve(computed.schedule),
    });
  };

  const handleApplyFeasibleAlternative = (alt: FeasibleScheduleAlternative) => {
    const computed = recomputeScheduleTimes(
      alt.schedule,
      brief.startTime,
      effectiveEndTime,
      alt.bufferMinutesUsed,
      {
        curfewTime,
        curfewLabel,
        enforceAllAdjacentBuffers: alt.bufferMinutesUsed > 0,
      }
    );
    const activeAdj = deriveActiveScheduleAdjustments(
      brief,
      computed.schedule,
      alt.remainingAdjustments
    );
    const syncedAudit = buildSyncedAuditFromCurrentState(
      plan,
      brief,
      computed,
      activeAdj,
      plan.budget,
      plan.checklist,
      effectiveEndTime
    );

    onUpdatePlan({
      ...plan,
      schedule: computed.schedule,
      programAndBreakMinutes: computed.programAndBreakMinutes,
      transitionMinutesTotal: computed.transitionMinutesTotal,
      idleGapMinutes: computed.idleGapMinutes,
      totalPlannedMinutes: computed.totalPlannedMinutes,
      availableWindowMinutes: computed.availableWindowMinutes,
      remainingOrOverrunMinutes: computed.remainingOrOverrunMinutes,
      unusedWindowMinutes: computed.unusedWindowMinutes,
      unusedWindowExplanation: computed.unusedWindowExplanation,
      overlapMinutesTotal: computed.overlapMinutesTotal,
      curfewTime: computed.curfewTime,
      curfewOverrunMinutes: computed.curfewOverrunMinutes,
      windowOverrunMinutes: computed.windowOverrunMinutes,
      proposedChanges: activeAdj.proposedChanges,
      feasibleAlternatives: feasibleAlternatives.map((item) => ({
        ...item,
        isApplied: item.id === alt.id,
      })),
      audit: syncedAudit,
      engagementCurve: buildEngagementCurve(computed.schedule),
    });
  };

  const handleMoveItem = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= plan.schedule.length) return;
    const copy = [...plan.schedule];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    applyScheduleEdit(copy);
  };

  const handleChangeDuration = (id: string, nextDuration: number) => {
    if (!Number.isFinite(nextDuration) || nextDuration < 1) return;
    const updated = plan.schedule.map((item) =>
      item.id === id ? { ...item, durationMinutes: Math.round(nextDuration) } : item
    );
    applyScheduleEdit(updated);
  };

  const handleRemoveScheduledItem = (id: string) => {
    if (plan.schedule.length <= 1) return;
    applyScheduleEdit(plan.schedule.filter((item) => item.id !== id));
  };

  const handleRestoreOriginalDurations = () => {
    const restored = plan.schedule.map((item, idx) => ({
      ...item,
      durationMinutes: item.originalDurationMinutes ?? item.durationMinutes,
      transitionAfterMinutes:
        idx < plan.schedule.length - 1 ? brief.transitionBufferMinutes : 0,
    }));
    applyScheduleEdit(restored, brief.endTime, {
      clearProposedChanges: true,
      clearFeasibleChoices: true,
      enforceAllAdjacentBuffers: true,
    });
  };

  const handleApplyOrganizerChoice = (choice: RescueChoiceOption) => {
    const payload = choice.actionPayload ?? {};

    if (choice.actionType === 'restore_original') {
      handleRestoreOriginalDurations();
      return;
    }

    if (choice.actionType === 'drop_optional') {
      const targetId = payload.itemId as string | undefined;
      if (targetId && plan.schedule.length > 1) {
        let nextList = plan.schedule
          .filter((item) => item.id !== targetId)
          .map((item) => ({ ...item }));

        if (payload.restoreOthers) {
          nextList = nextList.map((item, idx) => ({
            ...item,
            durationMinutes: item.originalDurationMinutes ?? item.durationMinutes,
            transitionAfterMinutes:
              idx < nextList.length - 1 ? brief.transitionBufferMinutes : 0,
          }));
          // If dropping one item still leaves a small fixed-time deficit, trim just the exact remainder on flexible items
          let check = recomputeScheduleTimes(
            nextList,
            brief.startTime,
            effectiveEndTime,
            brief.transitionBufferMinutes,
            buildComputeOpts(true)
          );
          let guard = 0;
          while (check.hasCriticalTimingErrors && guard < 20) {
            guard++;
            const needed = Math.max(
              check.overlapMinutesTotal,
              check.curfewOverrunMinutes,
              check.windowOverrunMinutes,
              Math.max(0, -check.remainingOrOverrunMinutes)
            );
            const flexIdx = nextList.findIndex(
              (item) => !item.fixedStartTime && item.durationMinutes > 15
            );
            if (flexIdx === -1 || needed <= 0) break;
            const cut = Math.min(5, needed, nextList[flexIdx].durationMinutes - 15);
            if (cut <= 0) break;
            nextList[flexIdx] = {
              ...nextList[flexIdx],
              durationMinutes: nextList[flexIdx].durationMinutes - cut,
            };
            check = recomputeScheduleTimes(
              nextList,
              brief.startTime,
              effectiveEndTime,
              brief.transitionBufferMinutes,
              buildComputeOpts(true)
            );
          }
        }

        applyScheduleEdit(nextList, effectiveEndTime, {
          clearProposedChanges: Boolean(payload.restoreOthers),
          clearFeasibleChoices: Boolean(payload.restoreOthers),
          enforceAllAdjacentBuffers: Boolean(payload.restoreOthers),
        });
      }
      return;
    }

    if (choice.actionType === 'tighten_buffers') {
      const targetBuf = Math.max(1, Number(payload.targetBufferMinutes ?? 3));
      const updated = plan.schedule.map((item, idx) => ({
        ...item,
        transitionAfterMinutes: idx < plan.schedule.length - 1 ? targetBuf : 0,
      }));
      // Return recovered minutes back toward original durations without introducing overlaps or curfew violations
      for (let idx = 0; idx < updated.length; idx++) {
        const item = updated[idx];
        const orig = item.originalDurationMinutes ?? item.durationMinutes;
        while (item.durationMinutes < orig) {
          const step = Math.min(5, orig - item.durationMinutes);
          const candidate = updated.map((x, j) =>
            j === idx ? { ...x, durationMinutes: x.durationMinutes + step } : x
          );
          const test = recomputeScheduleTimes(
            candidate,
            brief.startTime,
            effectiveEndTime,
            brief.transitionBufferMinutes,
            buildComputeOpts(false)
          );
          if (!test.hasCriticalTimingErrors) {
            updated[idx] = { ...item, durationMinutes: item.durationMinutes + step };
            item.durationMinutes = updated[idx].durationMinutes;
          } else {
            break;
          }
        }
      }
      applyScheduleEdit(updated, effectiveEndTime, {
        clearProposedChanges: true,
        clearFeasibleChoices: true,
        enforceAllAdjacentBuffers: false,
      });
      return;
    }

    if (choice.actionType === 'trim_flexible') {
      const needed = Number(payload.neededMinutes ?? payload.minutes ?? 10);
      const flexibleItems = plan.schedule.filter((item) => !item.fixedStartTime);
      const perItem =
        flexibleItems.length > 0 ? Math.max(5, Math.ceil(needed / flexibleItems.length)) : 5;
      const updated = plan.schedule.map((item) => {
        if (item.fixedStartTime) return item;
        return {
          ...item,
          durationMinutes: Math.max(10, item.durationMinutes - perItem),
        };
      });
      applyScheduleEdit(updated);
      return;
    }

    if (choice.actionType === 'extend_end_time') {
      const explicitNewEnd = typeof payload.newEndTime === 'string' ? payload.newEndTime : '';
      if (explicitNewEnd && !Number.isNaN(parseTimeToMinutes(explicitNewEnd))) {
        applyScheduleEdit(plan.schedule, explicitNewEnd);
        return;
      }
      const extraMinutes = Number(payload.extraMinutes ?? 15);
      const curEnd = parseTimeToMinutes(effectiveEndTime);
      if (!Number.isNaN(curEnd) && extraMinutes > 0) {
        applyScheduleEdit(plan.schedule, formatMinutesToTime(curEnd + extraMinutes));
      }
    }
  };

  // Budget inline edit helpers — always re-run full current audit
  const syncBudgetUpdate = (nextBudget: EventPlan['budget']) => {
    const computed = recomputeScheduleTimes(
      plan.schedule,
      brief.startTime,
      effectiveEndTime,
      brief.transitionBufferMinutes,
      buildComputeOpts(false)
    );
    const activeAdj = deriveActiveScheduleAdjustments(
      brief,
      computed.schedule,
      plan.proposedChanges
    );
    const syncedAudit = buildSyncedAuditFromCurrentState(
      plan,
      brief,
      computed,
      activeAdj,
      nextBudget,
      plan.checklist,
      effectiveEndTime
    );
    onUpdatePlan({
      ...plan,
      budget: nextBudget,
      proposedChanges: activeAdj.proposedChanges,
      audit: syncedAudit,
    });
  };

  const handleBudgetAmountChange = (catId: string, nextAmount: number) => {
    const safeVal = Math.max(0, Number.isFinite(nextAmount) ? nextAmount : 0);
    const total = plan.budget.totalBudget;
    const categories = plan.budget.categories.map((cat) =>
      cat.id === catId
        ? syncContingencyRationale({
            ...cat,
            allocatedAmount: safeVal,
            percentage: total > 0 ? Math.round((safeVal / total) * 1000) / 10 : 0,
          })
        : cat
    );
    const allocatedTotal =
      Math.round(categories.reduce((acc, c) => acc + c.allocatedAmount, 0) * 100) / 100;
    const remainingBalance = Math.round((total - allocatedTotal) * 100) / 100;

    syncBudgetUpdate({
      ...plan.budget,
      categories,
      allocatedTotal,
      remainingBalance,
    });
  };

  const handleRebalanceBudget = () => {
    const normalized = normalizeBudgetAllocations(
      plan.budget.categories,
      plan.budget.totalBudget
    );
    syncBudgetUpdate({
      ...plan.budget,
      categories: normalized.categories,
      allocatedTotal: normalized.allocatedTotal,
      remainingBalance: normalized.remainingBalance,
    });
  };

  // Checklist helpers — re-run current audit so restriction-coverage findings stay synced
  const syncChecklistUpdate = (nextChecklist: ChecklistTask[]) => {
    const computed = recomputeScheduleTimes(
      plan.schedule,
      brief.startTime,
      effectiveEndTime,
      brief.transitionBufferMinutes,
      buildComputeOpts(false)
    );
    const activeAdj = deriveActiveScheduleAdjustments(
      brief,
      computed.schedule,
      plan.proposedChanges
    );
    const syncedAudit = buildSyncedAuditFromCurrentState(
      plan,
      brief,
      computed,
      activeAdj,
      plan.budget,
      nextChecklist,
      effectiveEndTime
    );
    onUpdatePlan({
      ...plan,
      checklist: nextChecklist,
      proposedChanges: activeAdj.proposedChanges,
      audit: syncedAudit,
    });
  };

  const handleToggleTask = (id: string) => {
    syncChecklistUpdate(
      plan.checklist.map((t) => (t.id === id ? { ...t, completed: !t.completed } : t))
    );
  };

  const handleAddChecklistTask = () => {
    if (!newTaskText.trim()) return;
    const added: ChecklistTask = {
      id: `chk_${Date.now().toString(36)}`,
      task: newTaskText.trim(),
      ownerRole: newTaskOwner.trim() || 'Event Coordinator',
      dueTiming: newTaskDue.trim() || 'Before event',
      category: 'Logistics',
      completed: false,
    };
    syncChecklistUpdate([added, ...plan.checklist]);
    setNewTaskText('');
  };

  const handleRemoveTask = (id: string) => {
    syncChecklistUpdate(plan.checklist.filter((t) => t.id !== id));
  };

  const checklistCategories = ['All', 'Logistics', 'Stage & AV', 'Audience & Program', 'Budget & Vendors', 'Contingency'];

  const isExactBudgetMatch = Math.abs(plan.budget.remainingBalance) < 0.01;
  const isWindowOverrun = remainingOrOverrunMinutes < 0 || windowOverrunMinutes > 0;
  const hasCriticalTiming =
    isWindowOverrun || overlapMinutesTotal > 0 || curfewOverrunMinutes > 0;

  // Honest audit status derived strictly from current live schedule & budget state
  const effectivePlanStatus: EventPlan['audit']['planStatus'] =
    hasCriticalTiming || !isExactBudgetMatch || liveAudit.planStatus === 'action_required'
      ? 'action_required'
      : liveAudit.unresolvedWarnings.length > 0 || liveAudit.planStatus === 'ready_with_warnings'
        ? 'ready_with_warnings'
        : 'ready';

  // Only show "Ready — Verified After Revision" when the live audit matches the active schedule with 0 critical/unresolved issues AND active adjustments exist
  const isVerifiedAgainstActiveSchedule =
    effectivePlanStatus === 'ready' &&
    !liveComputed.hasCriticalTimingErrors &&
    isExactBudgetMatch &&
    liveAudit.unresolvedWarnings.length === 0 &&
    liveAudit.findings.every((f) => f.severity !== 'critical' && f.status !== 'unresolved');
  const showVerifiedAfterRevision =
    isVerifiedAgainstActiveSchedule && liveAdj.hasActiveAdjustments;

  const hasDurationAdjustments = liveAdj.hasActiveAdjustments;

  const urgentAuditFindings = liveAudit.findings.filter(
    (f) => f.severity === 'critical' || f.status === 'unresolved'
  );
  const secondaryAuditFindings = liveAudit.findings.filter(
    (f) => f.severity !== 'critical' && f.status !== 'unresolved'
  );

  const toggleAltExpanded = (altId: string) => {
    setExpandedAltIds((prev) => ({ ...prev, [altId]: !prev[altId] }));
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="pb-6 border-b border-[#E6E1D9] space-y-3">
        <div>
          <p className="text-xs font-medium text-[#7A1F2B]">
            {plan.mode === 'demo' ? 'Demo Mode — deterministic output' : plan.modelLabel} · Rev {plan.revisionCount} · {brief.eventDate} · {brief.startTime}–{effectiveEndTime}
            {hasSeparateCurfew ? ` · Curfew ${curfewTime}` : ''}
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917] [text-wrap:balance]">
            {brief.eventName || 'Event Plan'}
          </h1>
          <p className="mt-1 text-sm text-[#665E57]">
            {venueSetting === 'outdoor' ? 'Outdoor' : 'Indoor'} · {brief.venueLocation} · ~{brief.audienceSize} {brief.audienceType}
          </p>
        </div>

        {plan.mode === 'demo' && (
          <div className="px-4 py-2 bg-[#FFF9DC] border border-[#E6E1D9] rounded-lg text-xs text-[#1C1917]">
            <strong>Demo Mode — deterministic output.</strong> Built locally from your brief; edit freely without API calls.
          </div>
        )}
      </div>

      {/* 4-Column Flat KPI Summary Strip */}
      <div className="space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-white border border-[#E6E1D9] rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-[#E6E1D9]">
          <div className="p-4 sm:p-5">
            <p className="text-xs text-[#665E57]">Planned Duration</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-[#1C1917]">
              {formatDuration(totalPlannedMinutes)}
            </p>
            <p className="mt-0.5 text-xs text-[#665E57] font-mono tabular-nums">
              {programAndBreakMinutes}m content + {transitionMinutesTotal}m buffers
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="text-xs text-[#665E57]">Time Remaining</p>
            <p
              className={`mt-1 text-xl font-bold font-mono tabular-nums ${
                hasCriticalTiming ? 'text-[#7A1F2B]' : 'text-[#166534]'
              }`}
            >
              {isWindowOverrun
                ? `-${formatDuration(Math.max(Math.abs(Math.min(0, remainingOrOverrunMinutes)), windowOverrunMinutes))}`
                : overlapMinutesTotal > 0
                  ? `${overlapMinutesTotal}m overlap`
                  : curfewOverrunMinutes > 0
                    ? `-${formatDuration(curfewOverrunMinutes)}`
                    : `+${formatDuration(unusedWindowMinutes)}`}
            </p>
            <p className={`mt-0.5 text-xs ${hasCriticalTiming ? 'text-[#7A1F2B] font-medium' : 'text-[#665E57]'}`}>
              {isWindowOverrun
                ? `Over ${effectiveEndTime} window`
                : overlapMinutesTotal > 0
                  ? 'Fixed-time overlap'
                  : curfewOverrunMinutes > 0 && curfewTime
                    ? `Over ${curfewTime} curfew by ${curfewOverrunMinutes}m`
                    : hasSeparateCurfew && curfewBufferMinutes !== undefined
                      ? `Ends ${lastEndTime} · ${curfewBufferMinutes}m before ${curfewTime} curfew`
                      : `Ends ${lastEndTime} · Window ${effectiveEndTime}`}
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="text-xs text-[#665E57]">Budget</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-[#1C1917]">
              {formatCurrency(plan.budget.allocatedTotal, plan.budget.currency)}
            </p>
            <p
              className={`mt-0.5 text-xs font-mono tabular-nums ${
                isExactBudgetMatch ? 'text-[#166534]' : 'text-[#7A1F2B] font-medium'
              }`}
            >
              {isExactBudgetMatch
                ? '100% allocated'
                : `Balance: ${formatCurrency(plan.budget.remainingBalance, plan.budget.currency)}`}
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="text-xs text-[#665E57]">Audit</p>
            <p
              className={`mt-1 text-xl font-bold tracking-tight ${
                effectivePlanStatus === 'action_required'
                  ? 'text-[#7A1F2B]'
                  : effectivePlanStatus === 'ready_with_warnings'
                    ? 'text-[#855D00]'
                    : 'text-[#166534]'
              }`}
            >
              {effectivePlanStatus === 'action_required'
                ? 'Action Required'
                : effectivePlanStatus === 'ready_with_warnings'
                  ? 'Warnings'
                  : 'Ready'}
            </p>
            <p className="mt-0.5 text-xs text-[#665E57]">
              {liveAudit.unresolvedWarnings.length === 0
                ? `${liveAudit.fixesMade.length} adjusted · 0 open issues`
                : `${liveAudit.unresolvedWarnings.length} open issue(s)`}
            </p>
          </div>
        </div>

        {!hasCriticalTiming && unusedWindowExplanation && unusedWindowMinutes > 0 && (
          <p className="px-3.5 py-2 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg text-xs text-[#665E57]">
            {unusedWindowExplanation}
          </p>
        )}
      </div>

      {/* Schedule Adjustments & Feasible Alternatives */}
      {(proposedChanges.length > 0 || liveAdj.droppedTitles.length > 0 || feasibleAlternatives.length > 0) && (
        <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
            <div>
              <h2 className="text-base font-semibold text-[#1C1917]">Schedule Adjustments</h2>
              <p className="text-xs text-[#665E57]">
                {proposedChanges.length > 0
                  ? `${proposedChanges.length} active adjustment${proposedChanges.length === 1 ? '' : 's'}.`
                  : liveAdj.droppedTitles.length > 0
                    ? `Omits ${liveAdj.droppedTitles.join(', ')}; remaining items keep original durations.`
                    : 'All original brief durations preserved.'}
              </p>
            </div>
            {hasDurationAdjustments && (
              <button
                type="button"
                onClick={handleRestoreOriginalDurations}
                title="Restore original brief durations to inspect raw conflicts"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-[#F3F0EB] hover:bg-[#E6E1D9] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Restore originals
              </button>
            )}
          </div>

          {proposedChanges.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[540px]">
                <thead>
                  <tr className="border-b border-[#E6E1D9] text-xs text-[#665E57]">
                    <th className="py-2 pr-3 font-medium">Item</th>
                    <th className="py-2 px-3 font-medium w-40">Change</th>
                    <th className="py-2 px-3 font-medium w-20 text-right">Delta</th>
                    <th className="py-2 pl-3 font-medium">Constraint</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E1D9] text-xs">
                  {proposedChanges.map((chg) => (
                    <tr key={chg.id} title={chg.reason} className="align-top hover:bg-[#FAF9F6]">
                      <td className="py-2.5 pr-3 font-semibold text-[#1C1917]">{chg.title}</td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-[#7A1F2B] whitespace-nowrap">
                        {chg.originalValue} → {chg.newValue}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono tabular-nums text-right font-semibold whitespace-nowrap ${
                          chg.minutesSaved >= 0 ? 'text-[#166534]' : 'text-[#855D00]'
                        }`}
                      >
                        {chg.minutesSaved >= 0 ? `-${chg.minutesSaved}m` : `+${Math.abs(chg.minutesSaved)}m`}
                      </td>
                      <td className="py-2.5 pl-3 text-[#665E57]">
                        {chg.constraintReason || 'Hard timing limit'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {feasibleAlternatives.length > 0 ? (
            <div className="pt-3 border-t border-[#E6E1D9] space-y-3">
              <h3 className="text-sm font-semibold text-[#1C1917]">
                Feasible Alternatives ({feasibleAlternatives.length})
              </h3>

              <div className="space-y-3">
                {feasibleAlternatives.map((alt) => {
                  const lastEnd =
                    alt.schedule.length > 0 ? alt.schedule[alt.schedule.length - 1].endTime : brief.startTime;
                  const isAltApplied = doesScheduleMatchSnapshot(liveComputed.schedule, alt.schedule);
                  const isExpanded = Boolean(expandedAltIds[alt.id]);
                  return (
                    <div
                      key={alt.id}
                      className={`rounded-xl border p-4 space-y-3 ${
                        isAltApplied
                          ? 'bg-[#FFF9DC]/35 border-[#7A1F2B]'
                          : 'bg-[#FAF9F6] border-[#E6E1D9]'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <p className="text-sm font-semibold text-[#1C1917]">{alt.label}</p>
                            {isAltApplied && (
                              <span className="text-xs font-semibold text-[#7A1F2B]">· Active</span>
                            )}
                          </div>
                          <p className="text-xs font-mono tabular-nums text-[#1C1917]">
                            {alt.keptSegmentCount} blocks · {alt.programAndBreakMinutes}m + {alt.transitionMinutesTotal}m buffers ({alt.bufferMinutesUsed}m each) = {alt.totalPlannedMinutes}m · Ends {lastEnd}
                          </p>
                          <p className="text-xs text-[#665E57]">
                            {alt.preservesAllRemainingOriginalDurations ? (
                              <span className="text-[#166534] font-medium">
                                Keeps all {alt.keptSegmentCount} original durations
                              </span>
                            ) : (
                              <>
                                Trims {alt.totalMinutesTrimmed}m across {alt.remainingAdjustments.length} item{alt.remainingAdjustments.length === 1 ? '' : 's'}
                                {alt.droppedItemTitle ? ` (plus drops ${alt.droppedItemTitle})` : ''}
                              </>
                            )}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => toggleAltExpanded(alt.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-white border border-[#E6E1D9] hover:bg-[#F3F0EB] rounded-lg transition-colors whitespace-nowrap"
                          >
                            {isExpanded ? (
                              <>
                                Hide schedule <ChevronUp className="w-3.5 h-3.5" />
                              </>
                            ) : (
                              <>
                                Show schedule <ChevronDown className="w-3.5 h-3.5" />
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={isAltApplied}
                            onClick={() => handleApplyFeasibleAlternative(alt)}
                            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                              isAltApplied
                                ? 'bg-[#F3F0EB] text-[#665E57] cursor-default'
                                : 'bg-[#7A1F2B] text-white hover:bg-[#5F1620]'
                            }`}
                          >
                            {isAltApplied ? 'Active' : 'Apply'}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="space-y-3 pt-1">
                          {!alt.preservesAllRemainingOriginalDurations && (
                            <div className="text-xs px-3 py-2 bg-white border border-[#E6E1D9] rounded-lg space-y-1">
                              <p className="font-semibold text-[#1C1917]">Remaining trims:</p>
                              <ul className="list-disc list-inside text-[#665E57] space-y-0.5 font-mono tabular-nums">
                                {alt.remainingAdjustments.map((adj) => (
                                  <li key={adj.id}>
                                    <span className="font-sans font-medium text-[#1C1917]">{adj.title}</span>:{' '}
                                    {adj.originalValue} → {adj.newValue} (-{adj.minutesSaved}m)
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          <div className="overflow-x-auto bg-white border border-[#E6E1D9] rounded-lg">
                            <table className="w-full text-left border-collapse min-w-[520px]">
                              <thead>
                                <tr className="border-b border-[#E6E1D9] text-[11px] text-[#665E57]">
                                  <th className="py-1.5 px-3 font-medium w-32">Time</th>
                                  <th className="py-1.5 px-3 font-medium">Block</th>
                                  <th className="py-1.5 px-3 font-medium w-28 text-right">Duration</th>
                                  <th className="py-1.5 px-3 font-medium w-20 text-right">Buffer</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#E6E1D9] text-xs">
                                {alt.schedule.map((block, bIdx) => {
                                  const trimmed =
                                    typeof block.originalDurationMinutes === 'number' &&
                                    block.originalDurationMinutes !== block.durationMinutes;
                                  const isLast = bIdx === alt.schedule.length - 1;
                                  return (
                                    <tr key={block.id} className={block.kind !== 'program' ? 'bg-[#FFF9DC]/25' : ''}>
                                      <td className="py-1.5 px-3 font-mono tabular-nums text-[#1C1917] whitespace-nowrap">
                                        {block.startTime}–{block.endTime}
                                        {block.fixedStartTime && (
                                          <span className="ml-1.5 text-[11px] font-sans font-semibold text-[#7A1F2B]">
                                            Fixed
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-1.5 px-3 text-[#1C1917] font-medium">
                                        {block.title}
                                      </td>
                                      <td className="py-1.5 px-3 font-mono tabular-nums text-right whitespace-nowrap">
                                        <span className="text-[#1C1917]">{block.durationMinutes}m</span>
                                        {trimmed && (
                                          <span className="ml-1 text-[11px] text-[#7A1F2B]">
                                            ({block.originalDurationMinutes}m)
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-1.5 px-3 font-mono tabular-nums text-right text-[#665E57] whitespace-nowrap">
                                        {isLast ? '—' : `+${block.transitionAfterMinutes}m`}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            feasibleChoices.length > 0 && (
              <div className="pt-3 border-t border-[#E6E1D9] space-y-2.5">
                <p className="text-xs font-semibold text-[#1C1917]">Alternative Options</p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {feasibleChoices.map((choice) => (
                    <button
                      key={choice.id}
                      type="button"
                      onClick={() => handleApplyOrganizerChoice(choice)}
                      title={choice.tradeoff}
                      className="p-3 text-left bg-[#FAF9F6] hover:bg-white border border-[#E6E1D9] hover:border-[#7A1F2B] rounded-lg transition-colors space-y-1"
                    >
                      <p className="text-xs font-semibold text-[#7A1F2B]">{choice.label}</p>
                      <p className="text-[11px] text-[#665E57] leading-snug">{choice.description}</p>
                    </button>
                  ))}
                </div>
              </div>
            )
          )}
        </section>
      )}

      {/* Weather-Driven Adjustments */}
      {weatherReport.status === 'not_requested' ? (
        <div className="bg-white border border-[#E6E1D9] rounded-xl px-5 py-3 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-[#1C1917] font-medium">
            <CloudSun className="w-4 h-4 text-[#855D00]" />
            <span>Weather-Driven Adjustments</span>
          </div>
          <span className="text-[#665E57]">Not requested — standard plan</span>
        </div>
      ) : (
        <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
            <div className="flex items-center gap-2">
              <CloudSun className="w-4 h-4 text-[#855D00]" />
              <h2 className="text-base font-semibold text-[#1C1917]">
                Weather-Driven Adjustments
              </h2>
            </div>
            <span
              className={`text-xs font-medium ${
                weatherReport.status === 'unavailable_or_stale'
                  ? 'text-[#7A1F2B]'
                  : weatherReport.status === 'applied_manual_scenario'
                    ? 'text-[#855D00]'
                    : 'text-[#166534]'
              }`}
            >
              {weatherReport.sourceLabel}
              {weatherReport.forecastDate ? ` · ${weatherReport.forecastDate}` : ''}
            </span>
          </div>

          {(weatherReport.status === 'applied_live_forecast' ||
            weatherReport.status === 'applied_manual_scenario') &&
            weatherReport.forecastSummary && (
              <div className="px-3.5 py-2.5 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg text-xs font-mono text-[#1C1917] tabular-nums">
                {weatherReport.forecastSummary}
              </div>
            )}

          {weatherReport.status === 'unavailable_or_stale' && (
            <div className="p-3 bg-[#FBF2F3] border border-[#7A1F2B]/25 rounded-lg text-xs text-[#7A1F2B]">
              <strong>Not weather-aware:</strong> {weatherReport.statusNotice}
            </div>
          )}

          {weatherReport.fixedConstraintConflict && (
            <div className="p-3 bg-[#FBF2F3] border border-[#7A1F2B]/25 rounded-lg text-xs text-[#7A1F2B] space-y-1">
              <p className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Weather & Fixed-Time Conflict
              </p>
              <p>{weatherReport.fixedConstraintConflict}</p>
            </div>
          )}

          {(weatherReport.status === 'applied_live_forecast' ||
            weatherReport.status === 'applied_manual_scenario') && (
            <>
              {weatherReport.adjustments.length === 0 ? (
                <p className="text-xs text-[#166534] font-medium">
                  No weather changes recommended. Recheck forecast closer to the event.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse min-w-[560px]">
                    <thead>
                      <tr className="border-b border-[#E6E1D9] text-xs text-[#665E57]">
                        <th className="py-2 pr-3 font-medium w-44">Condition</th>
                        <th className="py-2 px-3 font-medium">Change</th>
                        <th className="py-2 pl-3 font-medium">Why</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6E1D9] text-xs">
                      {weatherReport.adjustments.map((adj) => (
                        <tr key={adj.id} className="align-top">
                          <td className="py-2.5 pr-3 text-[#7A1F2B] font-medium">
                            <div>{adj.triggerCondition}</div>
                            <div className="text-[11px] uppercase text-[#665E57] font-normal mt-0.5">
                              {adj.area.replace('_', ' ')}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[#1C1917] font-medium">
                            {adj.changeMade}
                          </td>
                          <td className="py-2.5 pl-3 text-[#665E57]">
                            {adj.rationale}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Revise Plan Inline Command Bar */}
      <section className="bg-[#FFF9DC]/50 border border-[#E6E1D9] rounded-xl p-4 sm:p-5">
        <div className="flex flex-col md:flex-row md:items-center gap-3">
          <div className="flex-1">
            <label htmlFor="reviseNotes" className="block text-xs font-semibold text-[#1C1917] mb-1">
              Revise Plan
            </label>
            <input
              id="reviseNotes"
              type="text"
              value={revisionInstructions}
              onChange={(e) => setRevisionInstructions(e.target.value)}
              placeholder="e.g., Move music earlier, adjust AV budget, or tighten breaks..."
              className="w-full px-3.5 py-2 text-xs bg-white border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B]"
            />
          </div>
          <button
            type="button"
            disabled={isRevising}
            onClick={() => {
              onRevisePlan(revisionInstructions);
              setRevisionInstructions('');
            }}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-[#7A1F2B] hover:bg-[#5F1620] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 md:mt-5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRevising ? 'animate-spin' : ''}`} />
            {isRevising ? 'Revising...' : 'Revise'}
          </button>
        </div>
      </section>

      {/* Engagement Strategy & Predicted Curve */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">
            01. Engagement & Pacing
          </h2>
          <p className="mt-1 text-sm text-[#1C1917] leading-relaxed">
            Alternates high-energy and calm segments, with breaks and fixed times preserved.
          </p>
        </div>

        <EngagementCurveChart
          points={engagementCurvePoints}
          schedule={liveComputed.schedule}
        />
      </section>

      {/* Editable Timed Schedule */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
          <div>
            <h2 className="text-base font-semibold text-[#1C1917]">
              02. Schedule
            </h2>
            <p className="text-xs text-[#665E57]">
              Reorder or edit durations — times and audit update locally.
            </p>
          </div>
          <span className="text-xs font-mono text-[#665E57] tabular-nums">
            {liveComputed.schedule.length} blocks
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[700px]">
            <thead>
              <tr className="border-b border-[#E6E1D9] text-xs text-[#665E57]">
                <th className="py-2.5 pr-3 font-medium w-32">Time</th>
                <th className="py-2.5 px-3 font-medium">Program</th>
                <th className="py-2.5 px-3 font-medium w-28">Energy</th>
                <th className="py-2.5 px-3 font-medium w-28 text-right">Duration</th>
                <th className="py-2.5 pl-3 font-medium w-24 text-right">Order</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E1D9] text-sm">
              {liveComputed.schedule.map((item, idx) => {
                const wasTrimmed =
                  typeof item.originalDurationMinutes === 'number' &&
                  item.originalDurationMinutes !== item.durationMinutes;

                return (
                  <tr
                    key={item.id}
                    className={`align-top hover:bg-[#FAF9F6] transition-colors ${
                      item.kind !== 'program' ? 'bg-[#FFF9DC]/30' : ''
                    }`}
                  >
                    <td className="py-3.5 pr-3 font-mono text-xs tabular-nums text-[#1C1917] whitespace-nowrap">
                      <div className="font-semibold">
                        {item.startTime} – {item.endTime}
                      </div>
                      {item.fixedStartTime && (
                        <div className="text-[#7A1F2B] font-medium mt-0.5">
                          Fixed {item.fixedStartTime}
                        </div>
                      )}
                      {!item.fixedStartTime && item.preferredStartTime && (
                        <div className="text-[#855D00] mt-0.5">
                          Preferred {item.preferredStartTime}
                        </div>
                      )}
                      {item.transitionAfterMinutes > 0 && idx < liveComputed.schedule.length - 1 && (
                        <div className="text-[#665E57] mt-0.5">+{item.transitionAfterMinutes}m buffer</div>
                      )}
                    </td>

                    <td className="py-3.5 px-3 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-[#1C1917]">{item.title}</span>
                        <span aria-hidden="true" className="text-[#665E57] text-xs">·</span>
                        <span className="text-xs text-[#665E57]">{item.category}</span>
                        <span aria-hidden="true" className="text-[#665E57] text-xs">·</span>
                        <span className="text-xs capitalize text-[#665E57]">{item.priority}</span>
                      </div>
                      {getShortPlacementNote(item.placementRationale) && (
                        <p className="text-xs text-[#665E57] leading-snug">
                          {getShortPlacementNote(item.placementRationale)}
                        </p>
                      )}
                      {item.conflictWarning && (
                        <p className="text-xs font-medium text-[#7A1F2B] flex items-center gap-1 pt-0.5">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          {item.conflictWarning}
                        </p>
                      )}
                    </td>

                    <td className="py-3.5 px-3 text-xs whitespace-nowrap">
                      <span
                        className={
                          item.kind !== 'program'
                            ? 'text-[#855D00] font-medium'
                            : item.energyLevel === 'high'
                              ? 'text-[#7A1F2B] font-semibold'
                              : item.energyLevel === 'medium'
                                ? 'text-[#855D00] font-medium'
                                : 'text-[#665E57]'
                        }
                      >
                        {item.kind !== 'program'
                          ? item.kind === 'meal'
                            ? 'Meal'
                            : 'Break'
                          : item.energyLevel[0].toUpperCase() + item.energyLevel.slice(1)}
                      </span>
                      <div className="font-mono text-[11px] text-[#665E57] tabular-nums mt-0.5">
                        Est. {item.predictedEngagement}/100
                      </div>
                    </td>

                    <td className="py-3.5 px-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          min={MIN_PROGRAM_DURATION_MINUTES}
                          max={MAX_PROGRAM_DURATION_MINUTES}
                          aria-label={`Duration in minutes for ${item.title}`}
                          value={item.durationMinutes}
                          onChange={(e) => handleChangeDuration(item.id, Number(e.target.value))}
                          className="w-14 px-2 py-1 text-right text-xs font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
                        />
                        <span className="text-xs text-[#665E57]">m</span>
                      </div>
                      {wasTrimmed && (
                        <div className="text-[11px] font-mono tabular-nums text-[#7A1F2B] mt-0.5">
                          Was {item.originalDurationMinutes}m
                        </div>
                      )}
                    </td>

                    <td className="py-3.5 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleMoveItem(idx, -1)}
                          disabled={idx === 0}
                          aria-label={`Move ${item.title} earlier`}
                          className="p-1.5 text-[#665E57] hover:text-[#1C1917] disabled:opacity-30 rounded"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveItem(idx, 1)}
                          disabled={idx === liveComputed.schedule.length - 1}
                          aria-label={`Move ${item.title} later`}
                          className="p-1.5 text-[#665E57] hover:text-[#1C1917] disabled:opacity-30 rounded"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveScheduledItem(item.id)}
                          disabled={liveComputed.schedule.length <= 1}
                          aria-label={`Remove ${item.title} from schedule`}
                          className="p-1.5 text-[#665E57] hover:text-[#7A1F2B] disabled:opacity-30 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Editable Exact Budget Breakdown */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
          <div>
            <h2 className="text-base font-semibold text-[#1C1917]">
              03. Budget ({plan.budget.currency})
            </h2>
            <p className="text-xs text-[#665E57]">
              Edit any line item — totals recalculate live.
            </p>
          </div>
          {!isExactBudgetMatch && (
            <button
              type="button"
              onClick={handleRebalanceBudget}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Scale className="w-3.5 h-3.5" />
              Rebalance
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[600px]">
            <thead>
              <tr className="border-b border-[#E6E1D9] text-xs text-[#665E57]">
                <th className="py-2 pr-3 font-medium">Category</th>
                <th className="py-2 px-3 font-medium w-40">Share</th>
                <th className="py-2 pl-3 font-medium w-36 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E1D9]">
              {plan.budget.categories.map((cat) => (
                <tr key={cat.id} className="align-middle hover:bg-[#FAF9F6]">
                  <td className="py-3 pr-3">
                    <p className="text-sm font-medium text-[#1C1917]">{cat.category}</p>
                    <p className="text-xs text-[#665E57] mt-0.5">{cat.rationale}</p>
                  </td>
                  <td className="py-3 px-3">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-2 bg-[#F3F0EB] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#7A1F2B] rounded-full"
                          style={{ width: `${Math.min(100, Math.max(0, cat.percentage))}%` }}
                        />
                      </div>
                      <span className="text-xs font-mono tabular-nums text-[#665E57] w-11 text-right">
                        {cat.percentage.toFixed(1)}%
                      </span>
                    </div>
                  </td>
                  <td className="py-3 pl-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <span className="text-xs font-mono text-[#665E57]">{plan.budget.currency}</span>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        aria-label={`Allocated amount for ${cat.category}`}
                        value={cat.allocatedAmount}
                        onChange={(e) => handleBudgetAmountChange(cat.id, Number(e.target.value))}
                        className="w-24 px-2.5 py-1.5 text-right text-xs font-mono font-semibold tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[#E6E1D9] text-sm font-semibold">
                <td className="pt-3 pr-3 text-[#1C1917]">
                  Total (Cap: {formatCurrency(plan.budget.totalBudget, plan.budget.currency)})
                </td>
                <td className="pt-3 px-3 text-xs font-mono tabular-nums text-right">
                  {isExactBudgetMatch ? (
                    <span className="text-[#166534]">100%</span>
                  ) : (
                    <span className="text-[#7A1F2B]">
                      {plan.budget.remainingBalance > 0 ? 'Left' : 'Over'}:{' '}
                      {formatCurrency(Math.abs(plan.budget.remainingBalance), plan.budget.currency)}
                    </span>
                  )}
                </td>
                <td className="pt-3 pl-3 text-right font-mono tabular-nums text-[#1C1917]">
                  {formatCurrency(plan.budget.allocatedTotal, plan.budget.currency)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Actionable Preparation Checklist */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E6E1D9]">
          <div>
            <h2 className="text-base font-semibold text-[#1C1917]">
              04. Checklist
            </h2>
            <p className="text-xs text-[#665E57] font-mono tabular-nums">
              {completedCount}/{plan.checklist.length} done
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F3F0EB] rounded-lg">
            {checklistCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setChecklistFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  checklistFilter === cat
                    ? 'bg-white text-[#1C1917] shadow-xs'
                    : 'text-[#665E57] hover:text-[#1C1917]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <ul className="divide-y divide-[#E6E1D9]">
          {filteredChecklist.map((task) => (
            <li key={task.id} className="py-3 flex items-start justify-between gap-3">
              <button
                type="button"
                onClick={() => handleToggleTask(task.id)}
                className="flex items-start gap-2.5 text-left flex-1 group"
              >
                {task.completed ? (
                  <CheckSquare className="w-4 h-4 mt-0.5 text-[#7A1F2B] shrink-0" />
                ) : (
                  <Square className="w-4 h-4 mt-0.5 text-[#665E57] group-hover:text-[#7A1F2B] shrink-0" />
                )}
                <div className="space-y-0.5">
                  <p
                    className={`text-sm ${
                      task.completed ? 'line-through text-[#665E57]' : 'text-[#1C1917]'
                    }`}
                  >
                    {task.task}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#665E57]">
                    <span className="font-medium text-[#1C1917]">{task.ownerRole}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{task.dueTiming}</span>
                    <span aria-hidden="true">·</span>
                    <span>{task.category}</span>
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => handleRemoveTask(task.id)}
                aria-label="Remove task"
                className="p-1.5 text-[#665E57] hover:text-[#7A1F2B] rounded shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ul>

        {/* Add Custom Task */}
        <div className="pt-3 border-t border-[#E6E1D9] grid grid-cols-1 sm:grid-cols-6 gap-2.5">
          <input
            type="text"
            value={newTaskText}
            onChange={(e) => setNewTaskText(e.target.value)}
            placeholder="Add task..."
            className="sm:col-span-3 px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
          />
          <input
            type="text"
            value={newTaskOwner}
            onChange={(e) => setNewTaskOwner(e.target.value)}
            placeholder="Owner"
            className="px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
          />
          <input
            type="text"
            value={newTaskDue}
            onChange={(e) => setNewTaskDue(e.target.value)}
            placeholder="Due"
            className="px-3 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
          />
          <button
            type="button"
            onClick={handleAddChecklistTask}
            className="inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium text-[#1C1917] bg-[#F3F0EB] hover:bg-[#E6E1D9] rounded-lg whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
        </div>
      </section>

      {/* Devil's Advocate Audit Report */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#7A1F2B]" />
            <h2 className="text-base font-semibold text-[#1C1917]">
              05. Devil’s Advocate Audit
            </h2>
          </div>
          <span
            className={`text-xs font-semibold ${
              effectivePlanStatus === 'action_required'
                ? 'text-[#7A1F2B]'
                : effectivePlanStatus === 'ready_with_warnings'
                  ? 'text-[#855D00]'
                  : 'text-[#166534]'
            }`}
          >
            {effectivePlanStatus === 'action_required'
              ? 'Action Required'
              : effectivePlanStatus === 'ready_with_warnings'
                ? 'Review Warnings'
                : showVerifiedAfterRevision
                  ? 'Verified After Revision'
                  : 'Ready'}
          </span>
        </div>

        <p className="text-sm text-[#1C1917] leading-relaxed">{liveAudit.overallVerdict}</p>

        {liveAudit.fixesMade.length > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[#166534]">Fixes Applied</h3>
            <ul className="list-disc list-inside space-y-0.5 text-xs text-[#1C1917]">
              {liveAudit.fixesMade.map((fix, i) => (
                <li key={i}>{fix}</li>
              ))}
            </ul>
          </div>
        )}

        {liveAudit.unresolvedWarnings.length > 0 && (
          <div className="p-4 bg-[#FBF2F3] border border-[#7A1F2B]/25 rounded-lg space-y-3">
            <div className="space-y-1.5">
              <h3 className="text-xs font-semibold text-[#7A1F2B]">Unresolved Issues</h3>
              <ul className="list-disc list-inside space-y-1 text-xs text-[#7A1F2B]">
                {liveAudit.unresolvedWarnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>

            {effectivePlanStatus === 'action_required' &&
              liveAudit.organizerChoices &&
              liveAudit.organizerChoices.length > 0 && (
                <div className="pt-2 border-t border-[#7A1F2B]/15 space-y-2">
                  <p className="text-xs font-semibold text-[#1C1917]">Resolve locally:</p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {liveAudit.organizerChoices.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        onClick={() => handleApplyOrganizerChoice(choice)}
                        title={choice.tradeoff}
                        className="p-3 text-left bg-white border border-[#E6E1D9] hover:border-[#7A1F2B] rounded-lg transition-colors space-y-1"
                      >
                        <p className="text-xs font-semibold text-[#7A1F2B]">{choice.label}</p>
                        <p className="text-[11px] text-[#665E57] leading-snug">
                          {choice.description}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
          </div>
        )}

        {urgentAuditFindings.length > 0 && (
          <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg">
            {urgentAuditFindings.map((f) => (
              <div key={f.id} className="p-3.5 space-y-1 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-semibold uppercase ${
                        f.severity === 'critical' ? 'text-[#7A1F2B]' : 'text-[#855D00]'
                      }`}
                    >
                      {f.severity}
                    </span>
                    <span aria-hidden="true" className="text-[#665E57]">·</span>
                    <span className="capitalize text-[#665E57]">{f.area}</span>
                  </div>
                  <span className="font-medium capitalize text-[#7A1F2B]">{f.status}</span>
                </div>
                <p className="text-sm text-[#1C1917]">{f.issue}</p>
                <p className="text-[#665E57]">{f.recommendation}</p>
              </div>
            ))}
          </div>
        )}

        {secondaryAuditFindings.length > 0 && (
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setShowAuditNotes((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#7A1F2B] hover:underline"
            >
              {showAuditNotes ? (
                <>
                  Hide audit notes ({secondaryAuditFindings.length}) <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Show audit notes ({secondaryAuditFindings.length}) <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>

            {showAuditNotes && (
              <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg">
                {secondaryAuditFindings.map((f) => (
                  <div key={f.id} className="p-3.5 space-y-1 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold uppercase text-[#665E57]">{f.severity}</span>
                        <span aria-hidden="true" className="text-[#665E57]">·</span>
                        <span className="capitalize text-[#665E57]">{f.area}</span>
                      </div>
                      <span
                        className={`font-medium capitalize ${
                          f.status === 'fixed' ? 'text-[#166534]' : 'text-[#665E57]'
                        }`}
                      >
                        {f.status}
                      </span>
                    </div>
                    <p className="text-sm text-[#1C1917]">{f.issue}</p>
                    <p className="text-[#665E57]">{f.recommendation}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
});

PlanOutputView.displayName = 'PlanOutputView';

