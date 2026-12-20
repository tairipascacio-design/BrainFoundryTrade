import React, { useEffect, useRef } from 'react';
import type { FamilyBreakdown, Regime } from '../core/types.ts';

export interface LivingBrainCanvasProps {
  mode: 'hero' | 'ambient';
  regime?: Regime;
  conditionalProb?: number;
  familyActivity?: FamilyBreakdown[];
  isCycleRunning?: boolean;
  wsConnected?: boolean;
  tickSignal?: number;
  className?: string;
}

interface DriftSpark {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
  freq: number;
  color: string;
}

interface LightFlare {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  age: number;
  life: number;
  radius: number;
  color: string;
  cross: boolean;
}

interface EnergyRipple {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  age: number;
  life: number;
  maxRadius: number;
  color: string;
}

const PALETTE = {
  cyan: '#38BDF8',
  ice: '#E0F2FE',
  brass: '#C8A24A',
  emerald: '#22C55E',
  crimson: '#EF4444',
  violet: '#A855F7',
  coral: '#FB7185',
} as const;

function pickRegimeColor(regime: Regime): string {
  const roll = Math.random();
  if (regime === 'CAOS') {
    if (roll < 0.5) return PALETTE.crimson;
    if (roll < 0.8) return PALETTE.coral;
    return PALETTE.brass;
  }
  if (regime === 'IMPULSO') {
    if (roll < 0.42) return PALETTE.brass;
    if (roll < 0.72) return PALETTE.emerald;
    return PALETTE.cyan;
  }
  if (roll < 0.58) return PALETTE.cyan;
  if (roll < 0.82) return PALETTE.ice;
  return PALETTE.violet;
}

// Organic elliptical distribution over the centered holographic brain image
function randomBrainPoint(): { x: number; y: number } {
  const angle = Math.random() * Math.PI * 2;
  const dist = Math.sqrt(Math.random());
  return {
    x: 0.5 + Math.cos(angle) * dist * 0.30,
    y: 0.48 + Math.sin(angle) * dist * 0.31,
  };
}

function drawStarFlare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  intensity: number,
  withCross: boolean,
): void {
  if (intensity <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, intensity);

  const grad = ctx.createRadialGradient(x, y, 0, x, y, radius * 2.4);
  grad.addColorStop(0, PALETTE.ice);
  grad.addColorStop(0.26, color);
  grad.addColorStop(1, 'rgba(4, 6, 10, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius * 2.4, 0, Math.PI * 2);
  ctx.fill();

  if (withCross) {
    const arm = radius * 2.6;
    ctx.lineCap = 'round';

    // Wide soft streak
    ctx.strokeStyle = color;
    ctx.globalAlpha = Math.min(0.85, intensity * 0.55);
    ctx.lineWidth = Math.max(0.9, radius * 0.22);
    ctx.beginPath();
    ctx.moveTo(x - arm, y);
    ctx.lineTo(x + arm, y);
    ctx.moveTo(x, y - arm * 0.85);
    ctx.lineTo(x, y + arm * 0.85);
    ctx.stroke();

    // Razor-thin bright ice core cross
    ctx.strokeStyle = PALETTE.ice;
    ctx.globalAlpha = Math.min(1, intensity * 0.92);
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(x - arm * 0.72, y);
    ctx.lineTo(x + arm * 0.72, y);
    ctx.moveTo(x, y - arm * 0.62);
    ctx.lineTo(x, y + arm * 0.62);
    ctx.stroke();
  }

  ctx.restore();
}

export const LivingBrainCanvas: React.FC<LivingBrainCanvasProps> = ({
  mode,
  regime = 'RANGO',
  conditionalProb = 0.55,
  familyActivity,
  isCycleRunning = false,
  wsConnected = false,
  tickSignal = 0,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const telemetryRef = useRef({
    regime,
    conditionalProb,
    isCycleRunning,
    wsConnected,
    activeFamiliesRatio: 0.35,
    lastTickSignal: tickSignal,
    tickBurstQueue: 0,
  });

  useEffect(() => {
    const activeCount = (familyActivity ?? []).filter((f) => f.activeCount > 0).length;
    const totalCount = Math.max(1, (familyActivity ?? []).length || 8);
    const t = telemetryRef.current;
    t.regime = regime;
    t.conditionalProb = conditionalProb;
    t.isCycleRunning = isCycleRunning;
    t.wsConnected = wsConnected;
    t.activeFamiliesRatio = Math.min(1, activeCount / totalCount);
    if (tickSignal !== t.lastTickSignal) {
      t.lastTickSignal = tickSignal;
      t.tickBurstQueue = Math.min(10, t.tickBurstQueue + 2);
    }
  }, [regime, conditionalProb, familyActivity, isCycleRunning, wsConnected, tickSignal]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const isHero = mode === 'hero';
    const maxFps = isHero ? 60 : 24;
    const minFrameMs = 1000 / maxFps;
    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Seed delicate drifting stardust / synaptic sparks (no outlines, no anatomy)
    const sparkCount = isHero ? 74 : 28;
    const sparks: DriftSpark[] = [];
    for (let i = 0; i < sparkCount; i++) {
      const inCore = Math.random() < 0.65;
      const pt = inCore ? randomBrainPoint() : { x: Math.random(), y: Math.random() };
      sparks.push({
        x: pt.x,
        y: pt.y,
        vx: (Math.random() - 0.5) * (isHero ? 0.011 : 0.006),
        vy: (Math.random() - 0.5) * (isHero ? 0.009 : 0.005) - 0.002,
        radius: isHero ? 0.7 + Math.random() * 1.6 : 0.6 + Math.random() * 1.2,
        alpha: 0.16 + Math.random() * 0.44,
        phase: Math.random() * Math.PI * 2,
        freq: 0.9 + Math.random() * 1.8,
        color: i % 5 === 0 ? PALETTE.cyan : i % 9 === 0 ? PALETTE.violet : PALETTE.ice,
      });
    }

    const flares: LightFlare[] = [];
    const ripples: EnergyRipple[] = [];
    const maxFlares = isHero ? 26 : 10;
    const maxRipples = isHero ? 6 : 3;

    const spawnFlare = (x?: number, y?: number, boost = 1) => {
      if (flares.length >= maxFlares) return;
      const pt = x !== undefined && y !== undefined ? { x, y } : randomBrainPoint();
      flares.push({
        x: pt.x,
        y: pt.y,
        age: 0,
        life: 0.65 + Math.random() * 0.95,
        radius: (isHero ? 3.5 + Math.random() * 6.5 : 2.8 + Math.random() * 4.5) * boost,
        color: pickRegimeColor(telemetryRef.current.regime),
        cross: Math.random() < (isHero ? 0.72 : 0.45),
      });
    };

    const spawnRipple = (x?: number, y?: number) => {
      if (ripples.length >= maxRipples) return;
      const pt = x !== undefined && y !== undefined ? { x, y } : randomBrainPoint();
      ripples.push({
        x: pt.x,
        y: pt.y,
        age: 0,
        life: 1.0 + Math.random() * 0.7,
        maxRadius: isHero ? 42 + Math.random() * 64 : 36 + Math.random() * 48,
        color: pickRegimeColor(telemetryRef.current.regime),
      });
    };

    // Frame-1 gentle synaptic light activity
    for (let i = 0; i < (isHero ? 6 : 3); i++) {
      spawnFlare();
      if (flares[flares.length - 1]) {
        flares[flares.length - 1].age = Math.random() * 0.4;
      }
    }

    let width = 800;
    let height = 600;
    let dpr = 1;
    let rafId = 0;
    let paused = document.hidden;
    let lastRenderAt = 0;
    let timeSec = 0;
    let pointerLastFlareAt = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(240, Math.floor(rect.width || window.innerWidth));
      height = Math.max(220, Math.floor(rect.height || window.innerHeight));
      dpr = isHero ? Math.min(window.devicePixelRatio || 1, 2) : Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!isHero || prefersReduced) return;
      const now = performance.now();
      if (now - pointerLastFlareAt < 95) return;
      pointerLastFlareAt = now;
      const rect = canvas.getBoundingClientRect();
      const nx = (ev.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (ev.clientY - rect.top) / Math.max(1, rect.height);
      if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
        spawnFlare(nx, ny, 0.9);
      }
    };

    const onVisibility = () => {
      paused = document.hidden;
      if (!paused) {
        lastRenderAt = performance.now();
        rafId = requestAnimationFrame(render);
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    document.addEventListener('visibilitychange', onVisibility);
    if (isHero) {
      canvas.addEventListener('pointermove', onPointerMove, { passive: true });
    }

    const render = (now: number) => {
      if (paused) return;
      const elapsed = now - lastRenderAt;
      if (elapsed < minFrameMs) {
        rafId = requestAnimationFrame(render);
        return;
      }
      const dt = Math.min(0.08, Math.max(0.008, elapsed / 1000));
      lastRenderAt = now;
      if (!prefersReduced) timeSec += dt;

      const tel = telemetryRef.current;

      // Consume queued real Hyperliquid tick bursts
      if (!prefersReduced && tel.tickBurstQueue > 0) {
        const bursts = Math.min(3, tel.tickBurstQueue);
        tel.tickBurstQueue -= bursts;
        for (let i = 0; i < bursts; i++) {
          spawnFlare(undefined, undefined, 1.05 + tel.conditionalProb * 0.25);
        }
        if (Math.random() < 0.45) spawnRipple();
      }

      // Ambient idle sparks driven softly by regime & cycle state
      const spawnRate =
        (isHero ? 0.065 : 0.025) *
        (tel.wsConnected ? 1.35 : 0.75) *
        (tel.isCycleRunning ? 2.1 : 1) *
        (tel.regime === 'CAOS' ? 1.45 : 1) *
        (0.8 + tel.activeFamiliesRatio * 0.4);

      if (!prefersReduced && Math.random() < spawnRate) {
        spawnFlare();
      }
      if (!prefersReduced && Math.random() < spawnRate * 0.16) {
        spawnRipple();
      }

      // Pure transparent frame clear
      ctx.clearRect(0, 0, width, height);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // 1) Very soft regime-tinted atmospheric aura behind light pulses
      const auraColor =
        tel.regime === 'CAOS'
          ? 'rgba(239, 68, 68, 0.11)'
          : tel.regime === 'IMPULSO'
            ? 'rgba(200, 162, 74, 0.09)'
            : 'rgba(56, 189, 248, 0.09)';
      const auraPulse = 0.85 + 0.15 * Math.sin(timeSec * (tel.isCycleRunning ? 2.6 : 0.95));
      const cx = width * 0.5;
      const cy = height * 0.48;
      const auraR = Math.min(width, height) * (isHero ? 0.48 : 0.44);
      const aura = ctx.createRadialGradient(cx, cy, auraR * 0.05, cx, cy, auraR);
      aura.addColorStop(0, auraColor);
      aura.addColorStop(1, 'rgba(4, 6, 10, 0)');
      ctx.globalAlpha = auraPulse * (tel.isCycleRunning ? 1.35 : 1);
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 2) Subtle horizontal synaptic sweep while Circular Cycle is executing
      if (isHero && tel.isCycleRunning && !prefersReduced) {
        const sweepT = ((timeSec * 0.58) % 1.35) - 0.175;
        const sx = width * (0.14 + sweepT * 0.72);
        const sweepHalfW = Math.max(48, width * 0.09);
        const sweepGrad = ctx.createLinearGradient(sx - sweepHalfW, 0, sx + sweepHalfW, 0);
        sweepGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
        sweepGrad.addColorStop(0.5, 'rgba(200, 162, 74, 0.18)');
        sweepGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.globalAlpha = 1;
        ctx.fillStyle = sweepGrad;
        ctx.fillRect(sx - sweepHalfW, height * 0.10, sweepHalfW * 2, height * 0.78);
      }

      // 3) Drifting micro-sparks / ambient stardust
      for (let i = 0; i < sparks.length; i++) {
        const sp = sparks[i];
        if (!prefersReduced) {
          sp.x = (sp.x + sp.vx * dt + 1) % 1;
          sp.y = (sp.y + sp.vy * dt + 1) % 1;
        }
        const twinkle = 0.5 + 0.5 * Math.sin(timeSec * sp.freq + sp.phase);
        const px = sp.x * width;
        const py = sp.y * height;

        ctx.globalAlpha = sp.alpha * twinkle * (tel.wsConnected ? 1.15 : 0.75);
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(px, py, sp.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      // 4) Expanding whisper-thin energy ripples (synaptic tick echoes)
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        if (!prefersReduced) rp.age += dt;
        const progress = rp.age / rp.life;
        if (progress >= 1) {
          ripples.splice(i, 1);
          continue;
        }
        const eased = 1 - Math.pow(1 - progress, 2.2);
        const r = Math.max(1, rp.maxRadius * eased);
        const fade = (1 - progress) * (isHero ? 0.34 : 0.22);

        ctx.strokeStyle = rp.color;
        ctx.globalAlpha = fade;
        ctx.lineWidth = isHero ? 0.85 : 0.7;
        ctx.beginPath();
        ctx.arc(rp.x * width, rp.y * height, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 5) Crisp transient synaptic star flares
      for (let i = flares.length - 1; i >= 0; i--) {
        const fl = flares[i];
        if (!prefersReduced) fl.age += dt;
        const progress = fl.age / fl.life;
        if (progress >= 1) {
          flares.splice(i, 1);
          continue;
        }
        // Quick attack, smooth exponential decay
        const env = progress < 0.16 ? progress / 0.16 : Math.pow(1 - (progress - 0.16) / 0.84, 1.8);
        const intensity = env * (isHero ? 0.92 : 0.68);
        const dynamicRadius = fl.radius * (0.72 + env * 0.42);
        drawStarFlare(
          ctx,
          fl.x * width,
          fl.y * height,
          dynamicRadius,
          fl.color,
          intensity,
          fl.cross,
        );
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    lastRenderAt = performance.now();
    if (!paused) {
      rafId = requestAnimationFrame(render);
    }

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      if (isHero) {
        canvas.removeEventListener('pointermove', onPointerMove);
      }
    };
  }, [mode]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={
        mode === 'ambient'
          ? `fixed inset-0 w-full h-full pointer-events-none z-0 opacity-[0.16] ${className}`
          : `w-full h-full block bg-transparent ${className}`
      }
    />
  );
};
