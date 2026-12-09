export type VenueSetting = 'indoor' | 'outdoor';
export type EnergyLevel = 'low' | 'medium' | 'high';
export type PriorityLevel = 'essential' | 'high' | 'medium' | 'optional';
export type AgentRole = 'mastermind' | 'workhorse' | 'devils_advocate';
export type AgentRunMode = 'live' | 'demo';

export interface ProgramItemInput {
  id: string;
  title: string;
  category: string;
  durationMinutes: number;
  priority: PriorityLevel;
  energyLevel: EnergyLevel;
  fixedStartTime?: string; // Optional HH:MM 24h constraint
  notes?: string;
}

export interface BreakItemInput {
  id: string;
  title: string;
  kind: 'break' | 'meal';
  durationMinutes: number;
  preferredTime?: string; // Optional HH:MM
}

export interface WeatherContext {
  enabled: boolean;
  source: 'none' | 'live_forecast' | 'manual';
  status: 'idle' | 'loading' | 'loaded' | 'unavailable' | 'manual';
  locationMatched?: string;
  requestedLocation?: string;
  forecastDate?: string; // YYYY-MM-DD actually returned by the weather service
  weatherCode?: number;
  conditionLabel?: string;
  summary?: string;
  tempMinC?: number;
  tempMaxC?: number;
  precipitationProbability?: number;
  precipitationMm?: number;
  windMaxKmh?: number;
  manualScenario?: string;
  errorMessage?: string;
  checkedAt?: string;
}

export interface EventBrief {
  eventName: string;
  eventType: string;
  venueSetting: VenueSetting;
  venueLocation: string;
  eventDate: string; // YYYY-MM-DD
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  audienceType: string;
  audienceSize: number;
  desiredMood: string;
  totalBudget: number;
  currency: string;
  programs: ProgramItemInput[];
  breaks: BreakItemInput[];
  notes: string;
  restrictions: string;
  preferences: string;
  transitionBufferMinutes: number;
  weather: WeatherContext;
}

export interface ScheduledItem {
  id: string;
  sourceId: string;
  title: string;
  category: string;
  kind: 'program' | 'break' | 'meal';
  startTime: string; // HH:MM
  endTime: string; // HH:MM
  durationMinutes: number;
  originalDurationMinutes?: number; // Preserved whenever revised/trimmed
  priority: PriorityLevel;
  energyLevel: EnergyLevel;
  fixedStartTime?: string; // Hard fixed start constraint
  preferredStartTime?: string; // Soft preferred time (e.g., breaks/meals)
  placementRationale: string;
  predictedEngagement: number; // 0-100 estimated prediction
  transitionAfterMinutes: number;
  conflictWarning?: string;
}

export interface PlanProposedChange {
  id: string;
  itemId?: string;
  title: string;
  changeType: 'duration_reduction' | 'buffer_adjustment' | 'reorder';
  originalValue: string;
  newValue: string;
  minutesSaved: number;
  constraintReason: string;
  reason: string;
}

export interface FeasibleScheduleAlternative {
  id: string;
  label: string;
  summary: string;
  tradeoff: string;
  bufferMinutesUsed: number;
  droppedItemTitle?: string;
  keptSegmentCount: number;
  totalMinutesTrimmed: number;
  preservesAllRemainingOriginalDurations: boolean;
  schedule: ScheduledItem[];
  programAndBreakMinutes: number;
  transitionMinutesTotal: number;
  idleGapMinutes?: number;
  totalPlannedMinutes: number;
  availableWindowMinutes: number;
  remainingOrOverrunMinutes: number;
  unusedWindowMinutes?: number;
  unusedWindowExplanation?: string;
  overlapMinutesTotal: number;
  curfewTime?: string;
  curfewOverrunMinutes: number;
  windowOverrunMinutes?: number;
  remainingAdjustments: PlanProposedChange[];
  isApplied?: boolean;
}

export interface BudgetCategoryItem {
  id: string;
  category: string;
  allocatedAmount: number;
  percentage: number;
  rationale: string;
}

export interface ChecklistTask {
  id: string;
  task: string;
  ownerRole: string;
  dueTiming: string;
  category: 'Logistics' | 'Stage & AV' | 'Audience & Program' | 'Budget & Vendors' | 'Contingency';
  completed: boolean;
}

export interface AuditFinding {
  id: string;
  severity: 'critical' | 'warning' | 'suggestion';
  area: 'timing' | 'transitions' | 'budget' | 'energy' | 'tasks' | 'constraints' | 'weather';
  issue: string;
  recommendation: string;
  status: 'fixed' | 'unresolved' | 'noted';
  resolutionNote?: string;
}

export interface AgentLogEntry {
  id: string;
  timestamp: string;
  agent: AgentRole;
  phase: string;
  status: 'running' | 'completed' | 'handoff' | 'failed';
  summary: string;
  details?: string[];
  handoffTo?: AgentRole;
}

export interface EngagementPoint {
  itemId: string;
  title: string;
  timeLabel: string;
  startMinute: number;
  endMinute: number;
  predictedScore: number; // 0-100
  energyLevel: EnergyLevel;
  kind: 'program' | 'break' | 'meal';
}

export interface WeatherAdjustment {
  id: string;
  area: 'schedule' | 'venue_setup' | 'contingency' | 'budget' | 'event_rescue';
  triggerCondition: string;
  changeMade: string;
  rationale: string;
}

export interface WeatherPlanReport {
  status:
    | 'not_requested'
    | 'applied_live_forecast'
    | 'applied_manual_scenario'
    | 'unavailable_or_stale';
  sourceLabel: string;
  forecastLocation?: string;
  forecastDate?: string;
  forecastSummary?: string;
  riskLevel: 'none' | 'low' | 'moderate' | 'high';
  statusNotice: string;
  adjustments: WeatherAdjustment[];
  fixedConstraintConflict?: string;
  recommendedRescueType?: 'light_rain' | 'heavy_storm' | 'extreme_heat_wind';
}

export interface EventPlan {
  planId: string;
  generatedAt: string;
  mode: AgentRunMode;
  modelLabel: string;
  venueSetting: VenueSetting;
  revisionCount: number;
  engagementStrategy: string;
  schedule: ScheduledItem[];
  programAndBreakMinutes: number;
  transitionMinutesTotal: number;
  idleGapMinutes?: number;
  totalPlannedMinutes: number;
  availableWindowMinutes: number;
  remainingOrOverrunMinutes: number; // positive = remaining before event window end, negative = overrun
  unusedWindowMinutes?: number; // time between last item end and event window end
  unusedWindowExplanation?: string;
  overlapMinutesTotal: number;
  curfewTime?: string; // Separate strict noise/campus curfew time if specified (e.g. 18:00 inside 14:00-18:30 window)
  curfewOverrunMinutes: number;
  windowOverrunMinutes?: number;
  proposedChanges: PlanProposedChange[];
  feasibleAlternatives?: FeasibleScheduleAlternative[]; // Verified feasible alternatives with full computed schedules
  feasibleChoices?: RescueChoiceOption[]; // Backwards-compatible summary choices
  weatherReport: WeatherPlanReport;
  budget: {
    currency: string;
    totalBudget: number;
    categories: BudgetCategoryItem[];
    allocatedTotal: number;
    remainingBalance: number;
  };
  checklist: ChecklistTask[];
  audit: {
    planStatus: 'ready' | 'ready_with_warnings' | 'action_required';
    overallVerdict: string;
    revisionTriggered: boolean;
    findings: AuditFinding[];
    fixesMade: string[];
    unresolvedWarnings: string[];
    organizerChoices?: RescueChoiceOption[];
  };
  engagementCurve: EngagementPoint[];
  agentTimeline: AgentLogEntry[];
}

export type DisruptionType = 'delay' | 'weather' | 'budget_cut';

export interface DisruptionRequest {
  type: DisruptionType;
  // Delay fields
  delayedItemId?: string;
  delayMinutes?: number;
  // Weather fields
  weatherSeverity?: 'light_rain' | 'heavy_storm' | 'extreme_heat_wind';
  hasIndoorBackup?: boolean;
  indoorBackupCapacityNote?: string;
  // Budget cut fields
  budgetReductionType?: 'percent' | 'amount';
  budgetReductionValue?: number;
  // Optional organizer note
  customNote?: string;
  // Optional choice applied when resolving an infeasible conflict
  appliedChoiceId?: string;
}

export interface RescueChangeRecord {
  area: 'schedule' | 'budget' | 'checklist' | 'constraints';
  whatChanged: string;
  why: string;
}

export interface RescueChoiceOption {
  id: string;
  label: string;
  description: string;
  tradeoff: string;
  actionType:
    | 'extend_end_time'
    | 'trim_flexible'
    | 'drop_optional'
    | 'relax_fixed'
    | 'keep_indoor_condensed'
    | 'tighten_buffers'
    | 'restore_original';
  actionPayload?: Record<string, string | number | boolean>;
}

export interface RescueResult {
  disruptionSummary: string;
  feasible: boolean;
  conflictExplanation?: string;
  choices: RescueChoiceOption[];
  changes: RescueChangeRecord[];
  revisedPlan: EventPlan;
  updatedBriefOverrides?: Partial<Pick<EventBrief, 'endTime' | 'totalBudget' | 'venueSetting'>>;
}

export interface ValidationErrors {
  [field: string]: string;
}
