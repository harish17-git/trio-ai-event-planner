import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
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
  normalizeBudgetAllocations,
  parseTimeToMinutes,
  recomputeScheduleTimes,
  runCurrentScheduleAudit,
} from '../src/shared/calculations.ts';
import {
  applySmallestPracticalTimingRevision,
  runDeterministicAuditChecks,
  runDeterministicRescue,
  type ProgressCallback,
} from './deterministicPlanner.ts';
import {
  applyWeatherAwareAdjustments,
  buildWeatherPromptContext,
  evaluateWeatherContext,
} from './weatherPlanner.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY' && key.length > 10);
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets, or switch to Demo Mode (Deterministic Planner).'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  maxRetries = 1
) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await ai.models.generateContent(params);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Never automatically retry quota or rate-limit errors
      const isQuotaOrRateLimit = /429|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(msg);
      if (isQuotaOrRateLimit) {
        throw err;
      }
      const isTransient = /503|UNAVAILABLE|high demand|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg);
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 800 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function buildCompactBriefContext(brief: EventBrief): string {
  const weatherEval = evaluateWeatherContext(brief);
  return JSON.stringify(
    {
      eventName: brief.eventName,
      eventType: brief.eventType,
      venueSetting: brief.venueSetting,
      venueLocation: brief.venueLocation,
      eventDate: brief.eventDate,
      startTime: brief.startTime,
      endTime: brief.endTime,
      audienceType: brief.audienceType,
      audienceSize: brief.audienceSize,
      desiredMood: brief.desiredMood,
      totalBudget: brief.totalBudget,
      currency: brief.currency,
      transitionBufferMinutes: brief.transitionBufferMinutes,
      weatherContext: buildWeatherPromptContext(brief, weatherEval),
      notes: brief.notes,
      restrictions: brief.restrictions,
      preferences: brief.preferences,
      programs: brief.programs,
      breaks: brief.breaks,
    },
    null,
    2
  );
}

interface MastermindResponse {
  engagementStrategy: string;
  orderedItems: Array<{
    sourceId: string;
    kind: 'program' | 'break' | 'meal';
    placementRationale: string;
    predictedEngagement: number;
    recommendedTransitionAfterMinutes: number;
  }>;
}

interface WorkhorseResponse {
  budgetCategories: Array<{
    category: string;
    allocatedAmount: number;
    rationale: string;
  }>;
  checklist: Array<{
    task: string;
    ownerRole: string;
    dueTiming: string;
    category: 'Logistics' | 'Stage & AV' | 'Audience & Program' | 'Budget & Vendors' | 'Contingency';
  }>;
}

interface DevilsAdvocateResponse {
  overallVerdict: string;
  requiresRevision: boolean;
  findings: Array<{
    severity: 'critical' | 'warning' | 'suggestion';
    area: 'timing' | 'transitions' | 'budget' | 'energy' | 'tasks' | 'constraints' | 'weather';
    issue: string;
    recommendation: string;
  }>;
}

interface RevisionResponse {
  engagementStrategy: string;
  orderedItems: Array<{
    sourceId: string;
    kind: 'program' | 'break' | 'meal';
    placementRationale: string;
    predictedEngagement: number;
    recommendedTransitionAfterMinutes: number;
  }>;
  extraChecklistTasks: Array<{
    task: string;
    ownerRole: string;
    dueTiming: string;
    category: 'Logistics' | 'Stage & AV' | 'Audience & Program' | 'Budget & Vendors' | 'Contingency';
  }>;
  fixesAppliedSummary: string[];
}

function mapOrderedIdsToItems(
  brief: EventBrief,
  ordered: MastermindResponse['orderedItems']
): Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[] {
  const programMap = new Map(brief.programs.map((p) => [p.id, p]));
  const breakMap = new Map(brief.breaks.map((b) => [b.id, b]));
  const usedIds = new Set<string>();
  const result: Omit<ScheduledItem, 'startTime' | 'endTime' | 'conflictWarning'>[] = [];

  for (const entry of ordered) {
    if (usedIds.has(entry.sourceId)) continue;
    const prog = programMap.get(entry.sourceId);
    if (prog) {
      usedIds.add(prog.id);
      result.push({
        id: makeId('sched'),
        sourceId: prog.id,
        title: prog.title,
        category: prog.category || 'Program',
        kind: 'program',
        durationMinutes: prog.durationMinutes,
        originalDurationMinutes: prog.durationMinutes,
        priority: prog.priority,
        energyLevel: prog.energyLevel,
        fixedStartTime: prog.fixedStartTime?.trim() || undefined,
        placementRationale: entry.placementRationale?.trim() || '',
        predictedEngagement: Math.max(20, Math.min(98, Math.round(entry.predictedEngagement || 72))),
        transitionAfterMinutes: Math.max(
          0,
          Math.min(20, Math.round(entry.recommendedTransitionAfterMinutes ?? brief.transitionBufferMinutes))
        ),
      });
      continue;
    }

    const brk = breakMap.get(entry.sourceId);
    if (brk) {
      usedIds.add(brk.id);
      result.push({
        id: makeId('sched'),
        sourceId: brk.id,
        title: brk.title,
        category: brk.kind === 'meal' ? 'Meal & Networking' : 'Break',
        kind: brk.kind,
        durationMinutes: brk.durationMinutes,
        originalDurationMinutes: brk.durationMinutes,
        priority: 'high' as PriorityLevel,
        energyLevel: 'medium' as EnergyLevel,
        fixedStartTime: undefined,
        preferredStartTime: brk.preferredTime?.trim() || undefined,
        placementRationale: entry.placementRationale?.trim() || '',
        predictedEngagement: Math.max(40, Math.min(85, Math.round(entry.predictedEngagement || 68))),
        transitionAfterMinutes: Math.max(
          brief.transitionBufferMinutes,
          Math.min(20, Math.round(entry.recommendedTransitionAfterMinutes ?? brief.transitionBufferMinutes))
        ),
      });
    }
  }

  // Ensure no entered program or break is ever silently dropped
  for (const prog of brief.programs) {
    if (!usedIds.has(prog.id)) {
      result.push({
        id: makeId('sched'),
        sourceId: prog.id,
        title: prog.title,
        category: prog.category || 'Program',
        kind: 'program',
        durationMinutes: prog.durationMinutes,
        originalDurationMinutes: prog.durationMinutes,
        priority: prog.priority,
        energyLevel: prog.energyLevel,
        fixedStartTime: prog.fixedStartTime?.trim() || undefined,
        placementRationale: '',
        predictedEngagement: prog.energyLevel === 'high' ? 84 : prog.energyLevel === 'medium' ? 72 : 58,
        transitionAfterMinutes: brief.transitionBufferMinutes,
      });
    }
  }
  for (const brk of brief.breaks) {
    if (!usedIds.has(brk.id)) {
      result.push({
        id: makeId('sched'),
        sourceId: brk.id,
        title: brk.title,
        category: brk.kind === 'meal' ? 'Meal & Networking' : 'Break',
        kind: brk.kind,
        durationMinutes: brk.durationMinutes,
        originalDurationMinutes: brk.durationMinutes,
        priority: 'high',
        energyLevel: 'medium',
        fixedStartTime: undefined,
        preferredStartTime: brk.preferredTime?.trim() || undefined,
        placementRationale: '',
        predictedEngagement: 68,
        transitionAfterMinutes: brief.transitionBufferMinutes,
      });
    }
  }

  // Hard constraint guard: keep fixed opening anchor first and never dump flexible items after a fixed closing anchor
  const startMin = parseTimeToMinutes(brief.startTime);
  const endMin = parseTimeToMinutes(brief.endTime);
  const curfew = extractCurfewConstraint(brief);
  const hardEndMin = curfew.curfewMinutes !== undefined && !Number.isNaN(endMin)
    ? Math.min(curfew.curfewMinutes, endMin)
    : curfew.curfewMinutes ?? endMin;
  if (!Number.isNaN(startMin)) {
    const openingIdx = result.findIndex(
      (item) => item.fixedStartTime && parseTimeToMinutes(item.fixedStartTime) === startMin
    );
    if (openingIdx > 0) {
      const [opening] = result.splice(openingIdx, 1);
      result.unshift(opening);
    }
  }
  if (!Number.isNaN(hardEndMin)) {
    const closingIdx = result.findIndex((item) => {
      if (!item.fixedStartTime) return false;
      const fixMin = parseTimeToMinutes(item.fixedStartTime);
      if (Number.isNaN(fixMin)) return false;
      const endsNearHardEnd = fixMin + item.durationMinutes >= hardEndMin - 20;
      const soundsClosing = /clos|award|finale|wrap|ending|valedictory/i.test(
        `${item.title} ${item.category}`
      );
      return endsNearHardEnd || soundsClosing;
    });
    if (closingIdx !== -1 && closingIdx < result.length - 1) {
      const closingItem = result[closingIdx];
      const fixMin = parseTimeToMinutes(closingItem.fixedStartTime!);
      const trailing = result.slice(closingIdx + 1);
      const trailingDuration = trailing.reduce(
        (acc, t) => acc + t.durationMinutes + (t.transitionAfterMinutes || 0),
        0
      );
      // If items placed after the fixed closing anchor don't fit before curfew/window end, move closing anchor to the end
      if (fixMin + closingItem.durationMinutes + trailingDuration > hardEndMin) {
        result.splice(closingIdx, 1);
        result.push(closingItem);
      }
    }
  }

  return result;
}

export async function runLiveGeminiPlan(
  brief: EventBrief,
  onProgress?: ProgressCallback,
  revisionContext?: {
    instructions: string;
    currentPlan?: EventPlan;
  }
): Promise<EventPlan> {
  const ai = getAiClient();
  const timeline: AgentLogEntry[] = [];
  const emit = (entry: AgentLogEntry) => {
    timeline.push(entry);
    onProgress?.(entry);
  };

  const briefJson = buildCompactBriefContext(brief);

  // =========================================================================
  // AGENT 1: MASTERMIND
  // =========================================================================
  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'mastermind',
    phase: revisionContext ? 'Re-sequencing for organizer feedback' : 'Designing engagement-first sequence',
    status: 'running',
    summary: `Analyzing ${brief.programs.length} program items, energy levels, fixed slots, and mood for ${brief.audienceSize} ${brief.audienceType}.`,
  });

  const mastermindPrompt = [
    'Event Brief JSON:',
    briefJson,
    revisionContext
      ? `\nOrganizer Revision Request: ${revisionContext.instructions}\nCurrent Schedule Order: ${JSON.stringify(
          revisionContext.currentPlan?.schedule.map((s) => ({
            sourceId: s.sourceId,
            title: s.title,
            durationMinutes: s.durationMinutes,
            startTime: s.startTime,
          })) ?? []
        )}`
      : '',
    '\nTask: Include EVERY program item ID and EVERY break ID exactly once in orderedItems, arranged chronologically for maximum audience engagement.',
    'Rules:',
    '- Respect every fixedStartTime chronologically so items placed before a fixed slot finish before it starts.',
    '- Alternate high, medium, and low energy segments; avoid back-to-back low-energy or identical-category programs unless fixed.',
    '- Leave placementRationale empty ("") unless it adds non-obvious practical info (max 6 words, e.g. screen glare).',
    '- predictedEngagement is an estimated pacing score (20-98), not live data.',
  ].join('\n');

  const mmRes = await generateWithRetry(ai, {
    model: GEMINI_MODEL,
    contents: mastermindPrompt,
    config: {
      systemInstruction:
        'You are Mastermind, an event strategist prioritizing audience engagement and constraints. Be brief, plain, and direct.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          engagementStrategy: {
            type: Type.STRING,
            description: '1 concise sentence explaining the pacing arc.',
          },
          orderedItems: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sourceId: { type: Type.STRING },
                kind: { type: Type.STRING },
                placementRationale: { type: Type.STRING },
                predictedEngagement: { type: Type.INTEGER },
                recommendedTransitionAfterMinutes: { type: Type.INTEGER },
              },
              required: [
                'sourceId',
                'kind',
                'placementRationale',
                'predictedEngagement',
                'recommendedTransitionAfterMinutes',
              ],
            },
          },
        },
        required: ['engagementStrategy', 'orderedItems'],
      },
    },
  });

  const mmData = JSON.parse((mmRes.text ?? '{}').trim()) as MastermindResponse;
  let scheduledBase = mapOrderedIdsToItems(brief, mmData.orderedItems ?? []);
  let strategy =
    mmData.engagementStrategy ||
    'Alternates high-energy and calm segments, with breaks and fixed times preserved.';

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'mastermind',
    phase: 'Sequence proposed',
    status: 'handoff',
    handoffTo: 'workhorse',
    summary: `Ordered ${scheduledBase.length} timeline blocks prioritizing energy contrast and fixed-time anchors.`,
    details: [strategy],
  });

  // =========================================================================
  // AGENT 2: WORKHORSE
  // =========================================================================
  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'workhorse',
    phase: 'Building timed schedule, budget & checklist',
    status: 'running',
    summary: `Converting Mastermind's order into exact timestamps, a ${formatCurrency(brief.totalBudget, brief.currency)} budget split, and an operational checklist.`,
  });

  const curfew = extractCurfewConstraint(brief);
  const computeOpts = {
    curfewTime: curfew.curfewTime,
    curfewLabel: curfew.label,
    enforceAllAdjacentBuffers: true,
  };

  let computed = recomputeScheduleTimes(
    scheduledBase,
    brief.startTime,
    brief.endTime,
    brief.transitionBufferMinutes,
    computeOpts
  );

  const workhorsePrompt = [
    'Event Brief JSON:',
    briefJson,
    '\nApproved Sequence from Mastermind (with calculated timestamps):',
    JSON.stringify(
      computed.schedule.map((s) => ({
        title: s.title,
        category: s.category,
        kind: s.kind,
        startTime: s.startTime,
        endTime: s.endTime,
        durationMinutes: s.durationMinutes,
        energyLevel: s.energyLevel,
      })),
      null,
      2
    ),
    revisionContext ? `\nOrganizer Revision Request: ${revisionContext.instructions}` : '',
    `\nTask: Allocate the EXACT total budget of ${brief.totalBudget} ${brief.currency} across 5-7 categories (including a 10% Contingency Reserve), and list 7-9 brief imperative checklist tasks (under 11 words each, keeping safety details) with owner roles and due timings. Keep each budget rationale under 8 words.`,
  ].join('\n');

  const whRes = await generateWithRetry(ai, {
    model: GEMINI_MODEL,
    contents: workhorsePrompt,
    config: {
      systemInstruction:
        'You are Workhorse, an operational event producer. Write short, plain budget rationales and punchy imperative checklist tasks summing to the exact total budget.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          budgetCategories: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: { type: Type.STRING },
                allocatedAmount: { type: Type.NUMBER },
                rationale: { type: Type.STRING },
              },
              required: ['category', 'allocatedAmount', 'rationale'],
            },
          },
          checklist: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                task: { type: Type.STRING },
                ownerRole: { type: Type.STRING },
                dueTiming: { type: Type.STRING },
                category: { type: Type.STRING },
              },
              required: ['task', 'ownerRole', 'dueTiming', 'category'],
            },
          },
        },
        required: ['budgetCategories', 'checklist'],
      },
    },
  });

  const whData = JSON.parse((whRes.text ?? '{}').trim()) as WorkhorseResponse;
  const budget = normalizeBudgetAllocations(whData.budgetCategories ?? [], brief.totalBudget);
  const validCategories = new Set([
    'Logistics',
    'Stage & AV',
    'Audience & Program',
    'Budget & Vendors',
    'Contingency',
  ]);
  let checklist: ChecklistTask[] = (whData.checklist ?? []).map((t) => ({
    id: makeId('chk'),
    task: t.task,
    ownerRole: t.ownerRole || 'Event Coordinator',
    dueTiming: t.dueTiming || 'Before event',
    category: (validCategories.has(t.category) ? t.category : 'Logistics') as ChecklistTask['category'],
    completed: false,
  }));

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'workhorse',
    phase: 'Schedule, budget & checklist ready',
    status: 'handoff',
    handoffTo: 'devils_advocate',
    summary: `Timed ${computed.schedule.length} items (${computed.totalPlannedMinutes} min planned), split ${formatCurrency(budget.allocatedTotal, brief.currency)} across ${budget.categories.length} categories, and drafted ${checklist.length} tasks.`,
  });

  // =========================================================================
  // AGENT 3: DEVIL'S ADVOCATE
  // =========================================================================
  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'devils_advocate',
    phase: 'Auditing schedule, transitions, energy & risks',
    status: 'running',
    summary: 'Inspecting the joint plan for timing overruns, fixed-time collisions, low-energy stretches, budget gaps, and missing prep tasks.',
  });

  const deterministicChecks = runDeterministicAuditChecks(
    brief,
    computed,
    budget.categories,
    checklist
  );

  const daPrompt = [
    'Event Brief JSON:',
    briefJson,
    '\nCalculated Schedule (exact times):',
    JSON.stringify(computed.schedule, null, 2),
    `\nTiming Summary: planned=${computed.totalPlannedMinutes}m (${computed.programAndBreakMinutes}m programs/breaks + ${computed.transitionMinutesTotal}m transitions), available=${computed.availableWindowMinutes}m, remainingOrOverrun=${computed.remainingOrOverrunMinutes}m, overlap=${computed.overlapMinutesTotal}m, curfewOverrun=${computed.curfewOverrunMinutes}m, conflicts=${JSON.stringify(computed.conflicts)}`,
    '\nBudget Allocation:',
    JSON.stringify(budget.categories, null, 2),
    '\nChecklist:',
    JSON.stringify(checklist.map((c) => ({ task: c.task, ownerRole: c.ownerRole, dueTiming: c.dueTiming })), null, 2),
    '\nAutomated Math & Invariant Pre-Checks:',
    JSON.stringify(deterministicChecks.findings, null, 2),
    '\nTask: Audit this event plan for genuine timing, transition, pacing, budget, or constraint issues. Keep overallVerdict to 1 short sentence and each issue/recommendation concise (under 18 words). Set requiresRevision=true ONLY for actionable issues.',
  ].join('\n');

  const daRes = await generateWithRetry(ai, {
    model: GEMINI_MODEL,
    contents: daPrompt,
    config: {
      systemInstruction:
        "You are Devil's Advocate, a direct event auditor. Cite exact titles, times, and constraints concisely. Never invent numbers.",
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          overallVerdict: { type: Type.STRING },
          requiresRevision: { type: Type.BOOLEAN },
          findings: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                severity: { type: Type.STRING },
                area: { type: Type.STRING },
                issue: { type: Type.STRING },
                recommendation: { type: Type.STRING },
              },
              required: ['severity', 'area', 'issue', 'recommendation'],
            },
          },
        },
        required: ['overallVerdict', 'requiresRevision', 'findings'],
      },
    },
  });

  const daData = JSON.parse((daRes.text ?? '{}').trim()) as DevilsAdvocateResponse;
  const validAreas = new Set(['timing', 'transitions', 'budget', 'energy', 'tasks', 'constraints', 'weather']);
  const validSev = new Set(['critical', 'warning', 'suggestion']);

  const findings: AuditFinding[] = (daData.findings ?? []).map((f) => ({
    id: makeId('find'),
    severity: (validSev.has(f.severity) ? f.severity : 'warning') as AuditFinding['severity'],
    area: (validAreas.has(f.area) ? f.area : 'timing') as AuditFinding['area'],
    issue: f.issue,
    recommendation: f.recommendation,
    status: f.severity === 'suggestion' ? 'noted' : 'unresolved',
  }));

  // Merge any deterministic critical conflict not already captured
  for (const det of deterministicChecks.findings) {
    if (det.severity === 'critical' && !findings.some((f) => f.area === det.area && f.severity === 'critical')) {
      findings.unshift(det);
    }
  }

  const triggerRevision = Boolean(
    daData.requiresRevision ||
      deterministicChecks.requiresRevision ||
      computed.hasCriticalTimingErrors
  );
  const fixesMade: string[] = [];
  let proposedChanges: PlanProposedChange[] = [];
  let feasibleAlternatives: FeasibleScheduleAlternative[] = [];
  let feasibleChoices: RescueChoiceOption[] = [];
  let organizerChoices: RescueChoiceOption[] = [];

  // =========================================================================
  // AGENT 4 (CONDITIONAL REVISION LOOP): MASTERMIND + WORKHORSE REVISE
  // =========================================================================
  if (triggerRevision) {
    emit({
      id: makeId('log'),
      timestamp: nowIso(),
      agent: 'devils_advocate',
      phase: 'Revision triggered',
      status: 'handoff',
      handoffTo: 'mastermind',
      summary: `Found ${findings.length} audit item(s) requiring correction; sending plan back to Mastermind & Workhorse.`,
      details: findings.slice(0, 4).map((f) => `[${f.severity.toUpperCase()}] ${f.issue}`),
    });

    emit({
      id: makeId('log'),
      timestamp: nowIso(),
      agent: 'mastermind',
      phase: 'Executing revision pass',
      status: 'running',
      summary: 'Adjusting program sequence, transition buffers, practical durations, and missing prep tasks to satisfy hard constraints.',
    });

    const revPrompt = [
      'Event Brief JSON:',
      briefJson,
      '\nPrevious Schedule:',
      JSON.stringify(
        computed.schedule.map((s) => ({
          sourceId: s.sourceId,
          title: s.title,
          kind: s.kind,
          startTime: s.startTime,
          endTime: s.endTime,
          durationMinutes: s.durationMinutes,
          energyLevel: s.energyLevel,
          fixedStartTime: s.fixedStartTime,
          preferredStartTime: s.preferredStartTime,
          transitionAfterMinutes: s.transitionAfterMinutes,
        })),
        null,
        2
      ),
      '\nDevil’s Advocate Findings to Fix:',
      JSON.stringify(findings, null, 2),
      '\nTask: Return an improved orderedItems list (preserving every program & break sourceId exactly once, keeping fixed opening items first and never scheduling flexible items after a fixed closing anchor past curfew), any missing extraChecklistTasks, and fixesAppliedSummary describing concrete fixes.',
    ].join('\n');

    const revRes = await generateWithRetry(ai, {
      model: GEMINI_MODEL,
      contents: revPrompt,
      config: {
        systemInstruction:
          'You are Mastermind and Workhorse collaborating on a targeted revision pass to fix Devil’s Advocate findings while strictly preserving every program item, venue setting, and fixed constraint.',
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            engagementStrategy: { type: Type.STRING },
            orderedItems: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sourceId: { type: Type.STRING },
                  kind: { type: Type.STRING },
                  placementRationale: { type: Type.STRING },
                  predictedEngagement: { type: Type.INTEGER },
                  recommendedTransitionAfterMinutes: { type: Type.INTEGER },
                },
                required: [
                  'sourceId',
                  'kind',
                  'placementRationale',
                  'predictedEngagement',
                  'recommendedTransitionAfterMinutes',
                ],
              },
            },
            extraChecklistTasks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  task: { type: Type.STRING },
                  ownerRole: { type: Type.STRING },
                  dueTiming: { type: Type.STRING },
                  category: { type: Type.STRING },
                },
                required: ['task', 'ownerRole', 'dueTiming', 'category'],
              },
            },
            fixesAppliedSummary: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['engagementStrategy', 'orderedItems', 'extraChecklistTasks', 'fixesAppliedSummary'],
        },
      },
    });

    const revData = JSON.parse((revRes.text ?? '{}').trim()) as RevisionResponse;
    if (revData.engagementStrategy) strategy = revData.engagementStrategy;
    scheduledBase = mapOrderedIdsToItems(brief, revData.orderedItems ?? []);
    computed = recomputeScheduleTimes(
      scheduledBase,
      brief.startTime,
      brief.endTime,
      brief.transitionBufferMinutes,
      computeOpts
    );

    // If hard timing constraints (overrun, fixed-time overlaps, curfew) STILL fail, apply constraint-preserving trims
    if (computed.hasCriticalTimingErrors) {
      const timingRev = applySmallestPracticalTimingRevision(brief, computed.schedule);
      computed = timingRev.computed;
      proposedChanges = timingRev.proposedChanges;
      feasibleAlternatives = timingRev.feasibleAlternatives;
      feasibleChoices = timingRev.feasibleChoices;
      organizerChoices = timingRev.organizerChoices;
    }

    if (revData.extraChecklistTasks?.length) {
      const additions: ChecklistTask[] = revData.extraChecklistTasks.map((t) => ({
        id: makeId('chk'),
        task: t.task,
        ownerRole: t.ownerRole || 'Event Coordinator',
        dueTiming: t.dueTiming || 'Before event',
        category: (validCategories.has(t.category) ? t.category : 'Contingency') as ChecklistTask['category'],
        completed: false,
      }));
      checklist = [...additions, ...checklist];
    }
  }

  // Apply structured, traceable weather-aware adjustments using ONLY real forecast/manual values
  const weatherEval = evaluateWeatherContext(brief);
  const weatherPass = applyWeatherAwareAdjustments(
    brief,
    computed.schedule,
    budget.categories,
    checklist,
    weatherEval
  );
  computed = recomputeScheduleTimes(
    weatherPass.schedule,
    brief.startTime,
    brief.endTime,
    brief.transitionBufferMinutes,
    computeOpts
  );
  const finalBudgetCategories = weatherPass.budgetCategories;
  checklist = weatherPass.checklist;
  const weatherReport = weatherPass.weatherReport;

  // Derive active adjustment summary & fixes STRICTLY from the final applied schedule state
  const activeAdj = deriveActiveScheduleAdjustments(brief, computed.schedule, proposedChanges);
  proposedChanges = activeAdj.proposedChanges;
  const activeFixesMade = activeAdj.fixesMade;

  // Authoritative post-revision audit derived STRICTLY from the CURRENT displayed schedule state — ZERO stale pre-revision overlaps!
  const finalAudit = runCurrentScheduleAudit(brief, computed, finalBudgetCategories, checklist, {
    weatherReport,
    proposedChangesCount: activeAdj.proposedChanges.length,
  });

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'devils_advocate',
    phase: finalAudit.hasCriticalErrors
      ? 'Action required — constraints unresolved'
      : activeAdj.hasActiveAdjustments
        ? 'Post-revision sign-off'
        : 'Audit completed',
    status: 'completed',
    summary: finalAudit.overallVerdict,
    details: [
      ...activeFixesMade.slice(0, 8).map((x) => `Adjusted: ${x}`),
      ...finalAudit.unresolvedWarnings.slice(0, 4).map((x) => `Open: ${x}`),
    ],
  });

  return {
    planId: makeId('plan'),
    generatedAt: nowIso(),
    mode: 'live',
    modelLabel: 'Live AI Agents (Gemini 4 Flash)',
    revisionCount: (revisionContext?.currentPlan?.revisionCount ?? 0) + (triggerRevision ? 1 : 0),
    venueSetting: brief.venueSetting,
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
      categories: finalBudgetCategories,
      allocatedTotal: budget.allocatedTotal,
      remainingBalance: budget.remainingBalance,
    },
    checklist,
    audit: {
      planStatus: finalAudit.planStatus,
      overallVerdict: finalAudit.overallVerdict,
      revisionTriggered: activeAdj.hasActiveAdjustments,
      findings: finalAudit.findings,
      fixesMade: activeFixesMade,
      unresolvedWarnings: finalAudit.unresolvedWarnings,
      organizerChoices: organizerChoices.length > 0 ? organizerChoices : undefined,
    },
    engagementCurve: buildEngagementCurve(computed.schedule),
    agentTimeline: timeline,
  };
}

/**
 * Live AI Event Rescue: uses deterministic feasibility & budget exactness guardrails
 * augmented by Gemini's contextual explanations, tailored checklist updates, and budget rationale.
 */
export async function runLiveGeminiRescue(
  brief: EventBrief,
  currentPlan: EventPlan,
  disruption: DisruptionRequest,
  onProgress?: ProgressCallback
): Promise<RescueResult> {
  const ai = getAiClient();
  const timeline: AgentLogEntry[] = [];
  const emit = (entry: AgentLogEntry) => {
    timeline.push(entry);
    onProgress?.(entry);
  };

  // First compute deterministic baseline so constraints, feasibility, and math are rock solid
  const baseRescue = await runDeterministicRescue(brief, currentPlan, disruption);

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'mastermind',
    phase: 'Live disruption triage',
    status: 'running',
    summary: `Evaluating "${baseRescue.disruptionSummary}" to protect audience engagement and fixed-time commitments.`,
  });

  const rescuePrompt = [
    'Event Brief:',
    buildCompactBriefContext(brief),
    '\nDisruption:',
    JSON.stringify({ summary: baseRescue.disruptionSummary, details: disruption }, null, 2),
    '\nBaseline Adjusted Schedule (exact calculated times):',
    JSON.stringify(
      baseRescue.revisedPlan.schedule.map((s) => ({
        id: s.id,
        title: s.title,
        startTime: s.startTime,
        endTime: s.endTime,
        durationMinutes: s.durationMinutes,
        conflictWarning: s.conflictWarning,
      })),
      null,
      2
    ),
    '\nBaseline Adjusted Budget:',
    JSON.stringify(baseRescue.revisedPlan.budget, null, 2),
    `\nFeasible: ${baseRescue.feasible}. Conflict: ${baseRescue.conflictExplanation ?? 'None'}`,
    '\nTask: Refine the disruption response with short, plain change summaries (changes), punchy emergency tasks (emergencyTasks), and a 1-sentence updatedEngagementStrategy. Keep budget totals unchanged.',
  ].join('\n');

  const res = await generateWithRetry(ai, {
    model: GEMINI_MODEL,
    contents: rescuePrompt,
    config: {
      systemInstruction:
        'You are the TRIO Event Rescue team. Be brief, direct, and transparent about every trade-off.',
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          updatedEngagementStrategy: { type: Type.STRING },
          changes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                area: { type: Type.STRING },
                whatChanged: { type: Type.STRING },
                why: { type: Type.STRING },
              },
              required: ['area', 'whatChanged', 'why'],
            },
          },
          emergencyTasks: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                task: { type: Type.STRING },
                ownerRole: { type: Type.STRING },
                dueTiming: { type: Type.STRING },
              },
              required: ['task', 'ownerRole', 'dueTiming'],
            },
          },
          auditVerdict: { type: Type.STRING },
        },
        required: ['updatedEngagementStrategy', 'changes', 'emergencyTasks', 'auditVerdict'],
      },
    },
  });

  const aiData = JSON.parse((res.text ?? '{}').trim()) as {
    updatedEngagementStrategy: string;
    changes: Array<{ area: string; whatChanged: string; why: string }>;
    emergencyTasks: Array<{ task: string; ownerRole: string; dueTiming: string }>;
    auditVerdict: string;
  };

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'workhorse',
    phase: 'Schedule, budget & emergency cues updated',
    status: 'handoff',
    handoffTo: 'devils_advocate',
    summary: `Applied ${aiData.changes?.length || baseRescue.changes.length} verified adjustments and recalculated exact budget (${formatCurrency(baseRescue.revisedPlan.budget.totalBudget, brief.currency)}).`,
  });

  const validChangeAreas = new Set(['schedule', 'budget', 'checklist', 'constraints']);
  const refinedChanges: RescueChangeRecord[] =
    aiData.changes && aiData.changes.length > 0
      ? aiData.changes.map((c) => ({
          area: (validChangeAreas.has(c.area) ? c.area : 'schedule') as RescueChangeRecord['area'],
          whatChanged: c.whatChanged,
          why: c.why,
        }))
      : baseRescue.changes;

  const extraTasks: ChecklistTask[] = (aiData.emergencyTasks ?? []).map((t) => ({
    id: makeId('chk'),
    task: t.task,
    ownerRole: t.ownerRole || 'Event Lead',
    dueTiming: t.dueTiming || 'Immediately',
    category: 'Contingency',
    completed: false,
  }));

  emit({
    id: makeId('log'),
    timestamp: nowIso(),
    agent: 'devils_advocate',
    phase: baseRescue.feasible ? 'Rescue verified' : 'Conflict flagged — choices ready',
    status: 'completed',
    summary: aiData.auditVerdict || baseRescue.revisedPlan.audit.overallVerdict,
  });

  return {
    ...baseRescue,
    changes: refinedChanges,
    revisedPlan: {
      ...baseRescue.revisedPlan,
      mode: 'live',
      modelLabel: 'Live AI Agents (Gemini 4 Flash)',
      engagementStrategy: aiData.updatedEngagementStrategy || baseRescue.revisedPlan.engagementStrategy,
      checklist: [...extraTasks, ...currentPlan.checklist],
      audit: {
        ...baseRescue.revisedPlan.audit,
        overallVerdict: aiData.auditVerdict || baseRescue.revisedPlan.audit.overallVerdict,
      },
      agentTimeline: timeline,
    },
  };
}
