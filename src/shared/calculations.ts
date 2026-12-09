import type {
  AuditFinding,
  BudgetCategoryItem,
  ChecklistTask,
  EngagementPoint,
  EventBrief,
  EventPlan,
  PlanProposedChange,
  ScheduledItem,
  ValidationErrors,
  WeatherPlanReport,
} from './types.ts';

export function parseTimeToMinutes(timeStr: string): number {
  if (!timeStr || !/^\d{1,2}:\d{2}$/.test(timeStr.trim())) {
    return NaN;
  }
  const [hStr, mStr] = timeStr.trim().split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return NaN;
  }
  return h * 60 + m;
}

export function formatMinutesToTime(totalMinutes: number): string {
  const clamped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatMinutesTo12h(timeStr: string): string {
  const mins = parseTimeToMinutes(timeStr);
  if (Number.isNaN(mins)) return timeStr;
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function formatDuration(minutes: number): string {
  const abs = Math.abs(Math.round(minutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

export function formatCurrency(amount: number, currency: string): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const code = (currency || 'USD').toUpperCase();
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: Number.isInteger(safeAmount) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
  } catch {
    return `${code} ${safeAmount.toLocaleString(locale, {
      minimumFractionDigits: Number.isInteger(safeAmount) ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;
  }
}

export function validateEventBrief(brief: EventBrief): ValidationErrors {
  const errors: ValidationErrors = {};

  if (!brief.eventName.trim()) {
    errors.eventName = 'Enter an event name.';
  }
  if (!brief.eventType.trim()) {
    errors.eventType = 'Select or enter an event type.';
  }
  if (!brief.venueLocation.trim()) {
    errors.venueLocation = 'Enter a venue or location.';
  }
  if (!brief.eventDate.trim()) {
    errors.eventDate = 'Choose an event date.';
  }

  const startMin = parseTimeToMinutes(brief.startTime);
  const endMin = parseTimeToMinutes(brief.endTime);
  if (Number.isNaN(startMin)) {
    errors.startTime = 'Enter a valid start time.';
  }
  if (Number.isNaN(endMin)) {
    errors.endTime = 'Enter a valid end time.';
  }
  if (!Number.isNaN(startMin) && !Number.isNaN(endMin) && endMin <= startMin) {
    errors.endTime = 'End time must be later than start time.';
  }

  if (!brief.audienceType.trim()) {
    errors.audienceType = 'Describe your target audience.';
  }
  if (!Number.isFinite(brief.audienceSize) || brief.audienceSize <= 0) {
    errors.audienceSize = 'Audience size must be a positive number.';
  }
  if (!brief.desiredMood.trim()) {
    errors.desiredMood = 'Specify the desired event mood or goal.';
  }
  if (!Number.isFinite(brief.totalBudget) || brief.totalBudget <= 0) {
    errors.totalBudget = 'Total budget must be greater than zero.';
  }
  if (!Number.isFinite(brief.transitionBufferMinutes) || brief.transitionBufferMinutes < 0 || brief.transitionBufferMinutes > 30) {
    errors.transitionBufferMinutes = 'Transition buffer must be between 0 and 30 minutes.';
  }

  if (!brief.programs || brief.programs.length === 0) {
    errors.programs = 'Add at least one program item to build a schedule.';
  } else {
    brief.programs.forEach((p, idx) => {
      if (!p.title.trim()) {
        errors[`program_${p.id}_title`] = `Program #${idx + 1} needs a title.`;
      }
      if (!Number.isFinite(p.durationMinutes) || p.durationMinutes <= 0) {
        errors[`program_${p.id}_duration`] = `Program "${p.title || `#${idx + 1}`}" must have a positive duration.`;
      }
      if (p.fixedStartTime && p.fixedStartTime.trim()) {
        const fixedMin = parseTimeToMinutes(p.fixedStartTime);
        if (Number.isNaN(fixedMin)) {
          errors[`program_${p.id}_fixed`] = `Fixed time for "${p.title}" must be HH:MM.`;
        } else if (!Number.isNaN(startMin) && !Number.isNaN(endMin)) {
          if (fixedMin < startMin || fixedMin + p.durationMinutes > endMin) {
            errors[`program_${p.id}_fixed`] = `Fixed time for "${p.title}" falls outside the event window (${brief.startTime}–${brief.endTime}).`;
          }
        }
      }
    });
  }

  brief.breaks.forEach((b, idx) => {
    if (!b.title.trim()) {
      errors[`break_${b.id}_title`] = `Break #${idx + 1} needs a title.`;
    }
    if (!Number.isFinite(b.durationMinutes) || b.durationMinutes <= 0) {
      errors[`break_${b.id}_duration`] = `Break "${b.title || `#${idx + 1}`}" must have a positive duration.`;
    }
    if (b.preferredTime && b.preferredTime.trim()) {
      const prefMin = parseTimeToMinutes(b.preferredTime);
      if (Number.isNaN(prefMin)) {
        errors[`break_${b.id}_time`] = `Preferred time for "${b.title}" must be HH:MM.`;
      } else if (!Number.isNaN(startMin) && !Number.isNaN(endMin) && (prefMin < startMin || prefMin >= endMin)) {
        errors[`break_${b.id}_time`] = `Preferred time for "${b.title}" must be inside ${brief.startTime}–${brief.endTime}.`;
      }
    }
  });

  return errors;
}

export interface CurfewConstraint {
  curfewTime?: string;
  curfewMinutes?: number;
  label?: string;
}

/**
 * Extracts a separate noise/campus curfew time from organizer restrictions or notes
 * (e.g. "strict campus noise curfew at 18:00" or "curfew 6:00 PM") so the event window end
 * (e.g. 18:30) and the campus noise curfew (e.g. 18:00) are never conflated.
 */
export function extractCurfewConstraint(
  brief: Pick<EventBrief, 'restrictions' | 'notes' | 'startTime' | 'endTime'>
): CurfewConstraint {
  const combined = `${brief.restrictions || ''} ${brief.notes || ''}`.trim();
  if (!combined) return {};

  // Match patterns where curfew/noise/quiet/sound appears near a time (24h or 12h)
  const patterns: RegExp[] = [
    /(?:noise\s+|campus\s+|sound\s+|venue\s+|strict\s+)*curfew[^0-9]{0,28}(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i,
    /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?[^a-z0-9]{0,12}(?:strict\s+|campus\s+|noise\s+|sound\s+)*curfew/i,
    /(?:quiet\s+hours?|no\s+(?:amplified\s+)?(?:sound|music|noise)\s+(?:after|past|by))[^0-9]{0,20}(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i,
  ];

  const startMin = parseTimeToMinutes(brief.startTime);
  const endMin = parseTimeToMinutes(brief.endTime);

  for (const regex of patterns) {
    const match = combined.match(regex);
    if (!match) continue;
    let h = Number(match[1]);
    const m = match[2] ? Number(match[2]) : 0;
    const meridiem = match[3]?.toLowerCase();
    if (Number.isNaN(h) || Number.isNaN(m) || m < 0 || m > 59) continue;

    if (meridiem === 'pm' && h < 12) h += 12;
    else if (meridiem === 'am' && h === 12) h = 0;
    else if (!meridiem && !match[2] && h <= 11 && !Number.isNaN(startMin) && startMin >= 720) {
      // e.g. "curfew at 6" during an afternoon event
      h += 12;
    }

    if (h < 0 || h > 23) continue;
    const mins = h * 60 + m;
    // Curfew must be after event start (and at or before event end + 60m to avoid matching unrelated numbers)
    if (!Number.isNaN(startMin) && mins <= startMin) continue;
    if (!Number.isNaN(endMin) && mins > endMin + 60) continue;

    const timeStr = formatMinutesToTime(mins);
    const isNoise = /noise|sound|music|amplified|quiet/i.test(combined);
    return {
      curfewTime: timeStr,
      curfewMinutes: mins,
      label: isNoise ? `${timeStr} campus noise curfew` : `${timeStr} strict curfew`,
    };
  }

  return {};
}

export interface ScheduleComputationOptions {
  curfewTime?: string;
  curfewLabel?: string;
  enforceAllAdjacentBuffers?: boolean;
}

export interface ScheduleComputationResult {
  schedule: ScheduledItem[];
  programAndBreakMinutes: number;
  transitionMinutesTotal: number;
  idleGapMinutes: number;
  totalPlannedMinutes: number;
  availableWindowMinutes: number;
  remainingOrOverrunMinutes: number;
  unusedWindowMinutes: number;
  curfewBufferMinutes?: number;
  unusedWindowExplanation?: string;
  overlapMinutesTotal: number;
  curfewTime?: string;
  curfewLabel?: string;
  curfewOverrunMinutes: number;
  windowOverrunMinutes: number;
  hasCriticalTimingErrors: boolean;
  conflicts: string[];
}

/**
 * Deterministic timestamp calculator — single source of truth for schedule math.
 * - Enforces transition buffers between EVERY adjacent block (including breaks/refreshments -> next program).
 * - Keeps Event Window end (e.g. 18:30) and Campus Noise Curfew (e.g. 18:00) strictly separate.
 * - Computes all totals, gaps, overlaps, overruns, and unused window explanations directly from the actual blocks.
 */
export function recomputeScheduleTimes(
  items: Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[],
  eventStartTime: string,
  eventEndTime: string,
  defaultBufferMinutes: number,
  options?: ScheduleComputationOptions
): ScheduleComputationResult {
  const startMin = parseTimeToMinutes(eventStartTime);
  const endMin = parseTimeToMinutes(eventEndTime);
  const safeStart = Number.isNaN(startMin) ? 540 : startMin;
  const safeEnd = Number.isNaN(endMin) || endMin <= safeStart ? safeStart + 240 : endMin;
  const availableWindowMinutes = safeEnd - safeStart;

  const parsedCurfew = options?.curfewTime ? parseTimeToMinutes(options.curfewTime) : NaN;
  const curfewMinutes = !Number.isNaN(parsedCurfew) && parsedCurfew > safeStart ? parsedCurfew : undefined;
  const curfewTime = curfewMinutes !== undefined ? formatMinutesToTime(curfewMinutes) : undefined;
  const curfewLabel = options?.curfewLabel || (curfewTime ? `${curfewTime} campus noise curfew` : undefined);
  const safeDefaultBuf = Math.max(0, Math.round(defaultBufferMinutes || 0));

  const conflicts: string[] = [];
  let cursor = safeStart;
  let maxEndMin = safeStart;
  let programAndBreakMinutes = 0;
  let transitionMinutesTotal = 0;
  let idleGapMinutes = 0;
  let overlapMinutesTotal = 0;
  const result: ScheduledItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const duration = Math.max(1, Math.round(item.durationMinutes));
    const isLast = i === items.length - 1;

    // Enforce transition buffer between EVERY adjacent pair (including refreshments/breaks -> next segment)
    const rawBuf =
      typeof item.transitionAfterMinutes === 'number'
        ? Math.max(0, Math.round(item.transitionAfterMinutes))
        : safeDefaultBuf;
    const bufferAfter = isLast
      ? 0
      : options?.enforceAllAdjacentBuffers && safeDefaultBuf > 0 && rawBuf === 0
        ? safeDefaultBuf
        : rawBuf;

    programAndBreakMinutes += duration;
    transitionMinutesTotal += bufferAfter;

    let itemStart = cursor;
    let conflictWarning: string | undefined;

    if (item.fixedStartTime && item.fixedStartTime.trim()) {
      const fixedMin = parseTimeToMinutes(item.fixedStartTime);
      if (!Number.isNaN(fixedMin)) {
        if (fixedMin < safeStart) {
          const early = safeStart - fixedMin;
          const msg = `Fixed start at ${formatMinutesToTime(fixedMin)} is ${early} min before event start (${formatMinutesToTime(safeStart)}).`;
          conflictWarning = msg;
          conflicts.push(`"${item.title}": ${msg}`);
          itemStart = fixedMin;
        } else if (fixedMin < cursor) {
          const overlap = cursor - fixedMin;
          overlapMinutesTotal += overlap;
          conflictWarning = `Fixed start at ${formatMinutesToTime(fixedMin)} overlaps previous segment/buffer by ${overlap} min (previous block + buffer ends at ${formatMinutesToTime(cursor)}).`;
          conflicts.push(`"${item.title}": ${conflictWarning}`);
          itemStart = fixedMin;
        } else {
          if (fixedMin > cursor) {
            idleGapMinutes += fixedMin - cursor;
          }
          itemStart = fixedMin;
        }
      }
    }

    const itemEnd = itemStart + duration;
    if (itemEnd > maxEndMin) {
      maxEndMin = itemEnd;
    }

    // Check separate strict curfew FIRST (if curfew is earlier than event window end)
    if (curfewMinutes !== undefined && itemEnd > curfewMinutes) {
      const overCurfew = itemEnd - curfewMinutes;
      const msg = `Ends at ${formatMinutesToTime(itemEnd)}, which is ${overCurfew} min past the ${curfewLabel}.`;
      conflictWarning = conflictWarning ? `${conflictWarning} ${msg}` : msg;
      conflicts.push(`"${item.title}": ${msg}`);
    }

    // Check event window end separately (NEVER mislabeled as curfew!)
    if (itemEnd > safeEnd) {
      const overWindow = itemEnd - safeEnd;
      const msg = `Ends at ${formatMinutesToTime(itemEnd)}, which is ${overWindow} min past the ${formatMinutesToTime(safeEnd)} event window end.`;
      conflictWarning = conflictWarning ? `${conflictWarning} ${msg}` : msg;
      conflicts.push(`"${item.title}": ${msg}`);
    }

    result.push({
      ...item,
      durationMinutes: duration,
      startTime: formatMinutesToTime(itemStart),
      endTime: formatMinutesToTime(itemEnd),
      transitionAfterMinutes: bufferAfter,
      conflictWarning,
    });

    cursor = Math.max(cursor, itemEnd + bufferAfter);
  }

  const contentPlusBuffers = programAndBreakMinutes + transitionMinutesTotal;
  const timelineSpanMinutes = Math.max(0, maxEndMin - safeStart);
  const windowOverrunMinutes = Math.max(0, maxEndMin - safeEnd);
  const curfewOverrunMinutes = curfewMinutes !== undefined ? Math.max(0, maxEndMin - curfewMinutes) : 0;

  // Total planned duration reflects both required content+buffers AND actual span (including intentional wait gaps before fixed anchors)
  const totalPlannedMinutes = Math.max(contentPlusBuffers, timelineSpanMinutes);
  const remainingOrOverrunMinutes = availableWindowMinutes - totalPlannedMinutes;
  const unusedWindowMinutes = Math.max(0, safeEnd - maxEndMin);
  const curfewBufferMinutes =
    curfewMinutes !== undefined ? Math.max(0, curfewMinutes - maxEndMin) : undefined;

  let unusedWindowExplanation: string | undefined;
  if (
    unusedWindowMinutes > 0 &&
    overlapMinutesTotal === 0 &&
    windowOverrunMinutes === 0 &&
    curfewOverrunMinutes === 0 &&
    result.length > 0
  ) {
    if (curfewMinutes !== undefined && curfewMinutes < safeEnd && curfewBufferMinutes !== undefined) {
      unusedWindowExplanation = `${curfewBufferMinutes} min until curfew · ${unusedWindowMinutes} min until event-window end.`;
    } else {
      unusedWindowExplanation = `${unusedWindowMinutes} min until event-window end.`;
    }
  }

  const hasCriticalTimingErrors =
    remainingOrOverrunMinutes < 0 ||
    overlapMinutesTotal > 0 ||
    windowOverrunMinutes > 0 ||
    curfewOverrunMinutes > 0 ||
    conflicts.length > 0;

  return {
    schedule: result,
    programAndBreakMinutes,
    transitionMinutesTotal,
    idleGapMinutes,
    totalPlannedMinutes,
    availableWindowMinutes,
    remainingOrOverrunMinutes,
    unusedWindowMinutes,
    curfewBufferMinutes,
    unusedWindowExplanation,
    overlapMinutesTotal,
    curfewTime,
    curfewLabel,
    curfewOverrunMinutes,
    windowOverrunMinutes,
    hasCriticalTimingErrors,
    conflicts,
  };
}

/**
 * Keeps Contingency Reserve rationale percentage strictly synchronized with its actual calculated share.
 */
export function syncContingencyRationale(category: BudgetCategoryItem): BudgetCategoryItem {
  if (!/contingency|reserve|buffer/i.test(category.category)) {
    return category;
  }
  const pctText = `${category.percentage.toFixed(1).replace(/\.0$/, '')}%`;
  if (/\b\d+(?:\.\d+)?%/.test(category.rationale)) {
    return {
      ...category,
      rationale: category.rationale.replace(/\b\d+(?:\.\d+)?%/, pctText),
    };
  }
  return category;
}

/**
 * Normalizes budget category allocations so that allocations sum EXACTLY to totalBudget
 * (to cent precision when decimals exist, or integer precision when totalBudget is an integer).
 */
export function normalizeBudgetAllocations(
  rawCategories: Array<{
    id?: string;
    category: string;
    allocatedAmount: number;
    rationale: string;
  }>,
  totalBudget: number
): {
  categories: BudgetCategoryItem[];
  allocatedTotal: number;
  remainingBalance: number;
} {
  const safeTotal = Math.max(0, Math.round(totalBudget * 100) / 100);
  const useCents = !Number.isInteger(safeTotal);
  const scale = useCents ? 100 : 1;
  const targetUnits = Math.round(safeTotal * scale);

  if (!rawCategories.length || targetUnits === 0) {
    return {
      categories: [
        {
          id: 'cat_contingency',
          category: 'General & Contingency Reserve',
          allocatedAmount: safeTotal,
          percentage: safeTotal > 0 ? 100 : 0,
          rationale: 'Full budget reserved until specific categories are assigned.',
        },
      ],
      allocatedTotal: safeTotal,
      remainingBalance: 0,
    };
  }

  const cleaned = rawCategories.map((c, idx) => ({
    id: c.id || `cat_${idx + 1}`,
    category: c.category.trim() || `Category ${idx + 1}`,
    rawWeight: Math.max(0, Number.isFinite(c.allocatedAmount) ? c.allocatedAmount : 0),
    rationale: c.rationale || 'Allocated based on event requirements.',
  }));

  const rawSum = cleaned.reduce((acc, c) => acc + c.rawWeight, 0);

  // Proportional scaling in integer units (largest remainder method for exact sum)
  const exactShares = cleaned.map((c) => {
    const proportion = rawSum > 0 ? c.rawWeight / rawSum : 1 / cleaned.length;
    const exactUnit = proportion * targetUnits;
    return {
      ...c,
      floorUnit: Math.floor(exactUnit),
      remainder: exactUnit - Math.floor(exactUnit),
    };
  });

  let distributed = exactShares.reduce((acc, c) => acc + c.floorUnit, 0);
  let leftover = targetUnits - distributed;

  // Sort indices by largest fractional remainder (ties go to Contingency or largest bucket)
  const orderByRemainder = exactShares
    .map((item, idx) => ({ idx, remainder: item.remainder, name: item.category.toLowerCase() }))
    .sort((a, b) => {
      if (Math.abs(b.remainder - a.remainder) > 1e-9) return b.remainder - a.remainder;
      if (a.name.includes('contingency')) return -1;
      if (b.name.includes('contingency')) return 1;
      return a.idx - b.idx;
    });

  let cursor = 0;
  while (leftover > 0 && orderByRemainder.length > 0) {
    exactShares[orderByRemainder[cursor % orderByRemainder.length].idx].floorUnit += 1;
    leftover -= 1;
    cursor += 1;
  }

  const categories: BudgetCategoryItem[] = exactShares.map((item) => {
    const amount = item.floorUnit / scale;
    const pct = safeTotal > 0 ? Math.round((amount / safeTotal) * 1000) / 10 : 0;
    return syncContingencyRationale({
      id: item.id,
      category: item.category,
      allocatedAmount: amount,
      percentage: pct,
      rationale: item.rationale,
    });
  });

  const allocatedTotal =
    Math.round(categories.reduce((acc, c) => acc + c.allocatedAmount, 0) * scale) / scale;
  const remainingBalance = Math.round((safeTotal - allocatedTotal) * scale) / scale;

  return {
    categories,
    allocatedTotal,
    remainingBalance,
  };
}

export function buildEngagementCurve(schedule: ScheduledItem[]): EngagementPoint[] {
  return schedule.map((item) => ({
    itemId: item.id,
    title: item.title,
    timeLabel: item.startTime,
    startMinute: parseTimeToMinutes(item.startTime),
    endMinute: parseTimeToMinutes(item.endTime),
    predictedScore: Math.max(15, Math.min(98, Math.round(item.predictedEngagement))),
    energyLevel: item.energyLevel,
    kind: item.kind,
  }));
}

export interface CurrentScheduleAuditResult {
  findings: AuditFinding[];
  unresolvedWarnings: string[];
  requiresRevision: boolean;
  hasCriticalErrors: boolean;
  planStatus: EventPlan['audit']['planStatus'];
  overallVerdict: string;
}

function auditId(prefix: string, idx: number): string {
  return `${prefix}_${idx}_${Date.now().toString(36)}`;
}

function isAvHeavySegment(title: string, category: string): boolean {
  return /demo|band|music|film|screen|pitch|perform|robot|audio|stage/i.test(
    `${title} ${category}`
  );
}

/**
 * Single authoritative Devil's Advocate audit derived STRICTLY from the CURRENT scheduled blocks,
 * current budget categories, current checklist, and current weatherReport.
 * Never retains stale pre-revision overlaps or conflates event window end with noise curfew.
 */
export function runCurrentScheduleAudit(
  brief: EventBrief,
  computed: ScheduleComputationResult,
  budgetCategories: BudgetCategoryItem[],
  checklist: ChecklistTask[],
  options?: {
    effectiveEndTime?: string;
    totalBudget?: number;
    weatherReport?: WeatherPlanReport;
    proposedChangesCount?: number;
  }
): CurrentScheduleAuditResult {
  const {
    schedule,
    programAndBreakMinutes,
    transitionMinutesTotal,
    totalPlannedMinutes,
    availableWindowMinutes,
    remainingOrOverrunMinutes,
    unusedWindowMinutes,
    unusedWindowExplanation,
    overlapMinutesTotal,
    curfewTime,
    curfewLabel,
    curfewOverrunMinutes,
    windowOverrunMinutes,
    conflicts,
  } = computed;

  const effectiveEnd = options?.effectiveEndTime || brief.endTime;
  const targetBudget = options?.totalBudget ?? brief.totalBudget;
  const findings: AuditFinding[] = [];
  let requiresRevision = false;
  let hasCriticalErrors = false;
  let seq = 1;

  // 1. Event Window Overrun (never mislabeled as curfew!)
  if (remainingOrOverrunMinutes < 0 || windowOverrunMinutes > 0) {
    requiresRevision = true;
    hasCriticalErrors = true;
    const overrun = Math.max(Math.abs(Math.min(0, remainingOrOverrunMinutes)), windowOverrunMinutes);
    findings.push({
      id: auditId('find', seq++),
      severity: 'critical',
      area: 'timing',
      issue: `Exceeds ${brief.startTime}–${effectiveEnd} window by ${overrun}m (${totalPlannedMinutes}m planned vs ${availableWindowMinutes}m available).`,
      recommendation: 'Trim flexible items, drop an optional item, or extend the end time.',
      status: 'unresolved',
    });
  }

  // 2. Separate Campus Noise Curfew violation (ONLY if curfew is actually exceeded by current blocks)
  if (curfewTime && curfewOverrunMinutes > 0) {
    requiresRevision = true;
    hasCriticalErrors = true;
    findings.push({
      id: auditId('find', seq++),
      severity: 'critical',
      area: 'constraints',
      issue: `Extends ${curfewOverrunMinutes}m past ${curfewLabel || `${curfewTime} curfew`}.`,
      recommendation: `Finish all items by ${curfewTime} while keeping fixed start times.`,
      status: 'unresolved',
    });
  }

  // 3. Exact Fixed-Time Overlaps & Current Block Conflicts (ONLY if actually present in CURRENT schedule!)
  if (overlapMinutesTotal > 0 || conflicts.length > 0) {
    requiresRevision = true;
    hasCriticalErrors = true;
    for (const c of conflicts) {
      if (!findings.some((f) => f.issue === c)) {
        findings.push({
          id: auditId('find', seq++),
          severity: 'critical',
          area: 'constraints',
          issue: c,
          recommendation: 'Trim preceding flexible items or switch to a feasible alternative.',
          status: 'unresolved',
        });
      }
    }
  }

  // 4. Adjacent transition buffer verification across EVERY adjacent pair (including breaks/refreshments!)
  if (brief.transitionBufferMinutes > 0) {
    for (let i = 0; i < schedule.length - 1; i++) {
      const curr = schedule[i];
      const next = schedule[i + 1];
      const currEnd = parseTimeToMinutes(curr.endTime);
      const nextStart = parseTimeToMinutes(next.startTime);
      const actualGap =
        !Number.isNaN(currEnd) && !Number.isNaN(nextStart)
          ? nextStart - currEnd
          : curr.transitionAfterMinutes;

      if (actualGap < 0) {
        continue;
      }

      if (actualGap === 0) {
        requiresRevision = true;
        findings.push({
          id: auditId('find', seq++),
          severity: 'warning',
          area: 'transitions',
          issue: `Missing ${brief.transitionBufferMinutes}m buffer between "${curr.title}" and "${next.title}".`,
          recommendation: `Add a ${brief.transitionBufferMinutes}m transition buffer.`,
          status: 'unresolved',
        });
      } else if (isAvHeavySegment(next.title, next.category) && actualGap < 3) {
        findings.push({
          id: auditId('find', seq++),
          severity: 'warning',
          area: 'transitions',
          issue: `Tight ${actualGap}m changeover before AV-heavy "${next.title}".`,
          recommendation: 'Pre-stage gear off-side with a dedicated stagehand.',
          status: 'noted',
        });
      }
    }
  }

  // 5. Consecutive low-energy or duplicate-category runs
  for (let i = 1; i < schedule.length; i++) {
    const prev = schedule[i - 1];
    const curr = schedule[i];
    if (prev.kind === 'program' && curr.kind === 'program') {
      if (prev.energyLevel === 'low' && curr.energyLevel === 'low') {
        requiresRevision = true;
        findings.push({
          id: auditId('find', seq++),
          severity: 'warning',
          area: 'energy',
          issue: `Back-to-back low-energy items: "${prev.title}" and "${curr.title}".`,
          recommendation: 'Place a higher-energy item or break between them.',
          status: 'unresolved',
        });
      }
      if (
        prev.category.toLowerCase() === curr.category.toLowerCase() &&
        schedule.filter((s) => s.kind === 'program').length > 2
      ) {
        findings.push({
          id: auditId('find', seq++),
          severity: 'suggestion',
          area: 'energy',
          issue: `Consecutive "${curr.category}" items.`,
          recommendation: 'Alternate formats for better pacing.',
          status: 'noted',
        });
      }
    }
  }

  // 6. Long continuous stretch without a break
  let minsSinceBreak = 0;
  for (const item of schedule) {
    if (item.kind === 'break' || item.kind === 'meal') {
      minsSinceBreak = 0;
    } else {
      minsSinceBreak += item.durationMinutes + item.transitionAfterMinutes;
      if (minsSinceBreak > 135 && brief.breaks.length === 0) {
        findings.push({
          id: auditId('find', seq++),
          severity: 'warning',
          area: 'energy',
          issue: `${minsSinceBreak}m of continuous programming without a break.`,
          recommendation: 'Add a 10–15m mid-event break.',
          status: 'noted',
        });
        break;
      }
    }
  }

  // 7. Exact budget parity & contingency reserve
  const sum = Math.round(budgetCategories.reduce((a, b) => a + b.allocatedAmount, 0) * 100) / 100;
  if (Math.abs(sum - targetBudget) > 0.01) {
    requiresRevision = true;
    hasCriticalErrors = true;
    findings.push({
      id: auditId('find', seq++),
      severity: 'critical',
      area: 'budget',
      issue: `Budget total (${formatCurrency(sum, brief.currency)}) does not match ${formatCurrency(targetBudget, brief.currency)}.`,
      recommendation: 'Click Rebalance to match the entered budget.',
      status: 'unresolved',
    });
  }
  const contingency = budgetCategories.find((c) => /contingency|reserve|buffer/i.test(c.category));
  if (!contingency || contingency.percentage < 5) {
    findings.push({
      id: auditId('find', seq++),
      severity: 'warning',
      area: 'budget',
      issue: 'Contingency reserve is under 5%.',
      recommendation: 'Keep an 8%–10% contingency reserve.',
      status: 'noted',
    });
  }

  // 8. Weather report findings (only when active conflict or unavailable/stale)
  const wr = options?.weatherReport;
  if (wr?.fixedConstraintConflict) {
    findings.push({
      id: auditId('find', seq++),
      severity: 'warning',
      area: 'weather',
      issue: wr.fixedConstraintConflict,
      recommendation: 'Pre-move AV segments indoors or run Event Rescue.',
      status: 'unresolved',
    });
  } else if (wr?.status === 'unavailable_or_stale') {
    findings.push({
      id: auditId('find', seq++),
      severity: 'suggestion',
      area: 'weather',
      issue: wr.statusNotice,
      recommendation: 'Refresh the forecast on Event Brief or pick a manual scenario.',
      status: 'noted',
    });
  }

  // 9. Venue restrictions checklist coverage
  if (brief.restrictions.trim()) {
    const mentionsCompliance = /curfew|accessible|ramp|noise|flame|db|quiet|safety/i.test(
      brief.restrictions
    );
    const checklistCovers = checklist.some((t) =>
      /curfew|accessible|ramp|sound|noise|safety|restriction|compliance|quiet/i.test(t.task)
    );
    if (mentionsCompliance && !checklistCovers) {
      findings.push({
        id: auditId('find', seq++),
        severity: 'warning',
        area: 'tasks',
        issue: 'Venue restrictions are not covered in the checklist.',
        recommendation: 'Add a pre-event compliance check.',
        status: 'unresolved',
      });
    }
  }

  const unresolvedWarnings = findings
    .filter((f) => f.status === 'unresolved')
    .map((f) => f.issue);

  const planStatus: EventPlan['audit']['planStatus'] = hasCriticalErrors
    ? 'action_required'
    : unresolvedWarnings.length > 0
      ? 'ready_with_warnings'
      : 'ready';

  const lastEnd = schedule.length > 0 ? schedule[schedule.length - 1].endTime : brief.startTime;
  const curfewPart =
    curfewTime && curfewOverrunMinutes === 0 ? ` · ${curfewTime} curfew met` : '';
  const weatherPart =
    wr && wr.adjustments.length > 0 ? ` · ${wr.adjustments.length} weather adjustment(s)` : '';

  const errorParts: string[] = [];
  if (overlapMinutesTotal > 0) errorParts.push(`${overlapMinutesTotal}m overlap`);
  if (curfewTime && curfewOverrunMinutes > 0) errorParts.push(`${curfewOverrunMinutes}m past ${curfewTime} curfew`);
  if (windowOverrunMinutes > 0) errorParts.push(`${windowOverrunMinutes}m past ${effectiveEnd} window`);
  if (Math.abs(sum - targetBudget) > 0.01) errorParts.push('budget unbalanced');

  const overallVerdict = hasCriticalErrors
    ? `Action required: ${errorParts.join(', ') || 'timing conflict'}.`
    : options?.proposedChangesCount && options.proposedChangesCount > 0
      ? `Ends ${lastEnd} with 0 overlaps after ${options.proposedChangesCount} adjustment(s)${curfewPart}. Budget balanced (${formatCurrency(sum, brief.currency)})${weatherPart}.`
      : `Ends ${lastEnd} with 0 overlaps and no trims needed${curfewPart}. Budget balanced (${formatCurrency(sum, brief.currency)})${weatherPart}.`;

  return {
    findings,
    unresolvedWarnings,
    requiresRevision,
    hasCriticalErrors,
    planStatus,
    overallVerdict,
  };
}

export interface ActiveScheduleAdjustmentsResult {
  proposedChanges: PlanProposedChange[];
  fixesMade: string[];
  droppedTitles: string[];
  totalMinutesTrimmed: number;
  hasActiveAdjustments: boolean;
}

/**
 * Derives the active Event Plan's adjustment summary (`proposedChanges`) and Devil's Advocate
 * "Fixes Applied Automatically" (`fixesMade`) STRICTLY from the currently applied `activeSchedule`
 * compared against the original Event Brief — never from a previous revision or unselected alternative.
 */
export function deriveActiveScheduleAdjustments(
  brief: EventBrief,
  activeSchedule: ScheduledItem[],
  referenceChanges?: PlanProposedChange[]
): ActiveScheduleAdjustmentsResult {
  const curfew = extractCurfewConstraint(brief);
  const startMin = parseTimeToMinutes(brief.startTime);
  const refById = new Map<string, PlanProposedChange>();
  const refByTitle = new Map<string, PlanProposedChange>();
  for (const chg of referenceChanges ?? []) {
    if (chg.itemId) refById.set(chg.itemId, chg);
    refByTitle.set(chg.title.toLowerCase(), chg);
  }

  const origDurationBySourceId = new Map<string, number>();
  const origDurationByTitle = new Map<string, number>();
  for (const p of brief.programs) {
    origDurationBySourceId.set(p.id, p.durationMinutes);
    origDurationByTitle.set(p.title.toLowerCase(), p.durationMinutes);
  }
  for (const b of brief.breaks) {
    origDurationBySourceId.set(b.id, b.durationMinutes);
    origDurationByTitle.set(b.title.toLowerCase(), b.durationMinutes);
  }

  // Detect active adjacent buffer used in current schedule
  const adjacentBuffers = activeSchedule
    .slice(0, Math.max(0, activeSchedule.length - 1))
    .map((s) => s.transitionAfterMinutes);
  const activeBufferMin =
    adjacentBuffers.length > 0 ? Math.min(...adjacentBuffers) : brief.transitionBufferMinutes;

  // Identify first later fixed anchor (if any) for clear default constraint attribution
  const laterFixedAnchor = activeSchedule.find((s, idx) => {
    if (idx === 0 || !s.fixedStartTime) return false;
    const fixMin = parseTimeToMinutes(s.fixedStartTime);
    return !Number.isNaN(fixMin) && !Number.isNaN(startMin) && fixMin > startMin;
  });
  const defaultConstraintReason = laterFixedAnchor?.fixedStartTime
    ? `Fixed ${laterFixedAnchor.fixedStartTime} start (${laterFixedAnchor.title})`
    : curfew.label
      ? curfew.label
      : `${brief.startTime}–${brief.endTime} window`;

  const proposedChanges: PlanProposedChange[] = [];
  const fixesMade: string[] = [];
  let totalMinutesTrimmed = 0;

  for (const item of activeSchedule) {
    const briefOrig =
      origDurationBySourceId.get(item.sourceId) ??
      origDurationByTitle.get(item.title.toLowerCase()) ??
      item.originalDurationMinutes ??
      item.durationMinutes;

    const delta = briefOrig - item.durationMinutes;
    if (delta === 0) continue;

    const matchingRef =
      refById.get(item.id) ?? refByTitle.get(item.title.toLowerCase());
    const refMatchesExactValue =
      matchingRef &&
      matchingRef.originalValue === `${briefOrig} min` &&
      matchingRef.newValue === `${item.durationMinutes} min`;

    const constraintReason = defaultConstraintReason;

    if (delta > 0) {
      totalMinutesTrimmed += delta;
      const reason =
        item.kind !== 'program'
          ? `Shortened break by ${delta}m while keeping ${activeBufferMin}m buffers.`
          : `Trimmed ${delta}m (${item.priority} priority) to keep ${activeBufferMin}m buffers.`;

      proposedChanges.push({
        id: refMatchesExactValue ? matchingRef.id : `chg_${item.id}_${item.durationMinutes}`,
        itemId: item.id,
        title: item.title,
        changeType: 'duration_reduction',
        originalValue: `${briefOrig} min`,
        newValue: `${item.durationMinutes} min`,
        minutesSaved: delta,
        constraintReason,
        reason,
      });
      fixesMade.push(
        `${item.title}: ${briefOrig} → ${item.durationMinutes} min (-${delta}m)`
      );
    } else {
      const added = Math.abs(delta);
      proposedChanges.push({
        id: `chg_${item.id}_${item.durationMinutes}`,
        itemId: item.id,
        title: item.title,
        changeType: 'duration_reduction',
        originalValue: `${briefOrig} min`,
        newValue: `${item.durationMinutes} min`,
        minutesSaved: -added,
        constraintReason: 'Organizer edit',
        reason: `Extended +${added}m from Event Brief.`,
      });
      fixesMade.push(
        `${item.title}: ${briefOrig} → ${item.durationMinutes} min (+${added}m)`
      );
    }
  }

  // Check if any Event Brief programs or breaks were removed in the currently applied schedule
  const activeSourceIds = new Set(activeSchedule.map((s) => s.sourceId));
  const droppedTitles: string[] = [];
  for (const p of brief.programs) {
    if (!activeSourceIds.has(p.id)) {
      droppedTitles.push(p.title);
      fixesMade.push(`Removed "${p.title}" (${p.durationMinutes} min)`);
    }
  }
  for (const b of brief.breaks) {
    if (!activeSourceIds.has(b.id)) {
      droppedTitles.push(b.title);
      fixesMade.push(`Removed "${b.title}" (${b.durationMinutes} min)`);
    }
  }

  // Check if active adjacent transition buffers differ from brief.transitionBufferMinutes
  if (
    adjacentBuffers.length > 0 &&
    adjacentBuffers.every((buf) => buf === adjacentBuffers[0]) &&
    adjacentBuffers[0] !== brief.transitionBufferMinutes
  ) {
    const newBuf = adjacentBuffers[0];
    const savedTotal = adjacentBuffers.length * (brief.transitionBufferMinutes - newBuf);
    fixesMade.push(
      `Transition buffers: ${brief.transitionBufferMinutes} → ${newBuf} min${savedTotal > 0 ? ` (-${savedTotal}m total)` : ''}`
    );
  }

  return {
    proposedChanges,
    fixesMade,
    droppedTitles,
    totalMinutesTrimmed,
    hasActiveAdjustments:
      proposedChanges.length > 0 || droppedTitles.length > 0 || fixesMade.length > 0,
  };
}

/**
 * Checks whether the active schedule matches a stored alternative's schedule exactly
 * (same items in same order with identical durations and adjacent transition buffers).
 */
export function doesScheduleMatchSnapshot(
  activeSchedule: ScheduledItem[],
  snapshot: ScheduledItem[]
): boolean {
  if (activeSchedule.length !== snapshot.length) return false;
  for (let i = 0; i < activeSchedule.length; i++) {
    const a = activeSchedule[i];
    const b = snapshot[i];
    if (
      a.sourceId !== b.sourceId ||
      a.durationMinutes !== b.durationMinutes ||
      a.transitionAfterMinutes !== b.transitionAfterMinutes ||
      a.startTime !== b.startTime ||
      a.endTime !== b.endTime
    ) {
      return false;
    }
  }
  return true;
}
