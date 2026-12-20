import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { ConfluenceReticle } from '../ConfluenceReticle.tsx';
import { TapeCanvas } from '../TapeCanvas.tsx';
import type {
  BrainDecision,
  ClearinghouseStateSummary,
  FleetFillRecord,
  ForensicFillRecord,
  GhostValidatorSnapshot,
  MarketSnapshot,
  QuantEngineConfig,
} from '../../core/types.ts';

interface GhostRadarTabProps {
  symbol: string;
  snapshot: MarketSnapshot | undefined;
  decision: BrainDecision | undefined;
  quantConfig: QuantEngineConfig;
  observerSnap: GhostValidatorSnapshot | null;
  masterAddress: string;
  clearinghouse: ClearinghouseStateSummary | null;
  realFills: FleetFillRecord[];
  accountBusy: boolean;
  accountStatus: { ok: boolean; text: string } | null;
  onSyncMasterAccount: (address: string) => Promise<void>;
  onClearMasterAddress: () => Promise<void>;
}

function fmtSigned(v: number, d = 2): string {
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
}

function fmtUsd(v: number): string {
  if (!Number.isFinite(v)) return '—';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtTime(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('es-ES', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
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
  observerSnap,
  masterAddress,
  clearinghouse,
  realFills,
  accountBusy,
  accountStatus,
  onSyncMasterAccount,
  onClearMasterAddress,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [addressDraft, setAddressDraft] = useState<string>(masterAddress);

  useEffect(() => {
    setAddressDraft(masterAddress);
  }, [masterAddress]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const realStats = useMemo(() => {
    const rows = realFills as Array<Partial<ForensicFillRecord> & FleetFillRecord>;
    let netPnl = 0;
    let totalFees = 0;
    let wins = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let closedCount = 0;

    for (const f of rows) {
      totalFees += Math.abs(f.fee ?? 0);
      const net = typeof f.netPnlUsdc === 'number' ? f.netPnlUsdc : (f.closedPnl ?? 0) - Math.abs(f.fee ?? 0);
      netPnl += net;
      if (Math.abs(f.closedPnl ?? 0) > 1e-8) {
        closedCount++;
        if (net > 0) {
          wins++;
          grossWin += net;
        } else {
          grossLoss += Math.abs(net);
        }
      }
    }

    return {
      totalFills: rows.length,
      closedCount,
      netPnl,
      totalFees,
      winRate: closedCount > 0 ? wins / closedCount : 0,
      profitFactor: grossLoss > 1e-8 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 0,
    };
  }, [realFills]);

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

  const handleSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    void onSyncMasterAccount(addressDraft);
  };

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

      {/* Real Hyperliquid Account Ingestion (Read-Only, Zero Private Keys) */}
      <section className="stealth-panel p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1C222B] pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Cuenta Real Hyperliquid · Solo Lectura (userFills + clearinghouseState)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Cero llaves privadas, cero firmas y cero órdenes a /exchange. Solo lectura directa desde <span className="font-mono">https://api.hyperliquid.xyz/info</span>.
            </p>
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-400">
            Contra-ejemplos reales L2: <strong className="text-slate-200">{observerSnap?.counterExamplesCaptured ?? 0}</strong> · etiquetados <strong className="text-[#22C55E]">{observerSnap?.counterExamplesLabeled ?? 0}</strong>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={addressDraft}
            onChange={(e) => setAddressDraft(e.target.value)}
            placeholder="Master Address pública 0x... (solo lectura, sin private key)"
            spellCheck={false}
            autoComplete="off"
            className="flex-1 min-w-[260px] bg-[#04060A] border border-[#1C222B] rounded-[2px] px-3 py-2 text-xs font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#C8A24A]/70"
          />
          <button
            type="submit"
            disabled={accountBusy}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-[2px] bg-[#C8A24A] text-[#04060A] hover:bg-[#d8b45c] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${accountBusy ? 'animate-spin' : ''}`} />
            {accountBusy ? 'Consultando HL…' : 'Guardar y Sincronizar Cuenta'}
          </button>
          {masterAddress && (
            <button
              type="button"
              disabled={accountBusy}
              onClick={() => void onClearMasterAddress()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-slate-300 bg-[#04060A] border border-[#1C222B] rounded-[2px] hover:border-[#EF4444]/60 hover:text-[#EF4444] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Limpiar
            </button>
          )}
        </form>

        {accountStatus && (
          <p className={`text-xs font-mono ${accountStatus.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
            {accountStatus.text}
          </p>
        )}

        {/* Real Clearinghouse & Fills KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5 text-xs font-mono tabular-nums">
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Account Value</div>
            <div className="text-slate-100 mt-1">{clearinghouse ? fmtUsd(clearinghouse.accountValue) : '—'}</div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Margin Used</div>
            <div className="text-slate-100 mt-1">{clearinghouse ? fmtUsd(clearinghouse.totalMarginUsed) : '—'}</div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Withdrawable</div>
            <div className="text-slate-100 mt-1">{clearinghouse ? fmtUsd(clearinghouse.withdrawable) : '—'}</div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Posiciones</div>
            <div className="text-slate-100 mt-1">{clearinghouse ? clearinghouse.positions.length : 0}</div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Trades reales</div>
            <div className="text-slate-100 mt-1">{realStats.totalFills}</div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">PnL Neto</div>
            <div className={`mt-1 ${realStats.totalFills === 0 ? 'text-slate-500' : realStats.netPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
              {realStats.totalFills === 0 ? '—' : `${fmtSigned(realStats.netPnl, 2)} $`}
            </div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Winrate real</div>
            <div className="text-slate-100 mt-1">
              {realStats.closedCount > 0 ? `${(realStats.winRate * 100).toFixed(1)}%` : '—'}
            </div>
          </div>
          <div className="stealth-subpanel p-3">
            <div className="text-[10px] text-slate-500">Profit Factor</div>
            <div className="text-slate-100 mt-1">
              {realStats.closedCount > 0 ? realStats.profitFactor.toFixed(2) : '—'}
            </div>
          </div>
        </div>

        {/* Real Open Positions from clearinghouseState */}
        {clearinghouse && clearinghouse.positions.length > 0 && (
          <div className="overflow-x-auto border-t border-[#1C222B] pt-3 space-y-2">
            <div className="text-xs font-medium text-slate-300">Posiciones Abiertas Reales (clearinghouseState)</div>
            <table className="w-full text-xs font-mono tabular-nums">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-800/70">
                  <th className="py-1.5 pr-3 font-medium">Par</th>
                  <th className="py-1.5 px-2 font-medium text-right">Tamaño</th>
                  <th className="py-1.5 px-2 font-medium text-right">Entrada</th>
                  <th className="py-1.5 px-2 font-medium text-right">Valor</th>
                  <th className="py-1.5 px-2 font-medium text-right">Apalanc.</th>
                  <th className="py-1.5 px-2 font-medium text-right">Liq Px</th>
                  <th className="py-1.5 pl-2 font-medium text-right">uPnL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {clearinghouse.positions.map((pos) => (
                  <tr key={pos.coin} className="hover:bg-slate-800/20">
                    <td className="py-1.5 pr-3 text-slate-100">{pos.coin}-PERP</td>
                    <td className={`py-1.5 px-2 text-right ${pos.size >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {fmtSigned(pos.size, 4)}
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-300">{pos.entryPx.toFixed(2)}</td>
                    <td className="py-1.5 px-2 text-right text-slate-300">{fmtUsd(pos.positionValue)}</td>
                    <td className="py-1.5 px-2 text-right text-slate-400">{pos.leverage.toFixed(1)}x</td>
                    <td className="py-1.5 px-2 text-right text-slate-400">
                      {pos.liquidationPx !== null ? pos.liquidationPx.toFixed(2) : '—'}
                    </td>
                    <td className={`py-1.5 pl-2 text-right font-semibold ${pos.unrealizedPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {fmtSigned(pos.unrealizedPnl, 2)} $
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Real Executed Fills Table */}
        <div className="overflow-x-auto border-t border-[#1C222B] pt-3">
          <table className="w-full text-xs font-mono tabular-nums">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-800/70">
                <th className="py-2 pr-3 font-medium">Fecha / Hora</th>
                <th className="py-2 px-2 font-medium">Par</th>
                <th className="py-2 px-2 font-medium">Lado</th>
                <th className="py-2 px-2 font-medium text-right">Precio</th>
                <th className="py-2 px-2 font-medium text-right">Tamaño</th>
                <th className="py-2 px-2 font-medium text-right">Fee</th>
                <th className="py-2 px-2 font-medium">Etiqueta</th>
                <th className="py-2 pl-2 font-medium text-right">PnL Cerrado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50">
              {realFills.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-7 text-center text-slate-500 font-sans">
                    0 trades reales.{' '}
                    {masterAddress
                      ? 'Esta cuenta aún no registra fills reales en Hyperliquid (o importa JSON/CSV en 02-CortexVault).'
                      : 'Configura tu Master Address pública 0x... arriba para leer userFills y clearinghouseState directo desde Hyperliquid.'}
                  </td>
                </tr>
              ) : (
                realFills.slice(0, 20).map((f) => (
                  <tr key={f.id} className="hover:bg-slate-800/20">
                    <td className="py-1.5 pr-3 text-slate-400 whitespace-nowrap">{fmtTime(f.time)}</td>
                    <td className="py-1.5 px-2 text-slate-200">{f.symbol}</td>
                    <td className={`py-1.5 px-2 ${f.side === 'B' ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {f.side === 'B' ? 'BUY' : 'SELL'}
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-200">{f.px.toFixed(2)}</td>
                    <td className="py-1.5 px-2 text-right text-slate-300">{f.sz.toFixed(4)}</td>
                    <td className="py-1.5 px-2 text-right text-slate-400">{Math.abs(f.fee).toFixed(3)}</td>
                    <td className="py-1.5 px-2 text-slate-400 truncate max-w-[140px]">{f.strategyId ?? 'HYPERLIQUID_DIRECT'}</td>
                    <td className={`py-1.5 pl-2 text-right font-semibold ${f.closedPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                      {fmtSigned(f.closedPnl, 2)} $
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

