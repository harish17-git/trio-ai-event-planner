import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HelpCircle, AlertTriangle, RefreshCw, Play, Loader2 } from 'lucide-react';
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
import { DEFAULT_DEBOUNCE_MS } from './shared/constants.ts';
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
import {
  getInitialTabFromHash,
  loadSavedBrief,
  loadSavedPlan,
  saveBriefToStorage,
  savePlanToStorage,
  type ActiveTab,
} from './utils/storage.ts';
import { useDebouncedCallback } from './hooks/useDebouncedCallback.ts';
import { AppHeader } from './components/AppHeader.tsx';
import { EventBriefForm } from './components/EventBriefForm.tsx';
import { ViewLoadingFallback } from './components/ViewLoadingFallback.tsx';

// Code-split secondary workspace views and modal for faster initial load
const PlanOutputView = lazy(() =>
  import('./components/PlanOutputView.tsx').then((m) => ({ default: m.PlanOutputView }))
);
const EventRescueView = lazy(() =>
  import('./components/EventRescueView.tsx').then((m) => ({ default: m.EventRescueView }))
);
const AgentRoomView = lazy(() =>
  import('./components/AgentRoomView.tsx').then((m) => ({ default: m.AgentRoomView }))
);
const SetupGuideModal = lazy(() =>
  import('./components/SetupGuideModal.tsx').then((m) => ({ default: m.SetupGuideModal }))
);

const AGENT_NAMES: Record<AgentRole, string> = {
  mastermind: 'Mastermind',
  workhorse: 'Workhorse',
  devils_advocate: 'Devil’s Advocate',
};

/**
 * Root TRIO workspace managing Event Brief, Event Plan, Event Rescue, and Agent Room.
 */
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

  const agentAbortRef = useRef<AbortController | null>(null);
  const rescueAbortRef = useRef<AbortController | null>(null);
  const hasValidationErrorsRef = useRef(false);

  useEffect(() => {
    hasValidationErrorsRef.current = Object.keys(validationErrors).length > 0;
  }, [validationErrors]);

  const navigateToTab = useCallback((tab: ActiveTab, replace = false) => {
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
      // Ignore history errors in sandboxed frames
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    try {
      const initial = getInitialTabFromHash();
      if (!window.location.hash) {
        window.history.replaceState({ tab: initial }, '', `#${initial}`);
      }
    } catch {
      // Ignore restricted history APIs
    }

    const handlePopState = () => {
      setActiveTabState(getInitialTabFromHash());
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handlePopState);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchServerHealth(controller.signal)
      .then((health) => {
        if (controller.signal.aborted) return;
        setAiAvailable(health.aiAvailable);
        if (!health.aiAvailable) {
          setRunMode('demo');
        }
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setAiAvailable(false);
        setRunMode('demo');
      });

    return () => {
      controller.abort();
      agentAbortRef.current?.abort();
      rescueAbortRef.current?.abort();
    };
  }, []);

  // Debounce localStorage writes and live re-validation during rapid typing (300ms)
  const debouncedPersistAndValidate = useDebouncedCallback((nextBrief: EventBrief) => {
    saveBriefToStorage(nextBrief);
    if (hasValidationErrorsRef.current) {
      setValidationErrors(validateEventBrief(nextBrief));
    }
  }, DEFAULT_DEBOUNCE_MS);

  useEffect(() => {
    savePlanToStorage(plan);
  }, [plan]);

  const handleBriefChange = useCallback(
    (next: EventBrief) => {
      setBrief(next);
      debouncedPersistAndValidate(next);
    },
    [debouncedPersistAndValidate]
  );

  const executeGeneratePlan = useCallback(
    async (modeOverride?: AgentRunMode) => {
      if (isRunningAgents) return;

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

      saveBriefToStorage(brief);
      agentAbortRef.current?.abort();
      const controller = new AbortController();
      agentAbortRef.current = controller;

      const modeToUse = modeOverride ?? runMode;
      setLastOperation('generate');
      setAgentError(null);
      setAgentErrorCode(null);
      setAgentTimeline([]);
      setIsRunningAgents(true);

      try {
        const generated = await runPlanAgents(
          brief,
          modeToUse,
          (entry) => {
            if (!controller.signal.aborted) {
              setAgentTimeline((prev) => [...prev, entry]);
            }
          },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setPlan(generated);
        setRescueResult(null);
        setAgentTimeline(generated.agentTimeline);
        navigateToTab('plan');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Failed to generate event plan.';
        const code: TrioErrorCode = err instanceof TrioApiError ? err.errorCode : 'unknown';
        setAgentError(msg);
        setAgentErrorCode(code);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } finally {
        if (agentAbortRef.current === controller) {
          setIsRunningAgents(false);
        }
      }
    },
    [activeTab, brief, isRunningAgents, navigateToTab, runMode]
  );

  const executeRevisePlan = useCallback(
    async (instructions: string, modeOverride?: AgentRunMode) => {
      if (isRunningAgents) return;
      if (!plan) {
        void executeGeneratePlan(modeOverride);
        return;
      }

      const errors = validateEventBrief(brief);
      setValidationErrors(errors);
      if (Object.keys(errors).length > 0) {
        navigateToTab('brief');
        return;
      }

      agentAbortRef.current?.abort();
      const controller = new AbortController();
      agentAbortRef.current = controller;

      const modeToUse = modeOverride ?? runMode;
      setLastOperation('revise');
      setLastRevisionNote(instructions);
      setAgentError(null);
      setAgentErrorCode(null);
      setAgentTimeline([]);
      setIsRunningAgents(true);

      try {
        const revised = await revisePlanAgents(
          brief,
          plan,
          instructions,
          modeToUse,
          (entry) => {
            if (!controller.signal.aborted) {
              setAgentTimeline((prev) => [...prev, entry]);
            }
          },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setPlan(revised);
        setRescueResult(null);
        setAgentTimeline(revised.agentTimeline);
        if (activeTab !== 'plan') {
          navigateToTab('plan');
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Failed to revise event plan.';
        const code: TrioErrorCode = err instanceof TrioApiError ? err.errorCode : 'unknown';
        setAgentError(msg);
        setAgentErrorCode(code);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } finally {
        if (agentAbortRef.current === controller) {
          setIsRunningAgents(false);
        }
      }
    },
    [activeTab, brief, executeGeneratePlan, isRunningAgents, navigateToTab, plan, runMode]
  );

  const handleSimulateDisruption = useCallback(
    async (disruption: DisruptionRequest, modeOverride?: AgentRunMode) => {
      if (!plan || isSimulatingRescue) return;

      rescueAbortRef.current?.abort();
      const controller = new AbortController();
      rescueAbortRef.current = controller;

      const modeToUse = modeOverride ?? runMode;
      setLastDisruption(disruption);
      setRescueError(null);
      setRescueErrorCode(null);
      setIsSimulatingRescue(true);
      setAgentTimeline([]);

      try {
        const result = await runEventRescueAgents(
          brief,
          plan,
          disruption,
          modeToUse,
          (entry) => {
            if (!controller.signal.aborted) {
              setAgentTimeline((prev) => [...prev, entry]);
            }
          },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setRescueResult(result);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : 'Disruption simulation failed.';
        const code: TrioErrorCode = err instanceof TrioApiError ? err.errorCode : 'unknown';
        setRescueError(msg);
        setRescueErrorCode(code);
      } finally {
        if (rescueAbortRef.current === controller) {
          setIsSimulatingRescue(false);
        }
      }
    },
    [brief, isSimulatingRescue, plan, runMode]
  );

  const handleSelectMode = useCallback((mode: AgentRunMode) => {
    setRunMode(mode);
    setAgentError(null);
    setAgentErrorCode(null);
    setRescueError(null);
    setRescueErrorCode(null);
  }, []);

  const handleSwitchToDemoAndSimulate = useCallback(() => {
    setRunMode('demo');
    setRescueError(null);
    setRescueErrorCode(null);
    if (lastDisruption) {
      void handleSimulateDisruption(lastDisruption, 'demo');
    }
  }, [handleSimulateDisruption, lastDisruption]);

  const handleApplyRescueToActivePlan = useCallback(
    (result: RescueResult) => {
      setPlan(result.revisedPlan);
      setAgentTimeline(result.revisedPlan.agentTimeline);
      setRescueResult(null);
      navigateToTab('plan');
    },
    [navigateToTab]
  );

  const handleResetWorkspace = useCallback(() => {
    agentAbortRef.current?.abort();
    rescueAbortRef.current?.abort();
    setBrief(SAMPLE_EVENT_BRIEF);
    saveBriefToStorage(SAMPLE_EVENT_BRIEF);
    setPlan(null);
    setRescueResult(null);
    setAgentTimeline([]);
    setValidationErrors({});
    setAgentError(null);
    setRescueError(null);
    navigateToTab('brief');
  }, [navigateToTab]);

  const handleLoadSample = useCallback(() => {
    setBrief(SAMPLE_EVENT_BRIEF);
    saveBriefToStorage(SAMPLE_EVENT_BRIEF);
    setValidationErrors({});
  }, []);

  const handleClearForm = useCallback(() => {
    setBrief(EMPTY_EVENT_BRIEF);
    saveBriefToStorage(EMPTY_EVENT_BRIEF);
    setValidationErrors({});
  }, []);

  const handleRetryAgentRun = useCallback(() => {
    if (lastOperation === 'revise' && plan) {
      void executeRevisePlan(lastRevisionNote);
    } else {
      void executeGeneratePlan();
    }
  }, [executeGeneratePlan, executeRevisePlan, lastOperation, lastRevisionNote, plan]);

  const handleSwitchToDemoAndRun = useCallback(() => {
    setRunMode('demo');
    if (lastOperation === 'revise' && plan) {
      void executeRevisePlan(lastRevisionNote, 'demo');
    } else {
      void executeGeneratePlan('demo');
    }
  }, [executeGeneratePlan, executeRevisePlan, lastOperation, lastRevisionNote, plan]);

  const handleDiscardRescue = useCallback(() => setRescueResult(null), []);
  const handleCloseSetupGuide = useCallback(() => setShowSetupGuide(false), []);

  const planSummary = useMemo(
    () => (plan ? { blockCount: plan.schedule.length, revisionCount: plan.revisionCount } : null),
    [plan]
  );

  const latestProgressEntry =
    agentTimeline.length > 0 ? agentTimeline[agentTimeline.length - 1] : null;
  const progressLabel = latestProgressEntry
    ? `${AGENT_NAMES[latestProgressEntry.agent]}: ${latestProgressEntry.phase}...`
    : 'Building plan...';

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] text-[#1C1917]">
      <AppHeader
        activeTab={activeTab}
        aiAvailable={aiAvailable}
        runMode={runMode}
        isRunningAgents={isRunningAgents}
        planSummary={planSummary}
        onNavigate={navigateToTab}
        onSelectMode={handleSelectMode}
        onReset={handleResetWorkspace}
      />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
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
            progressLabel={progressLabel}
            onChange={handleBriefChange}
            onGenerate={executeGeneratePlan}
            onLoadSample={handleLoadSample}
            onClearAll={handleClearForm}
          />
        )}

        {activeTab === 'plan' && (
          <Suspense fallback={<ViewLoadingFallback label="Loading Event Plan..." />}>
            <PlanOutputView
              brief={brief}
              plan={plan}
              isRevising={isRunningAgents}
              onUpdatePlan={setPlan}
              onRevisePlan={executeRevisePlan}
            />
          </Suspense>
        )}

        {activeTab === 'rescue' && (
          <Suspense fallback={<ViewLoadingFallback label="Loading Event Rescue..." />}>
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
              onDiscardRescue={handleDiscardRescue}
            />
          </Suspense>
        )}

        {activeTab === 'agents' && (
          <Suspense fallback={<ViewLoadingFallback label="Loading Agent Room..." />}>
            <AgentRoomView
              timeline={agentTimeline}
              isRunning={isRunningAgents}
              error={agentError}
              activeMode={runMode}
              onRetry={handleRetryAgentRun}
              onSwitchToDemoAndRun={handleSwitchToDemoAndRun}
            />
          </Suspense>
        )}
      </main>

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

      {showSetupGuide && (
        <Suspense fallback={null}>
          <SetupGuideModal
            open={showSetupGuide}
            aiAvailable={aiAvailable}
            onClose={handleCloseSetupGuide}
          />
        </Suspense>
      )}
    </div>
  );
}
