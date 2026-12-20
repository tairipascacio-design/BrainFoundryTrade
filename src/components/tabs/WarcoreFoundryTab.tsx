import React, { useMemo, useState } from 'react';
import { Flame, Play, Plus, Save, Trash2 } from 'lucide-react';
import {
  BRAIN_FEATURE_NAMES,
  FAMILY_LABEL_MAP,
  STRATEGY_FAMILIES,
} from '../../core/constants.ts';
import {
  evaluateCustomRule,
  SAMPLE_FORGE_RULE,
  validateCustomRule,
} from '../../core/strategies/forge.ts';
import { STRATEGY_REGISTRY } from '../../core/strategies/registry.ts';
import type {
  BrainDecision,
  CustomStrategyRule,
  MarketSnapshot,
  QuantEngineConfig,
  StrategyFamilyId,
  TugBrainPackage,
} from '../../core/types.ts';

interface WarcoreFoundryTabProps {
  activeBrain: TugBrainPackage;
  challengerBrain: TugBrainPackage | null;
  activeSnapshot: MarketSnapshot | undefined;
  activeDecision: BrainDecision | undefined;
  customRules: CustomStrategyRule[];
  cycleRunning: boolean;
  cycleProgress: { stage: string; pct: number; detail: string } | null;
  onUpdateQuantConfig: (next: QuantEngineConfig) => Promise<void>;
  onSetManualOverride: (strategyId: string, weight: number | null) => Promise<void>;
  onSaveCustomRule: (rule: CustomStrategyRule) => Promise<void>;
  onToggleCustomRule: (rule: CustomStrategyRule) => Promise<void>;
  onDeleteCustomRule: (id: string) => Promise<void>;
  onRunForgeCandidate: () => Promise<void>;
}

function fmtSigned(v: number, d = 2): string {
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
}

export const WarcoreFoundryTab: React.FC<WarcoreFoundryTabProps> = ({
  activeBrain,
  challengerBrain,
  activeSnapshot,
  activeDecision,
  customRules,
  cycleRunning,
  cycleProgress,
  onUpdateQuantConfig,
  onSetManualOverride,
  onSaveCustomRule,
  onToggleCustomRule,
  onDeleteCustomRule,
  onRunForgeCandidate,
}) => {
  const [familyFilter, setFamilyFilter] = useState<StrategyFamilyId>('ORDER_FLOW');
  const [draftConfig, setDraftConfig] = useState<QuantEngineConfig>(() => ({ ...activeBrain.quantConfig }));
  const [configSavedMsg, setConfigSavedMsg] = useState<string | null>(null);

  // Forge JSON state
  const [forgeJson, setForgeJson] = useState<string>(() => JSON.stringify(SAMPLE_FORGE_RULE, null, 2));
  const [forgeStatus, setForgeStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const readingsMap = useMemo(() => {
    const m = new Map<string, { score: number; confidence: number; active: boolean; reason: string }>();
    for (const r of activeDecision?.readings ?? []) {
      m.set(r.id, r);
    }
    return m;
  }, [activeDecision]);

  const strategiesInFamily = useMemo(
    () => STRATEGY_REGISTRY.filter((def) => def.family === familyFilter),
    [familyFilter],
  );

  const handleSaveConfig = async () => {
    await onUpdateQuantConfig(draftConfig);
    setConfigSavedMsg('QuantEngineConfig guardado en la revisión activa de TUG777-CORE.');
    setTimeout(() => setConfigSavedMsg(null), 4000);
  };

  const handleTestForgeLive = () => {
    try {
      const parsed: unknown = JSON.parse(forgeJson);
      const val = validateCustomRule(parsed);
      if (!val.ok) {
        setForgeStatus({ ok: false, text: val.error });
        return;
      }
      if (!activeSnapshot) {
        setForgeStatus({ ok: true, text: 'JSON válido. Esperando MarketSnapshot real para evaluar.' });
        return;
      }
      const res = evaluateCustomRule(val.rule, activeSnapshot);
      setForgeStatus({
        ok: true,
        text: `Test en vivo (${activeSnapshot.symbol}): active=${res.active ? 'SI' : 'NO'} · score=${fmtSigned(res.score, 2)} · ${res.reason}`,
      });
    } catch (err) {
      setForgeStatus({ ok: false, text: err instanceof Error ? err.message : 'JSON inválido.' });
    }
  };

  const handleSaveForge = async () => {
    try {
      const parsed: unknown = JSON.parse(forgeJson);
      const val = validateCustomRule(parsed);
      if (!val.ok) {
        setForgeStatus({ ok: false, text: val.error });
        return;
      }
      await onSaveCustomRule(val.rule);
      setForgeStatus({ ok: true, text: `Estrategia "${val.rule.name}" guardada en IndexedDB.` });
    } catch (err) {
      setForgeStatus({ ok: false, text: err instanceof Error ? err.message : 'JSON inválido.' });
    }
  };

  const displayBrain = challengerBrain ?? activeBrain;

  return (
    <div className="space-y-6">
      {/* Side-by-side Bloque A & Bloque B */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* BLOQUE A — Capa 2 (8 Familias, 56 estrategias + Forja JSON) */}
        <section className="xl:col-span-7 stealth-panel p-5 space-y-5">
          <div className="border-b border-[#1C222B] pb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Bloque A · Capa 2 (Información Estructurada — 56 Estrategias)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Calibración Integral Bayesiana: <span className="font-mono">W_sistema = (1-α)·W_previo + α·W_flota</span>
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              k = {activeBrain.quantConfig.bayesianK}
            </span>
          </div>

          {/* Family selector */}
          <div className="flex flex-wrap gap-1.5">
            {STRATEGY_FAMILIES.filter((f) => f.id !== 'FORGE_CUSTOM').map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFamilyFilter(f.id)}
                className={`px-2.5 py-1 text-[11px] font-mono rounded transition-colors cursor-pointer whitespace-nowrap ${
                  familyFilter === f.id
                    ? 'bg-[#C8A24A] text-[#080A0D] font-semibold'
                    : 'bg-[#080A0D] text-slate-300 border border-slate-800 hover:border-slate-700'
                }`}
              >
                {f.code} ({f.expectedCount})
              </button>
            ))}
          </div>

          <div className="text-xs text-slate-400 font-medium">
            {FAMILY_LABEL_MAP[familyFilter]}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono tabular-nums">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-800/70">
                  <th className="py-2 pr-2 font-medium">Estrategia</th>
                  <th className="py-2 px-1.5 font-medium text-right">Lectura</th>
                  <th className="py-2 px-1.5 font-medium text-right">W_prev</th>
                  <th className="py-2 px-1.5 font-medium text-right">W_flota</th>
                  <th className="py-2 px-1.5 font-medium text-right">α</th>
                  <th className="py-2 px-1.5 font-medium text-right">W_sist</th>
                  <th className="py-2 px-1.5 font-medium text-right">Exp R</th>
                  <th className="py-2 px-1.5 font-medium text-right">PF</th>
                  <th className="py-2 px-1.5 font-medium">Estado</th>
                  <th className="py-2 pl-1.5 font-medium text-right">Override</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {strategiesInFamily.map((def) => {
                  const cal = displayBrain.strategyWeights[def.id] ?? activeBrain.strategyWeights[def.id];
                  const read = readingsMap.get(def.id);
                  const effectiveW = cal?.manualOverrideWeight ?? cal?.finalWeight ?? def.defaultPriorWeight;
                  return (
                    <tr key={def.id} className="hover:bg-slate-800/20">
                      <td className="py-2 pr-2 font-sans text-slate-200 whitespace-nowrap">
                        <div>{def.name}</div>
                        <div className="text-[10px] font-mono text-slate-500">{def.id}</div>
                      </td>
                      <td
                        className={`py-2 px-1.5 text-right ${
                          (read?.score ?? 0) > 0.08
                            ? 'text-[#22C55E]'
                            : (read?.score ?? 0) < -0.08
                              ? 'text-[#EF4444]'
                              : 'text-slate-500'
                        }`}
                      >
                        {read ? fmtSigned(read.score, 2) : '—'}
                      </td>
                      <td className="py-2 px-1.5 text-right text-slate-400">
                        {(cal?.priorWeight ?? def.defaultPriorWeight).toFixed(2)}
                      </td>
                      <td className="py-2 px-1.5 text-right text-slate-400">
                        {(cal?.fleetWeight ?? def.defaultPriorWeight).toFixed(2)}
                      </td>
                      <td className="py-2 px-1.5 text-right text-slate-400">
                        {(cal?.alpha ?? 0).toFixed(2)}
                      </td>
                      <td className="py-2 px-1.5 text-right text-[#C8A24A] font-semibold">
                        {effectiveW.toFixed(2)}x
                      </td>
                      <td className="py-2 px-1.5 text-right text-slate-300">
                        {fmtSigned(cal?.expectancyR ?? 0, 2)}
                      </td>
                      <td className="py-2 px-1.5 text-right text-slate-300">
                        {(cal?.profitFactor ?? 1).toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-1.5 whitespace-nowrap ${
                          cal?.status === 'AUTO_PAUSED'
                            ? 'text-[#EF4444]'
                            : cal?.status === 'PENALIZED'
                              ? 'text-[#C8A24A]'
                              : 'text-[#22C55E]'
                        }`}
                      >
                        {cal?.status ?? 'ACTIVE'}
                      </td>
                      <td className="py-2 pl-1.5 text-right">
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          max="2"
                          placeholder="auto"
                          value={cal?.manualOverrideWeight ?? ''}
                          onChange={(e) => {
                            const raw = e.target.value;
                            void onSetManualOverride(def.id, raw === '' ? null : Number(raw));
                          }}
                          className="w-14 bg-[#080A0D] border border-slate-800 rounded px-1.5 py-0.5 text-right text-[11px] text-slate-200 focus:outline-none focus:border-[#C8A24A]/70"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Forja Declarativa JSON */}
          <div className="pt-4 border-t border-slate-800/80 space-y-3">
            <div className="flex items-baseline justify-between">
              <h3 className="text-xs font-semibold text-slate-100">
                Forja Declarativa JSON (sin eval)
              </h3>
              <span className="text-[11px] font-mono text-slate-500">
                {customRules.filter((r) => r.enabled).length} activas / {customRules.length} guardadas
              </span>
            </div>
            <textarea
              value={forgeJson}
              onChange={(e) => setForgeJson(e.target.value)}
              rows={7}
              spellCheck={false}
              className="w-full bg-[#080A0D] border border-slate-800 rounded-md p-2.5 font-mono text-[11px] text-slate-200 focus:outline-none focus:border-[#C8A24A]/70"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleTestForgeLive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-200 bg-[#080A0D] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
              >
                <Play className="w-3 h-3" />
                Probar en vivo
              </button>
              <button
                type="button"
                onClick={() => void handleSaveForge()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#C8A24A] text-[#080A0D] rounded hover:bg-[#d8b45c] cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                Guardar estrategia
              </button>
              <button
                type="button"
                onClick={() => setForgeJson(JSON.stringify(SAMPLE_FORGE_RULE, null, 2))}
                className="px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                Restaurar ejemplo
              </button>
            </div>
            {forgeStatus && (
              <p className={`text-xs font-mono ${forgeStatus.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                {forgeStatus.text}
              </p>
            )}
            {customRules.length > 0 && (
              <div className="divide-y divide-slate-800/50 text-xs">
                {customRules.map((rule) => (
                  <div key={rule.id} className="py-2 flex items-center justify-between gap-2">
                    <span className="text-slate-200 truncate">
                      {rule.name}{' '}
                      <span className="font-mono text-[10px] text-slate-500">
                        ({rule.direction} · {rule.enabled ? 'ON' : 'OFF'})
                      </span>
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void onToggleCustomRule(rule)}
                        className="text-[11px] font-mono text-slate-300 border border-slate-700 px-2 py-0.5 rounded hover:bg-slate-800 cursor-pointer"
                      >
                        {rule.enabled ? 'Pausar' : 'Activar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeleteCustomRule(rule.id)}
                        className="text-slate-500 hover:text-[#EF4444] cursor-pointer"
                        aria-label={`Eliminar ${rule.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* BLOQUE B — Capas 1 y 3 (QuantEngineConfig) */}
        <section className="xl:col-span-5 stealth-panel p-5 space-y-4">
          <div className="border-b border-[#1C222B] pb-3 flex items-baseline justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Bloque B · Capas 1 y 3 (Motor Cuantitativo)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Parámetros reales de <span className="font-mono">QuantEngineConfig</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#080A0D] border border-[#C8A24A]/60 text-[#C8A24A] rounded hover:bg-[#C8A24A]/10 cursor-pointer whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              Guardar Config
            </button>
          </div>

          {configSavedMsg && (
            <p className="text-xs font-mono text-[#22C55E]">{configSavedMsg}</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <label className="space-y-1">
              <span className="text-slate-400">Timing Régimen (Capa 1)</span>
              <select
                value={draftConfig.timingMode}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, timingMode: e.target.value as QuantEngineConfig['timingMode'] }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
              >
                <option value="ON_CANDLE">ON_CANDLE</option>
                <option value="HYBRID">HYBRID</option>
                <option value="INTRA_CANDLE">INTRA_CANDLE</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Acción al caducar TTL</span>
              <select
                value={draftConfig.ttlExpiredAction}
                onChange={(e) =>
                  setDraftConfig((c) => ({
                    ...c,
                    ttlExpiredAction: e.target.value as QuantEngineConfig['ttlExpiredAction'],
                  }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
              >
                <option value="DEFENSIVE_HALF">DEFENSIVE_HALF</option>
                <option value="BLOCK_NEW_ENTRIES">BLOCK_NEW_ENTRIES</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">TTL Régimen (seg)</span>
              <input
                type="number"
                min={30}
                max={3600}
                value={draftConfig.regimeTtlSec}
                onChange={(e) => setDraftConfig((c) => ({ ...c, regimeTtlSec: Number(e.target.value) }))}
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Ejecución (Capa 3)</span>
              <select
                value={draftConfig.executionMode}
                onChange={(e) =>
                  setDraftConfig((c) => ({
                    ...c,
                    executionMode: e.target.value as QuantEngineConfig['executionMode'],
                  }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
              >
                <option value="AUTO">AUTO</option>
                <option value="ALO">ALO</option>
                <option value="IOC">IOC</option>
              </select>
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="flex justify-between text-slate-400">
                <span>Umbral Meta-Labeling (p)</span>
                <span className="font-mono tabular-nums text-[#C8A24A]">
                  {draftConfig.metaProbabilityThreshold.toFixed(2)}
                </span>
              </span>
              <input
                type="range"
                min={0.5}
                max={0.9}
                step={0.01}
                value={draftConfig.metaProbabilityThreshold}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, metaProbabilityThreshold: Number(e.target.value) }))
                }
                className="w-full accent-[#C8A24A]"
              />
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="flex justify-between text-slate-400">
                <span>Fractional Kelly</span>
                <span className="font-mono tabular-nums text-[#C8A24A]">
                  {draftConfig.kellyFraction.toFixed(2)}x
                </span>
              </span>
              <input
                type="range"
                min={0.1}
                max={0.6}
                step={0.01}
                value={draftConfig.kellyFraction}
                onChange={(e) => setDraftConfig((c) => ({ ...c, kellyFraction: Number(e.target.value) }))}
                className="w-full accent-[#C8A24A]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Mín. Familias Confluencia</span>
              <input
                type="number"
                min={1}
                max={8}
                value={draftConfig.minConfluenceFamilies}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, minConfluenceFamilies: Number(e.target.value) }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Riesgo Máx / Trade (%)</span>
              <input
                type="number"
                min={0.1}
                max={5}
                step={0.1}
                value={draftConfig.maxRiskPerTradePct}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, maxRiskPerTradePct: Number(e.target.value) }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Vol Target ATR Mult</span>
              <input
                type="number"
                min={0.3}
                max={2.5}
                step={0.1}
                value={draftConfig.volTargetAtrMult}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, volTargetAtrMult: Number(e.target.value) }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Portfolio Heat Máx (%)</span>
              <input
                type="number"
                min={1}
                max={20}
                step={0.5}
                value={draftConfig.maxPortfolioHeatPct}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, maxPortfolioHeatPct: Number(e.target.value) }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Correlación Máx BTC</span>
              <input
                type="number"
                min={0.1}
                max={1}
                step={0.05}
                value={draftConfig.maxCorrelatedExposure}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, maxCorrelatedExposure: Number(e.target.value) }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Umbral Fill Adverso</span>
              <input
                type="number"
                min={0.05}
                max={0.95}
                step={0.05}
                value={draftConfig.adverseFillRateThreshold}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, adverseFillRateThreshold: Number(e.target.value) }))
                }
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Time-Stop (velas 1m)</span>
              <input
                type="number"
                min={3}
                max={120}
                value={draftConfig.timeStopBars}
                onChange={(e) => setDraftConfig((c) => ({ ...c, timeStopBars: Number(e.target.value) }))}
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Parámetro k Bayesiano</span>
              <input
                type="number"
                min={2}
                max={100}
                value={draftConfig.bayesianK}
                onChange={(e) => setDraftConfig((c) => ({ ...c, bayesianK: Number(e.target.value) }))}
                className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono tabular-nums text-slate-200"
              />
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="flex justify-between text-slate-400">
                <span>Cuota Mínima Ancla Histórica (Candado 1)</span>
                <span className="font-mono tabular-nums text-[#C8A24A]">
                  {(draftConfig.minHistoricalAnchorRatio * 100).toFixed(0)}%
                </span>
              </span>
              <input
                type="range"
                min={0.15}
                max={0.8}
                step={0.05}
                value={draftConfig.minHistoricalAnchorRatio}
                onChange={(e) =>
                  setDraftConfig((c) => ({ ...c, minHistoricalAnchorRatio: Number(e.target.value) }))
                }
                className="w-full accent-[#C8A24A]"
              />
            </label>
          </div>
        </section>
      </div>

      {/* WarCore Forge Bar + featureMask console */}
      <section className="stealth-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Fundición WarCore (Agentes 06 y 07 en WebWorker aislado)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {cycleProgress
                ? `[${cycleProgress.stage}] ${cycleProgress.pct}% · ${cycleProgress.detail}`
                : 'Entrena regresión logística L2 optimizada por Expectancy R y ejecuta Walk-Forward OOS.'}
            </p>
          </div>
          <button
            type="button"
            disabled={cycleRunning}
            onClick={() => void onRunForgeCandidate()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#C8A24A] text-[#04060A] rounded-[2px] hover:bg-[#d8b45c] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Flame className="w-3.5 h-3.5" />
            Fundir Revisión Candidata (rev {activeBrain.revision + 1})
          </button>
        </div>

        {/* 16-feature mask & weights */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 pt-2 border-t border-slate-800/70">
          {BRAIN_FEATURE_NAMES.map((name, idx) => {
            const enabled = displayBrain.featureMask[idx] !== false;
            const w = displayBrain.metaWeights[idx] ?? 0;
            return (
              <div
                key={name}
                className={`rounded p-2 text-[10px] font-mono tabular-nums border ${
                  enabled
                    ? 'bg-[#080A0D] border-slate-800 text-slate-200'
                    : 'bg-[#080A0D]/40 border-slate-800/40 text-slate-600'
                }`}
              >
                <div className="truncate">{name}</div>
                <div className={`mt-0.5 ${!enabled ? 'text-slate-600' : w >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
                  {enabled ? fmtSigned(w, 2) : 'OFF'}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
