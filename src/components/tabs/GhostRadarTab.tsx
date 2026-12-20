import React, { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { ConfluenceReticle } from '../ConfluenceReticle.tsx';
import { TapeCanvas } from '../TapeCanvas.tsx';
import type {
  BrainDecision,
  GhostValidatorSnapshot,
  MarketSnapshot,
  QuantEngineConfig,
} from '../../core/types.ts';

interface GhostRadarTabProps {
  symbol: string;
  snapshot: MarketSnapshot | undefined;
  decision: BrainDecision | undefined;
  quantConfig: QuantEngineConfig;
  ghostSnap: GhostValidatorSnapshot | null;
  onToggleGhost: () => void;
  onChangeLatency: (ms: number) => void;
}

function fmtSigned(v: number, d = 2): string {
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
}

function fmtTime(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('es-ES', { hour12: false });
}

function formatCountdown(expiresAt: number, now: number): string {
  if (!expiresAt) return '—';
  const diffSec = Math.max(0, Math.floor((expiresAt - now) / 1000));
  const mm = String(Math.floor(diffSec / 60)).padStart(2, '0');
  const ss = String(diffSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export const GhostRadarTab: React.FC<GhostRadarTabProps> = ({
  symbol,
  snapshot,
  decision,
  quantConfig,
  ghostSnap,
  onToggleGhost,
  onChangeLatency,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const regimeColor =
    decision?.regime === 'IMPULSO'
      ? 'text-[#22C55E]'
      : decision?.regime === 'CAOS'
        ? 'text-[#EF4444]'
        : 'text-[#C8A24A]';

  const dirColor =
    decision?.direction === 'LONG'
      ? 'text-[#22C55E]'
      : decision?.direction === 'SHORT'
        ? 'text-[#EF4444]'
        : decision?.direction === 'VETO'
          ? 'text-[#C8A24A]'
          : 'text-slate-300';

  const probPct = Math.round((decision?.conditionalProb ?? 0) * 100);
  const thresholdPct = Math.round(quantConfig.metaProbabilityThreshold * 100);

  return (
    <div className="space-y-6">
      {/* Upper grid: Live TapeCanvas + 3-Layer Decision Cascade */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div className="xl:col-span-8 stealth-panel reticle-corners p-4 flex flex-col justify-between space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex items-baseline gap-3">
              <h2 className="text-sm font-semibold tracking-wide text-slate-100">{symbol}-PERP</h2>
              <span
                key={snapshot ? Math.round(snapshot.mid * 100) : 0}
                className="text-lg font-mono tabular-nums text-[#C8A24A] value-flash"
              >
                {snapshot && snapshot.mid > 0
                  ? snapshot.mid.toLocaleString('en-US', {
                      minimumFractionDigits: snapshot.mid >= 100 ? 2 : 3,
                      maximumFractionDigits: snapshot.mid >= 100 ? 2 : 3,
                    })
                  : '—'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 text-[11px] font-mono tabular-nums text-slate-400">
              <span>Spread {snapshot ? `${snapshot.spreadBps.toFixed(2)} bps` : '—'}</span>
              <span>·</span>
              <span>Basis {snapshot ? `${fmtSigned(snapshot.basisBps, 1)} bps` : '—'}</span>
              <span>·</span>
              <span>CVD {snapshot ? fmtSigned(snapshot.cvdSlope, 2) : '—'}</span>
              <span>·</span>
              <span>Funding {snapshot ? `${(snapshot.fundingRate * 10000).toFixed(2)} bps` : '—'}</span>
            </div>
          </div>

          <TapeCanvas symbol={symbol} snapshot={snapshot} decision={decision} />

          <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono text-slate-500">
            <span>Leyenda: línea blanca Mid · línea latón VWAP · punteada POC · sombreado VAH/VAL · burbujas Delta</span>
            <span>Inferencia RAM: {decision ? `${decision.inferenceMs.toFixed(2)} ms` : '—'}</span>
          </div>
        </div>

        {/* 3-Layer Real-Time Cascade + Radial 8-Family ConfluenceReticle */}
        <div className="xl:col-span-4 stealth-panel reticle-corners p-4 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex items-baseline justify-between border-b border-[#1C222B] pb-2.5">
              <h2 className="text-sm font-semibold tracking-wide text-slate-100">Cascada TUG777-CORE</h2>
              <span className={`text-xs font-mono font-semibold ${dirColor}`}>
                {decision?.direction ?? 'HOLD'}
              </span>
            </div>

            {/* Capa 1 */}
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between text-slate-400">
                <span>Capa 1 · Contexto</span>
                <span className="font-mono tabular-nums text-slate-300">{quantConfig.timingMode}</span>
              </div>
              <div className="flex items-center justify-between font-mono tabular-nums">
                <span className={`font-semibold ${regimeColor}`}>
                  {decision?.regime ?? 'RANGO'} ({Math.round((decision?.regimeConfidence ?? 0) * 100)}%)
                </span>
                <span className="text-slate-300">
                  TTL {formatCountdown(decision?.regimeExpiresAt ?? 0, nowMs)} · {decision?.ttlState ?? 'VALID'}
                </span>
              </div>
            </div>

            {/* Capa 2 + Mira Radial de 8 Familias */}
            <div className="pt-3 border-t border-[#1C222B] space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-400">
                <span>Capa 2 · Mira de 8 Familias</span>
                <span className="font-mono tabular-nums text-slate-200">
                  b = {decision ? `${decision.expectedPayoffR.toFixed(2)}R` : '—'}
                </span>
              </div>

              <ConfluenceReticle
                familyBreakdown={decision?.familyBreakdown ?? []}
                conditionalProb={decision?.conditionalProb ?? 0}
                threshold={quantConfig.metaProbabilityThreshold}
                direction={decision?.direction ?? 'HOLD'}
              />

              <div className="space-y-1">
                <div className="flex justify-between font-mono tabular-nums text-[11px]">
                  <span className="text-slate-300">Prob. condicional p = {probPct}%</span>
                  <span className="text-slate-400">Umbral {thresholdPct}%</span>
                </div>
                <div className="relative h-1.5 bg-[#04060A] border border-[#1C222B] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      probPct >= thresholdPct ? 'bg-[#22C55E]' : 'bg-[#C8A24A]'
                    }`}
                    style={{ width: `${Math.min(100, probPct)}%` }}
                  />
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-slate-100"
                    style={{ left: `${thresholdPct}%` }}
                  />
                </div>
              </div>

              {/* Compact 8-family numeric strip */}
              <div className="grid grid-cols-3 gap-1 pt-1">
                {(decision?.familyBreakdown ?? []).slice(0, 9).map((fb) => {
                  const bg =
                    fb.weightedScore >= 0.25
                      ? 'bg-[#22C55E]/15 text-[#22C55E] border border-[#22C55E]/30'
                      : fb.weightedScore <= -0.25
                        ? 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/30'
                        : 'bg-[#04060A]/80 text-slate-400 border border-[#1C222B]';
                  return (
                    <div
                      key={fb.family}
                      className={`px-1.5 py-1 rounded-[2px] text-[10px] font-mono tabular-nums flex items-center justify-between ${bg}`}
                      title={fb.label}
                    >
                      <span className="truncate">{fb.family.slice(0, 4)}</span>
                      <span>{fmtSigned(fb.weightedScore, 2)}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Capa 3 */}
            <div className="pt-3 border-t border-slate-800/70 space-y-1.5 text-xs font-mono tabular-nums">
              <div className="text-slate-400 font-sans">Capa 3 · Ejecución y Riesgo</div>
              <div className="flex justify-between">
                <span className="text-slate-400">Kelly / Ajuste ATR</span>
                <span className="text-slate-200">
                  {decision ? `${decision.kellyAdjustedSizeMult.toFixed(2)}% × ${decision.volTargetMult.toFixed(2)}` : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Tamaño final / Orden</span>
                <span className="text-[#C8A24A] font-semibold">
                  {decision ? `${decision.finalSizeMult.toFixed(2)}% · ${decision.recommendedOrderType}` : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Heat máx / Time-Stop</span>
                <span className="text-slate-200">
                  {quantConfig.maxPortfolioHeatPct.toFixed(1)}% · {quantConfig.timeStopBars} velas
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">SL / TP (ATR)</span>
                <span className="text-slate-200">
                  {decision ? `${decision.slAtrMult}x / ${decision.tpAtrMult}x` : '—'}
                </span>
              </div>
            </div>
          </div>

          {decision && decision.vetoReasons.length > 0 && (
            <div className="pt-2.5 border-t border-[#EF4444]/30 text-[11px] font-mono text-[#EF4444]">
              Veto activo: {decision.vetoReasons.join(' · ')}
            </div>
          )}
        </div>
      </div>

      {/* Duel Champion vs Challenger */}
      <section className="stealth-panel p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1C222B] pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Duelo Ghost Bot en Vivo · Champion vs. Challenger
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Simulación en RAM sobre los mismos ticks reales de Hyperliquid (fees maker {ghostSnap?.makerFeeBps ?? 1.5} bps / taker {ghostSnap?.takerFeeBps ?? 3.5} bps).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-mono text-slate-400">
              <span>Latencia</span>
              <input
                type="range"
                min={0}
                max={1000}
                step={50}
                value={ghostSnap?.latencyMs ?? 250}
                onChange={(e) => onChangeLatency(Number(e.target.value))}
                className="w-24 accent-[#C8A24A]"
              />
              <span className="text-slate-200 tabular-nums w-14 text-right">
                {ghostSnap?.latencyMs ?? 250} ms
              </span>
            </label>
            <button
              type="button"
              onClick={onToggleGhost}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded-[2px] bg-[#C8A24A] text-[#04060A] hover:bg-[#d8b45c] transition-colors cursor-pointer whitespace-nowrap"
            >
              {ghostSnap?.running ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {ghostSnap?.running ? 'Pausar Ghost Bot' : 'Iniciar Ghost Bot'}
            </button>
          </div>
        </div>

        {ghostSnap && (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[ghostSnap.champion, ghostSnap.challenger].map((slot) => {
                const isChamp = slot.slot === 'CHAMPION';
                return (
                  <div
                    key={slot.slot}
                    className="stealth-subpanel p-4 space-y-3"
                  >
                    <div className="flex items-baseline justify-between">
                      <span className={`text-xs font-mono font-semibold ${isChamp ? 'text-[#C8A24A]' : 'text-slate-200'}`}>
                        {slot.slot} · rev {slot.revision}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        Abiertas: {slot.openPositions} · Vetadas: {slot.vetoedCount}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs font-mono tabular-nums">
                      <div>
                        <div className="text-[10px] text-slate-500">Trades</div>
                        <div className="text-slate-100">{slot.closedTrades}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Exp R</div>
                        <div className={slot.expectancyR >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}>
                          {fmtSigned(slot.expectancyR, 2)}R
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">PF</div>
                        <div className="text-slate-100">{slot.profitFactor.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Winrate</div>
                        <div className="text-slate-100">{(slot.winRate * 100).toFixed(0)}%</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">DD (R)</div>
                        <div className="text-slate-100">{slot.maxDrawdownR.toFixed(2)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">Latencia</div>
                        <div className="text-slate-100">{slot.avgLatencyMs.toFixed(0)}ms</div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-400">
              <span>
                Contra-ejemplos (+1m/+5m/+15m): capturados <strong className="text-slate-200">{ghostSnap.counterExamplesCaptured}</strong> · auto-etiquetados <strong className="text-[#22C55E]">{ghostSnap.counterExamplesLabeled}</strong>
              </span>
              <span>Pendientes de ventana 15m: {ghostSnap.champion.pendingLabels}</span>
            </div>

            {/* Recent simulated events */}
            <div className="overflow-x-auto border-t border-slate-800/70 pt-3">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-800/70">
                    <th className="py-2 pr-3 font-medium">Hora</th>
                    <th className="py-2 px-2 font-medium">Slot</th>
                    <th className="py-2 px-2 font-medium">Par</th>
                    <th className="py-2 px-2 font-medium">Dir</th>
                    <th className="py-2 px-2 font-medium">Orden</th>
                    <th className="py-2 px-2 font-medium">Salida</th>
                    <th className="py-2 px-2 font-medium text-right">PnL bps</th>
                    <th className="py-2 pl-2 font-medium text-right">Múltiplo R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {ghostSnap.recentTrades.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-slate-500 font-sans">
                        Sin operaciones simuladas cerradas todavía. El Ghost Bot evalúa en vivo cada tick del libro L2.
                      </td>
                    </tr>
                  ) : (
                    ghostSnap.recentTrades.slice(0, 12).map((tr) => (
                      <tr key={tr.id} className="hover:bg-slate-800/20">
                        <td className="py-1.5 pr-3 text-slate-400">{fmtTime(tr.closedAt)}</td>
                        <td className="py-1.5 px-2 text-slate-300">{tr.slot} v{tr.brainRevision}</td>
                        <td className="py-1.5 px-2 text-slate-200">{tr.symbol}</td>
                        <td className={`py-1.5 px-2 ${tr.direction === 'LONG' ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                          {tr.direction}
                        </td>
                        <td className="py-1.5 px-2 text-slate-400">{tr.orderType}</td>
                        <td className="py-1.5 px-2 text-slate-400">{tr.exitReason}</td>
                        <td className="py-1.5 px-2 text-right text-slate-200">{fmtSigned(tr.pnlBps, 1)}</td>
                        <td className={`py-1.5 pl-2 text-right font-semibold ${tr.rMultiple >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                          {fmtSigned(tr.rMultiple, 2)}R
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
};
