import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  ExtendedRedTeamReport,
  TugBrainPackage,
} from '../../core/types.ts';

interface RedTeamAuditTabProps {
  champion: TugBrainPackage;
  challenger: TugBrainPackage | null;
  revisions: TugBrainPackage[];
  onPromote: (candidate: TugBrainPackage, auditOverrideReason?: string) => Promise<void>;
  onRollback: (revision: number) => Promise<void>;
}

const EquityCurveCanvas: React.FC<{
  challengerReport: ExtendedRedTeamReport | null;
  championReport: ExtendedRedTeamReport | null;
}> = ({ challengerReport, championReport }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = Math.max(160, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#080A0D';
    ctx.fillRect(0, 0, w, h);

    const buildCurve = (report: ExtendedRedTeamReport | null): number[] => {
      if (!report || report.oosSplits.length === 0) return [100];
      const pts = [100];
      let eq = 100;
      for (const s of report.oosSplits) {
        const gain = s.expectancyR * Math.max(1, s.testSamples) * 0.45;
        eq = Math.max(50, eq + gain);
        pts.push(eq);
      }
      return pts;
    };

    const cand = buildCurve(challengerReport);
    const champ = buildCurve(championReport);
    const all = [...cand, ...champ];
    const minY = Math.min(...all, 98);
    const maxY = Math.max(...all, 102);
    const span = Math.max(maxY - minY, 2);

    const pad = 28;
    const plotW = w - pad * 2;
    const plotH = h - pad * 2;

    // Baseline 100
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.setLineDash([4, 4]);
    const y100 = pad + (1 - (100 - minY) / span) * plotH;
    ctx.beginPath();
    ctx.moveTo(pad, y100);
    ctx.lineTo(w - pad, y100);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawSeries = (pts: number[], color: string, widthPx: number) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = widthPx;
      ctx.beginPath();
      pts.forEach((val, idx) => {
        const x = pad + (idx / (pts.length - 1)) * plotW;
        const y = pad + (1 - (val - minY) / span) * plotH;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawSeries(champ, '#64748B', 1.5);
    drawSeries(cand, challengerReport?.verdict === 'APPROVED' ? '#22C55E' : '#EF4444', 2.2);

    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#94A3B8';
    ctx.fillText('100 base', 6, y100 + 3);
    if (cand.length < 2) {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#64748B';
      ctx.fillText('Ejecuta el Ciclo Circular para generar ventanas OOS Walk-Forward.', w / 2, h / 2);
    }
  }, [challengerReport, championReport]);

  return (
    <div className="w-full h-[210px] border border-[#1C222B] rounded-[2px] overflow-hidden bg-[#04060A]">
      <canvas ref={ref} className="w-full h-full block" />
    </div>
  );
};

export const RedTeamAuditTab: React.FC<RedTeamAuditTabProps> = ({
  champion,
  challenger,
  revisions,
  onPromote,
  onRollback,
}) => {
  const [overrideReason, setOverrideReason] = useState('');
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const target = challenger ?? champion;
  const rt = (target.redTeamReport as ExtendedRedTeamReport | null) ?? null;
  const champRt = (champion.redTeamReport as ExtendedRedTeamReport | null) ?? null;

  const isVetoed = rt?.verdict === 'VETOED';

  const handlePromote = async () => {
    if (!challenger) {
      setActionMsg({ ok: false, text: 'No hay revisión candidata en STAGING para promover.' });
      return;
    }
    try {
      await onPromote(challenger, overrideReason.trim() || undefined);
      setOverrideReason('');
      setActionMsg({ ok: true, text: `Revisión v${challenger.revision} promovida a CHAMPION.` });
    } catch (err) {
      setActionMsg({ ok: false, text: err instanceof Error ? err.message : 'Promoción bloqueada.' });
    }
  };

  const handleRollback = async (rev: number) => {
    try {
      await onRollback(rev);
      setActionMsg({ ok: true, text: `Rollback 1-Clic ejecutado a revisión v${rev}.` });
    } catch (err) {
      setActionMsg({ ok: false, text: err instanceof Error ? err.message : 'Fallo en rollback.' });
    }
  };

  return (
    <div className="space-y-6">
      {/* Verdict Stamp + Equity Comparison */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div className="xl:col-span-8 stealth-panel p-5 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#1C222B] pb-2.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Curva Equity Out-of-Sample (rev {target.revision} vs rev {champion.revision})
            </h2>
            <span className="text-[11px] font-mono text-slate-400">
              Gris: CHAMPION · Color: Candidato OOS
            </span>
          </div>
          <EquityCurveCanvas challengerReport={rt} championReport={champRt} />

          {/* Walk-Forward windows */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs font-mono tabular-nums">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-800/70">
                  <th className="py-2 pr-3 font-medium">Fold</th>
                  <th className="py-2 px-2 font-medium text-right">Train</th>
                  <th className="py-2 px-2 font-medium text-right">Test OOS</th>
                  <th className="py-2 px-2 font-medium text-right">Exp R</th>
                  <th className="py-2 px-2 font-medium text-right">PF</th>
                  <th className="py-2 px-2 font-medium text-right">Sharpe</th>
                  <th className="py-2 pl-2 font-medium text-right">Winrate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {!rt || rt.oosSplits.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-slate-500 font-sans">
                      Sin ventanas Walk-Forward aún. Corre un Ciclo Circular o Funde rev {champion.revision + 1}.
                    </td>
                  </tr>
                ) : (
                  rt.oosSplits.map((s) => (
                    <tr key={s.fold}>
                      <td className="py-1.5 pr-3 text-slate-300">
                        Fold #{s.fold}
                        {s.lowSample && (
                          <span className="ml-2 text-[10px] text-[#C8A24A]">LOW_SAMPLE</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-400">{s.trainSamples}</td>
                      <td className="py-1.5 px-2 text-right text-slate-300">
                        {s.testSamples}
                        {typeof s.executedTrades === 'number' && (
                          <span className="ml-1 text-[10px] text-slate-500">({s.executedTrades} tr)</span>
                        )}
                      </td>
                      <td className={`py-1.5 px-2 text-right ${s.expectancyR >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                        {s.expectancyR >= 0 ? '+' : ''}
                        {s.expectancyR.toFixed(3)}R
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-200">
                        {s.profitFactor === null ? '—' : s.profitFactor.toFixed(2)}
                      </td>
                      <td className="py-1.5 px-2 text-right text-slate-200">
                        {s.sharpeRatio === null ? '—' : s.sharpeRatio.toFixed(2)}
                      </td>
                      <td className="py-1.5 pl-2 text-right text-slate-300">{(s.winRate * 100).toFixed(1)}%</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Verdict Stamp + Candado 2 Promotion */}
        <div className="xl:col-span-4 stealth-panel reticle-corners p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-[#1C222B] pb-2.5">
              <span className="text-sm font-semibold tracking-wide text-slate-100">Dictamen NEXUS Ω</span>
              <span className="text-xs font-mono text-slate-400">rev {target.revision}</span>
            </div>

            {rt ? (
              <div
                className={`relative rounded-[2px] border p-4 space-y-3 overflow-hidden ${
                  rt.verdict === 'APPROVED'
                    ? 'bg-[#22C55E]/[0.07] border-[#22C55E]/40'
                    : 'bg-[#EF4444]/[0.07] border-[#EF4444]/40'
                }`}
              >
                <div className="flex items-center justify-center py-2">
                  <div
                    className={`stencil-stamp inline-flex items-center gap-2 px-4 py-1.5 text-sm font-mono font-bold border-2 rounded-[2px] ${
                      rt.verdict === 'APPROVED'
                        ? 'text-[#22C55E] border-[#22C55E] bg-[#04060A]/80'
                        : 'text-[#EF4444] border-[#EF4444] bg-[#04060A]/80'
                    }`}
                  >
                    {rt.verdict === 'APPROVED' ? (
                      <ShieldCheck className="w-4 h-4" />
                    ) : (
                      <ShieldAlert className="w-4 h-4" />
                    )}
                    {rt.verdict === 'APPROVED' ? 'APROBADO' : 'VETADO'}
                  </div>
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-200 space-y-1">
                  <div>Sharpe OOS: {rt.sharpeRatio.toFixed(2)} · DSR: {rt.deflatedSharpe.toFixed(2)}</div>
                  <div>PF: {rt.profitFactor.toFixed(2)} · Max DD: {rt.maxDrawdownPct.toFixed(1)}%</div>
                  <div>Expectancy: {rt.netExpectancyR.toFixed(3)}R ({rt.sampleTrades} trades)</div>
                </div>
                {rt.vetoReasons.length > 0 && (
                  <ul className="pt-2 border-t border-[#EF4444]/30 text-[11px] text-[#EF4444] space-y-0.5 list-disc pl-4">
                    {rt.vetoReasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                La revisión baseline v{champion.revision} aún no ha sido auditada por NEXUS Ω.
              </p>
            )}

            {/* Pruned strategies */}
            <div className="space-y-1.5 text-xs">
              <div className="text-slate-400">
                Estrategias podadas a 0x ({rt?.prunedStrategies.length ?? 0})
              </div>
              <div className="font-mono text-[11px] text-slate-300">
                {rt && rt.prunedStrategies.length > 0
                  ? rt.prunedStrategies.join(', ')
                  : 'Ninguna estrategia podada por ruido estadístico.'}
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
            {isVetoed && challenger && (
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Motivo auditado para override de Candado 2"
                className="w-full bg-[#080A0D] border border-[#EF4444]/40 rounded px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-[#EF4444]"
              />
            )}
            <button
              type="button"
              disabled={!challenger}
              onClick={() => void handlePromote()}
              className="w-full px-4 py-2 text-xs font-semibold rounded-[2px] bg-[#C8A24A] text-[#04060A] hover:bg-[#d8b45c] disabled:opacity-40 cursor-pointer"
            >
              {challenger
                ? `Promover rev ${challenger.revision} a CHAMPION`
                : 'Sin candidata en STAGING'}
            </button>
            {actionMsg && (
              <p className={`text-xs font-mono ${actionMsg.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                {actionMsg.text}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* 3 Stress Tests Cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(
          rt?.stressTests ?? [
            { id: 'VOL_3X', label: 'Volatilidad 3x', passed: false, detail: 'Pendiente de auditoría', expectancyR: 0, profitFactor: 0, maxDrawdownPct: 0, sharpeRatio: 0, survivalRate: 0 },
            { id: 'SPREAD_2_5X', label: 'Liquidez reducida / Spread 2.5x', passed: false, detail: 'Pendiente de auditoría', expectancyR: 0, profitFactor: 0, maxDrawdownPct: 0, sharpeRatio: 0, survivalRate: 0 },
            { id: 'DOUBLE_SLIPPAGE_DELAY', label: 'Doble slippage + retardo', passed: false, detail: 'Pendiente de auditoría', expectancyR: 0, profitFactor: 0, maxDrawdownPct: 0, sharpeRatio: 0, survivalRate: 0 },
          ]
        ).map((st) => (
          <div
            key={st.id}
            className="stealth-panel p-4 space-y-2"
          >
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-slate-300 font-semibold font-sans">{st.label}</span>
              <span className={rt ? (st.passed ? 'text-[#22C55E]' : 'text-[#EF4444]') : 'text-slate-500'}>
                {rt ? (st.passed ? 'PASS' : 'FAIL') : 'N/A'}
              </span>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-400">{st.detail}</div>
          </div>
        ))}
      </section>

      {/* Rollback 1-Clic table */}
      <section className="stealth-panel p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-100 border-b border-[#1C222B] pb-2.5">
          Historial de Revisiones y Rollback 1-Clic
        </h3>
        <div className="divide-y divide-slate-800/50 text-xs font-mono">
          {revisions.map((rev) => (
            <div key={rev.revision} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="text-slate-100 font-semibold">v{rev.revision}</span>
                <span
                  className={
                    rev.status === 'CHAMPION'
                      ? 'text-[#22C55E]'
                      : rev.status === 'STAGING'
                        ? 'text-[#C8A24A]'
                        : 'text-slate-500'
                  }
                >
                  {rev.status}
                </span>
                <span className="text-slate-500">{rev.sha256.slice(0, 14)}…</span>
              </div>
              {rev.status !== 'CHAMPION' && (
                <button
                  type="button"
                  onClick={() => void handleRollback(rev.revision)}
                  className="inline-flex items-center gap-1.5 px-3 py-1 text-[11px] text-slate-200 border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Rollback a v{rev.revision}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
