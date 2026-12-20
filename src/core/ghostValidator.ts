import { BrainInferenceEngine } from './brainInference.ts';
import type {
  BrainDecision,
  CounterExampleRecord,
  CustomStrategyRule,
  GhostSlotMetrics,
  GhostValidatorSnapshot,
  MarketSnapshot,
  TugBrainPackage,
} from './types.ts';

interface ObserverSlotState {
  brain: TugBrainPackage;
  engine: BrainInferenceEngine;
  vetoedCount: number;
  lastSignalAt: number;
}

const MAKER_FEE_BPS = 1.5;
const TAKER_FEE_BPS = 3.5;

export interface LiveObserverCallbacks {
  onCounterExampleLabeled?: (record: CounterExampleRecord) => void;
}

/**
 * Observador en tiempo real (solo lectura).
 * Evalúa snapshots reales de Hyperliquid L2/tape en RAM para Champion y Challenger,
 * y etiqueta contra-ejemplos de señales vetadas usando únicamente precios reales
 * posteriores del mercado (+1m, +5m, +15m).
 *
 * CERO órdenes ficticias, CERO PnL inventado, CERO firmas, CERO acceso a /exchange.
 */
export class GhostValidator {
  private champion: ObserverSlotState;
  private challenger: ObserverSlotState;
  private running = true;
  private pendingLabels: CounterExampleRecord[] = [];
  private labeledCounterExamples: CounterExampleRecord[] = [];
  private callbacks: LiveObserverCallbacks;

  constructor(
    championBrain: TugBrainPackage,
    challengerBrain?: TugBrainPackage,
    _unusedLatencyMs = 0,
    callbacks: LiveObserverCallbacks = {},
  ) {
    this.callbacks = callbacks;
    this.champion = {
      brain: championBrain,
      engine: new BrainInferenceEngine(),
      vetoedCount: 0,
      lastSignalAt: 0,
    };
    this.challenger = {
      brain: challengerBrain ?? championBrain,
      engine: new BrainInferenceEngine(),
      vetoedCount: 0,
      lastSignalAt: 0,
    };
  }

  public setRunning(running: boolean): void {
    this.running = running;
  }

  public setChampionBrain(brain: TugBrainPackage): void {
    this.champion.brain = brain;
    this.champion.engine.resetMemory();
  }

  public setChallengerBrain(brain: TugBrainPackage): void {
    this.challenger.brain = brain;
    this.challenger.engine.resetMemory();
  }

  public getLabeledCounterExamples(): CounterExampleRecord[] {
    return this.labeledCounterExamples.slice(-400);
  }

  public onSnapshot(snap: MarketSnapshot, customRules: CustomStrategyRule[] = []): {
    championDecision: BrainDecision;
    challengerDecision: BrainDecision;
  } {
    const championDecision = this.champion.engine.evaluate(snap, this.champion.brain, customRules);
    const challengerDecision = this.challenger.engine.evaluate(snap, this.challenger.brain, customRules);

    if (this.running && snap.mid > 0) {
      this.observeSlot(this.champion, 'CHAMPION', snap, championDecision);
      this.observeSlot(this.challenger, 'CHALLENGER', snap, challengerDecision);
      this.updateCounterExampleLabels(snap);
    }

    return { championDecision, challengerDecision };
  }

  private observeSlot(
    slotState: ObserverSlotState,
    slot: 'CHAMPION' | 'CHALLENGER',
    snap: MarketSnapshot,
    dec: BrainDecision,
  ): void {
    if (dec.direction === 'LONG' || dec.direction === 'SHORT') {
      slotState.lastSignalAt = snap.ts;
      return;
    }

    if (dec.direction === 'VETO') {
      slotState.vetoedCount++;
      if (slot === 'CHAMPION' && this.pendingLabels.length < 300) {
        const lastSame = this.pendingLabels.find(
          (p) => p.symbol === snap.symbol && snap.ts - p.ts < 30_000,
        );
        if (!lastSame) {
          this.pendingLabels.push({
            id: `ce-${snap.symbol}-${snap.ts}-${Math.floor(Math.random() * 1e4)}`,
            symbol: snap.symbol,
            ts: snap.ts,
            entryMid: snap.mid,
            intendedDirection: dec.confluenceScore >= 0 ? 'LONG' : 'SHORT',
            vetoReasons: [...dec.vetoReasons],
            features: [...dec.featureVector],
            ret1mBps: null,
            ret5mBps: null,
            ret15mBps: null,
            labeled: false,
            labelR: null,
          });
        }
      }
    }
  }

  private updateCounterExampleLabels(snap: MarketSnapshot): void {
    const keep: CounterExampleRecord[] = [];
    for (let i = 0; i < this.pendingLabels.length; i++) {
      const ce = this.pendingLabels[i];
      if (ce.symbol !== snap.symbol) {
        keep.push(ce);
        continue;
      }

      const ageMs = snap.ts - ce.ts;
      const sign = ce.intendedDirection === 'LONG' ? 1 : -1;
      const moveBps = ((snap.mid - ce.entryMid) / ce.entryMid) * 10000 * sign;

      if (ce.ret1mBps === null && ageMs >= 60_000) ce.ret1mBps = moveBps;
      if (ce.ret5mBps === null && ageMs >= 300_000) ce.ret5mBps = moveBps;
      if (ce.ret15mBps === null && ageMs >= 900_000) {
        ce.ret15mBps = moveBps;
        ce.labeled = true;
        // Variación real observada a 15m descontando fees de referencia HL
        const netBps = moveBps - (TAKER_FEE_BPS + MAKER_FEE_BPS);
        ce.labelR = Math.max(-2.5, Math.min(3.0, netBps / 18));
        this.labeledCounterExamples.push({ ...ce });
        if (this.labeledCounterExamples.length > 500) {
          this.labeledCounterExamples.splice(0, this.labeledCounterExamples.length - 500);
        }
        this.callbacks.onCounterExampleLabeled?.({ ...ce });
        continue;
      }
      keep.push(ce);
    }
    this.pendingLabels = keep;
  }

  private computeSlotMetrics(slot: 'CHAMPION' | 'CHALLENGER', s: ObserverSlotState): GhostSlotMetrics {
    return {
      slot,
      revision: s.brain.revision,
      openPositions: 0,
      closedTrades: 0,
      wins: 0,
      winRate: 0,
      expectancyR: 0,
      profitFactor: 1.0,
      netPnlBps: 0,
      maxDrawdownR: 0,
      avgLatencyMs: 0,
      vetoedCount: s.vetoedCount,
      pendingLabels: this.pendingLabels.length,
      lastSignalAt: s.lastSignalAt,
    };
  }

  public getSnapshot(): GhostValidatorSnapshot {
    return {
      running: this.running,
      champion: this.computeSlotMetrics('CHAMPION', this.champion),
      challenger: this.computeSlotMetrics('CHALLENGER', this.challenger),
      counterExamplesCaptured: this.pendingLabels.length + this.labeledCounterExamples.length,
      counterExamplesLabeled: this.labeledCounterExamples.length,
    };
  }
}
