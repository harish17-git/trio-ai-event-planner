import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  CloudRain,
  Wallet,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  RotateCcw,
  Play,
} from 'lucide-react';
import type {
  AgentRunMode,
  DisruptionRequest,
  DisruptionType,
  EventBrief,
  EventPlan,
  RescueResult,
} from '../shared/types.ts';
import { formatCurrency, formatDuration } from '../shared/calculations.ts';

interface EventRescueViewProps {
  brief: EventBrief;
  activePlan: EventPlan | null;
  rescueResult: RescueResult | null;
  isSimulating: boolean;
  error: string | null;
  isQuotaError?: boolean;
  activeMode: AgentRunMode;
  onSimulate: (disruption: DisruptionRequest) => void;
  onSwitchToDemoAndSimulate: () => void;
  onApplyRescue: (result: RescueResult) => void;
  onDiscardRescue: () => void;
}

/**
 * Interactive day-of disruption simulator allowing organizers to preview schedule,
 * budget, and checklist rescues before applying them to the active plan.
 */
export const EventRescueView: React.FC<EventRescueViewProps> = React.memo(({
  brief,
  activePlan,
  rescueResult,
  isSimulating,
  error,
  isQuotaError,
  activeMode,
  onSimulate,
  onSwitchToDemoAndSimulate,
  onApplyRescue,
  onDiscardRescue,
}) => {
  const [disruptionType, setDisruptionType] = useState<DisruptionType>('delay');
  const [delayedItemId, setDelayedItemId] = useState<string>(
    activePlan?.schedule.find((s) => s.kind === 'program')?.id ?? ''
  );
  const [delayMinutes, setDelayMinutes] = useState<number>(25);

  const [weatherSeverity, setWeatherSeverity] = useState<'light_rain' | 'heavy_storm' | 'extreme_heat_wind'>(
    activePlan?.weatherReport?.recommendedRescueType ?? 'heavy_storm'
  );
  const [hasIndoorBackup, setHasIndoorBackup] = useState<boolean>(true);

  useEffect(() => {
    if (activePlan?.weatherReport?.recommendedRescueType) {
      setWeatherSeverity(activePlan.weatherReport.recommendedRescueType);
    }
  }, [activePlan?.planId, activePlan?.weatherReport?.recommendedRescueType]);

  const [budgetReductionType, setBudgetReductionType] = useState<'percent' | 'amount'>('percent');
  const [budgetReductionValue, setBudgetReductionValue] = useState<number>(20);
  const [customNote, setCustomNote] = useState<string>('');

  const programChoices = useMemo(
    () => (activePlan ? activePlan.schedule.filter((s) => s.kind === 'program') : []),
    [activePlan]
  );

  if (!activePlan) {
    return (
      <div className="bg-white border border-[#E6E1D9] rounded-xl p-10 text-center space-y-2">
        <h1 className="text-xl font-bold text-[#1C1917]">No active plan yet</h1>
        <p className="text-sm text-[#665E57] max-w-md mx-auto">
          Generate a plan from <strong>Event Brief</strong> first to simulate delays, weather, or budget cuts.
        </p>
      </div>
    );
  }

  const effectiveDelayedId =
    programChoices.some((p) => p.id === delayedItemId)
      ? delayedItemId
      : programChoices[0]?.id ?? '';

  const buildRequest = (appliedChoiceId?: string): DisruptionRequest => ({
    type: disruptionType,
    delayedItemId: effectiveDelayedId,
    delayMinutes,
    weatherSeverity,
    hasIndoorBackup,
    budgetReductionType,
    budgetReductionValue,
    customNote: customNote.trim() || undefined,
    appliedChoiceId,
  });

  const handleRunSimulation = () => {
    onSimulate(buildRequest());
  };

  const handleApplyChoice = (choiceId: string) => {
    onSimulate(buildRequest(choiceId));
  };

  return (
    <div className="space-y-8">
      <div className="pb-6 border-b border-[#E6E1D9]">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917] [text-wrap:balance]">
          Event Rescue
        </h1>
        <p className="mt-1.5 text-sm text-[#665E57] max-w-2xl">
          Simulate day-of disruptions and preview schedule, budget, and task updates before applying.
        </p>
      </div>

      {/* Disruption Selector & Parameters */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-5">
        <div>
          <span className="block text-xs font-semibold text-[#1C1917] mb-2.5">
            1. Disruption
          </span>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setDisruptionType('delay')}
              className={`p-4 text-left border rounded-xl transition-colors space-y-1 ${
                disruptionType === 'delay'
                  ? 'border-[#7A1F2B] bg-[#FBF2F3]/50'
                  : 'border-[#E6E1D9] hover:bg-[#FAF9F6]'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
                <Clock className="w-4 h-4 text-[#7A1F2B]" />
                Program Delay
              </div>
              <p className="text-xs text-[#665E57]">Late speaker, setup overrun, or delayed segment.</p>
            </button>

            <button
              type="button"
              onClick={() => setDisruptionType('weather')}
              className={`p-4 text-left border rounded-xl transition-colors space-y-1 ${
                disruptionType === 'weather'
                  ? 'border-[#7A1F2B] bg-[#FBF2F3]/50'
                  : 'border-[#E6E1D9] hover:bg-[#FAF9F6]'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
                <CloudRain className="w-4 h-4 text-[#7A1F2B]" />
                Outdoor Weather
              </div>
              <p className="text-xs text-[#665E57]">Rain, storms, heat, or high wind impact.</p>
            </button>

            <button
              type="button"
              onClick={() => setDisruptionType('budget_cut')}
              className={`p-4 text-left border rounded-xl transition-colors space-y-1 ${
                disruptionType === 'budget_cut'
                  ? 'border-[#7A1F2B] bg-[#FBF2F3]/50'
                  : 'border-[#E6E1D9] hover:bg-[#FAF9F6]'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
                <Wallet className="w-4 h-4 text-[#7A1F2B]" />
                Budget Cut
              </div>
              <p className="text-xs text-[#665E57]">Lost funding — rebalance to a lower cap.</p>
            </button>
          </div>
        </div>

        {/* Scenario Parameters */}
        <div className="pt-4 border-t border-[#E6E1D9] space-y-4">
          <span className="block text-xs font-semibold text-[#1C1917]">
            2. Parameters
          </span>

          {disruptionType === 'delay' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="delayedProgram" className="block text-xs font-medium text-[#1C1917] mb-1.5">
                  Affected Program
                </label>
                <select
                  id="delayedProgram"
                  value={effectiveDelayedId}
                  onChange={(e) => setDelayedItemId(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
                >
                  {programChoices.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.startTime} — {item.title} ({item.durationMinutes} min)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="delayMinutes" className="block text-xs font-medium text-[#1C1917] mb-1.5">
                  Delay Duration (minutes)
                </label>
                <input
                  id="delayMinutes"
                  type="number"
                  min={5}
                  max={180}
                  value={delayMinutes}
                  onChange={(e) => setDelayMinutes(Math.max(5, Number(e.target.value) || 5))}
                  className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
                />
              </div>
            </div>
          )}

          {disruptionType === 'weather' && (
            <div className="space-y-3">
              {(activePlan.weatherReport?.status === 'applied_live_forecast' ||
                activePlan.weatherReport?.status === 'applied_manual_scenario') &&
                activePlan.weatherReport.forecastSummary && (
                  <p className="text-xs text-[#1C1917] bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg px-3.5 py-2">
                    <strong>{activePlan.weatherReport.sourceLabel}:</strong>{' '}
                    <span className="font-mono">{activePlan.weatherReport.forecastSummary}</span>
                    {activePlan.weatherReport.recommendedRescueType
                      ? ' — severity pre-selected to match this condition.'
                      : ''}
                  </p>
                )}
              {brief.venueSetting === 'indoor' && (
                <p className="text-xs text-[#855D00] bg-[#FFF9DC] border border-[#E6E1D9] rounded-lg px-3.5 py-2">
                  Brief is Indoor — simulation models outdoor arrival/staging impact.
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="weatherSev" className="block text-xs font-medium text-[#1C1917] mb-1.5">
                    Weather Severity
                  </label>
                  <select
                    id="weatherSev"
                    value={weatherSeverity}
                    onChange={(e) =>
                      setWeatherSeverity(e.target.value as 'light_rain' | 'heavy_storm' | 'extreme_heat_wind')
                    }
                    className="w-full px-3.5 py-2.5 text-sm bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
                  >
                    <option value="light_rain">Light persistent rain / drizzle</option>
                    <option value="heavy_storm">Heavy rain / thunderstorm warning</option>
                    <option value="extreme_heat_wind">Extreme heat or high wind gusts</option>
                  </select>
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2.5 cursor-pointer text-sm text-[#1C1917]">
                    <input
                      type="checkbox"
                      checked={hasIndoorBackup}
                      onChange={(e) => setHasIndoorBackup(e.target.checked)}
                      className="w-4 h-4 accent-[#7A1F2B]"
                    />
                    Indoor backup hall / gym is available
                  </label>
                </div>
              </div>
            </div>
          )}

          {disruptionType === 'budget_cut' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <span className="block text-xs font-medium text-[#1C1917] mb-1.5">Reduction Mode</span>
                <div className="inline-flex p-1 bg-[#F3F0EB] rounded-lg w-full">
                  <button
                    type="button"
                    onClick={() => setBudgetReductionType('percent')}
                    className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md ${
                      budgetReductionType === 'percent' ? 'bg-white text-[#1C1917]' : 'text-[#665E57]'
                    }`}
                  >
                    Percentage (%)
                  </button>
                  <button
                    type="button"
                    onClick={() => setBudgetReductionType('amount')}
                    className={`flex-1 px-3 py-1.5 text-xs font-medium rounded-md ${
                      budgetReductionType === 'amount' ? 'bg-white text-[#1C1917]' : 'text-[#665E57]'
                    }`}
                  >
                    Fixed ({activePlan.budget.currency})
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="budgetCutVal" className="block text-xs font-medium text-[#1C1917] mb-1.5">
                  {budgetReductionType === 'percent'
                    ? 'Reduction Percentage (%)'
                    : `Reduction Amount (${activePlan.budget.currency})`}
                </label>
                <input
                  id="budgetCutVal"
                  type="number"
                  min={1}
                  max={budgetReductionType === 'percent' ? 85 : Math.max(10, activePlan.budget.totalBudget - 50)}
                  value={budgetReductionValue}
                  onChange={(e) => setBudgetReductionValue(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full px-3.5 py-2 text-sm font-mono tabular-nums bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
                />
              </div>

              <div className="flex flex-col justify-end">
                <div className="px-3.5 py-2 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg text-xs text-[#665E57]">
                  Current budget:{' '}
                  <span className="font-mono font-semibold text-[#1C1917] tabular-nums">
                    {formatCurrency(activePlan.budget.totalBudget, activePlan.budget.currency)}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div>
            <label htmlFor="rescueNote" className="block text-xs font-medium text-[#1C1917] mb-1.5">
              Context Note (optional)
            </label>
            <input
              id="rescueNote"
              type="text"
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="e.g., Band stuck in traffic; keynote ends at 14:30..."
              className="w-full px-3.5 py-2 text-xs bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg focus:outline-none focus:border-[#7A1F2B] focus:bg-white"
            />
          </div>

          <div className="flex items-center justify-end pt-2">
            <button
              type="button"
              disabled={isSimulating}
              onClick={handleRunSimulation}
              className="px-5 py-2.5 text-xs font-semibold text-white bg-[#7A1F2B] hover:bg-[#5F1620] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              {isSimulating ? 'Simulating...' : 'Simulate'}
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="p-4 bg-[#FBF2F3] border border-[#7A1F2B]/30 rounded-xl space-y-2.5"
        >
          <div className="flex items-start gap-2 text-[#7A1F2B]">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold">
                {isQuotaError ? 'Gemini quota exceeded' : 'Simulation failed'}
              </p>
              <p className="text-xs text-[#1C1917]">{error}</p>
            </div>
          </div>
          {activeMode === 'live' && (
            <button
              type="button"
              onClick={onSwitchToDemoAndSimulate}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] rounded-lg transition-colors whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Use Demo Mode
            </button>
          )}
        </div>
      )}

      {/* Rescue Result Diff & Choices */}
      {rescueResult && (
        <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-[#E6E1D9]">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {rescueResult.feasible ? (
                  <CheckCircle2 className="w-4 h-4 text-[#166534] shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#7A1F2B] shrink-0" />
                )}
                <h2 className="text-base font-bold text-[#1C1917]">
                  {rescueResult.feasible ? 'Rescue Plan Ready' : 'Conflict — Choose Resolution'}
                </h2>
              </div>
              <p className="text-sm text-[#665E57]">{rescueResult.disruptionSummary}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onApplyRescue(rescueResult)}
                className="px-4 py-2 text-xs font-semibold text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] rounded-lg transition-colors whitespace-nowrap"
              >
                Apply rescue
              </button>
              <button
                type="button"
                onClick={onDiscardRescue}
                className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-medium text-[#665E57] bg-white border border-[#E6E1D9] hover:text-[#1C1917] rounded-lg whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Discard
              </button>
            </div>
          </div>

          {/* Conflict Explanation + Clickable Resolution Choices */}
          {!rescueResult.feasible && rescueResult.conflictExplanation && (
            <div className="p-4 bg-[#FBF2F3] border border-[#7A1F2B]/30 rounded-xl space-y-3">
              <p className="text-xs font-semibold text-[#7A1F2B]">Constraint conflict</p>
              <p className="text-sm text-[#1C1917]">{rescueResult.conflictExplanation}</p>

              {rescueResult.choices.length > 0 && (
                <div className="pt-2 space-y-2">
                  <p className="text-xs font-semibold text-[#1C1917]">Pick a resolution:</p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {rescueResult.choices.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        disabled={isSimulating}
                        onClick={() => handleApplyChoice(choice.id)}
                        title={choice.tradeoff}
                        className="p-3.5 text-left bg-white border border-[#E6E1D9] hover:border-[#7A1F2B] rounded-lg transition-colors space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#7A1F2B]">{choice.label}</span>
                          <ArrowRight className="w-3.5 h-3.5 text-[#7A1F2B] shrink-0" />
                        </div>
                        <p className="text-xs text-[#665E57]">{choice.description}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Explicit What Changed & Why Table */}
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-[#1C1917]">
              Changes ({rescueResult.changes.length})
            </h3>
            <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg">
              {rescueResult.changes.map((chg, idx) => (
                <div key={idx} className="p-3.5 grid grid-cols-1 md:grid-cols-12 gap-2 text-xs">
                  <div className="md:col-span-2 font-semibold capitalize text-[#7A1F2B]">
                    {chg.area}
                  </div>
                  <div className="md:col-span-5 font-medium text-[#1C1917]">{chg.whatChanged}</div>
                  <div className="md:col-span-5 text-[#665E57]">{chg.why}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Preview of Revised Schedule & Budget Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <h3 className="text-sm font-semibold text-[#1C1917]">Revised Schedule</h3>
                <span className="text-xs font-mono text-[#665E57] tabular-nums">
                  {formatDuration(rescueResult.revisedPlan.totalPlannedMinutes)} ·{' '}
                  {rescueResult.revisedPlan.remainingOrOverrunMinutes >= 0
                    ? `+${rescueResult.revisedPlan.remainingOrOverrunMinutes}m`
                    : `${rescueResult.revisedPlan.remainingOrOverrunMinutes}m`}
                </span>
              </div>
              <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg text-xs">
                {rescueResult.revisedPlan.schedule.map((s) => (
                  <div key={s.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-[#7A1F2B] tabular-nums mr-2">
                        {s.startTime}–{s.endTime}
                      </span>
                      <span className="font-medium text-[#1C1917]">{s.title}</span>
                    </div>
                    <span className="font-mono text-[#665E57] tabular-nums shrink-0">
                      {s.durationMinutes}m
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-baseline justify-between">
                <h3 className="text-sm font-semibold text-[#1C1917]">Revised Budget</h3>
                <span className="text-xs font-mono font-semibold text-[#1C1917] tabular-nums">
                  {formatCurrency(
                    rescueResult.revisedPlan.budget.allocatedTotal,
                    rescueResult.revisedPlan.budget.currency
                  )}
                </span>
              </div>
              <div className="divide-y divide-[#E6E1D9] border border-[#E6E1D9] rounded-lg text-xs">
                {rescueResult.revisedPlan.budget.categories.map((cat) => (
                  <div key={cat.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <span className="text-[#1C1917]">{cat.category}</span>
                    <span className="font-mono font-semibold text-[#1C1917] tabular-nums shrink-0">
                      {formatCurrency(cat.allocatedAmount, rescueResult.revisedPlan.budget.currency)}{' '}
                      ({cat.percentage.toFixed(1)}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
});

EventRescueView.displayName = 'EventRescueView';

