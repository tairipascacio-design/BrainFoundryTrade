import { BrainInferenceEngine } from './brainInference.ts';
import type {
  BrainDecision,
  CounterExampleRecord,
  CustomStrategyRule,
  GhostSimulatedTrade,
  GhostSlotMetrics,
  GhostValidatorSnapshot,
  MarketSnapshot,
  OrderType,
  TugBrainPackage,
} from './types.ts';

interface PendingOrder {
  id: string;
  slot: 'CHAMPION' | 'CHALLENGER';
  brainRevision: number;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  orderType: OrderType;
  requestedAt: number;
  executeAt: number;
  refMid: number;
  sizeMult: number;
  slAtrMult: number;
  tpAtrMult: number;
  timeStopBars: number;
  atrAtEntry: number;
  spreadBpsAtReq: number;
  strategyDrivers: string[];
}

interface OpenGhostPosition {
  id: string;
  slot: 'CHAMPION' | 'CHALLENGER';
  brainRevision: number;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  orderType: OrderType;
  openedAt: number;
  detectToExecMs: number;
  entryPx: number;
  slPx: number;
  tpPx: number;
  partialPx: number;
  riskPx: number;
  sizeMult: number;
  remainingRatio: number;
  partialTaken: boolean;
  realizedBps: number;
  feesBps: number;
  slippageBps: number;
  maxHoldMs: number;
  strategyDrivers: string[];
}

interface SlotState {
  brain: TugBrainPackage;
  engine: BrainInferenceEngine;
  pending: Map<string, PendingOrder>;
  positions: Map<string, OpenGhostPosition>;
  closed: GhostSimulatedTrade[];
  vetoedCount: number;
  lastSignalAt: number;
}

const MAKER_FEE_BPS = 1.5; // Hyperliquid maker fee aproximado
const TAKER_FEE_BPS = 3.5; // Hyperliquid taker fee aproximado

export interface GhostValidatorCallbacks {
  onCounterExampleLabeled?: (record: CounterExampleRecord) => void;
  onTradeClosed?: (trade: GhostSimulatedTrade) => void;
}

export class GhostValidator {
  private champion: SlotState;
  private challenger: SlotState;
  private running = true;
  private latencyMs = 250;
  private pendingLabels: CounterExampleRecord[] = [];
  private labeledCounterExamples: CounterExampleRecord[] = [];
  private latestMids = new Map<string, number>();
  private callbacks: GhostValidatorCallbacks;

  constructor(
    championBrain: TugBrainPackage,
    challengerBrain?: TugBrainPackage,
    latencyMs = 250,
    callbacks: GhostValidatorCallbacks = {},
  ) {
    this.latencyMs = Math.max(0, latencyMs);
    this.callbacks = callbacks;
    this.champion = {
      brain: championBrain,
      engine: new BrainInferenceEngine(),
      pending: new Map(),
      positions: new Map(),
      closed: [],
      vetoedCount: 0,
      lastSignalAt: 0,
    };
    this.challenger = {
      brain: challengerBrain ?? championBrain,
      engine: new BrainInferenceEngine(),
      pending: new Map(),
      positions: new Map(),
      closed: [],
      vetoedCount: 0,
      lastSignalAt: 0,
    };
  }

  public setRunning(running: boolean): void {
    this.running = running;
  }

  public setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, Math.min(2000, ms));
  }

  public setChampionBrain(brain: TugBrainPackage): void {
    this.champion.brain = brain;
    this.champion.engine.resetMemory();
  }

  public setChallengerBrain(brain: TugBrainPackage): void {
    this.challenger.brain = brain;
    this.challenger.engine.resetMemory();
  }

  public getAllClosedTrades(): GhostSimulatedTrade[] {
    return [...this.champion.closed, ...this.challenger.closed].sort(
      (a, b) => b.closedAt - a.closedAt,
    );
  }

  public getLabeledCounterExamples(): CounterExampleRecord[] {
    return this.labeledCounterExamples.slice(-400);
  }

  public onSnapshot(snap: MarketSnapshot, customRules: CustomStrategyRule[] = []): {
    championDecision: BrainDecision;
    challengerDecision: BrainDecision;
  } {
    this.latestMids.set(snap.symbol, snap.mid);

    const championDecision = this.champion.engine.evaluate(snap, this.champion.brain, customRules);
    const challengerDecision = this.challenger.engine.evaluate(snap, this.challenger.brain, customRules);

    if (this.running && snap.mid > 0) {
      this.processSlot(this.champion, 'CHAMPION', snap, championDecision);
      this.processSlot(this.challenger, 'CHALLENGER', snap, challengerDecision);
      this.updateCounterExampleLabels(snap);
    }

    return { championDecision, challengerDecision };
  }

  private processSlot(
    slotState: SlotState,
    slot: 'CHAMPION' | 'CHALLENGER',
    snap: MarketSnapshot,
    dec: BrainDecision,
  ): void {
    // 1) Despachar órdenes pendientes que ya cumplieron latencia realista (default 250ms)
    const pending = slotState.pending.get(snap.symbol);
    if (pending && snap.ts >= pending.executeAt) {
      slotState.pending.delete(snap.symbol);
      const bookSlippageBps =
        pending.orderType === 'IOC'
          ? Math.max(0.8, snap.spreadBps * 0.65 + (snap.tapeVelocity > 3 ? 1.2 : 0.4))
          : Math.max(0.0, snap.spreadBps * 0.10);
      const sign = pending.direction === 'LONG' ? 1 : -1;
      const fillPx = snap.mid * (1 + (sign * bookSlippageBps) / 10000);
      const riskPx = Math.max(pending.atrAtEntry * pending.slAtrMult, fillPx * 0.0012);
      const slPx = fillPx - sign * riskPx;
      const tpPx = fillPx + sign * pending.atrAtEntry * pending.tpAtrMult;
      const partialPx = fillPx + sign * riskPx * 1.1;
      const entryFeeBps = pending.orderType === 'ALO' ? MAKER_FEE_BPS : TAKER_FEE_BPS;

      slotState.positions.set(snap.symbol, {
        id: pending.id,
        slot,
        brainRevision: pending.brainRevision,
        symbol: snap.symbol,
        direction: pending.direction,
        orderType: pending.orderType,
        openedAt: snap.ts,
        detectToExecMs: snap.ts - pending.requestedAt,
        entryPx: fillPx,
        slPx,
        tpPx,
        partialPx,
        riskPx,
        sizeMult: pending.sizeMult,
        remainingRatio: 1.0,
        partialTaken: false,
        realizedBps: 0,
        feesBps: entryFeeBps,
        slippageBps: bookSlippageBps,
        maxHoldMs: pending.timeStopBars * 60_000,
        strategyDrivers: pending.strategyDrivers,
      });
    }

    // 2) Gestionar posición abierta: parcial + break-even trail, SL, TP, Time-Stop
    const pos = slotState.positions.get(snap.symbol);
    if (pos) {
      const sign = pos.direction === 'LONG' ? 1 : -1;
      const movePx = (snap.mid - pos.entryPx) * sign;

      // Toma parcial 50% al llegar a 1.1R y mueve SL a breakeven
      if (!pos.partialTaken && movePx >= pos.riskPx * 1.1) {
        const partialFeeBps = MAKER_FEE_BPS;
        const partialGrossBps = ((snap.mid - pos.entryPx) * sign / pos.entryPx) * 10000;
        pos.realizedBps += 0.5 * (partialGrossBps - partialFeeBps);
        pos.feesBps += 0.5 * partialFeeBps;
        pos.remainingRatio = 0.5;
        pos.partialTaken = true;
        pos.slPx = pos.entryPx + sign * pos.entryPx * 0.0002;
      }

      const hitTp = (sign > 0 && snap.mid >= pos.tpPx) || (sign < 0 && snap.mid <= pos.tpPx);
      const hitSl = (sign > 0 && snap.mid <= pos.slPx) || (sign < 0 && snap.mid >= pos.slPx);
      const hitTimeStop = snap.ts - pos.openedAt >= pos.maxHoldMs;

      if (hitTp || hitSl || hitTimeStop) {
        const exitReason: GhostSimulatedTrade['exitReason'] = hitTp
          ? 'TP'
          : hitSl
            ? pos.partialTaken
              ? 'PARTIAL_TRAIL'
              : 'SL'
            : 'TIME_STOP';
        const exitFeeBps = hitTp ? MAKER_FEE_BPS : TAKER_FEE_BPS;
        const exitSlipBps = hitTp ? 0 : Math.max(0.5, snap.spreadBps * 0.5);
        const exitPx = snap.mid * (1 - (sign * exitSlipBps) / 10000);
        const legGrossBps = ((exitPx - pos.entryPx) * sign / pos.entryPx) * 10000;
        const totalPnlBps = pos.realizedBps + pos.remainingRatio * (legGrossBps - exitFeeBps) - pos.feesBps * 0.5;
        const riskBps = (pos.riskPx / pos.entryPx) * 10000;
        const rMultiple = riskBps > 0 ? totalPnlBps / riskBps : 0;

        const closedTrade: GhostSimulatedTrade = {
          id: pos.id,
          slot,
          brainRevision: pos.brainRevision,
          symbol: pos.symbol,
          direction: pos.direction,
          orderType: pos.orderType,
          openedAt: pos.openedAt,
          closedAt: snap.ts,
          detectToExecMs: pos.detectToExecMs,
          holdDurationMs: snap.ts - pos.openedAt,
          entryPx: pos.entryPx,
          exitPx,
          slPx: pos.slPx,
          tpPx: pos.tpPx,
          sizeMult: pos.sizeMult,
          partialTaken: pos.partialTaken,
          feesBps: pos.feesBps + pos.remainingRatio * exitFeeBps,
          slippageBps: pos.slippageBps + exitSlipBps,
          pnlBps: totalPnlBps,
          rMultiple,
          exitReason,
          strategyDrivers: pos.strategyDrivers,
        };

        slotState.positions.delete(snap.symbol);
        slotState.closed.push(closedTrade);
        if (slotState.closed.length > 500) {
          slotState.closed.splice(0, slotState.closed.length - 500);
        }
        this.callbacks.onTradeClosed?.(closedTrade);
      }
      return;
    }

    // 3) Capturar contra-ejemplos de señales vetadas para auto-etiquetado (+1m, +5m, +15m)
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
      return;
    }

    // 4) Abrir orden simulada (jamás envía nada real)
    if (
      (dec.direction === 'LONG' || dec.direction === 'SHORT') &&
      !slotState.pending.has(snap.symbol) &&
      dec.finalSizeMult > 0
    ) {
      const drivers = dec.readings
        .filter((r) => r.active && Math.sign(r.score) === (dec.direction === 'LONG' ? 1 : -1))
        .sort((a, b) => Math.abs(b.score * b.confidence) - Math.abs(a.score * a.confidence))
        .slice(0, 6)
        .map((r) => r.id);

      slotState.lastSignalAt = snap.ts;
      slotState.pending.set(snap.symbol, {
        id: `ghost-${slot.toLowerCase()}-${snap.symbol}-${snap.ts}`,
        slot,
        brainRevision: slotState.brain.revision,
        symbol: snap.symbol,
        direction: dec.direction,
        orderType: dec.recommendedOrderType,
        requestedAt: snap.ts,
        executeAt: snap.ts + this.latencyMs,
        refMid: snap.mid,
        sizeMult: dec.finalSizeMult,
        slAtrMult: dec.slAtrMult,
        tpAtrMult: dec.tpAtrMult,
        timeStopBars: dec.timeStopBars,
        atrAtEntry: Math.max(snap.atr14, snap.mid * 0.001),
        spreadBpsAtReq: snap.spreadBps,
        strategyDrivers: drivers,
      });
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
        // R neto estimado restando fricción maker+taker
        const netBps = moveBps - (TAKER_FEE_BPS + MAKER_FEE_BPS + 1.0);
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

  private computeSlotMetrics(slot: 'CHAMPION' | 'CHALLENGER', s: SlotState): GhostSlotMetrics {
    const n = s.closed.length;
    let wins = 0;
    let sumR = 0;
    let netPnlBps = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let sumLat = 0;
    let cumR = 0;
    let peakR = 0;
    let maxDdR = 0;

    for (let i = 0; i < n; i++) {
      const t = s.closed[i];
      if (t.rMultiple > 0) {
        wins++;
        grossWin += t.rMultiple;
      } else {
        grossLoss += Math.abs(t.rMultiple);
      }
      sumR += t.rMultiple;
      netPnlBps += t.pnlBps;
      sumLat += t.detectToExecMs;
      cumR += t.rMultiple;
      if (cumR > peakR) peakR = cumR;
      const dd = peakR - cumR;
      if (dd > maxDdR) maxDdR = dd;
    }

    return {
      slot,
      revision: s.brain.revision,
      openPositions: s.positions.size + s.pending.size,
      closedTrades: n,
      wins,
      winRate: n > 0 ? wins / n : 0,
      expectancyR: n > 0 ? sumR / n : 0,
      profitFactor: grossLoss > 1e-8 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 1.0,
      netPnlBps,
      maxDrawdownR: maxDdR,
      avgLatencyMs: n > 0 ? sumLat / n : this.latencyMs,
      vetoedCount: s.vetoedCount,
      pendingLabels: this.pendingLabels.length,
      lastSignalAt: s.lastSignalAt,
    };
  }

  public getSnapshot(): GhostValidatorSnapshot {
    return {
      running: this.running,
      latencyMs: this.latencyMs,
      makerFeeBps: MAKER_FEE_BPS,
      takerFeeBps: TAKER_FEE_BPS,
      champion: this.computeSlotMetrics('CHAMPION', this.champion),
      challenger: this.computeSlotMetrics('CHALLENGER', this.challenger),
      recentTrades: this.getAllClosedTrades().slice(0, 30),
      counterExamplesCaptured: this.pendingLabels.length + this.labeledCounterExamples.length,
      counterExamplesLabeled: this.labeledCounterExamples.length,
    };
  }
}
