import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { LivingBrainCanvas } from './components/LivingBrainCanvas.tsx';
import {
  TacticalToasts,
  type TacticalToastItem,
  type TacticalToastTone,
} from './components/TacticalToasts.tsx';
import { CortexVaultTab } from './components/tabs/CortexVaultTab.tsx';
import { FleetDistroTab } from './components/tabs/FleetDistroTab.tsx';
import { GhostRadarTab } from './components/tabs/GhostRadarTab.tsx';
import { MarketArchiveTab } from './components/tabs/MarketArchiveTab.tsx';
import { RedTeamAuditTab } from './components/tabs/RedTeamAuditTab.tsx';
import { WarcoreFoundryTab } from './components/tabs/WarcoreFoundryTab.tsx';
import {
  BrainInferenceEngine,
  buildBaselineBrainPackage,
} from './core/brainInference.ts';
import { CircularOrchestrator } from './core/circularOrchestrator.ts';
import {
  BRAIN_ID,
  DEFAULT_SYMBOLS,
  HL_UNIVERSE_TOP54,
  QUICK_PERPS,
  TUG_WATERMARK,
} from './core/constants.ts';
import {
  fetchHyperliquidClearinghouseState,
  fetchHyperliquidUserFills,
  isValidHyperliquidAddress,
} from './core/cortexForensic.ts';
import {
  computeUnifiedFillMetrics,
  reconstructAndAttributeTrades,
} from './core/realMetricsEngine.ts';
import { GhostValidator } from './core/ghostValidator.ts';
import { sealBrainPackage } from './core/releaseCrypto.ts';
import type {
  AgentLogEntry,
  AgentStatus,
  BrainDecision,
  CandleInterval,
  ClearinghouseStateSummary,
  CorpusEntry,
  CustomStrategyRule,
  FleetBotDestination,
  FleetFillRecord,
  ForensicAuditSummary,
  GhostValidatorSnapshot,
  MarketSnapshot,
  OrchestratorAgentStatus,
  QuantEngineConfig,
  QuarantineRecord,
  RelaySettings,
  TugBrainPackage,
  WorkerInMessage,
  WorkerOutMessage,
} from './core/types.ts';
import {
  appendAgentLog,
  clearMasterAddress,
  deleteCustomStrategy,
  getAgentLogs,
  getAllCandles,
  getBrainRevisions,
  getCorpusDocs,
  getCounterExamples,
  getCustomStrategies,
  getFleetBots,
  getFleetFills,
  getFundingHistory,
  getQuarantineRecords,
  initFoundryDb,
  loadGlobalState,
  loadGlobalStateSync,
  loadRelaySettings,
  pruneAgentLogs,
  putBrainRevision,
  putCustomStrategy,
  saveGlobalState,
  saveMasterAddress,
  upsertCandles,
  upsertCounterExamples,
  upsertFundingHistory,
} from './storage/foundryDb.ts';

type ConsoleTab =
  | '01-GhostRadar'
  | '02-CortexVault'
  | '03-MarketArchive'
  | '04-WarcoreFoundry'
  | '05-RedTeamAudit'
  | '06-FleetDistro';

const TABS: readonly ConsoleTab[] = [
  '01-GhostRadar',
  '02-CortexVault',
  '03-MarketArchive',
  '04-WarcoreFoundry',
  '05-RedTeamAudit',
  '06-FleetDistro',
] as const;

const TAB_LABELS: Record<ConsoleTab, string> = {
  '01-GhostRadar': '01-LiveRadar',
  '02-CortexVault': '02-CortexVault',
  '03-MarketArchive': '03-MarketArchive',
  '04-WarcoreFoundry': '04-WarcoreFoundry',
  '05-RedTeamAudit': '05-RedTeamAudit',
  '06-FleetDistro': '06-FleetDistro',
};

const CYCLE_PHASES = [
  { key: 'HARVEST', label: '1·HL' },
  { key: 'FORENSIC', label: '2·Córtex' },
  { key: 'DATASET', label: '3·Dataset' },
  { key: 'WARCORE', label: '4·WarCore' },
  { key: 'RED_TEAM', label: '5·RedTeam' },
  { key: 'DONE', label: '6·Sello' },
] as const;

function agentBadgeStyle(state: OrchestratorAgentStatus['state']): string {
  switch (state) {
    case 'OK':
      return 'border-[#22C55E]/60 text-[#22C55E] bg-[#22C55E]/10';
    case 'WARN':
      return 'border-[#C8A24A]/70 text-[#C8A24A] bg-[#C8A24A]/10';
    case 'ERROR':
      return 'border-[#EF4444]/70 text-[#EF4444] bg-[#EF4444]/10';
    case 'RUNNING':
      return 'border-sky-400/70 text-sky-300 bg-sky-500/10';
    default:
      return 'border-[#1C222B] text-slate-500 bg-[#04060A]';
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ConsoleTab>('01-GhostRadar');
  const [selectedSymbol, setSelectedSymbol] = useState<string>('BTC');
  const [subscribedSymbols, setSubscribedSymbols] = useState<string[]>([...DEFAULT_SYMBOLS]);
  const [perpQuery, setPerpQuery] = useState<string>('');
  const [toasts, setToasts] = useState<TacticalToastItem[]>([]);

  const syncMirror = useMemo(() => loadGlobalStateSync(), []);
  const [wsState, setWsState] = useState<'CONNECTING' | 'OPEN' | 'RECONNECTING' | 'CLOSED'>('CONNECTING');
  const [workerAgents, setWorkerAgents] = useState<AgentStatus[]>([]);
  const [orchestratorAgents, setOrchestratorAgents] = useState<OrchestratorAgentStatus[]>(
    () => syncMirror?.orchestratorAgents ?? [],
  );

  const [snapshots, setSnapshots] = useState<Record<string, MarketSnapshot>>({});
  const [decisions, setDecisions] = useState<Record<string, BrainDecision>>({});

  const [brainPkg, setBrainPkg] = useState<TugBrainPackage>(() => buildBaselineBrainPackage(1));
  const [challengerPkg, setChallengerPkg] = useState<TugBrainPackage | null>(null);
  const [revisions, setRevisions] = useState<TugBrainPackage[]>([]);

  const [fleetFills, setFleetFills] = useState<FleetFillRecord[]>([]);
  const [quarantineRecords, setQuarantineRecords] = useState<QuarantineRecord[]>([]);
  const [corpusDocs, setCorpusDocs] = useState<CorpusEntry[]>([]);
  const [customRules, setCustomRules] = useState<CustomStrategyRule[]>([]);
  const [fleetBots, setFleetBots] = useState<FleetBotDestination[]>([]);
  const [relaySettings, setRelaySettings] = useState<RelaySettings | null>(null);
  const [agentLogs, setAgentLogs] = useState<AgentLogEntry[]>([]);
  const [lastForensic, setLastForensic] = useState<ForensicAuditSummary | null>(
    () => syncMirror?.lastForensic ?? null,
  );
  const [ghostSnap, setGhostSnap] = useState<GhostValidatorSnapshot | null>(null);
  const [historicalCeCount, setHistoricalCeCount] = useState<number>(0);
  const [masterAddress, setMasterAddress] = useState<string>(
    () => syncMirror?.masterAddress ?? '',
  );
  const [clearinghouse, setClearinghouse] = useState<ClearinghouseStateSummary | null>(
    () => syncMirror?.clearinghouse ?? null,
  );
  const [accountBusy, setAccountBusy] = useState<boolean>(false);
  const [accountStatus, setAccountStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const [cycleRunning, setCycleRunning] = useState(false);
  const [cycleProgress, setCycleProgress] = useState<{
    stage: string;
    pct: number;
    detail: string;
  } | null>(null);
  const [globalNotice, setGlobalNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const feedWorkerRef = useRef<Worker | null>(null);
  const trainerWorkerRef = useRef<Worker | null>(null);
  const engineRef = useRef<BrainInferenceEngine>(new BrainInferenceEngine());
  const ghostRef = useRef<GhostValidator | null>(null);
  const orchestratorRef = useRef<CircularOrchestrator | null>(null);
  const brainRef = useRef<TugBrainPackage>(brainPkg);
  const rulesRef = useRef<CustomStrategyRule[]>(customRules);
  const relayRef = useRef<RelaySettings | null>(relaySettings);
  const subscribedRef = useRef<string[]>(subscribedSymbols);

  useEffect(() => {
    brainRef.current = brainPkg;
    ghostRef.current?.setChampionBrain(brainPkg);
  }, [brainPkg]);

  useEffect(() => {
    rulesRef.current = customRules;
  }, [customRules]);

  useEffect(() => {
    relayRef.current = relaySettings;
  }, [relaySettings]);

  useEffect(() => {
    subscribedRef.current = subscribedSymbols;
  }, [subscribedSymbols]);

  const lastRegimeRef = useRef<string | null>(null);
  const lastQuarantineCountRef = useRef<number>(0);
  const lastAgentsPersistRef = useRef<number>(0);
  const autoBootstrapDoneRef = useRef<boolean>(false);

  const pushToast = useCallback((tone: TacticalToastTone, title: string, detail: string) => {
    const id = `toast-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
    setToasts((prev) => [{ id, title, detail, tone, ts: Date.now() }, ...prev].slice(0, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showNotice = useCallback((ok: boolean, text: string) => {
    setGlobalNotice({ ok, text });
  }, []);

  const refreshAllData = useCallback(async () => {
    try {
      const [
        storedRevs,
        docs,
        rules,
        logs,
        fills,
        quarantine,
        bots,
        relay,
        storedCe,
      ] = await Promise.all([
        getBrainRevisions(),
        getCorpusDocs(),
        getCustomStrategies(),
        getAgentLogs(160),
        getFleetFills(3000),
        getQuarantineRecords(400),
        getFleetBots(),
        loadRelaySettings(),
        getCounterExamples(1000),
      ]);
      setRevisions(storedRevs);
      setCorpusDocs(docs);
      setCustomRules(rules);
      setAgentLogs(logs);
      setFleetFills(fills);
      setQuarantineRecords(quarantine);
      setFleetBots(bots);
      setRelaySettings(relay);

      // Reconstruir y contar contra-ejemplos reales desde los trades cerrados existentes
      let ceCount = storedCe.filter((c) => c.labeled).length;
      if (fills.length > 0) {
        const [c15, c5, c1, fh] = await Promise.all([
          getAllCandles('15m', 15000),
          getAllCandles('5m', 8000),
          getAllCandles('1m', 4000),
          getFundingHistory(undefined, 5000),
        ]);
        const unified = computeUnifiedFillMetrics(fills);
        const attr = reconstructAndAttributeTrades(unified.pairedTrades, c15, c5, c1, fh);
        if (attr.counterExamples.length > 0) {
          await upsertCounterExamples(attr.counterExamples).catch(() => {});
          ceCount = Math.max(ceCount, attr.counterExamples.length);
        }
      }
      setHistoricalCeCount(ceCount);
    } catch (err) {
      showNotice(false, err instanceof Error ? err.message : 'Error leyendo IndexedDB.');
    }
  }, [showNotice]);

  // Inicializar IndexedDB + revisión base + estado global persistido + Orquestador 8 Agentes
  useEffect(() => {
    let active = true;
    const boot = async () => {
      try {
        const baseline = buildBaselineBrainPackage(1);
        await initFoundryDb(baseline);
        const [storedRevs, globalState] = await Promise.all([
          getBrainRevisions(),
          loadGlobalState(),
        ]);
        if (!active) return;

        const champion =
          storedRevs.find((r) => r.status === 'CHAMPION') ?? storedRevs[0] ?? baseline;
        const staging = storedRevs.find((r) => r.status === 'STAGING') ?? null;

        setRevisions(storedRevs);
        setBrainPkg(champion);
        setChallengerPkg(staging);
        if (globalState.masterAddress) {
          setMasterAddress(globalState.masterAddress);
        }
        if (globalState.clearinghouse) {
          setClearinghouse(globalState.clearinghouse);
        }
        if (globalState.lastForensic) {
          setLastForensic(globalState.lastForensic);
        }

        const ghost = new GhostValidator(champion, staging ?? champion, 0, {
          onCounterExampleLabeled: (ce) => {
            void upsertCounterExamples([ce]).catch(() => {});
          },
        });
        ghostRef.current = ghost;
        setGhostSnap(ghost.getSnapshot());

        const orch = new CircularOrchestrator(
          {
            onAgentsUpdate: (agents) => {
              setOrchestratorAgents(agents);
              const now = Date.now();
              if (now - lastAgentsPersistRef.current >= 1200) {
                lastAgentsPersistRef.current = now;
                void saveGlobalState({ orchestratorAgents: agents }).catch(() => {});
              }
            },
            onLog: (entry) => setAgentLogs((prev) => [entry, ...prev].slice(0, 160)),
            onProgress: (stage, pct, detail) => setCycleProgress({ stage, pct, detail }),
            onChampionChanged: (pkg) => {
              setBrainPkg(pkg);
              void getBrainRevisions().then(setRevisions).catch(() => {});
            },
            onChallengerChanged: (pkg) => {
              setChallengerPkg(pkg);
              void getBrainRevisions().then(setRevisions).catch(() => {});
            },
          },
          globalState.orchestratorAgents,
        );
        orchestratorRef.current = orch;
        setOrchestratorAgents(orch.getAgents());

        await refreshAllData();

        // Auto-bootstrap silencioso en segundo plano si los datos están vencidos (>15 min)
        if (!autoBootstrapDoneRef.current && active) {
          autoBootstrapDoneRef.current = true;
          const staleMs = 15 * 60_000;
          const now = Date.now();

          if (
            globalState.masterAddress &&
            isValidHyperliquidAddress(globalState.masterAddress) &&
            (now - globalState.lastAccountSyncAt > staleMs || !globalState.clearinghouse)
          ) {
            void (async () => {
              try {
                const [fillsSummary, chState] = await Promise.all([
                  fetchHyperliquidUserFills(globalState.masterAddress),
                  fetchHyperliquidClearinghouseState(globalState.masterAddress),
                ]);
                if (!active) return;
                setClearinghouse(chState);
                setLastForensic(fillsSummary);
                await saveGlobalState({
                  masterAddress: globalState.masterAddress,
                  clearinghouse: chState,
                  lastForensic: fillsSummary,
                  lastAccountSyncAt: Date.now(),
                });
                await refreshAllData();
              } catch {
                // Silent background retry failure; user can still sync manually
              }
            })();
          }

          if (now - globalState.lastArchiveSyncAt > staleMs) {
            window.setTimeout(() => {
              const worker = feedWorkerRef.current;
              if (!worker) return;
              const top10 = HL_UNIVERSE_TOP54.slice(0, 10);
              for (const sym of top10) {
                worker.postMessage({
                  type: 'REQUEST_CANDLE_BACKFILL',
                  symbol: sym,
                  interval: '15m',
                  bars: 1344,
                } satisfies WorkerInMessage);
                worker.postMessage({
                  type: 'REQUEST_CANDLE_BACKFILL',
                  symbol: sym,
                  interval: '1h',
                  bars: 336,
                } satisfies WorkerInMessage);
                worker.postMessage({
                  type: 'REQUEST_FUNDING_BACKFILL',
                  symbol: sym,
                  days: 14,
                } satisfies WorkerInMessage);
              }
              void saveGlobalState({ lastArchiveSyncAt: Date.now() }).catch(() => {});
            }, 800);
          }
        }
      } catch (err) {
        if (!active) return;
        showNotice(false, err instanceof Error ? err.message : 'Fallo al iniciar IndexedDB.');
      }
    };
    void boot();
    return () => {
      active = false;
    };
  }, [refreshAllData, showNotice]);

  const postToFeedWorker = useCallback((msg: WorkerInMessage) => {
    feedWorkerRef.current?.postMessage(msg);
  }, []);

  // Arrancar los 2 WebWorkers aislados (feed.worker.ts y trainer.worker.ts)
  useEffect(() => {
    const feedWorker = new Worker(new URL('./workers/feed.worker.ts', import.meta.url), {
      type: 'module',
    });
    const trainerWorker = new Worker(new URL('./workers/trainer.worker.ts', import.meta.url), {
      type: 'module',
    });
    feedWorkerRef.current = feedWorker;
    trainerWorkerRef.current = trainerWorker;

    let lastGhostUiAt = 0;

    feedWorker.onmessage = (ev: MessageEvent<WorkerOutMessage>) => {
      const msg = ev.data;
      if (!msg) return;

      switch (msg.type) {
        case 'SNAPSHOT_BATCH': {
          const nextSnaps: Record<string, MarketSnapshot> = {};
          const nextDecs: Record<string, BrainDecision> = {};
          const engine = engineRef.current;
          const activeBrain = brainRef.current;
          const activeRules = rulesRef.current;
          const ghost = ghostRef.current;

          for (let i = 0; i < msg.snapshots.length; i++) {
            const s = msg.snapshots[i];
            nextSnaps[s.symbol] = s;
            nextDecs[s.symbol] = engine.evaluate(s, activeBrain, activeRules);
            ghost?.onSnapshot(s, activeRules);
          }

          setSnapshots((prev) => ({ ...prev, ...nextSnaps }));
          setDecisions((prev) => ({ ...prev, ...nextDecs }));

          const now = Date.now();
          if (ghost && now - lastGhostUiAt >= 250) {
            lastGhostUiAt = now;
            const gSnap = ghost.getSnapshot();
            setGhostSnap(gSnap);
            orchestratorRef.current?.updateExternalAgent(
              'AGENT-03',
              'OK',
              `Champion v${activeBrain.revision} · ${gSnap.counterExamplesCaptured} obs. L2`,
            );
          }
          break;
        }
        case 'CANDLES_BATCH': {
          void upsertCandles(msg.candles).catch(() => {});
          break;
        }
        case 'FUNDING_HISTORY_BATCH': {
          void upsertFundingHistory(msg.entries).catch(() => {});
          break;
        }
        case 'WS_STATE': {
          setWsState(msg.state);
          orchestratorRef.current?.updateExternalAgent(
            'AGENT-01',
            msg.state === 'OPEN'
              ? 'OK'
              : msg.state === 'RECONNECTING'
                ? 'WARN'
                : msg.state === 'CONNECTING'
                  ? 'RUNNING'
                  : 'IDLE',
            `WS ${msg.state} · ${msg.subscriptions.length} canales`,
          );
          break;
        }
        case 'AGENT_STATUS': {
          setWorkerAgents(msg.agents);
          const ag2 = msg.agents.find((a) => a.agentId === 'AGENT-02');
          if (ag2) {
            orchestratorRef.current?.updateExternalAgent(
              'AGENT-02',
              ag2.state === 'BACKOFF' ? 'WARN' : ag2.state === 'RUNNING' ? 'OK' : 'IDLE',
              ag2.detail,
            );
          }
          break;
        }
        case 'LOG': {
          setAgentLogs((prev) => [msg.entry, ...prev].slice(0, 160));
          void appendAgentLog(msg.entry)
            .then(() => pruneAgentLogs(500))
            .catch(() => {});
          break;
        }
        default:
          break;
      }
    };

    feedWorker.postMessage({ type: 'START', symbols: [...DEFAULT_SYMBOLS] } satisfies WorkerInMessage);

    return () => {
      feedWorker.postMessage({ type: 'STOP' } satisfies WorkerInMessage);
      feedWorker.terminate();
      trainerWorker.terminate();
      feedWorkerRef.current = null;
      trainerWorkerRef.current = null;
    };
  }, []);

  // Selección rápida o buscada de perpetuos Hyperliquid (manteniendo BTC anclado para beta/corr)
  const handleSelectSymbol = useCallback(
    (rawSymbol: string) => {
      const normalized = rawSymbol.trim();
      if (!normalized) return;
      const match = HL_UNIVERSE_TOP54.find(
        (s) => s.toLowerCase() === normalized.toLowerCase(),
      );
      const sym = match ?? normalized;
      setSelectedSymbol(sym);

      if (!subscribedRef.current.includes(sym)) {
        const nextSet = new Set<string>(['BTC', ...subscribedRef.current.slice(-2), sym]);
        const nextList = Array.from(nextSet).slice(0, 4);
        setSubscribedSymbols(nextList);
        postToFeedWorker({ type: 'ROTATE_SYMBOLS', symbols: nextList });
        showNotice(true, `Suscripción WS rotada hacia ${sym} (BTC anclado).`);
      }
    },
    [postToFeedWorker, showNotice],
  );

  const handlePerpSearchSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!perpQuery.trim()) return;
    handleSelectSymbol(perpQuery);
    setPerpQuery('');
  };

  const handleSyncMasterAccount = useCallback(
    async (rawAddress: string) => {
      const clean = rawAddress.trim();
      if (!isValidHyperliquidAddress(clean)) {
        setAccountStatus({
          ok: false,
          text: 'Dirección pública inválida. Se requiere formato 0x + 40 caracteres hexadecimales.',
        });
        return;
      }

      setAccountBusy(true);
      setAccountStatus(null);
      try {
        await saveMasterAddress(clean);
        setMasterAddress(clean);

        const [fillsSummary, chState] = await Promise.all([
          fetchHyperliquidUserFills(clean),
          fetchHyperliquidClearinghouseState(clean),
        ]);

        setClearinghouse(chState);
        setLastForensic(fillsSummary);
        await saveGlobalState({
          masterAddress: clean,
          clearinghouse: chState,
          lastForensic: fillsSummary,
          lastAccountSyncAt: Date.now(),
        });
        await refreshAllData();

        const msg =
          fillsSummary.accepted === 0
            ? `Cuenta guardada (${clean.slice(0, 6)}…${clean.slice(-4)}): 0 trades reales y ${chState.positions.length} posición(es) abierta(s).`
            : `Sincronización real OK: ${fillsSummary.accepted} trades reales, ${fillsSummary.deduplicated} dedup, ${chState.positions.length} posición(es) abierta(s).`;
        setAccountStatus({ ok: true, text: msg });
        pushToast('emerald', 'CUENTA REAL SINCRONIZADA', msg);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'No se pudo consultar https://api.hyperliquid.xyz/info.';
        setAccountStatus({ ok: false, text: msg });
        pushToast('crimson', 'ERROR HYPERLIQUID INFO', msg);
      } finally {
        setAccountBusy(false);
      }
    },
    [pushToast, refreshAllData],
  );

  const handleClearMasterAddress = useCallback(async () => {
    await clearMasterAddress();
    setMasterAddress('');
    setClearinghouse(null);
    setAccountStatus({
      ok: true,
      text: 'Master Address eliminada de IndexedDB. Sin cuenta pública vinculada.',
    });
  }, []);

  const handleRequestBackfill = useCallback(
    (symbol: string, interval: CandleInterval, bars: number) => {
      postToFeedWorker({
        type: 'REQUEST_CANDLE_BACKFILL',
        symbol,
        interval,
        bars,
      });
      void saveGlobalState({ lastArchiveSyncAt: Date.now() }).catch(() => {});
    },
    [postToFeedWorker],
  );

  const handleRequestFundingBackfill = useCallback(
    (symbol: string, days = 14) => {
      postToFeedWorker({
        type: 'REQUEST_FUNDING_BACKFILL',
        symbol,
        days,
      });
      void saveGlobalState({ lastArchiveSyncAt: Date.now() }).catch(() => {});
    },
    [postToFeedWorker],
  );

  const handleRunCircularCycle = useCallback(async () => {
    const orch = orchestratorRef.current;
    const trainer = trainerWorkerRef.current;
    const ghost = ghostRef.current;
    if (!orch || !trainer || !ghost || cycleRunning) return;

    setCycleRunning(true);
    setGlobalNotice(null);
    try {
      const report = await orch.runCircularCycle(
        brainRef.current,
        trainer,
        ghost,
        relayRef.current?.hmacSecret,
        () => {
          for (const sym of subscribedRef.current) {
            postToFeedWorker({
              type: 'REQUEST_CANDLE_BACKFILL',
              symbol: sym,
              interval: '1m',
              bars: 120,
            });
          }
        },
      );
      if (report.forensic) {
        setLastForensic(report.forensic);
        void saveGlobalState({
          lastForensic: report.forensic,
          orchestratorAgents: orch.getAgents(),
        }).catch(() => {});
      } else {
        void saveGlobalState({ orchestratorAgents: orch.getAgents() }).catch(() => {});
      }
      if (report.status === 'OK') {
        const msg = `rev ${report.candidateRevision ?? '?'} (${report.redTeamVerdict ?? 'OK'}) lista en Challenger.`;
        showNotice(true, `Ciclo completo: ${msg}`);
        pushToast('emerald', 'CICLO CIRCULAR OK', msg);
      } else {
        const msg = report.notes[0] ?? 'Ciclo finalizado con advertencias.';
        showNotice(false, msg);
        pushToast(report.status === 'ERROR' ? 'crimson' : 'brass', 'CICLO CIRCULAR', msg);
      }
      await refreshAllData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fallo ejecutando Ciclo Circular.';
      showNotice(false, msg);
      pushToast('crimson', 'ERROR EN CICLO', msg);
    } finally {
      setCycleRunning(false);
    }
  }, [cycleRunning, postToFeedWorker, pushToast, refreshAllData, showNotice]);

  const handleUpdateQuantConfig = useCallback(
    async (nextConfig: QuantEngineConfig) => {
      const updatedBase: TugBrainPackage = {
        ...brainRef.current,
        quantConfig: nextConfig,
        createdAt: Date.now(),
      };
      const sealed = await sealBrainPackage(updatedBase, relayRef.current?.hmacSecret);
      await putBrainRevision(sealed);
      setBrainPkg(sealed);
      ghostRef.current?.setChampionBrain(sealed);
      setRevisions(await getBrainRevisions());
      showNotice(true, `Configuración guardada y sellada en CHAMPION rev ${sealed.revision}.`);
    },
    [showNotice],
  );

  const handleSetManualOverride = useCallback(
    async (strategyId: string, weight: number | null) => {
      const current = brainRef.current;
      const nextWeights = { ...current.strategyWeights };
      const existing = nextWeights[strategyId];
      if (!existing) return;
      const blendedWeight =
        (1 - existing.alpha) * existing.priorWeight + existing.alpha * existing.fleetWeight;
      nextWeights[strategyId] = {
        ...existing,
        manualOverrideWeight: weight,
        finalWeight: weight ?? Math.max(0.5, Math.min(1.5, blendedWeight)),
      };
      const sealed = await sealBrainPackage(
        { ...current, strategyWeights: nextWeights },
        relayRef.current?.hmacSecret,
      );
      await putBrainRevision(sealed);
      setBrainPkg(sealed);
      ghostRef.current?.setChampionBrain(sealed);
      setRevisions(await getBrainRevisions());
      showNotice(
        true,
        weight === null
          ? `Override eliminado en ${strategyId}.`
          : `Override manual ${weight.toFixed(2)}x sellado en ${strategyId}.`,
      );
    },
    [showNotice],
  );

  const handleSaveCustomRule = useCallback(
    async (rule: CustomStrategyRule) => {
      await putCustomStrategy(rule);
      await refreshAllData();
      showNotice(true, `Regla "${rule.name}" guardada e inyectada en TUG777-CORE.`);
    },
    [refreshAllData, showNotice],
  );

  const handleToggleCustomRule = useCallback(
    async (rule: CustomStrategyRule) => {
      await putCustomStrategy({ ...rule, enabled: !rule.enabled, updatedAt: Date.now() });
      await refreshAllData();
    },
    [refreshAllData],
  );

  const handleDeleteCustomRule = useCallback(
    async (id: string) => {
      await deleteCustomStrategy(id);
      await refreshAllData();
    },
    [refreshAllData],
  );

  const handlePromoteCandidate = useCallback(
    async (candidate: TugBrainPackage, auditOverrideReason?: string) => {
      const orch = orchestratorRef.current;
      if (!orch) return;
      const promoted = await orch.promoteCandidate(candidate, {
        auditOverrideReason,
        hmacSecret: relayRef.current?.hmacSecret,
      });
      setChallengerPkg(null);
      setRevisions(await getBrainRevisions());
      showNotice(true, `Revisión rev ${promoted.revision} promovida a CHAMPION.`);
      pushToast('emerald', 'PROMOCIÓN CHAMPION', `TUG777-CORE rev ${promoted.revision} activa.`);
    },
    [pushToast, showNotice],
  );

  const handleRollback = useCallback(
    async (targetRevision: number) => {
      const orch = orchestratorRef.current;
      if (!orch) return;
      const restored = await orch.rollbackToRevision(
        targetRevision,
        relayRef.current?.hmacSecret,
      );
      setRevisions(await getBrainRevisions());
      showNotice(true, `Rollback 1-Clic completado a rev ${restored.revision}.`);
      pushToast('brass', 'ROLLBACK 1-CLIC', `Restaurada revisión CHAMPION rev ${restored.revision}.`);
    },
    [pushToast, showNotice],
  );

  const harvesterAgent = useMemo(
    () => workerAgents.find((a) => a.agentId === 'AGENT-02'),
    [workerAgents],
  );

  const activeDecision = decisions[selectedSymbol];
  const activeRegime = activeDecision?.regime ?? 'RANGO';

  // Toast real por cambio de régimen del par activo
  useEffect(() => {
    if (!activeDecision) return;
    if (lastRegimeRef.current && lastRegimeRef.current !== activeDecision.regime) {
      const tone: TacticalToastTone =
        activeDecision.regime === 'CAOS'
          ? 'crimson'
          : activeDecision.regime === 'IMPULSO'
            ? 'brass'
            : 'cyan';
      pushToast(
        tone,
        `CAMBIO RÉGIMEN · ${selectedSymbol}`,
        `${lastRegimeRef.current} → ${activeDecision.regime} (${Math.round(activeDecision.regimeConfidence * 100)}%)`,
      );
    }
    lastRegimeRef.current = activeDecision.regime;
  }, [activeDecision, pushToast, selectedSymbol]);

  // Toast real cuando entran registros nuevos a Cuarentena
  useEffect(() => {
    if (
      lastQuarantineCountRef.current > 0 &&
      quarantineRecords.length > lastQuarantineCountRef.current
    ) {
      const delta = quarantineRecords.length - lastQuarantineCountRef.current;
      pushToast(
        'brass',
        'CUARENTENA CÓRTEX',
        `+${delta} registro(s) aislado(s) fuera del entrenamiento.`,
      );
    }
    lastQuarantineCountRef.current = quarantineRecords.length;
  }, [quarantineRecords.length, pushToast]);

  const activePhaseIdx = useMemo(() => {
    if (!cycleProgress) return -1;
    if (cycleProgress.stage === 'DONE') return 5;
    if (cycleProgress.stage === 'RED_TEAM') return 4;
    if (cycleProgress.stage === 'WARCORE') return 3;
    if (cycleProgress.stage === 'DATASET') return 2;
    if (cycleProgress.stage === 'FORENSIC') return 1;
    return 0;
  }, [cycleProgress]);

  const wsLabel =
    wsState === 'OPEN'
      ? 'LIVE'
      : wsState === 'RECONNECTING' || wsState === 'CONNECTING'
        ? 'RECONNECTING'
        : 'OFFLINE';

  return (
    <div className="relative min-h-screen bg-[#04060A] text-slate-100 flex flex-col overflow-x-hidden">
      {/* Tinte periférico ultra sutil por régimen activo */}
      <div
        aria-hidden="true"
        className={`fixed inset-0 pointer-events-none z-0 transition-opacity duration-500 ${
          activeRegime === 'CAOS' ? 'regime-chaos-pulse' : ''
        }`}
        style={{
          background:
            activeRegime === 'CAOS'
              ? 'radial-gradient(ellipse at top, rgba(239,68,68,0.065), transparent 55%)'
              : activeRegime === 'IMPULSO'
                ? 'radial-gradient(ellipse at top, rgba(200,162,74,0.05), transparent 55%)'
                : 'radial-gradient(ellipse at top, rgba(56,189,248,0.045), transparent 55%)',
        }}
      />

      {/* Línea superior de telemetría 1px por régimen */}
      <div
        aria-hidden="true"
        className={`fixed top-0 left-0 right-0 h-px z-40 transition-colors duration-300 ${
          activeRegime === 'CAOS'
            ? 'bg-[#EF4444] regime-chaos-pulse'
            : activeRegime === 'IMPULSO'
              ? 'bg-[#C8A24A]/80'
              : 'bg-[#38BDF8]/70'
        }`}
      />

      {/* ================= CABECERA SUPERIOR: MARCA + MARCA PLANA tug777 + ESTADO + CICLO ================= */}
      <header className="relative z-30 bg-[rgba(4,6,10,0.92)]">
        <div className="px-4 lg:px-6 pt-3 pb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-3 shrink-0">
            <h1 className="text-sm font-semibold tracking-[0.1em] text-slate-100 whitespace-nowrap">
              TUG777 BRAIN FOUNDRY
            </h1>
            {/* Marca de agua fija grabada láser: texto plano sin caja, borde ni fondo */}
            <span className="text-[11px] font-mono tracking-[0.28em] opacity-30 text-slate-300 select-none">
              {TUG_WATERMARK}
            </span>
            <span className="h-3.5 w-px bg-[#1C222B] hidden sm:inline-block" aria-hidden="true" />
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums whitespace-nowrap ${
                wsState === 'OPEN'
                  ? 'text-[#22C55E]'
                  : wsState === 'CLOSED'
                    ? 'text-[#EF4444]'
                    : 'text-[#C8A24A]'
              }`}
            >
              {wsState === 'OPEN' && (
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" aria-hidden="true" />
              )}
              {wsLabel}
            </span>
            <span className="text-[11px] font-mono tabular-nums text-[#C8A24A] whitespace-nowrap">
              {BRAIN_ID} rev {brainPkg.revision}
            </span>
          </div>

          {/* Bus Óptico de los 8 Agentes (01–08) con pulso luminoso en Ciclo Circular */}
          <div
            className="relative flex items-center gap-1.5 py-0.5 overflow-x-auto max-w-full"
            aria-label="Bus óptico de los 8 Agentes"
          >
            <div className="pointer-events-none absolute left-2 right-2 top-1/2 -translate-y-1/2 h-px bg-[#1C222B] overflow-hidden">
              {cycleRunning && (
                <div className="w-1/3 h-full bg-gradient-to-r from-transparent via-[#C8A24A] to-transparent optical-bus-pulse" />
              )}
            </div>
            {orchestratorAgents.map((ag) => (
              <span
                key={ag.agentId}
                title={`Agente ${ag.code} · ${ag.name}: ${ag.state} — ${ag.detail}`}
                className={`relative z-10 px-1.5 py-0.5 text-[10px] font-mono tabular-nums border rounded-[2px] ${agentBadgeStyle(ag.state)}`}
              >
                {ag.code}
              </span>
            ))}
          </div>

          {/* Botón maestro EJECUTAR CICLO CIRCULAR */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              disabled={cycleRunning}
              onClick={() => void handleRunCircularCycle()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold tracking-[0.08em] bg-[#C8A24A] text-[#04060A] rounded-[2px] hover:bg-[#d8b45c] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${cycleRunning ? 'animate-spin' : ''}`} />
              {cycleRunning ? 'EJECUTANDO CICLO…' : 'EJECUTAR CICLO CIRCULAR'}
            </button>
          </div>
        </div>

        {/* Barra de progreso de las 6 fases (solo visible cuando existe un ciclo activo o completado) */}
        {cycleProgress && (
          <div className="px-4 lg:px-6 pb-2 flex flex-wrap items-center justify-between gap-3 text-[10px] font-mono">
            <div className="flex items-center gap-1.5">
              {CYCLE_PHASES.map((phase, idx) => (
                <span
                  key={phase.key}
                  className={`px-1.5 py-0.5 rounded-[2px] border ${
                    idx < activePhaseIdx || (phase.key === 'DONE' && cycleProgress.stage === 'DONE')
                      ? 'border-[#22C55E]/60 text-[#22C55E] bg-[#22C55E]/10'
                      : idx === activePhaseIdx
                        ? 'border-[#C8A24A] text-[#C8A24A] bg-[#C8A24A]/15'
                        : 'border-[#1C222B] text-slate-600'
                  }`}
                >
                  {phase.label}
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2 text-slate-400">
              <div className="w-28 h-1.5 bg-[#04060A] overflow-hidden border border-[#1C222B]">
                <div
                  className="h-full bg-[#C8A24A] transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, cycleProgress.pct))}%` }}
                />
              </div>
              <span className="tabular-nums text-slate-300">{cycleProgress.pct}%</span>
              <span className="truncate max-w-[240px]">{cycleProgress.detail}</span>
            </div>
          </div>
        )}
      </header>

      {/* ================= CEREBRO HOLOGRÁFICO VIVO (SIN BORDES NI RECUADROS) ================= */}
      <div className="relative z-10 w-full h-[320px] md:h-[400px]">
        <LivingBrainCanvas
          regime={activeDecision?.regime}
          conditionalProb={activeDecision?.conditionalProb}
          isCycleRunning={cycleRunning}
          className="h-full"
        />
      </div>

      {/* ================= BARRA FIJA DE LAS 6 PESTAÑAS + SELECTOR RÁPIDO ================= */}
      <div className="sticky top-0 z-30 px-4 lg:px-6 py-2 border-y border-[#1C222B] flex flex-wrap items-center justify-between gap-3 bg-[rgba(11,14,19,0.92)] backdrop-blur-[4px]">
        <nav className="flex items-center gap-1 overflow-x-auto max-w-full" aria-label="Navegación principal">
          {TABS.map((tab) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`px-2.5 py-1 text-xs font-mono whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                    active
                      ? 'text-slate-100 border-[#C8A24A] bg-[#04060A]/75'
                      : 'text-slate-400 border-transparent hover:text-slate-200'
                  }`}
                >
                  {TAB_LABELS[tab]}
                </button>
              );
            })}
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 overflow-x-auto max-w-full">
              {QUICK_PERPS.map((sym) => {
                const isActive = selectedSymbol === sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => handleSelectSymbol(sym)}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded-[2px] border transition-colors cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'border-[#C8A24A] text-[#C8A24A] bg-[#C8A24A]/10'
                        : 'border-[#1C222B] text-slate-400 hover:border-slate-600 hover:text-slate-200'
                    }`}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handlePerpSearchSubmit} className="relative flex items-center">
              <Search className="w-3 h-3 text-slate-500 absolute left-2 pointer-events-none" />
              <input
                type="text"
                list="hl-perp-universe"
                value={perpQuery}
                onChange={(e) => setPerpQuery(e.target.value)}
                placeholder="Buscar perp HL…"
                className="w-32 bg-[#04060A] border border-[#1C222B] rounded-[2px] pl-6 pr-2 py-0.5 text-[11px] font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#C8A24A]"
              />
              <datalist id="hl-perp-universe">
                {HL_UNIVERSE_TOP54.map((sym) => (
                  <option key={sym} value={sym} />
                ))}
              </datalist>
            </form>
          </div>
      </div>

      {/* Notificación global discreta */}
      {globalNotice && (
        <div
          className={`relative z-20 px-4 lg:px-6 py-2 text-xs font-mono border-b flex items-center justify-between gap-4 ${
            globalNotice.ok
              ? 'bg-[#22C55E]/10 border-[#22C55E]/30 text-[#22C55E]'
              : 'bg-[#EF4444]/10 border-[#EF4444]/30 text-[#EF4444]'
          }`}
        >
          <span>{globalNotice.text}</span>
          <button
            type="button"
            onClick={() => setGlobalNotice(null)}
            className="text-[11px] underline opacity-80 hover:opacity-100 cursor-pointer shrink-0"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* ================= CONTENIDO DE LAS 6 PESTAÑAS ================= */}
      <main className="relative z-10 flex-1 w-full max-w-[1600px] mx-auto px-4 lg:px-6 py-5">
        {activeTab === '01-GhostRadar' && (
          <GhostRadarTab
            symbol={selectedSymbol}
            snapshot={snapshots[selectedSymbol]}
            decision={decisions[selectedSymbol]}
            quantConfig={brainPkg.quantConfig}
            observerSnap={ghostSnap}
            historicalCeCount={historicalCeCount}
            masterAddress={masterAddress}
            clearinghouse={clearinghouse}
            realFills={fleetFills}
            accountBusy={accountBusy}
            accountStatus={accountStatus}
            onSyncMasterAccount={handleSyncMasterAccount}
            onClearMasterAddress={handleClearMasterAddress}
          />
        )}

        {activeTab === '02-CortexVault' && (
          <CortexVaultTab
            fleetFills={fleetFills}
            quarantineRecords={quarantineRecords}
            corpusDocs={corpusDocs}
            fleetBots={fleetBots}
            masterAddress={masterAddress}
            relaySettings={relaySettings}
            lastForensic={lastForensic}
            onRefreshData={refreshAllData}
          />
        )}

        {activeTab === '03-MarketArchive' && (
          <MarketArchiveTab
            harvesterAgent={harvesterAgent}
            onRequestBackfill={handleRequestBackfill}
            onRequestFundingBackfill={handleRequestFundingBackfill}
            onArchiveChanged={refreshAllData}
          />
        )}

        {activeTab === '04-WarcoreFoundry' && (
          <WarcoreFoundryTab
            activeBrain={brainPkg}
            challengerBrain={challengerPkg}
            activeSnapshot={snapshots[selectedSymbol]}
            activeDecision={decisions[selectedSymbol]}
            customRules={customRules}
            cycleRunning={cycleRunning}
            cycleProgress={cycleProgress}
            onUpdateQuantConfig={handleUpdateQuantConfig}
            onSetManualOverride={handleSetManualOverride}
            onSaveCustomRule={handleSaveCustomRule}
            onToggleCustomRule={handleToggleCustomRule}
            onDeleteCustomRule={handleDeleteCustomRule}
            onRunForgeCandidate={handleRunCircularCycle}
          />
        )}

        {activeTab === '05-RedTeamAudit' && (
          <RedTeamAuditTab
            champion={brainPkg}
            challenger={challengerPkg}
            revisions={revisions}
            onPromote={handlePromoteCandidate}
            onRollback={handleRollback}
          />
        )}

        {activeTab === '06-FleetDistro' && (
          <FleetDistroTab
            champion={brainPkg}
            challenger={challengerPkg}
            fleetBots={fleetBots}
            relaySettings={relaySettings}
            orchestratorAgents={orchestratorAgents}
            agentLogs={agentLogs}
            onRefreshFleet={refreshAllData}
            onRelaySettingsSaved={(settings) => {
              setRelaySettings(settings);
              showNotice(true, 'Configuración de relay guardada localmente en IndexedDB.');
            }}
          />
        )}
      </main>

      {/* Toasts tácticos conectados a eventos reales */}
      <TacticalToasts items={toasts} onDismiss={dismissToast} />
    </div>
  );
}
