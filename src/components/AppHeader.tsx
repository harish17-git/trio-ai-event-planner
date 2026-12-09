import React from 'react';
import { RotateCcw } from 'lucide-react';
import type { AgentRunMode } from '../shared/types.ts';
import type { ActiveTab } from '../utils/storage.ts';

const NAV_ITEMS: ReadonlyArray<{ id: ActiveTab; label: string }> = [
  { id: 'brief', label: 'Event Brief' },
  { id: 'plan', label: 'Event Plan' },
  { id: 'rescue', label: 'Event Rescue' },
  { id: 'agents', label: 'Agent Room' },
];

interface AppHeaderProps {
  activeTab: ActiveTab;
  aiAvailable: boolean;
  runMode: AgentRunMode;
  isRunningAgents: boolean;
  planSummary?: { blockCount: number; revisionCount: number } | null;
  onNavigate: (tab: ActiveTab) => void;
  onSelectMode: (mode: AgentRunMode) => void;
  onReset: () => void;
}

/**
 * Memoized workspace header, mobile navigation bar, and Live AI / Demo Mode toolbar.
 */
export const AppHeader: React.FC<AppHeaderProps> = React.memo(
  ({
    activeTab,
    aiAvailable,
    runMode,
    isRunningAgents,
    planSummary,
    onNavigate,
    onSelectMode,
    onReset,
  }) => (
    <>
      <header className="sticky top-0 z-30 bg-[#7A1F2B] text-white border-b border-[#5F1620]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-15 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => onNavigate('brief')}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD21C] rounded"
          >
            TRIO
          </button>

          <nav
            aria-label="Primary workspace navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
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

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white/90 hover:text-white border border-white/25 hover:border-white/50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>
        </div>
      </header>

      <nav
        aria-label="Mobile workspace navigation"
        className="md:hidden bg-white border-b border-[#E6E1D9] px-4 py-2 flex items-center gap-1 overflow-x-auto"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                isActive ? 'bg-[#7A1F2B] text-white' : 'text-[#665E57] hover:text-[#1C1917]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="bg-white border-b border-[#E6E1D9]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-medium text-[#665E57]">AI Event Command Center</span>
            <span aria-hidden="true" className="text-[#D6CFC4]">/</span>
            <div className="inline-flex items-center gap-1 p-0.5 bg-[#F3F0EB] rounded-md">
              <button
                type="button"
                disabled={!aiAvailable || isRunningAgents}
                onClick={() => onSelectMode('live')}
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
                onClick={() => onSelectMode('demo')}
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

          {planSummary && !isRunningAgents && (
            <span className="text-[#665E57] font-mono tabular-nums">
              {planSummary.blockCount} blocks · Rev {planSummary.revisionCount}
            </span>
          )}
        </div>
      </div>
    </>
  )
);

AppHeader.displayName = 'AppHeader';
