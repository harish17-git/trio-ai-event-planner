import type { EventBrief, EventPlan } from '../shared/types.ts';
import { SAMPLE_EVENT_BRIEF } from '../shared/sampleData.ts';
import { STORAGE_BRIEF_KEY, STORAGE_PLAN_KEY } from '../shared/constants.ts';

export type ActiveTab = 'brief' | 'plan' | 'rescue' | 'agents';

const VALID_TABS: readonly ActiveTab[] = ['brief', 'plan', 'rescue', 'agents'];

/** Reads the initial workspace tab from `window.location.hash`, defaulting to `'brief'`. */
export function getInitialTabFromHash(): ActiveTab {
  try {
    const raw = window.location.hash.replace(/^#/, '') as ActiveTab;
    if (VALID_TABS.includes(raw)) {
      return raw;
    }
  } catch {
    // Ignore hash read errors in restricted frames
  }
  return 'brief';
}

/** Loads the persisted EventBrief from localStorage, falling back to SAMPLE_EVENT_BRIEF. */
export function loadSavedBrief(): EventBrief {
  try {
    const raw = localStorage.getItem(STORAGE_BRIEF_KEY);
    if (!raw) return SAMPLE_EVENT_BRIEF;
    const parsed = JSON.parse(raw) as EventBrief;
    if (parsed && typeof parsed.eventName === 'string' && Array.isArray(parsed.programs)) {
      return parsed;
    }
  } catch {
    // Ignore corrupted storage
  }
  return SAMPLE_EVENT_BRIEF;
}

/** Persists the EventBrief to localStorage safely. */
export function saveBriefToStorage(brief: EventBrief): void {
  try {
    localStorage.setItem(STORAGE_BRIEF_KEY, JSON.stringify(brief));
  } catch {
    // Ignore storage quota errors
  }
}

/** Loads and normalizes a previously persisted EventPlan from localStorage. */
export function loadSavedPlan(): EventPlan | null {
  try {
    const raw = localStorage.getItem(STORAGE_PLAN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EventPlan>;
    if (!parsed || !parsed.planId || !Array.isArray(parsed.schedule) || !parsed.budget || !parsed.audit) {
      return null;
    }

    const programAndBreakMinutes =
      typeof parsed.programAndBreakMinutes === 'number'
        ? parsed.programAndBreakMinutes
        : parsed.schedule.reduce((acc, s) => acc + (s.durationMinutes || 0), 0);
    const transitionMinutesTotal =
      typeof parsed.transitionMinutesTotal === 'number'
        ? parsed.transitionMinutesTotal
        : parsed.schedule
            .slice(0, Math.max(0, parsed.schedule.length - 1))
            .reduce((acc, s) => acc + (s.transitionAfterMinutes || 0), 0);
    const overlapMinutesTotal = parsed.overlapMinutesTotal ?? 0;
    const curfewOverrunMinutes =
      parsed.curfewOverrunMinutes ?? Math.max(0, -(parsed.remainingOrOverrunMinutes ?? 0));
    const planStatus: EventPlan['audit']['planStatus'] =
      parsed.audit.planStatus ??
      ((parsed.remainingOrOverrunMinutes ?? 0) < 0 || overlapMinutesTotal > 0 || curfewOverrunMinutes > 0
        ? 'action_required'
        : (parsed.audit.unresolvedWarnings?.length ?? 0) > 0
          ? 'ready_with_warnings'
          : 'ready');

    return {
      ...(parsed as EventPlan),
      venueSetting: parsed.venueSetting ?? 'indoor',
      programAndBreakMinutes,
      transitionMinutesTotal,
      overlapMinutesTotal,
      curfewOverrunMinutes,
      proposedChanges: parsed.proposedChanges ?? [],
      weatherReport: parsed.weatherReport ?? {
        status: 'not_requested',
        sourceLabel: 'Not requested',
        riskLevel: 'none',
        statusNotice: 'Weather not requested — standard plan.',
        adjustments: [],
      },
      audit: {
        ...parsed.audit,
        planStatus,
      },
    };
  } catch {
    // Ignore corrupted storage
  }
  return null;
}

/** Persists or removes the active EventPlan in localStorage safely. */
export function savePlanToStorage(plan: EventPlan | null): void {
  try {
    if (plan) {
      localStorage.setItem(STORAGE_PLAN_KEY, JSON.stringify(plan));
    } else {
      localStorage.removeItem(STORAGE_PLAN_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}
