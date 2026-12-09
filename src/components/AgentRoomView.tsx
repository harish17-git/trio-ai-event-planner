import React from 'react';
import { ArrowRight, AlertTriangle, RefreshCw, Play } from 'lucide-react';
import type { AgentLogEntry, AgentRole, AgentRunMode } from '../shared/types.ts';

interface AgentRoomViewProps {
  timeline: AgentLogEntry[];
  isRunning: boolean;
  error: string | null;
  activeMode: AgentRunMode;
  onRetry: () => void;
  onSwitchToDemoAndRun: () => void;
}

const AGENT_META: Record<
  AgentRole,
  { name: string; roleTitle: string; responsibility: string }
> = {
  mastermind: {
    name: 'Mastermind',
    roleTitle: 'Pacing & Engagement',
    responsibility: 'Orders programs for energy contrast and fixed slots.',
  },
  workhorse: {
    name: 'Workhorse',
    roleTitle: 'Schedule, Budget & Ops',
    responsibility: 'Builds timestamps, exact budget split, and prep tasks.',
  },
  devils_advocate: {
    name: 'Devil’s Advocate',
    roleTitle: 'Constraint Auditor',
    responsibility: 'Flags timing conflicts, tight buffers, and pacing risks.',
  },
};

function formatClock(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

/** Displays agent roles, current collaboration status, and the chronological handoff timeline. */
export const AgentRoomView: React.FC<AgentRoomViewProps> = React.memo(
  ({ timeline, isRunning, error, activeMode, onRetry, onSwitchToDemoAndRun }) => {
    const roles: AgentRole[] = ['mastermind', 'workhorse', 'devils_advocate'];

  const getLatestForAgent = (role: AgentRole): AgentLogEntry | undefined => {
    for (let i = timeline.length - 1; i >= 0; i--) {
      if (timeline[i].agent === role) return timeline[i];
    }
    return undefined;
  };

  return (
    <div className="space-y-8">
      <div className="pb-6 border-b border-[#E6E1D9]">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#1C1917] [text-wrap:balance]">
          Agent Room
        </h1>
        <p className="mt-1.5 text-sm text-[#665E57] max-w-2xl">
          Inspect agent roles, handoffs, and run logs.
        </p>
      </div>

      {/* Error State with Explicit Retry / Demo Choice */}
      {error && (
        <div
          role="alert"
          className="p-5 bg-[#FBF2F3] border border-[#7A1F2B]/30 rounded-xl space-y-3"
        >
          <div className="flex items-start gap-2.5 text-[#7A1F2B]">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">Agent run failed</p>
              <p className="text-xs leading-relaxed">{error}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#7A1F2B] hover:bg-[#5F1620] rounded-lg transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
            {activeMode === 'live' && (
              <button
                type="button"
                onClick={onSwitchToDemoAndRun}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#1C1917] bg-[#FFD21C] hover:bg-[#f2c407] rounded-lg transition-colors whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                Use Demo Mode
              </button>
            )}
          </div>
        </div>
      )}

      {/* Three Collaborating Agents Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {roles.map((role, index) => {
          const meta = AGENT_META[role];
          const latest = getLatestForAgent(role);
          const isCurrentlyActive = isRunning && latest?.status === 'running';

          let statusText = 'Idle';
          let statusTone = 'text-[#665E57]';
          if (isCurrentlyActive) {
            statusText = 'Working';
            statusTone = 'text-[#7A1F2B] font-semibold';
          } else if (latest?.status === 'handoff') {
            statusText = `→ ${AGENT_META[latest.handoffTo ?? 'workhorse'].name}`;
            statusTone = 'text-[#855D00] font-medium';
          } else if (latest?.status === 'completed') {
            statusText = 'Done';
            statusTone = 'text-[#166534] font-medium';
          } else if (latest?.status === 'failed') {
            statusText = 'Failed';
            statusTone = 'text-[#7A1F2B] font-semibold';
          } else if (isRunning && timeline.length > 0 && !latest) {
            statusText = 'Waiting';
          }

          return (
            <div
              key={role}
              className={`bg-white border rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors ${
                isCurrentlyActive ? 'border-[#7A1F2B] bg-[#FBF2F3]/30' : 'border-[#E6E1D9]'
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-mono text-[#665E57]">0{index + 1}</span>
                  <span className={`text-xs ${statusTone}`}>{statusText}</span>
                </div>
                <div>
                  <h2 className="text-lg font-bold text-[#1C1917]">{meta.name}</h2>
                  <p className="text-xs font-medium text-[#7A1F2B]">{meta.roleTitle}</p>
                </div>
                <p className="text-xs text-[#665E57] leading-relaxed">{meta.responsibility}</p>
              </div>

              <div className="pt-3 border-t border-[#E6E1D9] text-xs">
                {latest ? (
                  <div className="space-y-1">
                    <p className="font-medium text-[#1C1917]">{latest.phase}</p>
                    <p className="text-[#665E57] leading-relaxed">{latest.summary}</p>
                  </div>
                ) : (
                  <p className="text-[#665E57]">Ready for next run.</p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Activity & Handoff Timeline */}
      <section className="bg-white border border-[#E6E1D9] rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-[#E6E1D9]">
          <h2 className="text-base font-semibold text-[#1C1917]">Activity Log</h2>
          <span className="text-xs text-[#665E57] font-mono tabular-nums">
            {timeline.length} step{timeline.length === 1 ? '' : 's'}
          </span>
        </div>

        {timeline.length === 0 ? (
          <div className="py-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-[#1C1917]">No runs yet</p>
            <p className="text-xs text-[#665E57]">
              Generate a plan from <strong>Event Brief</strong> to view handoffs here.
            </p>
          </div>
        ) : (
          <ol className="divide-y divide-[#E6E1D9]">
            {timeline.map((entry) => {
              const agentInfo = AGENT_META[entry.agent];
              return (
                <li key={entry.id} className="py-3.5 first:pt-1 last:pb-1 space-y-1.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#1C1917]">{agentInfo.name}</span>
                      <span aria-hidden="true" className="text-[#665E57]">·</span>
                      <span className="font-medium text-[#7A1F2B]">{entry.phase}</span>
                      {entry.handoffTo && (
                        <>
                          <span aria-hidden="true" className="text-[#665E57]">·</span>
                          <span className="inline-flex items-center gap-1 text-[#855D00] font-medium">
                            <ArrowRight className="w-3 h-3" /> {AGENT_META[entry.handoffTo].name}
                          </span>
                        </>
                      )}
                    </div>
                    <span className="font-mono text-[#665E57] tabular-nums">
                      {formatClock(entry.timestamp)}
                    </span>
                  </div>

                  <p className="text-sm text-[#1C1917] leading-relaxed">{entry.summary}</p>

                  {entry.details && entry.details.length > 0 && (
                    <details className="pt-1 text-xs text-[#665E57]">
                      <summary className="cursor-pointer font-medium text-[#7A1F2B] hover:underline select-none">
                        Details ({entry.details.length})
                      </summary>
                      <ul className="mt-1.5 space-y-1 list-disc list-inside">
                        {entry.details.map((d, idx) => (
                          <li key={idx}>{d}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
});

AgentRoomView.displayName = 'AgentRoomView';
