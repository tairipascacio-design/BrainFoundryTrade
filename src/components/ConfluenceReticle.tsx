import React from 'react';
import type { FamilyBreakdown } from '../core/types.ts';

interface ConfluenceReticleProps {
  familyBreakdown: FamilyBreakdown[];
  conditionalProb: number;
  threshold: number;
  direction: 'LONG' | 'SHORT' | 'HOLD' | 'VETO';
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

const FAMILY_SHORT: readonly string[] = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'];

export const ConfluenceReticle: React.FC<ConfluenceReticleProps> = ({
  familyBreakdown,
  conditionalProb,
  threshold,
  direction,
}) => {
  const cx = 100;
  const cy = 100;
  const radius = 78;
  const segSpan = 360 / 8;
  const gap = 7;

  const probPct = Math.round(Math.max(0, Math.min(1, conditionalProb)) * 100);
  const threshPct = Math.round(Math.max(0, Math.min(1, threshold)) * 100);
  const meetsThreshold = conditionalProb >= threshold;

  const coreColor =
    direction === 'LONG'
      ? '#22C55E'
      : direction === 'SHORT'
        ? '#EF4444'
        : direction === 'VETO'
          ? '#C8A24A'
          : '#E6EBF2';

  const core8 = familyBreakdown.filter((f) => f.family !== 'FORGE_CUSTOM').slice(0, 8);

  return (
    <div className="flex flex-col items-center justify-center py-1">
      <div className="relative w-[196px] h-[196px] max-w-full">
        <svg viewBox="0 0 200 200" className="w-full h-full overflow-visible" aria-label="Mira radial de 8 familias">
          {/* Subtle inner concentric technical ring */}
          <circle cx={cx} cy={cy} r={60} fill="none" stroke="#1C222B" strokeWidth="1" strokeDasharray="3 3" />
          <circle cx={cx} cy={cy} r={88} fill="none" stroke="#1C222B" strokeWidth="0.7" opacity="0.65" />

          {/* Crosshair ticks */}
          <line x1={100} y1={4} x2={100} y2={12} stroke="#C8A24A" strokeWidth="1" opacity="0.6" />
          <line x1={100} y1={188} x2={100} y2={196} stroke="#C8A24A" strokeWidth="1" opacity="0.6" />
          <line x1={4} y1={100} x2={12} y2={100} stroke="#C8A24A" strokeWidth="1" opacity="0.6" />
          <line x1={188} y1={100} x2={196} y2={100} stroke="#C8A24A" strokeWidth="1" opacity="0.6" />

          {/* 8 family arcs */}
          {Array.from({ length: 8 }).map((_, idx) => {
            const fb = core8[idx];
            const score = fb?.weightedScore ?? 0;
            const mag = Math.min(1, Math.abs(score));
            const conf = fb?.avgConfidence ?? 0.35;
            const start = idx * segSpan + gap / 2;
            const end = (idx + 1) * segSpan - gap / 2;
            const midAngle = (start + end) / 2;
            const labelPos = polarToCartesian(cx, cy, 94, midAngle);

            const isLong = score >= 0.12;
            const isShort = score <= -0.12;
            const strokeColor = isLong ? '#22C55E' : isShort ? '#EF4444' : '#262D38';
            const strokeWidth = isLong || isShort ? 5.5 + mag * 4.5 : 4.5;
            const opacity = isLong || isShort ? Math.min(1, 0.5 + mag * 0.35 + conf * 0.2) : 0.8;

            return (
              <g key={FAMILY_SHORT[idx]}>
                <title>
                  {fb
                    ? `${fb.label}: score ${score >= 0 ? '+' : ''}${score.toFixed(2)} · activas ${fb.activeCount}/${fb.totalCount}`
                    : FAMILY_SHORT[idx]}
                </title>
                <path
                  d={describeArc(cx, cy, radius, start, end)}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                  strokeLinecap="butt"
                  opacity={opacity}
                  style={{ transition: 'stroke 150ms ease, stroke-width 150ms ease, opacity 150ms ease' }}
                />
                <text
                  x={labelPos.x}
                  y={labelPos.y + 3}
                  textAnchor="middle"
                  className="font-mono fill-slate-500 text-[8px] select-none"
                >
                  {FAMILY_SHORT[idx]}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Center giant conditional probability p */}
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <span className="text-[10px] font-mono text-slate-500 tracking-[0.18em]">PROB p</span>
          <span
            className="text-3xl font-mono tabular-nums font-bold leading-none mt-1"
            style={{ color: coreColor }}
          >
            {probPct}%
          </span>
          <span
            className={`text-[10px] font-mono tabular-nums mt-1.5 ${
              meetsThreshold ? 'text-[#22C55E]' : 'text-slate-400'
            }`}
          >
            OBJ {threshPct}%
          </span>
        </div>
      </div>
    </div>
  );
};
