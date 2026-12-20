import { recalibrateAllStrategies } from './bayesianCalibration.ts';
import { auditStoredFleetFills } from './cortexForensic.ts';
import { buildTrainingDataset } from './datasetBuilder.ts';
import type { GhostValidator } from './ghostValidator.ts';
import {
  computeUnifiedFillMetrics,
  reconstructAndAttributeTrades,
} from './realMetricsEngine.ts';
import { sealBrainPackage } from './releaseCrypto.ts';
import { STRATEGY_REGISTRY } from './strategies/registry.ts';
import type {
  AgentLogEntry,
  CircularCycleReport,
  ExtendedRedTeamReport,
  OrchestratorAgentState,
  OrchestratorAgentStatus,
  TrainerWorkerInMessage,
  TrainerWorkerOutMessage,
  TugBrainPackage,
} from './types.ts';
import {
  appendAgentLog,
  getAllCandles,
  getBrainRevisions,
  getCounterExamples,
  getFleetFills,
  getFundingHistory,
  pruneAgentLogs,
  putBrainRevision,
  upsertCounterExamples,
} from '../storage/foundryDb.ts';

function nowMs(): number {
  return Date.now();
}

export interface OrchestratorCallbacks {
  onAgentsUpdate?: (agents: OrchestratorAgentStatus[]) => void;
  onLog?: (entry: AgentLogEntry) => void;
  onProgress?: (stage: string, pct: number, detail: string) => void;
  onChampionChanged?: (pkg: TugBrainPackage) => void;
  onChallengerChanged?: (pkg: TugBrainPackage) => void;
}

export class CircularOrchestrator {
  private agents: OrchestratorAgentStatus[];
  private callbacks: OrchestratorCallbacks;
  private runningCycle = false;

  constructor(callbacks: OrchestratorCallbacks = {}, initialAgents?: OrchestratorAgentStatus[]) {
    this.callbacks = callbacks;
    this.agents = [
      {
        agentId: 'AGENT-01',
        code: '01',
        name: 'Feed & Microstructure Sentinel',
        role: 'WebSocket L2, trades, velas y activeAssetCtx en vivo',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Gestionado por feed.worker.ts',
      },
      {
        agentId: 'AGENT-02',
        code: '02',
        name: 'Archive & Macro Harvester',
        role: 'Backfill REST anti-429 (velas, funding, OI)',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Gestionado por feed.worker.ts',
      },
      {
        agentId: 'AGENT-03',
        code: '03',
        name: 'Live Account & Market Observer',
        role: 'Observación real L2 + ingesta userFills solo lectura',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'En espera de snapshots reales',
      },
      {
        agentId: 'AGENT-04',
        code: '04',
        name: 'CÓRTEX Forensic Auditor',
        role: 'Deduplicación, cuarentena, latencias y fillRate',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Sin auditar todavía',
      },
      {
        agentId: 'AGENT-05',
        code: '05',
        name: 'Dataset & Counter-Example Architect',
        role: 'Candado 1: ancla histórica + fills + contra-ejemplos',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Sin dataset construido',
      },
      {
        agentId: 'AGENT-06',
        code: '06',
        name: 'WarCore Foundry Trainer',
        role: 'Meta-Labeler L2 optimizado por Expectancy R',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Aislado en trainer.worker.ts',
      },
      {
        agentId: 'AGENT-07',
        code: '07',
        name: 'NEXUS Ω Red Team',
        role: 'Walk-Forward OOS, Deflated Sharpe y 3 estrés',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Aislado en trainer.worker.ts',
      },
      {
        agentId: 'AGENT-08',
        code: '08',
        name: 'Release & Fleet Dispatcher',
        role: 'SHA-256, HMAC, Candado 2 y Rollback 1-Clic',
        state: 'IDLE',
        lastRunAt: 0,
        lastDurationMs: 0,
        detail: 'Listo para sellar revisiones',
      },
    ];
    if (Array.isArray(initialAgents) && initialAgents.length > 0) {
      const byId = new Map(initialAgents.map((a) => [a.agentId, a]));
      this.agents = this.agents.map((def) => {
        const saved = byId.get(def.agentId);
        return saved ? { ...def, state: saved.state, lastRunAt: saved.lastRunAt, lastDurationMs: saved.lastDurationMs, detail: saved.detail } : def;
      });
    }
  }

  public getAgents(): OrchestratorAgentStatus[] {
    return this.agents.map((a) => ({ ...a }));
  }

  public isRunning(): boolean {
    return this.runningCycle;
  }

  public updateExternalAgent(
    agentId: string,
    state: OrchestratorAgentState,
    detail: string,
  ): void {
    const ag = this.agents.find((a) => a.agentId === agentId);
    if (!ag) return;
    ag.state = state;
    ag.detail = detail;
    ag.lastRunAt = nowMs();
    this.callbacks.onAgentsUpdate?.(this.getAgents());
  }

  private async log(agentId: string, level: AgentLogEntry['level'], message: string): Promise<void> {
    const entry: AgentLogEntry = {
      id: `${agentId}-${nowMs()}-${Math.floor(Math.random() * 1e6)}`,
      agentId,
      level,
      message,
      ts: nowMs(),
    };
    this.callbacks.onLog?.(entry);
    try {
      await appendAgentLog(entry);
      await pruneAgentLogs(500);
    } catch {
      // No interrumpe el flujo del orquestador si IndexedDB está saturada
    }
  }

  private setAgent(
    agentId: string,
    state: OrchestratorAgentState,
    detail: string,
    durationMs?: number,
  ): void {
    const ag = this.agents.find((a) => a.agentId === agentId);
    if (!ag) return;
    ag.state = state;
    ag.detail = detail;
    ag.lastRunAt = nowMs();
    if (durationMs !== undefined) ag.lastDurationMs = Math.max(0, durationMs);
    this.callbacks.onAgentsUpdate?.(this.getAgents());
  }

  public async runCircularCycle(
    currentChampion: TugBrainPackage,
    trainerWorker: Worker,
    ghostValidator: GhostValidator,
    hmacSecret?: string,
    onRequestIncrementalHarvest?: () => void,
  ): Promise<CircularCycleReport> {
    if (this.runningCycle) {
      throw new Error('Ya hay un Ciclo Circular en ejecución.');
    }

    this.runningCycle = true;
    const cycleId = `cycle-${nowMs()}`;
    const startedAt = nowMs();
    const notes: string[] = [];

    try {
      // Paso 1: Solicitar refresco incremental a Agentes 01/02
      this.callbacks.onProgress?.('HARVEST', 8, 'Sincronizando histórico incremental Hyperliquid…');
      onRequestIncrementalHarvest?.();

      // Paso 2: Agente 04 — Auditoría Forense CÓRTEX + Emparejamiento real Open/Close
      this.setAgent('AGENT-04', 'RUNNING', 'Auditando fills saneados, pares Open/Close y cuarentena…');
      const t4 = performance.now();
      const [baseForensic, candles15m, candles5m, candles1m, fundingHistory, fleetFills, storedCe] =
        await Promise.all([
          auditStoredFleetFills(),
          getAllCandles('15m', 15000),
          getAllCandles('5m', 8000),
          getAllCandles('1m', 4000),
          getFundingHistory(undefined, 5000),
          getFleetFills(3000),
          getCounterExamples(1000),
        ]);

      const unified = computeUnifiedFillMetrics(fleetFills);
      const attribution = reconstructAndAttributeTrades(
        unified.pairedTrades,
        candles15m,
        candles5m,
        candles1m,
        fundingHistory,
      );

      // Persistir contra-ejemplos reconstruidos desde trades reales + observador L2 en vivo
      const liveCe = ghostValidator.getLabeledCounterExamples();
      const toPersistCe = [...attribution.counterExamples, ...liveCe];
      if (toPersistCe.length > 0) {
        await upsertCounterExamples(toPersistCe);
      }

      // Fusionar métricas unificadas y atribución de las 56 estrategias
      const mergedByStrategy = { ...baseForensic.byStrategy, ...attribution.byStrategy };
      const forensic = {
        ...baseForensic,
        avgHoldDurationMs: unified.holdP50Sec * 1000,
        netPnlUsdc: unified.netPnlUsdc,
        expectancyR: unified.expectancyR,
        profitFactor: unified.profitFactor,
        byStrategy: mergedByStrategy,
      };

      this.setAgent(
        'AGENT-04',
        forensic.quarantined > 0 ? 'WARN' : 'OK',
        `${forensic.accepted} fills · ${unified.pairedTradesCount} pares · ${attribution.counterExampleCount} contra-ej. · PF ${unified.profitFactor.toFixed(2)}`,
        performance.now() - t4,
      );
      await this.log(
        'AGENT-04',
        'INFO',
        `Auditoría real: ${unified.pairedTradesCount} trades cerrados, ${attribution.counterExampleCount} CONTRA_EJEMPLO, ${attribution.positiveCount} POSITIVO, ${Object.keys(attribution.byStrategy).length} estrategias atribuidas.`,
      );

      // Paso 3: Agente 05 — Dataset + Candado 1 (anti-cámara de eco)
      this.callbacks.onProgress?.('DATASET', 25, 'Ensamblando dataset con ancla histórica 15m/5m/1m + contra-ejemplos reales…');
      this.setAgent('AGENT-05', 'RUNNING', 'Construyendo matrices Float64Array…');
      const t5 = performance.now();

      // Deduplicar contra-ejemplos almacenados + recién reconstruidos
      const ceMap = new Map<string, (typeof storedCe)[number]>();
      for (const c of storedCe) ceMap.set(c.id, c);
      for (const c of toPersistCe) ceMap.set(c.id, c);
      const mergedCe = Array.from(ceMap.values());

      const dataset = buildTrainingDataset(
        candles1m,
        fundingHistory,
        fleetFills,
        mergedCe,
        currentChampion.quantConfig,
        4,
        {
          candles5m,
          candles15m,
          attributedTrades: attribution.attributedTrades,
        },
      );

      const anchorPct = (dataset.historicalAnchorRatio * 100).toFixed(1);
      this.setAgent(
        'AGENT-05',
        dataset.anchorGatePassed ? 'OK' : 'WARN',
        `${dataset.sampleCount} muestras · ancla HL ${anchorPct}% · ${dataset.counterExampleCount} contra-ej.`,
        performance.now() - t5,
      );

      if (!dataset.anchorGatePassed) {
        const msg = `Candado 1 activo: ancla histórica ${anchorPct}% < mínimo ${(currentChampion.quantConfig.minHistoricalAnchorRatio * 100).toFixed(0)}%.`;
        notes.push(msg);
        await this.log('AGENT-05', 'WARN', msg);
      }

      if (dataset.sampleCount < 24) {
        const warnMsg = `Datos insuficientes para WarCore (${dataset.sampleCount}/24 muestras reales). Espera más velas de Hyperliquid.`;
        notes.push(warnMsg);
        await this.log('AGENT-05', 'WARN', warnMsg);
        return {
          cycleId,
          startedAt,
          completedAt: nowMs(),
          status: 'WARN',
          forensic,
          datasetSummary: {
            sampleCount: dataset.sampleCount,
            historicalAnchorCount: dataset.historicalAnchorCount,
            fleetCount: dataset.fleetCount,
            counterExampleCount: dataset.counterExampleCount,
            historicalAnchorRatio: dataset.historicalAnchorRatio,
            anchorGatePassed: dataset.anchorGatePassed,
          },
          candidateRevision: null,
          redTeamVerdict: null,
          redTeamReport: null,
          promotedToGhost: false,
          notes,
        };
      }

      // Paso 4: Calibración Integral Bayesiana estrictamente sobre las 56 estrategias atribuidas
      const recalibratedWeights = recalibrateAllStrategies(
        currentChampion.strategyWeights,
        forensic,
        currentChampion.quantConfig,
      );

      const brainForTraining: TugBrainPackage = {
        ...currentChampion,
        strategyWeights: recalibratedWeights,
      };

      const strategyMetrics = Object.entries(attribution.byStrategy).map(([id, st]) => ({
        id,
        trades: st.trades,
        expectancyR: st.expectancyR,
        profitFactor: st.profitFactor,
      }));

      // Paso 4/5: Agente 06 (WarCore) + Agente 07 (NEXUS Ω Red Team) en Worker aislado
      this.setAgent('AGENT-06', 'RUNNING', `Entrenando Meta-Labeler L2 (${dataset.sampleCount} filas)…`);
      this.setAgent('AGENT-07', 'RUNNING', 'En espera de candidato WarCore…');

      const trainResult = await this.dispatchTrainerJob(
        trainerWorker,
        brainForTraining,
        dataset,
        strategyMetrics,
      );

      this.setAgent(
        'AGENT-06',
        'OK',
        `rev ${trainResult.candidateBrain.revision} · loss ${trainResult.trainLoss.toFixed(4)} · OOS ${trainResult.valExpectancyR.toFixed(2)}R`,
        trainResult.durationMs,
      );

      const rt: ExtendedRedTeamReport = trainResult.redTeamReport;
      this.setAgent(
        'AGENT-07',
        rt.verdict === 'APPROVED' ? 'OK' : 'WARN',
        `${rt.verdict} · Sharpe ${rt.sharpeRatio.toFixed(2)} · DSR ${rt.deflatedSharpe.toFixed(2)} · podadas ${rt.prunedStrategies.length}`,
        trainResult.durationMs,
      );

      await this.log(
        'AGENT-07',
        rt.verdict === 'APPROVED' ? 'INFO' : 'WARN',
        `NEXUS Ω dictaminó ${rt.verdict} para rev ${trainResult.candidateBrain.revision}: ${rt.notes.join(' | ')}`,
      );

      // Paso 6: Agente 08 — Sellar paquete con SHA-256 + HMAC y cargar como Challenger en STAGING
      this.setAgent('AGENT-08', 'RUNNING', 'Sellando paquete criptográfico…');
      const t8 = performance.now();
      const sealed = await sealBrainPackage(trainResult.candidateBrain, hmacSecret);
      await putBrainRevision(sealed);
      ghostValidator.setChallengerBrain(sealed);
      this.callbacks.onChallengerChanged?.(sealed);
      this.setAgent(
        'AGENT-08',
        'OK',
        `rev ${sealed.revision} sellada (${sealed.sha256.slice(0, 10)}…) · en STAGING`,
        performance.now() - t8,
      );
      this.setAgent('AGENT-03', 'OK', `Champion v${currentChampion.revision} vs Challenger v${sealed.revision}`);
      await this.log(
        'AGENT-08',
        'INFO',
        `Revisión v${sealed.revision} sellada y cargada como Challenger (estado STAGING).`,
      );

      this.callbacks.onProgress?.('DONE', 100, `Ciclo completo: rev ${sealed.revision} (${rt.verdict})`);

      return {
        cycleId,
        startedAt,
        completedAt: nowMs(),
        status: rt.verdict === 'APPROVED' ? 'OK' : 'WARN',
        forensic,
        datasetSummary: {
          sampleCount: dataset.sampleCount,
          historicalAnchorCount: dataset.historicalAnchorCount,
          fleetCount: dataset.fleetCount,
          counterExampleCount: dataset.counterExampleCount,
          historicalAnchorRatio: dataset.historicalAnchorRatio,
          anchorGatePassed: dataset.anchorGatePassed,
        },
        candidateRevision: sealed.revision,
        redTeamVerdict: rt.verdict,
        redTeamReport: rt,
        promotedToGhost: true,
        notes: [...notes, ...rt.notes],
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Fallo en Ciclo Circular.';
      this.setAgent('AGENT-08', 'ERROR', message);
      await this.log('AGENT-08', 'ERROR', message);
      return {
        cycleId,
        startedAt,
        completedAt: nowMs(),
        status: 'ERROR',
        forensic: null,
        datasetSummary: null,
        candidateRevision: null,
        redTeamVerdict: null,
        redTeamReport: null,
        promotedToGhost: false,
        notes: [...notes, message],
      };
    } finally {
      this.runningCycle = false;
    }
  }

  private dispatchTrainerJob(
    worker: Worker,
    brain: TugBrainPackage,
    dataset: ReturnType<typeof buildTrainingDataset>,
    strategyMetrics: Array<{ id: string; trades: number; expectancyR: number; profitFactor: number }>,
  ): Promise<Extract<TrainerWorkerOutMessage, { type: 'COMPLETE' }>> {
    const jobId = `job-${nowMs()}`;
    return new Promise((resolve, reject) => {
      const handleMsg = (ev: MessageEvent<TrainerWorkerOutMessage>) => {
        const msg = ev.data;
        if (!msg || msg.jobId !== jobId) return;
        if (msg.type === 'PROGRESS') {
          const pct = msg.stage === 'WARCORE' ? 40 + msg.pct * 0.25 : 65 + msg.pct * 0.25;
          this.callbacks.onProgress?.(msg.stage, Math.min(95, Math.round(pct)), msg.detail);
          return;
        }
        worker.removeEventListener('message', handleMsg);
        if (msg.type === 'COMPLETE') {
          resolve(msg);
        } else {
          reject(new Error(msg.error));
        }
      };

      worker.addEventListener('message', handleMsg);
      const payload: TrainerWorkerInMessage = {
        type: 'RUN_TRAIN_AND_REDTEAM',
        jobId,
        currentBrain: brain,
        featuresFlat: dataset.featuresFlat,
        labels: dataset.labels,
        returnsR: dataset.returnsR,
        timestamps: dataset.timestamps,
        sources: dataset.sources,
        sampleCount: dataset.sampleCount,
        featureCount: dataset.featureCount,
        featureMask: dataset.featureMask,
        strategyCount: STRATEGY_REGISTRY.length,
        strategyMetrics,
        ohlcvOnly: dataset.ohlcvOnly,
      };
      worker.postMessage(payload, [
        dataset.featuresFlat.buffer,
        dataset.labels.buffer,
        dataset.returnsR.buffer,
        dataset.timestamps.buffer,
        dataset.sources.buffer,
      ]);
    });
  }

  /**
   * Candado 2: bloquea promoción de rev N+1 a CHAMPION si Agente 07 dictaminó VETOED
   * salvo override manual auditado explícito.
   */
  public async promoteCandidate(
    candidate: TugBrainPackage,
    options: { auditOverrideReason?: string; hmacSecret?: string } = {},
  ): Promise<TugBrainPackage> {
    const rt = candidate.redTeamReport as ExtendedRedTeamReport | null;
    const isVetoed = rt && (rt.verdict === 'VETOED' || rt.passed === false);
    const hasOverride = Boolean(options.auditOverrideReason && options.auditOverrideReason.trim().length >= 8);

    if (isVetoed && !hasOverride) {
      throw new Error(
        `Candado 2: revisión v${candidate.revision} vetada por NEXUS Ω Red Team. Se requiere motivo de override auditado (mín. 8 caracteres).`,
      );
    }

    const revisions = await getBrainRevisions();
    for (const rev of revisions) {
      if (rev.status === 'CHAMPION' && rev.revision !== candidate.revision) {
        await putBrainRevision({ ...rev, status: 'ARCHIVED' });
      }
    }

    const promotedBase: TugBrainPackage = {
      ...candidate,
      status: 'CHAMPION',
    };
    const sealed = await sealBrainPackage(promotedBase, options.hmacSecret);
    await putBrainRevision(sealed);
    this.callbacks.onChampionChanged?.(sealed);

    const detail = hasOverride
      ? `Promovida v${sealed.revision} con OVERRIDE auditado: "${options.auditOverrideReason?.trim()}"`
      : `Promovida v${sealed.revision} a CHAMPION`;
    this.setAgent('AGENT-08', 'OK', detail);
    await this.log('AGENT-08', hasOverride ? 'WARN' : 'INFO', detail);
    return sealed;
  }

  /**
   * Rollback 1-Clic a cualquier revisión previa sana en IndexedDB.
   */
  public async rollbackToRevision(
    targetRevision: number,
    hmacSecret?: string,
  ): Promise<TugBrainPackage> {
    const revisions = await getBrainRevisions();
    const target = revisions.find((r) => r.revision === targetRevision);
    if (!target) {
      throw new Error(`No existe la revisión v${targetRevision} en IndexedDB.`);
    }

    for (const rev of revisions) {
      if (rev.status === 'CHAMPION' && rev.revision !== targetRevision) {
        await putBrainRevision({ ...rev, status: 'ARCHIVED' });
      }
    }

    const restored = await sealBrainPackage({ ...target, status: 'CHAMPION' }, hmacSecret);
    await putBrainRevision(restored);
    this.callbacks.onChampionChanged?.(restored);
    this.setAgent('AGENT-08', 'OK', `Rollback 1-Clic ejecutado hacia v${targetRevision}`);
    await this.log('AGENT-08', 'WARN', `Rollback 1-Clic completado a CHAMPION v${targetRevision}.`);
    return restored;
  }
}
