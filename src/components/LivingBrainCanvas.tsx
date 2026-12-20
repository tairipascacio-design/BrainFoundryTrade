import React, { useEffect, useRef } from 'react';

export interface LivingBrainCanvasProps {
  regime?: 'RANGO' | 'IMPULSO' | 'CAOS';
  conditionalProb?: number;
  isCycleRunning?: boolean;
  className?: string;
}

interface Vec2 {
  x: number;
  y: number;
}

interface BrainNode {
  x: number;
  y: number;
  z: number;
  phase: number;
  baseRadius: number;
  color: string;
  energy: number;
}

interface AxonEdge {
  a: number;
  b: number;
  cx: number;
  cy: number;
  len: number;
}

interface SynapticPulse {
  edgeIdx: number;
  t: number;
  speed: number;
  dir: 1 | -1;
  color: string;
  size: number;
}

interface SatelliteNeuron {
  x: number;
  y: number;
  color: string;
  phase: number;
  branches: Vec2[][];
  cortexLinks: { cp: Vec2; target: Vec2 }[];
}

interface ExternalPulse {
  satIdx: number;
  linkIdx: number;
  t: number;
  speed: number;
  dir: 1 | -1;
  color: string;
}

interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  color: string;
}

const PALETTE = ['#38BDF8', '#C084FC', '#F59E0B', '#FB7185', '#34D399', '#7DD3FC'];

// Contorno anatómico lateral de la corteza cerebral (espacio normalizado [-1, 1])
const CORTEX_OUTLINE: Vec2[] = [
  { x: -0.78, y: 0.08 },
  { x: -0.82, y: -0.14 },
  { x: -0.74, y: -0.38 },
  { x: -0.56, y: -0.58 },
  { x: -0.28, y: -0.70 },
  { x: 0.06, y: -0.73 },
  { x: 0.38, y: -0.66 },
  { x: 0.65, y: -0.50 },
  { x: 0.80, y: -0.24 },
  { x: 0.82, y: 0.04 },
  { x: 0.72, y: 0.25 },
  { x: 0.50, y: 0.34 },
  { x: 0.24, y: 0.33 },
  { x: 0.04, y: 0.38 },
  { x: -0.22, y: 0.40 },
  { x: -0.48, y: 0.34 },
  { x: -0.68, y: 0.24 },
];

// Cerebelo (lóbulo inferior derecho)
const CEREBELLUM_OUTLINE: Vec2[] = [
  { x: 0.16, y: 0.34 },
  { x: 0.42, y: 0.32 },
  { x: 0.62, y: 0.40 },
  { x: 0.60, y: 0.56 },
  { x: 0.42, y: 0.65 },
  { x: 0.20, y: 0.58 },
  { x: 0.10, y: 0.45 },
];

// Tallo cerebral
const BRAINSTEM_OUTLINE: Vec2[] = [
  { x: 0.02, y: 0.36 },
  { x: 0.17, y: 0.42 },
  { x: 0.20, y: 0.66 },
  { x: 0.26, y: 0.86 },
  { x: 0.13, y: 0.89 },
  { x: 0.04, y: 0.66 },
  { x: -0.05, y: 0.44 },
];

// Surcos y circunvoluciones corticales (gyri / sulci)
const CORTICAL_FOLDS: Vec2[][] = [
  // Cisura de Silvio (temporal)
  [{ x: -0.55, y: 0.14 }, { x: -0.26, y: 0.06 }, { x: 0.04, y: -0.02 }, { x: 0.26, y: -0.10 }],
  // Surco central
  [{ x: 0.06, y: -0.71 }, { x: -0.02, y: -0.42 }, { x: -0.10, y: -0.14 }, { x: -0.16, y: 0.04 }],
  // Frontal superior
  [{ x: -0.66, y: -0.34 }, { x: -0.44, y: -0.44 }, { x: -0.22, y: -0.48 }, { x: -0.06, y: -0.36 }],
  [{ x: -0.74, y: -0.10 }, { x: -0.52, y: -0.22 }, { x: -0.30, y: -0.24 }, { x: -0.16, y: -0.10 }],
  [{ x: -0.64, y: 0.02 }, { x: -0.44, y: -0.06 }, { x: -0.28, y: 0.04 }],
  [{ x: -0.46, y: -0.58 }, { x: -0.34, y: -0.36 }, { x: -0.46, y: -0.18 }],
  // Parietal
  [{ x: 0.14, y: -0.62 }, { x: 0.24, y: -0.38 }, { x: 0.12, y: -0.18 }, { x: 0.26, y: 0.02 }],
  [{ x: 0.36, y: -0.60 }, { x: 0.44, y: -0.34 }, { x: 0.32, y: -0.12 }],
  [{ x: 0.08, y: -0.44 }, { x: 0.32, y: -0.44 }, { x: 0.56, y: -0.34 }],
  // Occipital
  [{ x: 0.58, y: -0.44 }, { x: 0.68, y: -0.18 }, { x: 0.56, y: 0.06 }, { x: 0.70, y: 0.16 }],
  [{ x: 0.42, y: -0.18 }, { x: 0.62, y: -0.06 }, { x: 0.48, y: 0.18 }],
  [{ x: 0.26, y: 0.12 }, { x: 0.46, y: 0.24 }, { x: 0.64, y: 0.20 }],
  // Temporal
  [{ x: -0.56, y: 0.24 }, { x: -0.28, y: 0.24 }, { x: 0.02, y: 0.18 }, { x: 0.24, y: 0.18 }],
  [{ x: -0.38, y: 0.35 }, { x: -0.14, y: 0.28 }, { x: 0.12, y: 0.28 }],
  // Rizos internos de profundidad
  [{ x: -0.24, y: -0.64 }, { x: -0.16, y: -0.46 }, { x: -0.28, y: -0.32 }],
  [{ x: 0.48, y: -0.52 }, { x: 0.52, y: -0.24 }, { x: 0.74, y: -0.14 }],
  [{ x: -0.68, y: -0.22 }, { x: -0.58, y: -0.04 }, { x: -0.72, y: 0.12 }],
];

// Estrías del cerebelo
const CEREBELLUM_FOLIA: Vec2[][] = [
  [{ x: 0.16, y: 0.42 }, { x: 0.38, y: 0.39 }, { x: 0.58, y: 0.44 }],
  [{ x: 0.15, y: 0.49 }, { x: 0.38, y: 0.47 }, { x: 0.57, y: 0.51 }],
  [{ x: 0.20, y: 0.56 }, { x: 0.38, y: 0.56 }, { x: 0.52, y: 0.58 }],
];

function seededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function traceSmoothClosed(ctx: CanvasRenderingContext2D, pts: Vec2[], ox: number, oy: number, scale: number) {
  const n = pts.length;
  if (n < 3) return;
  const get = (i: number) => {
    const p = pts[(i + n) % n];
    return { x: ox + p.x * scale, y: oy + p.y * scale };
  };
  const p0 = get(0);
  const pLast = get(n - 1);
  ctx.beginPath();
  ctx.moveTo((pLast.x + p0.x) * 0.5, (pLast.y + p0.y) * 0.5);
  for (let i = 0; i < n; i++) {
    const curr = get(i);
    const next = get(i + 1);
    ctx.quadraticCurveTo(curr.x, curr.y, (curr.x + next.x) * 0.5, (curr.y + next.y) * 0.5);
  }
  ctx.closePath();
}

function traceSmoothOpen(ctx: CanvasRenderingContext2D, pts: Vec2[], ox: number, oy: number, scale: number) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(ox + pts[0].x * scale, oy + pts[0].y * scale);
  for (let i = 1; i < pts.length - 1; i++) {
    const xc = ox + ((pts[i].x + pts[i + 1].x) * 0.5) * scale;
    const yc = oy + ((pts[i].y + pts[i + 1].y) * 0.5) * scale;
    ctx.quadraticCurveTo(ox + pts[i].x * scale, oy + pts[i].y * scale, xc, yc);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(ox + last.x * scale, oy + last.y * scale);
}

function quadPoint(a: Vec2, cp: Vec2, b: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  return {
    x: mt * mt * a.x + 2 * mt * t * cp.x + t * t * b.x,
    y: mt * mt * a.y + 2 * mt * t * cp.y + t * t * b.y,
  };
}

function drawStarFlare(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
  g.addColorStop(0, '#FFFFFF');
  g.addColorStop(0.25, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 2.6, 0, Math.PI * 2);
  ctx.fill();
  // Destello en cruz fina
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = Math.max(0.7, r * 0.18);
  ctx.beginPath();
  ctx.moveTo(x - r * 2.2, y);
  ctx.lineTo(x + r * 2.2, y);
  ctx.moveTo(x, y - r * 2.2);
  ctx.lineTo(x, y + r * 2.2);
  ctx.stroke();
  ctx.restore();
}

export const LivingBrainCanvas: React.FC<LivingBrainCanvasProps> = ({
  regime = 'RANGO',
  conditionalProb = 0.62,
  isCycleRunning = false,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const telemetryRef = useRef({ regime, conditionalProb, isCycleRunning });
  telemetryRef.current = { regime, conditionalProb, isCycleRunning };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rand = seededRandom(7772026);

    // 1. Generar 115 nodos neuronales estrictamente dentro del volumen anatómico
    const nodes: BrainNode[] = [];
    let guard = 0;
    while (nodes.length < 115 && guard < 4000) {
      guard++;
      const x = (rand() * 2 - 1) * 0.84;
      const y = (rand() * 2 - 1) * 0.88;
      const inCortex = pointInPolygon({ x, y }, CORTEX_OUTLINE);
      const inCereb = pointInPolygon({ x, y }, CEREBELLUM_OUTLINE);
      const inStem = pointInPolygon({ x, y }, BRAINSTEM_OUTLINE);
      if (!inCortex && !inCereb && !inStem) continue;
      const tooClose = nodes.some((n) => (n.x - x) ** 2 + (n.y - y) ** 2 < 0.0085);
      if (tooClose) continue;
      nodes.push({
        x,
        y,
        z: rand() * 2 - 1,
        phase: rand() * Math.PI * 2,
        baseRadius: 1.4 + rand() * 2.2,
        color: PALETTE[Math.floor(rand() * PALETTE.length)],
        energy: rand() * 0.5,
      });
    }

    // 2. Conectar axones internos con curvatura orgánica
    const edges: AxonEdge[] = [];
    for (let i = 0; i < nodes.length; i++) {
      let connections = 0;
      for (let j = i + 1; j < nodes.length; j++) {
        const dx = nodes[j].x - nodes[i].x;
        const dy = nodes[j].y - nodes[i].y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.27 && connections < 4) {
          const mx = (nodes[i].x + nodes[j].x) * 0.5;
          const my = (nodes[i].y + nodes[j].y) * 0.5;
          const bend = (rand() - 0.5) * 0.08;
          edges.push({
            a: i,
            b: j,
            cx: mx - dy * bend,
            cy: my + dx * bend,
            len: dist,
          });
          connections++;
        }
      }
    }

    // 3. Crear 56 pulsos sinápticos iniciales viajando continuamente
    const pulses: SynapticPulse[] = Array.from({ length: 56 }, () => ({
      edgeIdx: Math.floor(rand() * Math.max(1, edges.length)),
      t: rand(),
      speed: 0.35 + rand() * 0.85,
      dir: rand() > 0.5 ? 1 : -1,
      color: PALETTE[Math.floor(rand() * PALETTE.length)],
      size: 1.8 + rand() * 1.8,
    }));

    // 4. Construir 6 neuronas satélite periféricas con dendritas ramificadas orgánicas
    const satAnchors: { x: number; y: number; color: string; targets: Vec2[] }[] = [
      { x: -1.42, y: -0.52, color: '#38BDF8', targets: [{ x: -0.72, y: -0.34 }, { x: -0.60, y: -0.50 }] },
      { x: -1.52, y: 0.14, color: '#C084FC', targets: [{ x: -0.76, y: 0.06 }, { x: -0.64, y: 0.22 }] },
      { x: -1.24, y: 0.66, color: '#34D399', targets: [{ x: -0.46, y: 0.34 }, { x: -0.22, y: 0.38 }] },
      { x: 1.42, y: -0.48, color: '#F59E0B', targets: [{ x: 0.68, y: -0.42 }, { x: 0.78, y: -0.18 }] },
      { x: 1.50, y: 0.18, color: '#FB7185', targets: [{ x: 0.76, y: 0.12 }, { x: 0.60, y: 0.42 }] },
      { x: 1.24, y: 0.68, color: '#38BDF8', targets: [{ x: 0.56, y: 0.54 }, { x: 0.24, y: 0.76 }] },
    ];

    const satellites: SatelliteNeuron[] = satAnchors.map((anc) => {
      const branches: Vec2[][] = [];
      const dendriteCount = 7;
      for (let d = 0; d < dendriteCount; d++) {
        const angle = (d / dendriteCount) * Math.PI * 2 + (rand() - 0.5) * 0.4;
        const len1 = 0.18 + rand() * 0.18;
        const p1 = { x: anc.x + Math.cos(angle) * len1, y: anc.y + Math.sin(angle) * len1 };
        const p2 = {
          x: p1.x + Math.cos(angle + (rand() - 0.5) * 0.7) * (len1 * 0.75),
          y: p1.y + Math.sin(angle + (rand() - 0.5) * 0.7) * (len1 * 0.75),
        };
        branches.push([{ x: anc.x, y: anc.y }, p1, p2]);
        // Sub-rama
        const subAngle = angle + (rand() > 0.5 ? 0.55 : -0.55);
        branches.push([
          p1,
          { x: p1.x + Math.cos(subAngle) * (len1 * 0.55), y: p1.y + Math.sin(subAngle) * (len1 * 0.55) },
        ]);
      }
      const cortexLinks = anc.targets.map((target) => ({
        target,
        cp: {
          x: (anc.x + target.x) * 0.5 + (rand() - 0.5) * 0.18,
          y: (anc.y + target.y) * 0.5 + (rand() - 0.5) * 0.18,
        },
      }));
      return {
        x: anc.x,
        y: anc.y,
        color: anc.color,
        phase: rand() * Math.PI * 2,
        branches,
        cortexLinks,
      };
    });

    const extPulses: ExternalPulse[] = satellites.flatMap((sat, satIdx) =>
      sat.cortexLinks.map((_, linkIdx) => ({
        satIdx,
        linkIdx,
        t: rand(),
        speed: 0.25 + rand() * 0.45,
        dir: rand() > 0.5 ? 1 : -1,
        color: sat.color,
      })),
    );

    // 5. Polvo estelar sutil de fondo
    const dust: DustParticle[] = Array.from({ length: 65 }, () => ({
      x: (rand() * 2 - 1) * 1.9,
      y: (rand() * 2 - 1) * 1.1,
      vx: (rand() - 0.5) * 0.015,
      vy: (rand() - 0.5) * 0.015,
      r: 0.7 + rand() * 1.6,
      alpha: 0.15 + rand() * 0.45,
      color: PALETTE[Math.floor(rand() * PALETTE.length)],
    }));

    // Interacción sutil con puntero/dedo
    const pointer = { x: 999, y: 999, active: false };
    const handlePointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active = true;
    };
    const handlePointerLeave = () => {
      pointer.active = false;
    };
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerleave', handlePointerLeave);

    let width = 0;
    let height = 0;
    let dpr = 1;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let rafId = 0;
    let lastTime = performance.now();

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      if (document.hidden) return;
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const tSec = now * 0.001;
      const { regime: curRegime, conditionalProb: curProb, isCycleRunning: curCycle } = telemetryRef.current;
      const speedMult =
        (curCycle ? 2.1 : 1.0) *
        (curRegime === 'CAOS' ? 1.55 : curRegime === 'IMPULSO' ? 1.25 : 1.0) *
        (0.75 + curProb * 0.6);

      ctx.clearRect(0, 0, width, height);
      const cx = width * 0.5;
      const cy = height * 0.49;
      const breath = 1 + Math.sin(tSec * 1.4) * 0.014;
      const scale = Math.min(width * 0.30, height * 0.46) * breath;

      // Halo atmosférico profundo detrás del cerebro
      const bgGlow = ctx.createRadialGradient(cx, cy, scale * 0.08, cx, cy, scale * 1.45);
      if (curRegime === 'CAOS') {
        bgGlow.addColorStop(0, 'rgba(251, 113, 133, 0.22)');
        bgGlow.addColorStop(0.45, 'rgba(56, 189, 248, 0.14)');
      } else if (curRegime === 'IMPULSO') {
        bgGlow.addColorStop(0, 'rgba(245, 158, 11, 0.20)');
        bgGlow.addColorStop(0.45, 'rgba(56, 189, 248, 0.16)');
      } else {
        bgGlow.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
        bgGlow.addColorStop(0.48, 'rgba(168, 85, 247, 0.11)');
      }
      bgGlow.addColorStop(1, 'rgba(4, 6, 10, 0)');
      ctx.fillStyle = bgGlow;
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // A. Polvo estelar flotante
      for (const p of dust) {
        p.x += p.vx * dt * speedMult;
        p.y += p.vy * dt * speedMult;
        if (p.x > 1.95) p.x = -1.95;
        if (p.x < -1.95) p.x = 1.95;
        if (p.y > 1.15) p.y = -1.15;
        if (p.y < -1.15) p.y = 1.15;
        const sx = cx + p.x * scale;
        const sy = cy + p.y * scale;
        ctx.fillStyle = p.color;
        ctx.globalAlpha = p.alpha * (0.65 + 0.35 * Math.sin(tSec * 2 + p.x * 5));
        ctx.beginPath();
        ctx.arc(sx, sy, p.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // B. Neuronas satélite periféricas + filamentos hacia la corteza
      for (let sIdx = 0; sIdx < satellites.length; sIdx++) {
        const sat = satellites[sIdx];
        const driftX = Math.sin(tSec * 0.7 + sat.phase) * 0.025;
        const driftY = Math.cos(tSec * 0.6 + sat.phase) * 0.025;
        const sx = cx + (sat.x + driftX) * scale;
        const sy = cy + (sat.y + driftY) * scale;

        // Dendritas ramificadas
        ctx.lineCap = 'round';
        for (const br of sat.branches) {
          ctx.strokeStyle = sat.color;
          ctx.globalAlpha = 0.26;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(cx + (br[0].x + driftX) * scale, cy + (br[0].y + driftY) * scale);
          for (let k = 1; k < br.length; k++) {
            ctx.lineTo(cx + (br[k].x + driftX) * scale, cy + (br[k].y + driftY) * scale);
          }
          ctx.stroke();
        }

        // Conexiones largas hacia la corteza
        for (const link of sat.cortexLinks) {
          ctx.strokeStyle = sat.color;
          ctx.globalAlpha = 0.22;
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(
            cx + link.cp.x * scale,
            cy + link.cp.y * scale,
            cx + link.target.x * scale,
            cy + link.target.y * scale,
          );
          ctx.stroke();
        }

        // Soma brillante de la neurona satélite
        const somaPulse = 0.8 + 0.25 * Math.sin(tSec * 2.5 + sat.phase);
        drawStarFlare(ctx, sx, sy, 3.8 * somaPulse, sat.color, 0.85);
      }

      // Pulsos viajando entre neuronas satélite y corteza
      for (const ep of extPulses) {
        ep.t += ep.speed * dt * speedMult * ep.dir;
        if (ep.t > 1) {
          ep.t = 1;
          ep.dir = -1;
        } else if (ep.t < 0) {
          ep.t = 0;
          ep.dir = 1;
        }
        const sat = satellites[ep.satIdx];
        const link = sat.cortexLinks[ep.linkIdx];
        const driftX = Math.sin(tSec * 0.7 + sat.phase) * 0.025;
        const driftY = Math.cos(tSec * 0.6 + sat.phase) * 0.025;
        const pA = { x: sat.x + driftX, y: sat.y + driftY };
        const pos = quadPoint(pA, link.cp, link.target, ep.t);
        drawStarFlare(ctx, cx + pos.x * scale, cy + pos.y * scale, 2.2, ep.color, 0.9);
      }

      // C. Membrana translúcida holográfica (Tallo + Cerebelo + Corteza)
      const drawMembrane = (poly: Vec2[], fillAlpha: number) => {
        traceSmoothClosed(ctx, poly, cx, cy, scale);
        const grad = ctx.createRadialGradient(
          cx - scale * 0.15,
          cy - scale * 0.2,
          scale * 0.05,
          cx,
          cy,
          scale * 0.95,
        );
        grad.addColorStop(0, `rgba(125, 211, 252, ${fillAlpha * 0.9})`);
        grad.addColorStop(0.55, `rgba(56, 189, 248, ${fillAlpha * 0.45})`);
        grad.addColorStop(1, `rgba(168, 85, 247, ${fillAlpha * 0.25})`);
        ctx.globalAlpha = 1;
        ctx.fillStyle = grad;
        ctx.fill();
        // Aura externa de membrana (efecto cristal luminoso)
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
        ctx.lineWidth = Math.max(6, scale * 0.06);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.55)';
        ctx.lineWidth = Math.max(1.8, scale * 0.015);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      };
      drawMembrane(BRAINSTEM_OUTLINE, 0.18);
      drawMembrane(CEREBELLUM_OUTLINE, 0.22);
      drawMembrane(CORTEX_OUTLINE, 0.24);

      // D. Surcos corticales volumétricos (3 pasadas para volumen 3D translúcido)
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const fold of CORTICAL_FOLDS) {
        traceSmoothOpen(ctx, fold, cx, cy, scale);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.lineWidth = Math.max(5, scale * 0.048);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.34)';
        ctx.lineWidth = Math.max(1.8, scale * 0.016);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.52)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }

      // Estrías del cerebelo
      for (const folia of CEREBELLUM_FOLIA) {
        traceSmoothOpen(ctx, folia, cx, cy, scale);
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.42)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // E. Red de axones internos
      ctx.lineWidth = 0.85;
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const a = nodes[e.a];
        const b = nodes[e.b];
        const energyBoost = Math.max(a.energy, b.energy);
        ctx.strokeStyle = energyBoost > 0.45 ? a.color : '#38BDF8';
        ctx.globalAlpha = 0.10 + energyBoost * 0.38;
        ctx.beginPath();
        ctx.moveTo(cx + a.x * scale, cy + a.y * scale);
        ctx.quadraticCurveTo(cx + e.cx * scale, cy + e.cy * scale, cx + b.x * scale, cy + b.y * scale);
        ctx.stroke();
      }

      // F. Pulsos sinápticos en estela viajando a alta energía
      for (const pulse of pulses) {
        if (edges.length === 0) break;
        pulse.t += pulse.speed * dt * speedMult * pulse.dir;
        if (pulse.t >= 1 || pulse.t <= 0) {
          const hitIdx = pulse.t >= 1 ? edges[pulse.edgeIdx].b : edges[pulse.edgeIdx].a;
          nodes[hitIdx].energy = 1.0;
          nodes[hitIdx].color = pulse.color;
          pulse.edgeIdx = Math.floor(Math.random() * edges.length);
          pulse.t = pulse.dir > 0 ? 0 : 1;
          pulse.color =
            curRegime === 'CAOS' && Math.random() > 0.45
              ? '#FB7185'
              : PALETTE[Math.floor(Math.random() * PALETTE.length)];
        }
        const e = edges[pulse.edgeIdx];
        const a = nodes[e.a];
        const b = nodes[e.b];
        const cp = { x: e.cx, y: e.cy };
        // Estela luminosa de 4 puntos
        for (let step = 4; step >= 0; step--) {
          const tt = Math.max(0, Math.min(1, pulse.t - pulse.dir * step * 0.045));
          const pos = quadPoint(a, cp, b, tt);
          const px = cx + pos.x * scale;
          const py = cy + pos.y * scale;
          if (step === 0) {
            drawStarFlare(ctx, px, py, pulse.size, pulse.color, 0.95);
          } else {
            ctx.fillStyle = pulse.color;
            ctx.globalAlpha = (1 - step / 5) * 0.45;
            ctx.beginPath();
            ctx.arc(px, py, pulse.size * (1 - step * 0.16), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // G. Nodos neuronales internos (respiran y se iluminan al recibir sinapsis o puntero)
      for (const n of nodes) {
        n.energy = Math.max(0.12, n.energy - dt * 1.15);
        const nx = cx + n.x * scale;
        const ny = cy + n.y * scale;
        if (pointer.active) {
          const distP = Math.hypot(nx - pointer.x, ny - pointer.y);
          if (distP < scale * 0.35) {
            n.energy = Math.min(1, n.energy + dt * 3.2);
          }
        }
        const r = n.baseRadius * (0.75 + n.energy * 0.95) * (0.85 + 0.15 * Math.sin(tSec * 3 + n.phase));
        if (n.energy > 0.55) {
          drawStarFlare(ctx, nx, ny, r * 1.15, n.color, n.energy * 0.9);
        } else {
          ctx.fillStyle = n.color;
          ctx.globalAlpha = 0.25 + n.energy * 0.6;
          ctx.beginPath();
          ctx.arc(nx, ny, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    };

    rafId = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, []);

  return (
    <div className={`relative w-full overflow-hidden select-none ${className}`}>
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
};
