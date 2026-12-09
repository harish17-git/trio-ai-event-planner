import type {
  AgentLogEntry,
  AuditFinding,
  BudgetCategoryItem,
  ChecklistTask,
  DisruptionRequest,
  EnergyLevel,
  EventBrief,
  EventPlan,
  FeasibleScheduleAlternative,
  PlanProposedChange,
  PriorityLevel,
  RescueChangeRecord,
  RescueChoiceOption,
  RescueResult,
  ScheduledItem,
} from '../src/shared/types.ts';
import {
  buildEngagementCurve,
  deriveActiveScheduleAdjustments,
  extractCurfewConstraint,
  formatCurrency,
  formatMinutesToTime,
  normalizeBudgetAllocations,
  parseTimeToMinutes,
  recomputeScheduleTimes,
  runCurrentScheduleAudit,
  type ScheduleComputationResult,
} from '../src/shared/calculations.ts';
import {
  applyWeatherAwareAdjustments,
  evaluateWeatherContext,
} from './weatherPlanner.ts';

export type ProgressCallback = (entry: AgentLogEntry) => void;

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const ENERGY_SCORE: Record<EnergyLevel, number> = {
  low: 54,
  medium: 73,
  high: 88,
};

const PRIORITY_WEIGHT: Record<PriorityLevel, number> = {
  essential: 4,
  high: 3,
  medium: 2,
  optional: 1,
};

function isAvHeavy(title: string, category: string): boolean {
  return /demo|band|music|film|screen|pitch|perform|robot|audio|stage/i.test(
    `${title} ${category}`
  );
}

function isClosingItem(title: string, category: string): boolean {
  return /clos|award|finale|wrap|ending|valedictory/i.test(`${title} ${category}`);
}

export interface DeterministicAuditSummary {
  findings: AuditFinding[];
  requiresRevision: boolean;
  hasCriticalErrors: boolean;
}

/**
 * Delegates directly to the unified current-schedule audit engine in src/shared/calculations.ts
 * so Devil's Advocate findings ALWAYS reflect only the actual current schedule, budget, checklist, and weather state.
 */
export function runDeterministicAuditChecks(
  brief: EventBrief,
  computed: ScheduleComputationResult,
  budgetCategories: BudgetCategoryItem[],
  checklist: ChecklistTask[]
): DeterministicAuditSummary {
  const res = runCurrentScheduleAudit(brief, computed, budgetCategories, checklist);
  return {
    findings: res.findings,
    requiresRevision: res.requiresRevision,
    hasCriticalErrors: res.hasCriticalErrors,
  };
}

type CandidateItem = Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'> & {
  preferredMin?: number;
  isOpeningHint: boolean;
  isClosingHint: boolean;
};

/**
 * Audience-engagement-first sequence builder that strictly respects hard fixed anchors
 * and NEVER pushes middle programs after a fixed closing anchor (like 17:20 Awards before 18:00 curfew).
 */
function buildMastermindSequenceDeterministic(
  brief: EventBrief
): {
  items: Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[];
  strategy: string;
} {
  const startMin = parseTimeToMinutes(brief.startTime);
  const endMin = parseTimeToMinutes(brief.endTime);
  const safeStart = Number.isNaN(startMin) ? 540 : startMin;
  const safeEnd = Number.isNaN(endMin) || endMin <= safeStart ? safeStart + 240 : endMin;
  const windowMid = safeStart + (safeEnd - safeStart) / 2;

  const programCandidates: CandidateItem[] = brief.programs.map((p) => ({
    id: makeId('sched'),
    sourceId: p.id,
    title: p.title,
    category: p.category || 'Program',
    kind: 'program',
    durationMinutes: Math.max(1, Math.round(p.durationMinutes)),
    originalDurationMinutes: Math.max(1, Math.round(p.durationMinutes)),
    priority: p.priority,
    energyLevel: p.energyLevel,
    fixedStartTime: p.fixedStartTime?.trim() || undefined,
    placementRationale: '',
    predictedEngagement: ENERGY_SCORE[p.energyLevel],
    transitionAfterMinutes: brief.transitionBufferMinutes,
    preferredMin: p.fixedStartTime ? parseTimeToMinutes(p.fixedStartTime) : undefined,
    isOpeningHint: /open|welcome|intro|kickoff/i.test(`${p.title} ${p.category}`),
    isClosingHint: isClosingItem(p.title, p.category),
  }));

  const curfew = extractCurfewConstraint(brief);
  const effectiveCeiling = curfew.curfewMinutes ?? safeEnd;

  // Breaks/meals have a soft preferred time (preferredStartTime) AND enforce the required adjacent transition buffer
  const breakCandidates: CandidateItem[] = brief.breaks.map((b) => ({
    id: makeId('sched'),
    sourceId: b.id,
    title: b.title,
    category: b.kind === 'meal' ? 'Meal & Networking' : 'Break',
    kind: b.kind,
    durationMinutes: Math.max(1, Math.round(b.durationMinutes)),
    originalDurationMinutes: Math.max(1, Math.round(b.durationMinutes)),
    priority: 'high',
    energyLevel: 'medium',
    fixedStartTime: undefined,
    preferredStartTime: b.preferredTime?.trim() || undefined,
    placementRationale: '',
    predictedEngagement: 68,
    transitionAfterMinutes: brief.transitionBufferMinutes,
    preferredMin: b.preferredTime ? parseTimeToMinutes(b.preferredTime) : windowMid,
    isOpeningHint: false,
    isClosingHint: false,
  }));

  // Separate hard fixed programs chronologically
  const fixedPrograms = programCandidates
    .filter((c) => Boolean(c.fixedStartTime))
    .sort((a, b) => (a.preferredMin ?? 0) - (b.preferredMin ?? 0));

  const flexiblePrograms = programCandidates.filter((c) => !c.fixedStartTime);

  // Identify opening & closing fixed anchors (if present)
  const openingFixed =
    fixedPrograms.length > 0 &&
    ((fixedPrograms[0].preferredMin ?? safeStart + 999) <= safeStart + 10 ||
      fixedPrograms[0].isOpeningHint)
      ? fixedPrograms[0]
      : null;

  const remainingFixedAfterOpen = fixedPrograms.filter((f) => f !== openingFixed);

  // Any fixed anchor at the end that is closing/awards OR ends within 20 min of the curfew/window ceiling stays at the end
  const lastFixed =
    remainingFixedAfterOpen.length > 0
      ? remainingFixedAfterOpen[remainingFixedAfterOpen.length - 1]
      : null;
  const closingFixed =
    lastFixed &&
    (lastFixed.isClosingHint ||
      (lastFixed.preferredMin ?? 0) + lastFixed.durationMinutes >= effectiveCeiling - 20)
      ? lastFixed
      : null;

  const midFixed = remainingFixedAfterOpen.filter((f) => f !== closingFixed);

  // Order flexible programs for audience engagement (wave pacing + avoid consecutive low energy)
  const unfixedOpener = !openingFixed ? flexiblePrograms.find((p) => p.isOpeningHint) : undefined;
  const unfixedCloser = !closingFixed
    ? flexiblePrograms.find((p) => p.isClosingHint && p !== unfixedOpener)
    : undefined;
  const middlePool = flexiblePrograms.filter(
    (p) => p !== unfixedOpener && p !== unfixedCloser
  );

  const orderedMiddle: CandidateItem[] = [];
  const remaining = [...middlePool];
  const openingEnergy = (openingFixed ?? unfixedOpener)?.energyLevel ?? 'medium';
  let desiredEnergy: EnergyLevel = openingEnergy === 'high' ? 'high' : 'high';
  // If opener is high energy and we have a high demo + low talk, let's alternate thoughtfully:
  // If we have a break near the first third/midpoint, placing a high-energy showcase before break or alternating high/low works well.
  let prevEnergy: EnergyLevel = openingEnergy;
  let lastCategory = (openingFixed ?? unfixedOpener)?.category.toLowerCase() ?? '';

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -999;

    remaining.forEach((cand, idx) => {
      let score = PRIORITY_WEIGHT[cand.priority] * 4;

      // Strongly penalize consecutive low-energy programs
      if (prevEnergy === 'low' && cand.energyLevel === 'low') {
        score -= 45;
      }
      // Reward energy contrast after low or high
      if (prevEnergy === 'low' && cand.energyLevel === 'high') score += 24;
      else if (prevEnergy === 'high' && cand.energyLevel === 'low') score += 14;
      else if (prevEnergy === 'high' && cand.energyLevel === 'medium') score += 16;
      else if (cand.energyLevel === desiredEnergy) score += 12;

      // Avoid same category back-to-back
      if (lastCategory && cand.category.toLowerCase() === lastCategory) {
        score -= 18;
      }

      // Film screening prefers later afternoon (less glare)
      if (/film|screen/i.test(`${cand.title} ${cand.category}`)) {
        score += orderedMiddle.length >= Math.floor(middlePool.length / 2) ? 18 : -14;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    const chosen = remaining.splice(bestIdx, 1)[0];
    orderedMiddle.push(chosen);
    prevEnergy = chosen.energyLevel;
    lastCategory = chosen.category.toLowerCase();
    desiredEnergy = chosen.energyLevel === 'high' ? 'low' : 'high';
  }

  // Assemble timeline strictly between opening anchor and closing anchor
  const middleSequence: CandidateItem[] = [
    ...(unfixedOpener ? [unfixedOpener] : []),
    ...orderedMiddle,
  ];

  // Insert any mid-event hard fixed programs chronologically inside middleSequence
  for (const mf of midFixed) {
    const targetMin = mf.preferredMin ?? windowMid;
    let cursor = safeStart + (openingFixed ? openingFixed.durationMinutes + openingFixed.transitionAfterMinutes : 0);
    let insertIdx = middleSequence.length;
    for (let i = 0; i < middleSequence.length; i++) {
      const nextEnd = cursor + middleSequence[i].durationMinutes + middleSequence[i].transitionAfterMinutes;
      if (Math.abs(cursor - targetMin) <= Math.abs(nextEnd - targetMin)) {
        insertIdx = i;
        break;
      }
      cursor = nextEnd;
    }
    middleSequence.splice(insertIdx, 0, mf);
  }

  // Insert breaks/meals right at the slot closest to their preferredTime (without causing overlaps!)
  for (const brk of breakCandidates.sort((a, b) => (a.preferredMin ?? windowMid) - (b.preferredMin ?? windowMid))) {
    const targetMin = brk.preferredMin ?? windowMid;
    let cursor = safeStart + (openingFixed ? openingFixed.durationMinutes + openingFixed.transitionAfterMinutes : 0);
    let bestIdx = Math.max(1, Math.floor(middleSequence.length / 2));
    let bestDiff = Infinity;

    for (let i = 0; i <= middleSequence.length; i++) {
      // Avoid placing break as the very first item if an opener exists, or right before closing
      const penalty = i === 0 && !openingFixed ? 30 : 0;
      const diff = Math.abs(cursor - targetMin) + penalty;
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
      if (i < middleSequence.length) {
        cursor += middleSequence[i].durationMinutes + middleSequence[i].transitionAfterMinutes;
      }
    }
    middleSequence.splice(bestIdx, 0, brk);
  }

  // Final assembled order: Opening -> Middle (+ Breaks) -> Closing (NEVER anything after closingFixed!)
  const merged: CandidateItem[] = [
    ...(openingFixed ? [openingFixed] : []),
    ...middleSequence,
    ...(unfixedCloser ? [unfixedCloser] : []),
    ...(closingFixed ? [closingFixed] : []),
  ];

  // Avoid two low-energy items back-to-back after break insertion by doing one clean local swap if needed
  for (let i = 1; i < merged.length - 1; i++) {
    if (
      merged[i - 1].kind === 'program' &&
      merged[i].kind === 'program' &&
      merged[i - 1].energyLevel === 'low' &&
      merged[i].energyLevel === 'low' &&
      !merged[i].fixedStartTime
    ) {
      const swapIdx = merged.findIndex(
        (m, idx) =>
          idx > i &&
          idx < merged.length - (closingFixed ? 1 : 0) &&
          m.kind === 'program' &&
          m.energyLevel !== 'low' &&
          !m.fixedStartTime
      );
      if (swapIdx !== -1) {
        const tmp = merged[i];
        merged[i] = merged[swapIdx];
        merged[swapIdx] = tmp;
      }
    }
  }

  const finalized = merged.map((item, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === merged.length - 1;
    const prev = idx > 0 ? merged[idx - 1] : null;
    const next = idx < merged.length - 1 ? merged[idx + 1] : null;

    let score = ENERGY_SCORE[item.energyLevel];
    if (isFirst && item.energyLevel === 'high') score = Math.min(94, score + 4);
    if (isLast && item.energyLevel === 'high') score = Math.min(96, score + 6);
    if (prev && (prev.kind === 'break' || prev.kind === 'meal')) score = Math.min(95, score + 5);
    if (prev && prev.energyLevel === 'low' && item.energyLevel === 'low') score = Math.max(38, score - 14);
    if (item.kind === 'meal' || item.kind === 'break') score = 68;

    let rationale = item.placementRationale.trim();
    if (!rationale && /film|screen/i.test(`${item.title} ${item.category}`)) {
      rationale = 'Later slot reduces screen glare.';
    }

    return {
      id: item.id,
      sourceId: item.sourceId,
      title: item.title,
      category: item.category,
      kind: item.kind,
      durationMinutes: item.durationMinutes,
      originalDurationMinutes: item.originalDurationMinutes,
      priority: item.priority,
      energyLevel: item.energyLevel,
      fixedStartTime: item.fixedStartTime,
      preferredStartTime: item.preferredStartTime,
      placementRationale: rationale,
      predictedEngagement: score,
      transitionAfterMinutes: item.transitionAfterMinutes,
    };
  });

  const strategy =
    'Alternates high-energy and calm segments, with breaks and fixed times preserved.';

  return { items: finalized, strategy };
}

type WorkingScheduleItem = Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>;

function solveScheduleUnderHardConstraints(
  brief: EventBrief,
  baseItems: WorkingScheduleItem[],
  requiredBufferMinutes: number,
  options?: {
    preserveBreaks?: boolean;
  }
): {
  revisedItems: WorkingScheduleItem[];
  computed: ScheduleComputationResult;
  proposedChanges: PlanProposedChange[];
  totalMinutesTrimmed: number;
  isFeasible: boolean;
} {
  const curfew = extractCurfewConstraint(brief);
  const safeBuffer = Math.max(0, Math.round(requiredBufferMinutes));
  const computeOpts = {
    curfewTime: curfew.curfewTime,
    curfewLabel: curfew.label,
    enforceAllAdjacentBuffers: safeBuffer > 0,
  };

  const working: WorkingScheduleItem[] = baseItems.map((s, idx) => ({
    ...s,
    originalDurationMinutes: s.originalDurationMinutes ?? s.durationMinutes,
    transitionAfterMinutes: idx < baseItems.length - 1 ? safeBuffer : 0,
  }));

  const proposedChanges: PlanProposedChange[] = [];
  let computed = recomputeScheduleTimes(
    working,
    brief.startTime,
    brief.endTime,
    safeBuffer,
    computeOpts
  );

  const getDeficitMinutes = (comp: ScheduleComputationResult): number => {
    const windowDeficit = Math.max(0, -comp.remainingOrOverrunMinutes, comp.windowOverrunMinutes);
    return Math.max(windowDeficit, comp.overlapMinutesTotal, comp.curfewOverrunMinutes);
  };

  const verifyAdjacentBuffersMet = (comp: ScheduleComputationResult): boolean => {
    if (safeBuffer <= 0) return true;
    for (let i = 0; i < comp.schedule.length - 1; i++) {
      const currEnd = parseTimeToMinutes(comp.schedule[i].endTime);
      const nextStart = parseTimeToMinutes(comp.schedule[i + 1].startTime);
      if (!Number.isNaN(currEnd) && !Number.isNaN(nextStart) && nextStart - currEnd < safeBuffer) {
        return false;
      }
    }
    return true;
  };

  if (!computed.hasCriticalTimingErrors) {
    return {
      revisedItems: working,
      computed,
      proposedChanges,
      totalMinutesTrimmed: 0,
      isFeasible: verifyAdjacentBuffersMet(computed),
    };
  }

  const minFloorFor = (item: WorkingScheduleItem): number => {
    const orig = item.originalDurationMinutes ?? item.durationMinutes;
    if (item.kind !== 'program' && options?.preserveBreaks) return orig;
    if (item.kind === 'meal') return Math.min(orig, Math.max(15, Math.round(orig * 0.6)));
    if (item.kind === 'break') return Math.min(orig, Math.max(15, Math.round(orig * 0.6)));
    if (item.fixedStartTime) return Math.min(orig, Math.max(20, Math.round(orig * 0.8)));
    if (item.priority === 'optional') return Math.min(orig, Math.max(15, Math.round(orig * 0.55)));
    if (item.priority === 'medium') return Math.min(orig, Math.max(15, Math.round(orig * 0.6)));
    if (item.priority === 'high') return Math.min(orig, Math.max(20, Math.round(orig * 0.65)));
    return Math.min(orig, Math.max(20, Math.round(orig * 0.7)));
  };

  const trimTier = (item: WorkingScheduleItem): number => {
    if (item.fixedStartTime) return 5;
    if (item.kind !== 'program') return 2;
    if (item.priority === 'optional') return 0;
    if (item.priority === 'medium') return 1;
    if (item.priority === 'high') return 3;
    return 4;
  };

  const trimmedByItemId = new Map<string, number>();
  const constraintByItemId = new Map<string, string>();
  const startMin = parseTimeToMinutes(brief.startTime);

  let safetyCounter = 0;
  while (getDeficitMinutes(computed) > 0 && safetyCounter < 120) {
    safetyCounter += 1;
    const deficit = getDeficitMinutes(computed);

    let overlapFixedIdx = -1;
    for (let i = 0; i < computed.schedule.length; i++) {
      if (computed.schedule[i].fixedStartTime && computed.schedule[i].conflictWarning?.includes('overlaps')) {
        overlapFixedIdx = i;
        break;
      }
    }

    let activeConstraintLabel = `Event window end (${brief.startTime}–${brief.endTime})`;
    if (overlapFixedIdx !== -1) {
      const anchor = computed.schedule[overlapFixedIdx];
      const anchorMin = parseTimeToMinutes(anchor.fixedStartTime!);
      const slotMins = !Number.isNaN(startMin) && !Number.isNaN(anchorMin) ? anchorMin - startMin : undefined;
      activeConstraintLabel = `Fixed ${anchor.fixedStartTime} start of "${anchor.title}"${slotMins ? ` (${slotMins} min available from ${brief.startTime}–${anchor.fixedStartTime} including ${safeBuffer}-min adjacent buffers)` : ''}`;
    } else if (curfew.label && computed.curfewOverrunMinutes > 0) {
      activeConstraintLabel = `${curfew.label} (separate from ${brief.endTime} event window end)`;
    }

    const eligibleIndices: number[] = [];
    for (let i = 0; i < working.length; i++) {
      const item = working[i];
      const floor = minFloorFor(item);
      if (item.durationMinutes <= floor) continue;
      if (overlapFixedIdx !== -1 && i >= overlapFixedIdx) continue;
      if (item.fixedStartTime && computed.curfewOverrunMinutes === 0 && computed.windowOverrunMinutes === 0) {
        continue;
      }
      eligibleIndices.push(i);
    }

    if (eligibleIndices.length === 0) break;

    eligibleIndices.sort((a, b) => {
      const itemA = working[a];
      const itemB = working[b];
      const tierDiff = trimTier(itemA) - trimTier(itemB);
      if (tierDiff !== 0) return tierDiff;
      const trimA = trimmedByItemId.get(itemA.id) ?? 0;
      const trimB = trimmedByItemId.get(itemB.id) ?? 0;
      if (trimA !== trimB) return trimA - trimB;
      return itemB.durationMinutes - itemA.durationMinutes;
    });

    const chosen = working[eligibleIndices[0]];
    const floor = minFloorFor(chosen);
    const maxCanTrim = chosen.durationMinutes - floor;
    const step = Math.min(maxCanTrim, deficit >= 5 ? 5 : deficit);
    if (step <= 0) break;

    chosen.durationMinutes -= step;
    trimmedByItemId.set(chosen.id, (trimmedByItemId.get(chosen.id) ?? 0) + step);
    if (!constraintByItemId.has(chosen.id)) {
      constraintByItemId.set(chosen.id, activeConstraintLabel);
    }

    computed = recomputeScheduleTimes(
      working,
      brief.startTime,
      brief.endTime,
      safeBuffer,
      computeOpts
    );
  }

  let totalMinutesTrimmed = 0;
  for (const item of working) {
    const orig = item.originalDurationMinutes ?? item.durationMinutes;
    const saved = orig - item.durationMinutes;
    if (saved > 0) {
      totalMinutesTrimmed += saved;
      const constraintReason =
        constraintByItemId.get(item.id) ||
        (curfew.label
          ? `${curfew.label} and fixed start constraints`
          : `${brief.startTime}–${brief.endTime} event window`);
      proposedChanges.push({
        id: makeId('chg'),
        itemId: item.id,
        title: item.title,
        changeType: 'duration_reduction',
        originalValue: `${orig} min`,
        newValue: `${item.durationMinutes} min`,
        minutesSaved: saved,
        constraintReason,
        reason:
          item.kind !== 'program'
            ? `Trimmed ${saved} min from break while keeping mid-event refreshment recovery and ${safeBuffer}-min adjacent buffers intact.`
            : `Trimmed ${saved} min from ${item.priority}-priority flexible segment to satisfy ${constraintReason} while preserving ${safeBuffer}-min adjacent buffers.`,
      });
    }
  }

  const isFeasible =
    !computed.hasCriticalTimingErrors &&
    computed.overlapMinutesTotal === 0 &&
    computed.curfewOverrunMinutes === 0 &&
    computed.windowOverrunMinutes === 0 &&
    verifyAdjacentBuffersMet(computed);

  return {
    revisedItems: working,
    computed,
    proposedChanges,
    totalMinutesTrimmed,
    isFeasible,
  };
}

function toFeasibleAlternativeRecord(
  id: string,
  label: string,
  summary: string,
  tradeoff: string,
  bufferMinutesUsed: number,
  solved: ReturnType<typeof solveScheduleUnderHardConstraints>,
  options?: {
    droppedItemTitle?: string;
    isApplied?: boolean;
  }
): FeasibleScheduleAlternative {
  return {
    id,
    label,
    summary,
    tradeoff,
    bufferMinutesUsed,
    droppedItemTitle: options?.droppedItemTitle,
    keptSegmentCount: solved.computed.schedule.length,
    totalMinutesTrimmed: solved.totalMinutesTrimmed,
    preservesAllRemainingOriginalDurations: solved.proposedChanges.length === 0,
    schedule: solved.computed.schedule,
    programAndBreakMinutes: solved.computed.programAndBreakMinutes,
    transitionMinutesTotal: solved.computed.transitionMinutesTotal,
    idleGapMinutes: solved.computed.idleGapMinutes,
    totalPlannedMinutes: solved.computed.totalPlannedMinutes,
    availableWindowMinutes: solved.computed.availableWindowMinutes,
    remainingOrOverrunMinutes: solved.computed.remainingOrOverrunMinutes,
    unusedWindowMinutes: solved.computed.unusedWindowMinutes,
    unusedWindowExplanation: solved.computed.unusedWindowExplanation,
    overlapMinutesTotal: solved.computed.overlapMinutesTotal,
    curfewTime: solved.computed.curfewTime,
    curfewOverrunMinutes: solved.computed.curfewOverrunMinutes,
    windowOverrunMinutes: solved.computed.windowOverrunMinutes,
    remainingAdjustments: solved.proposedChanges,
    isApplied: options?.isApplied,
  };
}

/**
 * Constraint-aware timing revision & verified feasible alternative generator:
 * - Prefers preserving ALL original durations and ALL required adjacent transition buffers (including breaks).
 * - Never labels a schedule "smallest" or "minimal" unless proven by comparing generated feasible alternatives.
 * - For EVERY alternative labeled feasible, actually computes and verifies its full resulting schedule
 *   (timestamps, required adjacent buffers, fixed anchors, curfew compliance, and exact remaining trims).
 * - Never implies that dropping an item preserves remaining core durations unless remainingAdjustments.length === 0.
 */
export function applySmallestPracticalTimingRevision(
  brief: EventBrief,
  schedule: ScheduledItem[]
): {
  revisedItems: WorkingScheduleItem[];
  computed: ScheduleComputationResult;
  proposedChanges: PlanProposedChange[];
  feasibleAlternatives: FeasibleScheduleAlternative[];
  feasibleChoices: RescueChoiceOption[];
  organizerChoices: RescueChoiceOption[];
} {
  const curfew = extractCurfewConstraint(brief);
  const requiredBuf = Math.max(0, Math.round(brief.transitionBufferMinutes));

  const originalBase: WorkingScheduleItem[] = schedule.map((s) => ({
    id: s.id,
    sourceId: s.sourceId,
    title: s.title,
    category: s.category,
    kind: s.kind,
    durationMinutes: s.originalDurationMinutes ?? s.durationMinutes,
    originalDurationMinutes: s.originalDurationMinutes ?? s.durationMinutes,
    priority: s.priority,
    energyLevel: s.energyLevel,
    fixedStartTime: s.fixedStartTime,
    preferredStartTime: s.preferredStartTime,
    placementRationale: s.placementRationale,
    predictedEngagement: s.predictedEngagement,
    transitionAfterMinutes: requiredBuf,
  }));

  // 1. Primary solve: keep ALL segments + full brief.transitionBufferMinutes adjacent buffers
  const primary = solveScheduleUnderHardConstraints(brief, originalBase, requiredBuf);
  const feasibleAlternatives: FeasibleScheduleAlternative[] = [];

  if (primary.proposedChanges.length > 0) {
    const primaryLastEnd =
      primary.computed.schedule.length > 0
        ? primary.computed.schedule[primary.computed.schedule.length - 1].endTime
        : brief.endTime;

    if (primary.isFeasible) {
      feasibleAlternatives.push(
        toFeasibleAlternativeRecord(
          'alt_keep_all_trimmed',
          `Keep all ${primary.computed.schedule.length} blocks (-${primary.totalMinutesTrimmed}m)`,
          `Keeps every item with ${requiredBuf}m buffers by trimming ${primary.totalMinutesTrimmed}m across ${primary.proposedChanges.length} flexible block(s).`,
          `Trims ${primary.totalMinutesTrimmed}m so nothing is dropped.`,
          requiredBuf,
          primary,
          { isApplied: true }
        )
      );
    }

    // 2. Alternative: Drop lowest-priority non-essential flexible segment (with FULL required buffers!)
    const nonEssentialFlexible = originalBase
      .filter((w) => w.kind === 'program' && !w.fixedStartTime && w.priority !== 'essential')
      .sort((a, b) => PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority] || b.durationMinutes - a.durationMinutes);

    const primaryDropCandidate = nonEssentialFlexible[0];
    if (primaryDropCandidate && originalBase.length > 2) {
      const withoutLowest = originalBase.filter((item) => item.id !== primaryDropCandidate.id);
      const dropSolved = solveScheduleUnderHardConstraints(brief, withoutLowest, requiredBuf);
      if (dropSolved.isFeasible) {
        const origDrop = primaryDropCandidate.originalDurationMinutes ?? primaryDropCandidate.durationMinutes;
        const preservesAll = dropSolved.proposedChanges.length === 0;
        const label = preservesAll
          ? `Drop ${primaryDropCandidate.title} (no other trims)`
          : `Drop ${primaryDropCandidate.title} (-${dropSolved.totalMinutesTrimmed}m on ${dropSolved.proposedChanges.length} items)`;
        const summary = preservesAll
          ? `Drops "${primaryDropCandidate.title}" (${origDrop}m) so all remaining items keep original lengths.`
          : `Drops "${primaryDropCandidate.title}" (${origDrop}m) and trims ${dropSolved.totalMinutesTrimmed}m across ${dropSolved.proposedChanges.length} remaining item(s).`;
        const tradeoff = preservesAll
          ? `Drops 1 ${primaryDropCandidate.priority}-priority item; no remaining trims.`
          : `Drops 1 ${primaryDropCandidate.priority}-priority item; ${dropSolved.totalMinutesTrimmed}m trimmed elsewhere.`;

        feasibleAlternatives.push(
          toFeasibleAlternativeRecord(
            `alt_drop_${primaryDropCandidate.id}`,
            label,
            summary,
            tradeoff,
            requiredBuf,
            dropSolved,
            { droppedItemTitle: primaryDropCandidate.title, isApplied: false }
          )
        );
      }
    }

    // 3. Alternative: Use 3-min adjacent buffers (if brief requires >3 min buffers, e.g. 5 min)
    if (requiredBuf > 3) {
      const buf3Solved = solveScheduleUnderHardConstraints(brief, originalBase, 3);
      if (buf3Solved.isFeasible) {
        const preservesAll = buf3Solved.proposedChanges.length === 0;
        const label = preservesAll
          ? 'Use 3m buffers (no trims)'
          : `Use 3m buffers (-${buf3Solved.totalMinutesTrimmed}m on ${buf3Solved.proposedChanges.length} items)`;
        const summary = preservesAll
          ? `Uses 3m buffers instead of ${requiredBuf}m so all items keep original durations.`
          : `Uses 3m buffers instead of ${requiredBuf}m, lowering trims to ${buf3Solved.totalMinutesTrimmed}m.`;
        feasibleAlternatives.push(
          toFeasibleAlternativeRecord(
            'alt_buffers_3m',
            label,
            summary,
            `Faster 3m changeovers save ${Math.max(0, primary.totalMinutesTrimmed - buf3Solved.totalMinutesTrimmed)}m of program time.`,
            3,
            buf3Solved,
            { isApplied: false }
          )
        );
      }
    }

    // 4. Alternative: Keep full Break / Refreshments duration intact (if a break was trimmed in primary)
    const breakWasTrimmed = primary.proposedChanges.some((chg) =>
      originalBase.some((o) => o.id === chg.itemId && o.kind !== 'program')
    );
    if (breakWasTrimmed) {
      const keepBreakSolved = solveScheduleUnderHardConstraints(brief, originalBase, requiredBuf, {
        preserveBreaks: true,
      });
      const sameAsPrimary =
        keepBreakSolved.totalMinutesTrimmed === primary.totalMinutesTrimmed &&
        keepBreakSolved.proposedChanges.length === primary.proposedChanges.length &&
        keepBreakSolved.proposedChanges.every(
          (c, i) =>
            primary.proposedChanges[i]?.itemId === c.itemId &&
            primary.proposedChanges[i]?.minutesSaved === c.minutesSaved
        );
      if (keepBreakSolved.isFeasible && !sameAsPrimary) {
        feasibleAlternatives.push(
          toFeasibleAlternativeRecord(
            'alt_preserve_breaks',
            `Keep full refreshments (-${keepBreakSolved.totalMinutesTrimmed}m on ${keepBreakSolved.proposedChanges.length} programs)`,
            `Keeps refreshments at full duration and shifts ${keepBreakSolved.totalMinutesTrimmed}m of trims to flexible programs.`,
            'Protects break length; trims flexible stage items slightly more.',
            requiredBuf,
            keepBreakSolved,
            { isApplied: false }
          )
        );
      }
    }

    // 5. Also test dropping the largest non-essential flexible item (if distinct from lowest-priority)
    const largestFlexible = [...nonEssentialFlexible].sort(
      (a, b) => b.durationMinutes - a.durationMinutes || PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
    )[0];
    if (
      largestFlexible &&
      primaryDropCandidate &&
      largestFlexible.id !== primaryDropCandidate.id &&
      originalBase.length > 2
    ) {
      const withoutLargest = originalBase.filter((item) => item.id !== largestFlexible.id);
      const dropLargeSolved = solveScheduleUnderHardConstraints(brief, withoutLargest, requiredBuf);
      if (dropLargeSolved.isFeasible) {
        const origDrop = largestFlexible.originalDurationMinutes ?? largestFlexible.durationMinutes;
        const preservesAll = dropLargeSolved.proposedChanges.length === 0;
        const label = preservesAll
          ? `Drop ${largestFlexible.title} (no other trims)`
          : `Drop ${largestFlexible.title} (-${dropLargeSolved.totalMinutesTrimmed}m on ${dropLargeSolved.proposedChanges.length} item${dropLargeSolved.proposedChanges.length === 1 ? '' : 's'})`;
        const summary = preservesAll
          ? `Drops "${largestFlexible.title}" (${origDrop}m) so all remaining items keep original lengths.`
          : `Drops "${largestFlexible.title}" (${origDrop}m) and trims ${dropLargeSolved.totalMinutesTrimmed}m across ${dropLargeSolved.proposedChanges.length} remaining item(s).`;
        feasibleAlternatives.push(
          toFeasibleAlternativeRecord(
            `alt_drop_${largestFlexible.id}`,
            label,
            summary,
            preservesAll
              ? `Drops 1 ${largestFlexible.priority}-priority item; no remaining trims.`
              : `Drops 1 ${largestFlexible.priority}-priority item; ${dropLargeSolved.totalMinutesTrimmed}m trimmed elsewhere.`,
            requiredBuf,
            dropLargeSolved,
            { droppedItemTitle: largestFlexible.title, isApplied: false }
          )
        );
      }
    }
  }

  // Build backwards-compatible feasibleChoices ONLY from verified feasibleAlternatives (never infeasible restore)
  const feasibleChoices: RescueChoiceOption[] = feasibleAlternatives
    .filter((alt) => !alt.isApplied)
    .map((alt) => ({
      id: alt.id,
      label: alt.label,
      description: alt.summary,
      tradeoff: alt.tradeoff,
      actionType: alt.droppedItemTitle
        ? 'drop_optional'
        : alt.bufferMinutesUsed < requiredBuf
          ? 'tighten_buffers'
          : 'trim_flexible',
      actionPayload: { alternativeId: alt.id },
    }));

  // If critical timing errors STILL remain after practical floors, build Action Required organizer choices
  const organizerChoices: RescueChoiceOption[] = [];
  if (primary.computed.hasCriticalTimingErrors) {
    const remainingDeficit = Math.max(
      Math.max(0, -primary.computed.remainingOrOverrunMinutes, primary.computed.windowOverrunMinutes),
      primary.computed.overlapMinutesTotal,
      primary.computed.curfewOverrunMinutes
    );
    const droppable = primary.revisedItems
      .filter((w) => w.kind === 'program' && !w.fixedStartTime)
      .sort((a, b) => PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority])[0];

    if (droppable) {
      organizerChoices.push({
        id: `drop_${droppable.id}`,
        label: `Remove "${droppable.title}" (${droppable.durationMinutes} min)`,
        description: `Drop this ${droppable.priority}-priority flexible segment to immediately recover ${droppable.durationMinutes + droppable.transitionAfterMinutes} min.`,
        tradeoff: 'Removes one segment so remaining programs and fixed start times can fit.',
        actionType: 'drop_optional',
        actionPayload: { itemId: droppable.id },
      });
    }

    organizerChoices.push({
      id: 'trim_extra',
      label: `Trim ${remainingDeficit} additional min across flexible segments`,
      description: 'Shorten flexible items below standard minimum floors to keep every program on the lineup.',
      tradeoff: 'Noticeably tighter pacing on secondary segments, but keeps all items and fixed times intact.',
      actionType: 'trim_flexible',
      actionPayload: { neededMinutes: remainingDeficit },
    });

    if (requiredBuf > 3) {
      organizerChoices.push({
        id: 'tighten_buf_rescue',
        label: 'Reduce adjacent transition buffers to 3 min',
        description: `Recovers ${Math.max(0, primary.revisedItems.length - 1) * (requiredBuf - 3)} min by tightening transitions with off-stage pre-staging.`,
        tradeoff: 'Tighter stage changeovers; requires dedicated stagehands.',
        actionType: 'tighten_buffers',
        actionPayload: { targetBufferMinutes: 3 },
      });
    } else {
      organizerChoices.push({
        id: 'extend_window',
        label: `Extend event end time by ${remainingDeficit} min`,
        description: `Move event window end past ${brief.endTime} (if venue allows) to keep longer program durations.`,
        tradeoff: 'Requires venue approval to extend event window (does not override a separate noise curfew).',
        actionType: 'extend_end_time',
        actionPayload: { extraMinutes: remainingDeficit },
      });
    }
  }

  return {
    revisedItems: primary.revisedItems,
    computed: primary.computed,
    proposedChanges: primary.proposedChanges,
    feasibleAlternatives,
    feasibleChoices,
    organizerChoices,
  };
}

function buildWorkhorseBudgetDeterministic(brief: EventBrief) {
  const hasFood = brief.breaks.some((b) => b.kind === 'meal') || brief.breaks.length > 0;
  const isOutdoor = brief.venueSetting === 'outdoor';
  const hasAVHeavy = brief.programs.some((p) => isAvHeavy(p.title, p.category));

  // Scale the 5 operational categories to sum to EXACTLY 90% so Contingency Reserve is EXACTLY 10% (e.g., ₹7,500 of ₹75,000)
  const operationalWeights: Array<{ category: string; rawWeight: number; rationale: string }> = [
    {
      category: isOutdoor ? 'Venue Setup & Seating' : 'Venue & Room Setup',
      rawWeight: isOutdoor ? 24 : 18,
      rationale: isOutdoor
        ? 'Canopies, seating, staging, and pathways.'
        : 'Room setup, seating, check-in, and signage.',
    },
    {
      category: 'Audio-Visual & Stage Tech',
      rawWeight: hasAVHeavy ? 26 : 18,
      rationale: 'PA, mics, cables, displays, and sound check.',
    },
    {
      category: hasFood ? 'Refreshments & Catering' : 'Hospitality & Water',
      rawWeight: hasFood ? 22 : 12,
      rationale: hasFood
        ? `Food, drinks, and service for ~${brief.audienceSize}.`
        : `Water and hospitality for ~${brief.audienceSize}.`,
    },
    {
      category: 'Program & Awards',
      rawWeight: 14,
      rationale: 'Programs, badges, awards, and talent.',
    },
    {
      category: 'Signage & Volunteer Ops',
      rawWeight: 8,
      rationale: 'Wayfinding signs, volunteer kits, and outreach.',
    },
  ];

  const operationalSum = operationalWeights.reduce((acc, item) => acc + item.rawWeight, 0);
  const rawWeights: Array<{ category: string; allocatedAmount: number; rationale: string }> = [
    ...operationalWeights.map((item) => ({
      category: item.category,
      allocatedAmount: (item.rawWeight / operationalSum) * 90,
      rationale: item.rationale,
    })),
    {
      category: 'Contingency Reserve',
      allocatedAmount: 10,
      rationale: '10% reserve for day-of or weather needs.',
    },
  ];

  return normalizeBudgetAllocations(rawWeights, brief.totalBudget);
}

function buildWorkhorseChecklistDeterministic(brief: EventBrief, schedule: ScheduledItem[]): ChecklistTask[] {
  const tasks: ChecklistTask[] = [
    {
      id: makeId('chk'),
      task: `Confirm ${brief.venueSetting} venue layout & power (${brief.venueLocation})`,
      ownerRole: 'Venue Coordinator',
      dueTiming: '2 weeks before',
      category: 'Logistics',
      completed: false,
    },
    {
      id: makeId('chk'),
      task: `Send run-of-show (${schedule.length} blocks, ${brief.startTime}–${brief.endTime}) to presenters`,
      ownerRole: 'Program Lead',
      dueTiming: '7 days before',
      category: 'Audience & Program',
      completed: false,
    },
    {
      id: makeId('chk'),
      task: 'Test mics, audio, playback & backup cables',
      ownerRole: 'AV & Tech Lead',
      dueTiming: '2 hours before',
      category: 'Stage & AV',
      completed: false,
    },
    {
      id: makeId('chk'),
      task: `Confirm catering (~${brief.audienceSize} guests) & dietary labels`,
      ownerRole: 'Hospitality Lead',
      dueTiming: '5 days before',
      category: 'Budget & Vendors',
      completed: false,
    },
    {
      id: makeId('chk'),
      task: 'Brief volunteers on check-in, cues & transitions',
      ownerRole: 'Volunteer Lead',
      dueTiming: '1 day before',
      category: 'Logistics',
      completed: false,
    },
    {
      id: makeId('chk'),
      task: `Lock vendor invoices within ${formatCurrency(brief.totalBudget, brief.currency)}`,
      ownerRole: 'Finance Lead',
      dueTiming: '3 days before',
      category: 'Budget & Vendors',
      completed: false,
    },
    {
      id: makeId('chk'),
      task: 'Stage next presenters 10 min before transitions',
      ownerRole: 'Stage Manager',
      dueTiming: 'Day of event',
      category: 'Audience & Program',
      completed: false,
    },
  ];

  const clipClean = (text: string, maxLen: number): string => {
    const clean = text.trim().replace(/\s+/g, ' ');
    if (clean.length <= maxLen) return clean;
    const cut = clean.slice(0, maxLen).replace(/\s+\S*$/, '').replace(/[.,;:\s]+$/, '');
    return `${cut || clean.slice(0, maxLen)}…`;
  };

  if (brief.restrictions.trim()) {
    tasks.push({
      id: makeId('chk'),
      task: `Check safety & restrictions: ${clipClean(brief.restrictions, 95)}`,
      ownerRole: 'Safety Lead',
      dueTiming: '90 min before',
      category: 'Logistics',
      completed: false,
    });
  }

  if (brief.notes.trim()) {
    tasks.push({
      id: makeId('chk'),
      task: `Review notes: ${clipClean(brief.notes, 95)}`,
      ownerRole: 'Event Coordinator',
      dueTiming: '2 days before',
      category: 'Logistics',
      completed: false,
    });
  }

  return tasks;
}

export async function runDeterministicPlan(
  brief: EventBrief,
  onProgress?: ProgressCallback,
  revisionNote?: string,
  previousRevisionCount = 0
): Promise<EventPlan> {
  const timeline: AgentLogEntry[] = [];
  const emit = (entry: AgentLogEntry) => {
    timeline.push(entry);
    onProgress?.(entry);
  };

  const weatherEval = evaluateWeatherContext(brief);
  const weatherLogDetail =
    weatherEval.status === 'applied_live_forecast' || weatherEval.status === 'applied_manual_scenario'
      ? `${weatherEval.sourceLabel}: ${weatherEval.forecastSummary}`
      : weatherEval.status === 'unavailable_or_stale'
        ? `Weather unavailable/stale: ${weatherEval.statusNotice}`
        : undefined;

  // STEP 1: Mastermind
  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'mastermind',
    phase: revisionNote ? 'Re-sequencing for organizer revision' : 'Audience-engagement sequencing',
    status: 'running',
    summary: `Analyzing ${brief.programs.length} program items and ${brief.breaks.length} break(s) for ${brief.audienceSize} ${brief.audienceType} (${brief.venueSetting} venue)${weatherLogDetail ? ` with ${weatherEval.sourceLabel}` : ''}.`,
  });

  const { items: rawOrdered, strategy } = buildMastermindSequenceDeterministic(brief);

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'mastermind',
    phase: 'Sequence proposed',
    status: 'handoff',
    handoffTo: 'workhorse',
    summary: `Ordered ${rawOrdered.length} timeline blocks between fixed opening and closing anchors to balance energy waves and honor preferred break timing.`,
    details: [
      `Engagement strategy: ${strategy}`,
      ...(weatherLogDetail ? [`Weather input: ${weatherLogDetail}`] : []),
      ...(revisionNote ? [`Incorporated organizer revision note: "${revisionNote}"`] : []),
    ],
  });

  // STEP 2: Workhorse
  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'workhorse',
    phase: 'Schedule, budget & checklist build',
    status: 'running',
    summary: `Calculating exact timestamps including transition buffers (${brief.startTime}–${brief.endTime}), exact ${formatCurrency(brief.totalBudget, brief.currency)} budget split, and preparation tasks.`,
  });

  const curfew = extractCurfewConstraint(brief);
  const computeOpts = {
    curfewTime: curfew.curfewTime,
    curfewLabel: curfew.label,
    enforceAllAdjacentBuffers: true,
  };

  let computed = recomputeScheduleTimes(
    rawOrdered,
    brief.startTime,
    brief.endTime,
    brief.transitionBufferMinutes,
    computeOpts
  );
  const budget = buildWorkhorseBudgetDeterministic(brief);
  let budgetCategories = budget.categories;
  let checklist = buildWorkhorseChecklistDeterministic(brief, computed.schedule);

  // Apply weather-aware adjustments strictly from validated live forecast / manual scenario
  const initialWeatherPass = applyWeatherAwareAdjustments(
    brief,
    computed.schedule,
    budgetCategories,
    checklist,
    weatherEval
  );
  computed = recomputeScheduleTimes(
    initialWeatherPass.schedule,
    brief.startTime,
    brief.endTime,
    brief.transitionBufferMinutes,
    computeOpts
  );
  budgetCategories = initialWeatherPass.budgetCategories;
  checklist = initialWeatherPass.checklist;
  const weatherReport = initialWeatherPass.weatherReport;

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'workhorse',
    phase: 'Initial schedule & budget calculated',
    status: 'handoff',
    handoffTo: 'devils_advocate',
    summary: `Initial runtime: ${computed.totalPlannedMinutes} min (${computed.programAndBreakMinutes} min content + ${computed.transitionMinutesTotal} min adjacent buffers) vs ${computed.availableWindowMinutes} min window (${brief.startTime}–${brief.endTime}${curfew.curfewTime ? `; ${curfew.label}` : ''}). Budget split sums exactly to ${formatCurrency(budget.allocatedTotal, brief.currency)}.`,
    details:
      weatherReport.adjustments.length > 0
        ? weatherReport.adjustments.map((a) => `Weather (${a.area}): ${a.changeMade}`)
        : weatherLogDetail
          ? [weatherReport.statusNotice]
          : undefined,
  });

  // STEP 3: Devil's Advocate (initial pass to check if revision is needed)
  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'devils_advocate',
    phase: 'Critical risk & constraint audit',
    status: 'running',
    summary: 'Auditing hard timing constraints, overlaps, curfew compliance, adjacent buffers, energy pacing, budget parity, weather risks, and venue restrictions.',
  });

  const initialAudit = runCurrentScheduleAudit(brief, computed, budgetCategories, checklist, {
    weatherReport,
  });
  let proposedChanges: PlanProposedChange[] = [];
  let feasibleAlternatives: FeasibleScheduleAlternative[] = [];
  let feasibleChoices: RescueChoiceOption[] = [];
  let organizerChoices: RescueChoiceOption[] = [];

  if (initialAudit.requiresRevision) {
    emit({
      id: makeId('log'),
      timestamp: nowIso(),
      agent: 'devils_advocate',
      phase: 'Revision requested',
      status: 'handoff',
      handoffTo: 'mastermind',
      summary: `Flagged ${initialAudit.findings.length} audit finding(s) (${initialAudit.hasCriticalErrors ? 'critical timing constraints exceeded' : 'pacing/prep improvements needed'}); requesting targeted constraint-preserving adjustments.`,
      details: initialAudit.findings.map((f) => `[${f.severity.toUpperCase()}] ${f.issue}`),
    });

    // STEP 4: Revision Pass — preserve fixed times & required adjacent buffers while trimming only what hard constraints force
    emit({
      id: makeId('log'),
      timestamp: nowIso(),
      agent: 'workhorse',
      phase: 'Computing constraint-preserving schedule revision',
      status: 'running',
      summary: `Preserving fixed start times, ${brief.transitionBufferMinutes}-min adjacent transition buffers, and ${curfew.label || `${brief.endTime} window end`} while generating and comparing verified feasible alternatives.`,
    });

    const revisionResult = applySmallestPracticalTimingRevision(brief, computed.schedule);
    computed = revisionResult.computed;
    proposedChanges = revisionResult.proposedChanges;
    feasibleAlternatives = revisionResult.feasibleAlternatives;
    feasibleChoices = revisionResult.feasibleChoices;
    organizerChoices = revisionResult.organizerChoices;
  }

  // Derive active adjustment summary & fixes STRICTLY from the final applied schedule state
  const activeAdj = deriveActiveScheduleAdjustments(brief, computed.schedule, proposedChanges);
  proposedChanges = activeAdj.proposedChanges;
  const fixesMade = activeAdj.fixesMade;

  // Final authoritative audit derived STRICTLY from the CURRENT revised schedule state (zero stale pre-revision overlaps!)
  const finalAudit = runCurrentScheduleAudit(brief, computed, budgetCategories, checklist, {
    weatherReport,
    proposedChangesCount: activeAdj.proposedChanges.length,
  });

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'devils_advocate',
    phase: finalAudit.hasCriticalErrors ? 'Unresolved timing conflicts flagged' : 'Post-revision audit complete',
    status: 'completed',
    summary: finalAudit.overallVerdict,
    details: [
      ...fixesMade.map((x) => `Adjusted: ${x}`),
      ...finalAudit.unresolvedWarnings.map((x) => `Open: ${x}`),
    ],
  });

  return {
    planId: makeId('plan'),
    generatedAt: nowIso(),
    mode: 'demo',
    modelLabel: 'Demo Mode — deterministic output',
    venueSetting: brief.venueSetting,
    revisionCount: previousRevisionCount + (initialAudit.requiresRevision ? 1 : 0),
    engagementStrategy: strategy,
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
    feasibleAlternatives: feasibleAlternatives.length > 0 ? feasibleAlternatives : undefined,
    feasibleChoices: feasibleChoices.length > 0 ? feasibleChoices : undefined,
    weatherReport,
    budget: {
      currency: brief.currency,
      totalBudget: brief.totalBudget,
      categories: budgetCategories,
      allocatedTotal: budget.allocatedTotal,
      remainingBalance: budget.remainingBalance,
    },
    checklist,
    audit: {
      planStatus: finalAudit.planStatus,
      overallVerdict: finalAudit.overallVerdict,
      revisionTriggered: activeAdj.hasActiveAdjustments,
      findings: finalAudit.findings,
      fixesMade,
      unresolvedWarnings: finalAudit.unresolvedWarnings,
      organizerChoices: organizerChoices.length > 0 ? organizerChoices : undefined,
    },
    engagementCurve: buildEngagementCurve(computed.schedule),
    agentTimeline: timeline,
  };
}

/**
 * Deterministic Event Rescue engine for disruption simulation.
 */
export async function runDeterministicRescue(
  brief: EventBrief,
  currentPlan: EventPlan,
  disruption: DisruptionRequest,
  onProgress?: ProgressCallback
): Promise<RescueResult> {
  const timeline: AgentLogEntry[] = [];
  const emit = (entry: AgentLogEntry) => {
    timeline.push(entry);
    onProgress?.(entry);
  };

  const baseStartMin = parseTimeToMinutes(brief.startTime);
  let workingEndTime =
    !Number.isNaN(baseStartMin) && currentPlan.availableWindowMinutes > 0
      ? formatMinutesToTime(baseStartMin + currentPlan.availableWindowMinutes)
      : brief.endTime;
  let workingBudget = currentPlan.budget.totalBudget || brief.totalBudget;
  let workingVenueSetting = currentPlan.venueSetting ?? brief.venueSetting;
  const changes: RescueChangeRecord[] = [];
  const choices: RescueChoiceOption[] = [];
  let feasible = true;
  let conflictExplanation: string | undefined;
  let disruptionSummary = '';

  const clonedSchedule = currentPlan.schedule.map((s) => ({ ...s }));
  const clonedChecklist = currentPlan.checklist.map((c) => ({ ...c }));
  let clonedBudgetCats = currentPlan.budget.categories.map((c) => ({ ...c }));

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'mastermind',
    phase: 'Disruption impact assessment',
    status: 'running',
    summary: `Evaluating "${disruption.type.replace('_', ' ')}" disruption against current schedule, fixed slots, and audience pacing.`,
  });

  if (disruption.type === 'delay') {
    const delayMins = Math.max(5, Math.round(disruption.delayMinutes ?? 20));
    const targetIdx = clonedSchedule.findIndex(
      (s) => s.id === disruption.delayedItemId || s.sourceId === disruption.delayedItemId
    );
    const idx = targetIdx >= 0 ? targetIdx : 0;
    const delayedItem = clonedSchedule[idx];
    disruptionSummary = `"${delayedItem.title}" delayed by ${delayMins} minutes.`;

    if (disruption.appliedChoiceId === 'extend_end_time') {
      const oldEndMin = parseTimeToMinutes(workingEndTime);
      workingEndTime = formatMinutesToTime(oldEndMin + delayMins);
      changes.push({
        area: 'constraints',
        whatChanged: `Extended event end time from ${brief.endTime} to ${workingEndTime}.`,
        why: `Organizer selected extending the venue window to absorb the ${delayMins}-minute delay without cutting content.`,
      });
    }

    const swapCandidateIdx = clonedSchedule.findIndex(
      (s, i) =>
        i > idx &&
        s.kind === 'program' &&
        !s.fixedStartTime &&
        !isClosingItem(s.title, s.category) &&
        s.durationMinutes <= delayMins + 25
    );

    if (disruption.appliedChoiceId !== 'extend_end_time' && !delayedItem.fixedStartTime && swapCandidateIdx !== -1) {
      const movedUp = clonedSchedule.splice(swapCandidateIdx, 1)[0];
      clonedSchedule.splice(idx, 0, movedUp);
      changes.push({
        area: 'schedule',
        whatChanged: `Moved "${movedUp.title}" (${movedUp.durationMinutes} min) ahead of delayed "${delayedItem.title}".`,
        why: 'Keeps the stage active immediately instead of leaving attendees idle during the delay.',
      });
    } else {
      const originalStart = parseTimeToMinutes(delayedItem.startTime);
      const newStart = originalStart + delayMins;
      delayedItem.fixedStartTime = formatMinutesToTime(newStart);
      delayedItem.placementRationale = delayedItem.placementRationale
        ? `Delayed +${delayMins}m. ${delayedItem.placementRationale}`
        : `Delayed +${delayMins}m.`;
      changes.push({
        area: 'schedule',
        whatChanged: `Shifted "${delayedItem.title}" start by +${delayMins} min to ${formatMinutesToTime(newStart)}.`,
        why: 'Absorbs performer/program delay while keeping the segment in the lineup.',
      });
    }

    if (disruption.appliedChoiceId === 'drop_optional') {
      const optIdx = clonedSchedule.findIndex(
        (s, i) =>
          i !== idx &&
          s.kind === 'program' &&
          !s.fixedStartTime &&
          (s.priority === 'optional' || s.priority === 'medium')
      );
      if (optIdx !== -1) {
        const [removed] = clonedSchedule.splice(optIdx, 1);
        changes.push({
          area: 'schedule',
          whatChanged: `Removed "${removed.title}" (${removed.durationMinutes} min, ${removed.priority} priority).`,
          why: 'Frees schedule capacity so essential and fixed-time segments finish before curfew.',
        });
      }
    } else if (disruption.appliedChoiceId === 'trim_flexible') {
      let recovered = 0;
      for (const item of clonedSchedule) {
        if (
          item.kind === 'program' &&
          !item.fixedStartTime &&
          item.priority !== 'essential' &&
          item.durationMinutes >= 20 &&
          recovered < delayMins
        ) {
          const cut = Math.min(10, item.durationMinutes - 15);
          item.originalDurationMinutes = item.originalDurationMinutes ?? item.durationMinutes;
          item.durationMinutes -= cut;
          recovered += cut;
          changes.push({
            area: 'schedule',
            whatChanged: `Trimmed "${item.title}" from ${item.durationMinutes + cut} min to ${item.durationMinutes} min.`,
            why: 'Recovers lost time while keeping every program on stage.',
          });
        }
      }
    } else {
      let bufferSaved = 0;
      for (let i = idx; i < clonedSchedule.length - 1; i++) {
        if (clonedSchedule[i].transitionAfterMinutes > 2) {
          bufferSaved += clonedSchedule[i].transitionAfterMinutes - 2;
          clonedSchedule[i].transitionAfterMinutes = 2;
        }
      }
      if (bufferSaved > 0) {
        changes.push({
          area: 'schedule',
          whatChanged: `Compressed downstream stage transitions to 2 min (saved ${bufferSaved} min).`,
          why: 'Partially absorbs the delay without shortening core performances.',
        });
      }
    }

    clonedChecklist.unshift({
      id: makeId('chk'),
      task: `Update MC & stagehands on ${delayMins}m delay for "${delayedItem.title}"`,
      ownerRole: 'Stage Manager',
      dueTiming: 'Immediately',
      category: 'Contingency',
      completed: false,
    });
    changes.push({
      area: 'checklist',
      whatChanged: 'Added immediate MC & stagehand communication cue to checklist.',
      why: 'Prevents audience confusion during the live schedule shift.',
    });
  } else if (disruption.type === 'weather') {
    const severity = disruption.weatherSeverity || 'heavy_storm';
    const hasBackup = disruption.hasIndoorBackup !== false;
    disruptionSummary = `Outdoor weather disruption (${severity.replace(/_/g, ' ')}); indoor backup ${hasBackup ? 'available' : 'unavailable'}.`;

    if (hasBackup) {
      workingVenueSetting = 'indoor';
      const migrateItem: ScheduledItem = {
        id: makeId('sched'),
        sourceId: 'rescue_relocation',
        title: 'Relocation to Indoor Backup Venue & Sound Check',
        category: 'Logistics Buffer',
        kind: 'break',
        startTime: brief.startTime,
        endTime: brief.startTime,
        durationMinutes: 15,
        originalDurationMinutes: 15,
        priority: 'essential',
        energyLevel: 'medium',
        placementRationale: 'Move guests and AV indoors safely.',
        predictedEngagement: 62,
        transitionAfterMinutes: brief.transitionBufferMinutes,
      };
      if (clonedSchedule.length > 1) {
        clonedSchedule.splice(1, 0, migrateItem);
      } else {
        clonedSchedule.unshift(migrateItem);
      }
      changes.push({
        area: 'schedule',
        whatChanged: 'Inserted 15-minute indoor relocation & sound reset buffer into the schedule.',
        why: `Necessary to transition ${brief.audienceSize} attendees and AV equipment out of ${severity.replace(/_/g, ' ')}.`,
      });

      clonedBudgetCats = clonedBudgetCats.map((cat) => {
        if (/tent|outdoor|venue/i.test(cat.category)) {
          return {
            ...cat,
            category: 'Indoor Backup Venue & Weather Logistics',
            rationale: 'Reallocated from outdoor lawn setup to indoor backup room setup, floor mats, and dry signage.',
          };
        }
        return cat;
      });
      changes.push({
        area: 'budget',
        whatChanged: 'Shifted outdoor venue/tent allocation to indoor backup setup and weather logistics (total unchanged).',
        why: 'Redirects outdoor lawn spending toward indoor room changeover and dry-path wayfinding.',
      });

      clonedChecklist.unshift(
        {
          id: makeId('chk'),
          task: 'Guide guests indoors with signs & umbrellas',
          ownerRole: 'Volunteer Captain',
          dueTiming: 'Immediately / 60 min before doors',
          category: 'Contingency',
          completed: false,
        },
        {
          id: makeId('chk'),
          task: 'Move AV gear indoors & re-test audio safely',
          ownerRole: 'AV & Tech Lead',
          dueTiming: 'Immediately',
          category: 'Stage & AV',
          completed: false,
        }
      );
      changes.push({
        area: 'checklist',
        whatChanged: 'Added urgent indoor migration, guest wayfinding, and dry AV setup tasks.',
        why: 'Protects equipment and maintains smooth attendee flow during bad weather.',
      });
    } else if (disruption.appliedChoiceId === 'keep_indoor_condensed') {
      for (const item of clonedSchedule) {
        if (item.kind === 'program' && !item.fixedStartTime && item.durationMinutes >= 25) {
          item.originalDurationMinutes = item.originalDurationMinutes ?? item.durationMinutes;
          item.durationMinutes = Math.max(15, Math.round(item.durationMinutes * 0.8));
        }
      }
      changes.push({
        area: 'schedule',
        whatChanged: 'Condensed flexible outdoor segments by ~20% to create weather recovery buffers.',
        why: 'Organizer chose emergency pop-up canopy contingency with shorter dry-window sets.',
      });
      clonedChecklist.unshift({
        id: makeId('chk'),
        task: 'Set up weighted canopies, waterproof AV tarps & backup mics',
        ownerRole: 'Operations & AV Lead',
        dueTiming: 'Immediately',
        category: 'Contingency',
        completed: false,
      });
      changes.push({
        area: 'checklist',
        whatChanged: 'Added emergency canopy rental and acoustic backup mic tasks.',
        why: 'Protects performers and electrical equipment without an indoor backup hall.',
      });
    } else if (disruption.appliedChoiceId === 'extend_end_time') {
      const oldEndMin = parseTimeToMinutes(workingEndTime);
      workingEndTime = formatMinutesToTime(oldEndMin + 45);
      clonedSchedule.unshift({
        id: makeId('sched'),
        sourceId: 'rescue_weather_hold',
        title: 'Weather Squall Delay Hold (Covered Waiting)',
        category: 'Weather Hold',
        kind: 'break',
        startTime: brief.startTime,
        endTime: brief.startTime,
        durationMinutes: 45,
        originalDurationMinutes: 45,
        priority: 'essential',
        energyLevel: 'low',
        placementRationale: 'Wait out storm before outdoor start.',
        predictedEngagement: 50,
        transitionAfterMinutes: brief.transitionBufferMinutes,
      });
      changes.push({
        area: 'constraints',
        whatChanged: `Held opening for 45 minutes and extended event end time to ${workingEndTime}.`,
        why: 'Organizer chose to wait out passing weather rather than cancel outdoor programming.',
      });
    } else {
      feasible = false;
      conflictExplanation = `Heavy outdoor weather (${severity.replace(/_/g, ' ')}) with no indoor backup venue creates a safety and AV equipment hazard that cannot be safely resolved by schedule adjustments alone.`;
      choices.push(
        {
          id: 'keep_indoor_condensed',
          label: 'Switch to Emergency Pop-Up Tent + Condensed Dry Program',
          description: 'Trim 20% of lower-priority items, shift budget to weather canopies, and pause outdoor electronics during peak rain.',
          tradeoff: 'Requires immediate canopy rental and shorter acoustic-only sets.',
          actionType: 'keep_indoor_condensed',
        },
        {
          id: 'extend_end_time',
          label: 'Delay Start by 45 Min to Wait Out Passing Squall',
          description: 'Hold doors for 45 minutes and shift the full window later if venue curfew allows.',
          tradeoff: 'Pushes event finish 45 minutes later.',
          actionType: 'extend_end_time',
        }
      );
    }
  } else if (disruption.type === 'budget_cut') {
    const baseBudget = workingBudget;
    const cutType = disruption.budgetReductionType || 'percent';
    const cutVal = Math.max(1, disruption.budgetReductionValue ?? 20);
    const reductionAmount =
      cutType === 'percent'
        ? Math.round((baseBudget * Math.min(90, cutVal)) / 100)
        : Math.min(Math.max(1, baseBudget - 50), Math.round(cutVal));

    workingBudget = Math.max(50, Math.round((baseBudget - reductionAmount) * 100) / 100);
    disruptionSummary = `Available budget reduced by ${formatCurrency(reductionAmount, brief.currency)} (new total: ${formatCurrency(workingBudget, brief.currency)}).`;

    const adjustedRaw = clonedBudgetCats.map((cat) => {
      let factor = workingBudget / Math.max(1, baseBudget);
      if (/promotion|signage|decor|materials/i.test(cat.category)) factor *= 0.72;
      else if (/refreshment|catering/i.test(cat.category)) factor *= 0.85;
      else if (/audio|venue/i.test(cat.category)) factor *= 1.12;
      return {
        ...cat,
        allocatedAmount: Math.max(1, cat.allocatedAmount * factor),
        rationale: `${cat.rationale} Adjusted for reduced ${formatCurrency(workingBudget, brief.currency)} budget.`,
      };
    });

    const normalized = normalizeBudgetAllocations(adjustedRaw, workingBudget);
    clonedBudgetCats = normalized.categories;

    changes.push({
      area: 'budget',
      whatChanged: `Rebalanced all ${clonedBudgetCats.length} categories to sum exactly to ${formatCurrency(workingBudget, brief.currency)} (cut ${formatCurrency(reductionAmount, brief.currency)}).`,
      why: 'Prioritized core stage/AV and venue functionality while scaling down discretionary promotion, decor, and refreshment costs.',
    });

    clonedChecklist.unshift({
      id: makeId('chk'),
      task: `Renegotiate catering/decor within ${formatCurrency(workingBudget, brief.currency)} cap`,
      ownerRole: 'Finance Lead',
      dueTiming: 'Within 24 hours',
      category: 'Budget & Vendors',
      completed: false,
    });
    changes.push({
      area: 'checklist',
      whatChanged: 'Added vendor scope renegotiation task for the Finance Lead.',
      why: 'Ensures real spending matches the reduced category caps before deposits lock.',
    });

    if (reductionAmount / Math.max(1, baseBudget) >= 0.45) {
      choices.push({
        id: 'drop_optional',
        label: 'Trim Optional High-Cost Production Segments',
        description: 'Remove optional or medium-priority segments that require dedicated rentals.',
        tradeoff: 'Shorter lineup, but protects quality of essential headline programs.',
        actionType: 'drop_optional',
      });
    }
  }

  const curfew = extractCurfewConstraint(brief);
  const recomputed = recomputeScheduleTimes(
    clonedSchedule,
    brief.startTime,
    workingEndTime,
    brief.transitionBufferMinutes,
    {
      curfewTime: curfew.curfewTime,
      curfewLabel: curfew.label,
      enforceAllAdjacentBuffers: false,
    }
  );

  const normalizedBudget = normalizeBudgetAllocations(clonedBudgetCats, workingBudget);

  if (recomputed.hasCriticalTimingErrors) {
    feasible = false;
    const overrunMins = Math.max(
      Math.abs(Math.min(0, recomputed.remainingOrOverrunMinutes)),
      recomputed.curfewOverrunMinutes,
      recomputed.windowOverrunMinutes
    );
    conflictExplanation =
      recomputed.conflicts.length > 0
        ? `Disruption created scheduling conflicts: ${recomputed.conflicts.join(' ')}`
        : recomputed.curfewOverrunMinutes > 0 && recomputed.curfewTime
          ? `Adjusted schedule extends ${recomputed.curfewOverrunMinutes} min past the ${recomputed.curfewLabel || `${recomputed.curfewTime} campus noise curfew`}.`
          : `Adjusted schedule overruns the ${workingEndTime} event window end by ${overrunMins} minutes.`;

    if (!choices.some((c) => c.actionType === 'trim_flexible')) {
      choices.push({
        id: 'trim_flexible',
        label: 'Trim Flexible Segments by 5–10 Min Each',
        description: 'Shorten non-essential flexible programs so every item stays on the lineup within constraints.',
        tradeoff: 'Tighter pacing for secondary segments; keeps all acts and fixed times intact.',
        actionType: 'trim_flexible',
      });
    }
    if (!choices.some((c) => c.actionType === 'drop_optional')) {
      choices.push({
        id: 'drop_optional',
        label: 'Drop Lowest-Priority Flexible Segment',
        description: 'Remove one optional/medium-priority flexible program to immediately recover schedule slack.',
        tradeoff: 'One segment is cut, preserving full durations for essential highlights.',
        actionType: 'drop_optional',
      });
    }
    if (!choices.some((c) => c.actionType === 'extend_end_time')) {
      choices.push({
        id: 'extend_end_time',
        label: `Extend Event End Time by ${Math.max(15, overrunMins || 20)} Min`,
        description: 'Keep all full durations intact by pushing closing time later (if venue permits).',
        tradeoff: 'Requires venue approval to extend past original event window.',
        actionType: 'extend_end_time',
      });
    }
  }

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'workhorse',
    phase: 'Rescue recalculation complete',
    status: 'handoff',
    handoffTo: 'devils_advocate',
    summary: `Recomputed schedule (${recomputed.totalPlannedMinutes} min planned), exact budget (${formatCurrency(normalizedBudget.allocatedTotal, brief.currency)}), and ${changes.length} documented change(s).`,
  });

  const auditRes = runCurrentScheduleAudit(
    { ...brief, endTime: workingEndTime, totalBudget: workingBudget, venueSetting: workingVenueSetting },
    recomputed,
    normalizedBudget.categories,
    clonedChecklist,
    {
      effectiveEndTime: workingEndTime,
      totalBudget: workingBudget,
      weatherReport: currentPlan.weatherReport,
    }
  );

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'devils_advocate',
    phase: feasible ? 'Rescue plan verified' : 'Conflict detected — organizer choice needed',
    status: 'completed',
    summary: feasible
      ? 'Rescue adjustments preserve core constraints and audience pacing.'
      : conflictExplanation || 'Constraint conflict detected; presenting concrete trade-off options.',
  });

  const rescueActiveAdj = deriveActiveScheduleAdjustments(
    brief,
    recomputed.schedule,
    currentPlan.proposedChanges
  );
  const nonScheduleRescueFixes = changes
    .filter((c) => c.area !== 'schedule')
    .map((c) => `${c.whatChanged} (${c.why})`);
  const rescueFixesMade = [
    ...rescueActiveAdj.fixesMade,
    ...nonScheduleRescueFixes,
  ];

  const revisedPlan: EventPlan = {
    ...currentPlan,
    planId: makeId('plan'),
    generatedAt: nowIso(),
    mode: 'demo',
    modelLabel: 'Demo Mode — deterministic output',
    venueSetting: workingVenueSetting,
    revisionCount: currentPlan.revisionCount + 1,
    schedule: recomputed.schedule,
    programAndBreakMinutes: recomputed.programAndBreakMinutes,
    transitionMinutesTotal: recomputed.transitionMinutesTotal,
    idleGapMinutes: recomputed.idleGapMinutes,
    totalPlannedMinutes: recomputed.totalPlannedMinutes,
    availableWindowMinutes: recomputed.availableWindowMinutes,
    remainingOrOverrunMinutes: recomputed.remainingOrOverrunMinutes,
    unusedWindowMinutes: recomputed.unusedWindowMinutes,
    unusedWindowExplanation: recomputed.unusedWindowExplanation,
    overlapMinutesTotal: recomputed.overlapMinutesTotal,
    curfewTime: recomputed.curfewTime,
    curfewOverrunMinutes: recomputed.curfewOverrunMinutes,
    windowOverrunMinutes: recomputed.windowOverrunMinutes,
    proposedChanges: rescueActiveAdj.proposedChanges,
    feasibleChoices: undefined,
    weatherReport: currentPlan.weatherReport ?? {
      status: 'not_requested',
      sourceLabel: 'Not requested',
      riskLevel: 'none',
      statusNotice: 'Normal event plan generated without weather-specific assumptions.',
      adjustments: [],
    },
    budget: {
      currency: brief.currency,
      totalBudget: workingBudget,
      categories: normalizedBudget.categories,
      allocatedTotal: normalizedBudget.allocatedTotal,
      remainingBalance: normalizedBudget.remainingBalance,
    },
    checklist: clonedChecklist,
    audit: {
      planStatus: feasible ? auditRes.planStatus : 'action_required',
      overallVerdict: feasible
        ? `Event Rescue succeeded for "${disruptionSummary}". ${auditRes.overallVerdict}`
        : conflictExplanation || 'Disruption exceeds fixed constraints; select a resolution option below.',
      revisionTriggered: rescueActiveAdj.hasActiveAdjustments || nonScheduleRescueFixes.length > 0,
      findings: auditRes.findings,
      fixesMade: rescueFixesMade,
      unresolvedWarnings: auditRes.unresolvedWarnings,
    },
    engagementCurve: buildEngagementCurve(recomputed.schedule),
    agentTimeline: timeline,
  };

  return {
    disruptionSummary,
    feasible,
    conflictExplanation,
    choices,
    changes,
    revisedPlan,
    updatedBriefOverrides: {
      endTime: workingEndTime,
      totalBudget: workingBudget,
      venueSetting: workingVenueSetting,
    },
  };
}
