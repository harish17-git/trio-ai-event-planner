import React, { useEffect, useState } from 'react';
import { RotateCcw, HelpCircle, AlertTriangle, RefreshCw, Play, Loader2 } from 'lucide-react';
import type {
  AgentLogEntry,
  AgentRole,
  AgentRunMode,
  DisruptionRequest,
  EventBrief,
  EventPlan,
  RescueResult,
  ValidationErrors,
} from './shared/types.ts';
import { validateEventBrief } from './shared/calculations.ts';
import { EMPTY_EVENT_BRIEF, SAMPLE_EVENT_BRIEF } from './shared/sampleData.ts';
import {
  fetchServerHealth,
  revisePlanAgents,
  runEventRescueAgents,
  runPlanAgents,
  TrioApiError,
  type TrioErrorCode,
} from './api/trioClient.ts';
import { EventBriefForm } from './components/EventBriefForm.tsx';
import { AgentRoomView } from './components/AgentRoomView.tsx';
import { PlanOutputView } from './components/PlanOutputView.tsx';
import { EventRescueView } from './components/EventRescueView.tsx';
import { SetupGuideModal } from './components/SetupGuideModal.tsx';

type ActiveTab = 'brief' | 'plan' | 'rescue' | 'agents';

const STORAGE_BRIEF_KEY = 'trio_event_brief_v1';
const STORAGE_PLAN_KEY = 'trio_event_plan_v1';

const VALID_TABS: ActiveTab[] = ['brief', 'plan', 'rescue', 'agents'];

const AGENT_NAMES: Record<AgentRole, string> = {
  mastermind: 'Mastermind',
  workhorse: 'Workhorse',
  devils_advocate: 'Devil’s Advocate',
};

function getInitialTabFromHash(): ActiveTab {
  try {
    const raw = window.location.hash.replace(/^#/, '') as ActiveTab;
    if (VALID_TABS.includes(raw)) {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'brief';
}

function loadSavedBrief(): EventBrief {
  try {
    const raw = localStorage.getItem(STORAGE_BRIEF_KEY);
    if (!raw) return SAMPLE_EVENT_BRIEF;
    const parsed = JSON.parse(raw) as EventBrief;
    if (parsed && typeof parsed.eventName === 'string' && Array.isArray(parsed.programs)) {
      return parsed;
    }
  } catch {
    // ignore corrupted storage
  }
  return SAMPLE_EVENT_BRIEF;
}

function loadSavedPlan(): EventPlan | null {
  try {
    const raw = localStorage.getItem(STORAGE_PLAN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EventPlan>;
    if (parsed && parsed.planId && Array.isArray(parsed.schedule) && parsed.budget && parsed.audit) {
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
    }
  } catch {
    // ignore corrupted storage
  }
  return null;
}

export default function App() {
  const [activeTab, setActiveTabState] = useState<ActiveTab>(getInitialTabFromHash);
  const [brief, setBrief] = useState<EventBrief>(loadSavedBrief);
  const [plan, setPlan] = useState<EventPlan | null>(loadSavedPlan);
  const [validationErrors, setValidationErrors] = useState<ValidationErrors>({});

  const [aiAvailable, setAiAvailable] = useState<boolean>(true);
  const [runMode, setRunMode] = useState<AgentRunMode>('live');

  const [agentTimeline, setAgentTimeline] = useState<AgentLogEntry[]>(
    () => loadSavedPlan()?.agentTimeline ?? []
  );
  const [isRunningAgents, setIsRunningAgents] = useState<boolean>(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentErrorCode, setAgentErrorCode] = useState<TrioErrorCode | null>(null);
  const [lastOperation, setLastOperation] = useState<'generate' | 'revise'>('generate');
  const [lastRevisionNote, setLastRevisionNote] = useState<string>('');

  const [rescueResult, setRescueResult] = useState<RescueResult | null>(null);
  const [isSimulatingRescue, setIsSimulatingRescue] = useState<boolean>(false);
  const [rescueError, setRescueError] = useState<string | null>(null);
  const [rescueErrorCode, setRescueErrorCode] = useState<TrioErrorCode | null>(null);
  const [lastDisruption, setLastDisruption] = useState<DisruptionRequest | null>(null);

  const [showSetupGuide, setShowSetupGuide] = useState<boolean>(false);

  // Navigate between tabs while keeping clean browser history (never resetting data or pushing Agent Room automatically)
  const navigateToTab = (tab: ActiveTab, replace = false) => {
    setActiveTabState(tab);
    try {
      const targetHash = `#${tab}`;
      if (window.location.hash !== targetHash) {
        if (replace) {
          window.history.replaceState({ tab }, '', targetHash);
        } else {
          window.history.pushState({ tab }, '', targetHash);
        }
      }
    } catch {
      // ignore history errors in sandboxed frames
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Initialize hash cleanly on first load and respond to browser Back/Forward without losing state
  useEffect(() => {
    try {
      const initial = getInitialTabFromHash();
      if (!window.location.hash) {
        window.history.replaceState({ tab: initial }, '', `#${initial}`);
      }
    } catch {
      // ignore
    }

    const handlePopState = () => {
      const next = getInitialTabFromHash();
      setActiveTabState(next);
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handlePopState);
    };
  }, []);

  // Check backend health once on load
  useEffect(() => {
    let mounted = true;
    fetchServerHealth()
      .then((health) => {
        if (!mounted) return;
        setAiAvailable(health.aiAvailable);
        if (!health.aiAvailable) {
          setRunMode('demo');
        }
      })
      .catch(() => {
        if (!mounted) return;
        setAiAvailable(false);
        setRunMode('demo');
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Persist user inputs & active plan safely so entered data is never silently lost
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_BRIEF_KEY, JSON.stringify(brief));
    } catch {
      // ignore storage quota errors
    }
  }, [brief]);

  useEffect(() => {
    try {
      if (plan) {
        localStorage.setItem(STORAGE_PLAN_KEY, JSON.stringify(plan));
      } else {
        localStorage.removeItem(STORAGE_PLAN_KEY);
      }
    } catch {
      // ignore
    }
  }, [plan]);

  const handleBriefChange = (next: EventBrief) => {
    setBrief(next);
    if (Object.keys(validationErrors).length > 0) {
      setValidationErrors(validateEventBrief(next));
    }
  };

  // Primary flow: stay on Event Brief while agents run in the background, then land directly on Event Plan.
  // Never redirect to Agent Room. If validation or generation fails, stay on current page with clear error.
  const executeGeneratePlan = async (modeOverride?: AgentRunMode) => {
    const errors = validateEventBrief(brief);
    setValidationErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (activeTab !== 'brief') {
        navigateToTab('brief');
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    const modeToUse = modeOverride ?? runMode;
    setLastOperation('generate');
    setAgentError(null);
    setAgentErrorCode(null);
    setAgentTimeline([]);
    setIsRunningAgents(true);

    try {
      const generated = await runPlanAgents(brief, modeToUse, (entry) => {
        setAgentTimeline((prev) => [...prev, entry]);
      });
      setPlan(generated);
      setRescueResult(null);
      setAgentTimeline(generated.agentTimeline);
      navigateToTab('plan');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate event plan.';
      const code: TrioErrorCode = err instanceof TrioApiError ? err.errorCode : 'unknown';
      setAgentError(msg);
      setAgentErrorCode(code);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setIsRunningAgents(false);
    }
  };

  // Revise flow: stay on Event Plan while agents collaborate in the background, then update Event Plan in place.
  const executeRevisePlan = async (instructions: string, modeOverride?: AgentRunMode) => {
    if (!plan) {
      executeGeneratePlan(modeOverride);
      return;
    }
    const errors = validateEventBrief(brief);
    setValidationErrors(errors);
    if (Object.keys(errors).length > 0) {
      navigateToTab('brief');
      return;
    }

    const modeToUse = modeOverride ?? runMode;
    setLastOperation('revise');
    setLastRevisionNote(instructions);
    setAgentError(null);
    setAgentErrorCode(null);
    setAgentTimeline([]);
    setIsRunningAgents(true);

    try {
      const revised = await revisePlanAgents(brief, plan, instructions, modeToUse, (entry) => {
        setAgentTimeline((prev) => [...prev, entry]);
      });
      setPlan(revised);
      setRescueResult(null);
      setAgentTimeline(revised.agentTimeline);
      if (activeTab !== 'plan') {
        navigateToTab('plan');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to revise event plan.';
      const code: TrioErrorCode = err instanceof TrioApiError ? err.errorCode : 'unknown';
      setAgentError(msg);
      setAgentErrorCode(code);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setIsRunningAgents(false);
    }
  };

  const handleSimulateDisruption = async (
    disruption: DisruptionRequest,
    modeOverride?: AgentRunMode
  ) => {
    if (!plan) return;
    const modeToUse = modeOverride ?? runMode;
    setLastDisruption(disruption);
    setRescueError(null);
    setRescueErrorCode(null);
    setIsSimulatingRescue(true);
    setAgentTimeline([]);

    try {
      const result = await runEventRescueAgents(brief, plan, disruption, modeToUse, (entry) => {
        setAgentTimeline((prev) => [...prev, entry]);
      });
      setRescueResult(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Disruption simulation failed.';
      const code: TrioErrorCode = err instanceof TrioApiError ? err.errorCode : 'unknown';
      setRescueError(msg);
      setRescueErrorCode(code);
    } finally {
      setIsSimulatingRescue(false);
    }
  };

  const handleSwitchToDemoAndSimulate = () => {
    setRunMode('demo');
    setRescueError(null);
    setRescueErrorCode(null);
    if (lastDisruption) {
      handleSimulateDisruption(lastDisruption, 'demo');
    }
  };

  const handleApplyRescueToActivePlan = (result: RescueResult) => {
    setPlan(result.revisedPlan);
    setAgentTimeline(result.revisedPlan.agentTimeline);
    setRescueResult(null);
    navigateToTab('plan');
  };

  const handleResetWorkspace = () => {
    setBrief(SAMPLE_EVENT_BRIEF);
    setPlan(null);
    setRescueResult(null);
    setAgentTimeline([]);
    setValidationErrors({});
    setAgentError(null);
    setRescueError(null);
    navigateToTab('brief');
  };

  const handleClearForm = () => {
    setBrief(EMPTY_EVENT_BRIEF);
    setValidationErrors({});
  };

  const handleRetryAgentRun = () => {
    if (lastOperation === 'revise' && plan) {
      executeRevisePlan(lastRevisionNote);
    } else {
      executeGeneratePlan();
    }
  };

  const handleSwitchToDemoAndRun = () => {
    setRunMode('demo');
    if (lastOperation === 'revise' && plan) {
      executeRevisePlan(lastRevisionNote, 'demo');
    } else {
      executeGeneratePlan('demo');
    }
  };

  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'brief', label: 'Event Brief' },
    { id: 'plan', label: 'Event Plan' },
    { id: 'rescue', label: 'Event Rescue' },
    { id: 'agents', label: 'Agent Room' },
  ];

  const latestProgressEntry =
    agentTimeline.length > 0 ? agentTimeline[agentTimeline.length - 1] : null;

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#1C1917]">
      {/* Clean Single-Row Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-[#7A1F2B] text-white border-b border-[#5F1620]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-15 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => navigateToTab('brief')}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD21C] rounded"
          >
            TRIO
          </button>

          {/* Zone 2: Navigation for the 4 workspace pages */}
          <nav
            aria-label="Primary workspace navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateToTab(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    isActive
                      ? 'text-[#FFD21C] border-[#FFD21C]'
                      : 'text-white/85 border-transparent hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single utility action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleResetWorkspace}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white/90 hover:text-white border border-white/25 hover:border-white/50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Bar (non-sticky to stay under mobile sticky cap) */}
      <nav
        aria-label="Mobile workspace navigation"
        className="md:hidden bg-white border-b border-[#E6E1D9] px-4 py-2 flex items-center gap-1 overflow-x-auto"
      >
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigateToTab(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                isActive ? 'bg-[#7A1F2B] text-white' : 'text-[#665E57] hover:text-[#1C1917]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Workspace Mode Toolbar */}
      <div className="bg-white border-b border-[#E6E1D9]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-[#665E57]">AI Event Command Center</span>
            <span aria-hidden="true" className="text-[#D6CFC4]">/</span>
            <div className="inline-flex items-center gap-1 p-0.5 bg-[#F3F0EB] rounded-md">
              <button
                type="button"
                disabled={!aiAvailable || isRunningAgents}
                onClick={() => {
                  setRunMode('live');
                  setAgentError(null);
                  setAgentErrorCode(null);
                  setRescueError(null);
                  setRescueErrorCode(null);
                }}
                title={
                  aiAvailable
                    ? 'Use live Gemini agents on the server'
                    : 'GEMINI_API_KEY not configured on server'
                }
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  runMode === 'live'
                    ? 'bg-white text-[#1C1917] shadow-xs'
                    : 'text-[#665E57] hover:text-[#1C1917] disabled:opacity-45'
                }`}
              >
                Live AI
              </button>
              <button
                type="button"
                disabled={isRunningAgents}
                onClick={() => {
                  setRunMode('demo');
                  setAgentError(null);
                  setAgentErrorCode(null);
                  setRescueError(null);
                  setRescueErrorCode(null);
                }}
                title="Deterministic local planner — no API calls"
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  runMode === 'demo'
                    ? 'bg-white text-[#1C1917] shadow-xs'
                    : 'text-[#665E57] hover:text-[#1C1917] disabled:opacity-45'
                }`}
              >
                Demo Mode
              </button>
            </div>
            {!aiAvailable && (
              <span className="text-[#855D00]">Live AI unavailable — Demo Mode</span>
            )}
          </div>

          {plan && !isRunningAgents && (
            <span className="text-[#665E57] font-mono tabular-nums">
              {plan.schedule.length} blocks · Rev {plan.revisionCount}
            </span>
          )}
        </div>
      </div>

      {/* Main Content Container */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Compact In-Place Background Collaboration Progress Indicator */}
        {isRunningAgents && (
          <div
            role="status"
            aria-live="polite"
            className="bg-[#FFF9DC] border border-[#E6E1D9] rounded-xl px-4 py-3 flex items-center gap-2.5 text-xs"
          >
            <Loader2 className="w-4 h-4 text-[#7A1F2B] animate-spin shrink-0" />
            <div className="min-w-0">
              <p className="font-semibold text-[#1C1917]">
                {lastOperation === 'revise' ? 'Revising plan...' : 'Building plan...'}
              </p>
              <p className="text-[#665E57] truncate">
                {latestProgressEntry
                  ? `${AGENT_NAMES[latestProgressEntry.agent]}: ${latestProgressEntry.phase}`
                  : 'Running Mastermind, Workhorse, and Devil’s Advocate...'}
              </p>
            </div>
          </div>
        )}

        {/* In-Place Error Banner (stays on current page, never redirects to empty plan or Agent Room) */}
        {agentError && !isRunningAgents && activeTab !== 'agents' && (
          <div
            role="alert"
            className="p-4 sm:p-5 bg-[#FBF2F3] border border-[#7A1F2B]/30 rounded-xl space-y-3"
          >
            <div className="flex items-start gap-2.5 text-[#7A1F2B]">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <div className="space-y-1">
                <p className="text-sm font-semibold">
                  {agentErrorCode === 'quota_exceeded'
                    ? 'Gemini quota exceeded'
                    : lastOperation === 'revise'
                      ? 'Revision failed'
                      : 'Plan generation failed'}
                </p>
                <p className="text-xs leading-relaxed text-[#1C1917]">{agentError}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {runMode === 'live' && (
                <button
                  type="button"
                  onClick={handleSwitchToDemoAndRun}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] rounded-lg transition-colors whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5" />
                  Use Demo Mode
                </button>
              )}
              <button
                type="button"
                onClick={handleRetryAgentRun}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  agentErrorCode === 'quota_exceeded' && runMode === 'live'
                    ? 'text-[#7A1F2B] bg-white border border-[#7A1F2B]/30 hover:bg-[#F3F0EB]'
                    : 'text-white bg-[#7A1F2B] hover:bg-[#5F1620]'
                }`}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          </div>
        )}

        {activeTab === 'brief' && (
          <EventBriefForm
            brief={brief}
            errors={validationErrors}
            isGenerating={isRunningAgents}
            progressLabel={
              latestProgressEntry
                ? `${AGENT_NAMES[latestProgressEntry.agent]}: ${latestProgressEntry.phase}...`
                : 'Building plan...'
            }
            onChange={handleBriefChange}
            onGenerate={() => executeGeneratePlan()}
            onLoadSample={() => {
              setBrief(SAMPLE_EVENT_BRIEF);
              setValidationErrors({});
            }}
            onClearAll={handleClearForm}
          />
        )}

        {activeTab === 'plan' && (
          <PlanOutputView
            brief={brief}
            plan={plan}
            isRevising={isRunningAgents}
            onUpdatePlan={(next) => setPlan(next)}
            onRevisePlan={(notes) => executeRevisePlan(notes)}
          />
        )}

        {activeTab === 'rescue' && (
          <EventRescueView
            brief={brief}
            activePlan={plan}
            rescueResult={rescueResult}
            isSimulating={isSimulatingRescue}
            error={rescueError}
            isQuotaError={rescueErrorCode === 'quota_exceeded'}
            activeMode={runMode}
            onSimulate={handleSimulateDisruption}
            onSwitchToDemoAndSimulate={handleSwitchToDemoAndSimulate}
            onApplyRescue={handleApplyRescueToActivePlan}
            onDiscardRescue={() => setRescueResult(null)}
          />
        )}

        {activeTab === 'agents' && (
          <AgentRoomView
            timeline={agentTimeline}
            isRunning={isRunningAgents}
            error={agentError}
            activeMode={runMode}
            onRetry={handleRetryAgentRun}
            onSwitchToDemoAndRun={handleSwitchToDemoAndRun}
          />
        )}
      </main>

      {/* Quiet Footer with Setup & Environment Guide */}
      <footer className="border-t border-[#E6E1D9] bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#665E57]">
          <span>TRIO</span>
          <button
            type="button"
            onClick={() => setShowSetupGuide(true)}
            className="inline-flex items-center gap-1.5 text-[#7A1F2B] hover:underline font-medium w-fit"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            Setup notes
          </button>
        </div>
      </footer>

      <SetupGuideModal
        open={showSetupGuide}
        aiAvailable={aiAvailable}
        onClose={() => setShowSetupGuide(false)}
      />
    </div>
  );
}
