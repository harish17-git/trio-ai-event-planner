import React, { useState } from 'react';
import type { EngagementPoint, ScheduledItem } from '../shared/types.ts';

interface EngagementCurveChartProps {
  points: EngagementPoint[];
  schedule: ScheduledItem[];
}

export const EngagementCurveChart: React.FC<EngagementCurveChartProps> = ({
  points,
  schedule,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(points[0]?.itemId ?? null);

  if (points.length === 0) {
    return null;
  }

  const width = 760;
  const height = 220;
  const padLeft = 42;
  const padRight = 24;
  const padTop = 20;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const coords = points.map((pt, idx) => {
    const x =
      points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (points.length - 1)) * plotW;
    const clamped = Math.max(0, Math.min(100, pt.predictedScore));
    const y = padTop + plotH - (clamped / 100) * plotH;
    return { ...pt, x, y };
  });

  // Smooth cubic bezier path
  const linePath = coords.reduce((path, pt, i) => {
    if (i === 0) return `M ${pt.x} ${pt.y}`;
    const prev = coords[i - 1];
    const cpX = (prev.x + pt.x) / 2;
    return `${path} C ${cpX} ${prev.y}, ${cpX} ${pt.y}, ${pt.x} ${pt.y}`;
  }, '');

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x} ${padTop + plotH} L ${coords[0].x} ${padTop + plotH} Z`
      : '';

  const activePoint =
    coords.find((c) => c.itemId === selectedId) ?? coords[0];
  const activeScheduleItem = schedule.find((s) => s.id === activePoint?.itemId);

  const yTicks = [25, 50, 75, 100];

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
        <div>
          <h3 className="text-sm font-semibold text-[#1C1917]">
            Estimated Engagement Curve
          </h3>
          <p className="text-xs text-[#665E57]">
            Pacing estimate from energy, variety, and breaks (not live data).
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-[#665E57] shrink-0">
          <span>High: Maroon</span>
          <span aria-hidden="true">·</span>
          <span>Medium / Break: Gold</span>
          <span aria-hidden="true">·</span>
          <span>Low: Stone</span>
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full min-w-[560px] h-auto block"
          role="img"
          aria-label="Estimated audience engagement curve across scheduled event segments"
        >
          <defs>
            <linearGradient id="trioCurveFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFD21C" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#FFD21C" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal reference grid */}
          {yTicks.map((tick) => {
            const y = padTop + plotH - (tick / 100) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#E6E1D9"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="#665E57"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Baseline */}
          <line
            x1={padLeft}
            y1={padTop + plotH}
            x2={width - padRight}
            y2={padTop + plotH}
            stroke="#D6CFC4"
          />

          {/* Area fill */}
          {coords.length > 1 && <path d={areaPath} fill="url(#trioCurveFill)" />}

          {/* Curve line */}
          {coords.length > 1 && (
            <path
              d={linePath}
              fill="none"
              stroke="#7A1F2B"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          )}

          {/* Nodes & X-axis labels */}
          {coords.map((pt) => {
            const isSelected = activePoint?.itemId === pt.itemId;
            const nodeFill =
              pt.kind !== 'program' || pt.energyLevel === 'medium'
                ? '#FFD21C'
                : pt.energyLevel === 'high'
                  ? '#7A1F2B'
                  : '#665E57';
            return (
              <g
                key={pt.itemId}
                onMouseEnter={() => setSelectedId(pt.itemId)}
                onClick={() => setSelectedId(pt.itemId)}
                className="cursor-pointer"
              >
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isSelected ? 7.5 : 5.5}
                  fill={nodeFill}
                  stroke="#FFFFFF"
                  strokeWidth="2"
                />
                <text
                  x={pt.x}
                  y={padTop + plotH + 16}
                  textAnchor="middle"
                  fontSize="10"
                  fill={isSelected ? '#1C1917' : '#665E57'}
                  fontWeight={isSelected ? '600' : '400'}
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {pt.timeLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected segment detail readout */}
      {activePoint && activeScheduleItem && (
        <div className="px-4 py-3 bg-[#FAF9F6] border border-[#E6E1D9] rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold text-[#7A1F2B] tabular-nums">
                {activeScheduleItem.startTime}–{activeScheduleItem.endTime}
              </span>
              <span aria-hidden="true" className="text-[#665E57]">·</span>
              <span className="font-semibold text-[#1C1917]">{activeScheduleItem.title}</span>
              <span aria-hidden="true" className="text-[#665E57]">·</span>
              <span className="capitalize text-[#665E57]">
                {activeScheduleItem.kind === 'program'
                  ? `${activeScheduleItem.energyLevel} energy`
                  : activeScheduleItem.kind}
              </span>
            </div>
            {activeScheduleItem.placementRationale?.trim() &&
              !/^(Fixed |Reset break|Mid-event meal|Short breather|Calm contrast|Lifts energy|Builds momentum|Adds .* variety|High-energy |Medium-energy |Low-energy |Placed for |Kept from |Anchored at |Serves as |Positioned )/i.test(
                activeScheduleItem.placementRationale.trim()
              ) &&
              (activeScheduleItem.placementRationale.trim().length <= 60 ||
                /glare|cover|canopy|tent|shade|water|rain|indoor|backup|delay|storm|relocat|wait|mic|av|sound|power/i.test(
                  activeScheduleItem.placementRationale
                )) && (
                <p className="text-[#665E57]">{activeScheduleItem.placementRationale.trim()}</p>
              )}
          </div>
          <div className="shrink-0 font-mono text-[#1C1917] tabular-nums">
            Est. <strong>{activePoint.predictedScore}/100</strong>
          </div>
        </div>
      )}
    </div>
  );
};
