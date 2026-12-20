import React, { useEffect, useRef } from 'react';
import type { BrainDecision, MarketSnapshot } from '../core/types.ts';

interface TapeSample {
  ts: number;
  mid: number;
  vwap: number;
  poc: number;
  vah: number;
  val: number;
  l2Imbalance: number;
  delta1m: number;
  tapeVelocity: number;
  marker?: 'LONG' | 'SHORT' | 'VETO';
}

interface TapeCanvasProps {
  symbol: string;
  snapshot: MarketSnapshot | undefined;
  decision: BrainDecision | undefined;
}

const MAX_POINTS = 180;

/**
 * Canvas 2D de alta frecuencia (30–60 fps) sin provocar re-renders en React.
 * Dibuja precio mid en tiempo real, bandas VWAP/POC/VAH/VAL, barra lateral de
 * desequilibrio L2, burbujas de tape/CVD y marcadores visuales de entradas/vetos.
 */
export const TapeCanvas: React.FC<TapeCanvasProps> = React.memo(({ symbol, snapshot, decision }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const seriesRef = useRef<Map<string, TapeSample[]>>(new Map());
  const latestSymbolRef = useRef<string>(symbol);
  const latestSnapRef = useRef<MarketSnapshot | undefined>(snapshot);
  const latestDecRef = useRef<BrainDecision | undefined>(decision);
  const lastMarkerTsRef = useRef<Map<string, number>>(new Map());

  latestSymbolRef.current = symbol;
  latestSnapRef.current = snapshot;
  latestDecRef.current = decision;

  useEffect(() => {
    if (!snapshot || snapshot.mid <= 0) return;
    const map = seriesRef.current;
    let buf = map.get(snapshot.symbol);
    if (!buf) {
      buf = [];
      map.set(snapshot.symbol, buf);
    }

    let marker: TapeSample['marker'] | undefined;
    if (decision && (decision.direction === 'LONG' || decision.direction === 'SHORT' || decision.direction === 'VETO')) {
      const prevMarkerTs = lastMarkerTsRef.current.get(snapshot.symbol) ?? 0;
      if (snapshot.ts - prevMarkerTs > 4500) {
        marker = decision.direction;
        lastMarkerTsRef.current.set(snapshot.symbol, snapshot.ts);
      }
    }

    const last = buf[buf.length - 1];
    if (!last || snapshot.ts - last.ts >= 200 || marker) {
      buf.push({
        ts: snapshot.ts,
        mid: snapshot.mid,
        vwap: snapshot.vwap > 0 ? snapshot.vwap : snapshot.mid,
        poc: snapshot.poc > 0 ? snapshot.poc : snapshot.mid,
        vah: snapshot.vah > 0 ? snapshot.vah : snapshot.mid,
        val: snapshot.val > 0 ? snapshot.val : snapshot.mid,
        l2Imbalance: snapshot.l2Imbalance,
        delta1m: snapshot.delta1m,
        tapeVelocity: snapshot.tapeVelocity,
        marker,
      });
      if (buf.length > MAX_POINTS) {
        buf.splice(0, buf.length - MAX_POINTS);
      }
    }
  }, [snapshot, decision]);

  useEffect(() => {
    let rafId = 0;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(200, Math.floor(rect.width));
      const height = Math.max(180, Math.floor(rect.height));

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Fondo Obsidian táctico
      ctx.fillStyle = '#04060A';
      ctx.fillRect(0, 0, width, height);

      const sym = latestSymbolRef.current;
      const buf = seriesRef.current.get(sym) ?? [];
      const padLeft = 12;
      const padRight = 92; // espacio para escala + medidor L2
      const padTop = 18;
      const padBottom = 28;
      const plotW = Math.max(80, width - padLeft - padRight);
      const plotH = Math.max(80, height - padTop - padBottom);

      // Rejilla sutil
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const y = padTop + (plotH * i) / 4;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
      }

      if (buf.length < 2) {
        ctx.fillStyle = '#64748B';
        ctx.font = '12px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(
          `Esperando flujo L2 y tape real de ${sym}-PERP en Hyperliquid…`,
          padLeft + plotW / 2,
          padTop + plotH / 2,
        );
        rafId = requestAnimationFrame(draw);
        return;
      }

      // Ventana dinámica sobre los últimos 60 ticks reales (evita que VAH/VAL aplanen el precio)
      const windowBuf = buf.length > 60 ? buf.slice(buf.length - 60) : buf;
      const last = windowBuf[windowBuf.length - 1];
      let minPx = Infinity;
      let maxPx = -Infinity;
      let maxAbsDelta = 1;
      for (let i = 0; i < windowBuf.length; i++) {
        const pt = windowBuf[i];
        if (pt.mid < minPx) minPx = pt.mid;
        if (pt.mid > maxPx) maxPx = pt.mid;
        const ad = Math.abs(pt.delta1m);
        if (ad > maxAbsDelta) maxAbsDelta = ad;
      }

      const centerPx = (minPx + maxPx) * 0.5;
      const minMargin = Math.max(centerPx * 0.0003, 1e-6); // ±0.03% mínimo
      if (maxPx - minPx < minMargin * 2) {
        minPx = centerPx - minMargin;
        maxPx = centerPx + minMargin;
      } else {
        const padSpan = (maxPx - minPx) * 0.18;
        minPx -= padSpan;
        maxPx += padSpan;
      }
      const totalSpan = Math.max(maxPx - minPx, 1e-9);

      const xOf = (idx: number) =>
        padLeft + (windowBuf.length > 1 ? (idx / (windowBuf.length - 1)) * plotW : plotW);
      const yOf = (px: number) => padTop + (1 - (px - minPx) / totalSpan) * plotH;

      // Recorte limpio al área de gráfico para overlays (VAH/VAL/POC/VWAP)
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, padTop, plotW, plotH);
      ctx.clip();

      // Banda de Value Area (VAH / VAL) solo si cruza el viewport dinámico
      const yVah = yOf(last.vah);
      const yVal = yOf(last.val);
      const yPoc = yOf(last.poc);
      ctx.fillStyle = 'rgba(200, 162, 74, 0.055)';
      ctx.fillRect(padLeft, Math.min(yVah, yVal), plotW, Math.abs(yVal - yVah));

      // Líneas horizontales VAH / VAL / POC
      ctx.setLineDash([4, 4]);
      if (yPoc >= padTop && yPoc <= padTop + plotH) {
        ctx.strokeStyle = 'rgba(200, 162, 74, 0.48)';
        ctx.beginPath();
        ctx.moveTo(padLeft, yPoc);
        ctx.lineTo(padLeft + plotW, yPoc);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.beginPath();
      if (yVah >= padTop && yVah <= padTop + plotH) {
        ctx.moveTo(padLeft, yVah);
        ctx.lineTo(padLeft + plotW, yVah);
      }
      if (yVal >= padTop && yVal <= padTop + plotH) {
        ctx.moveTo(padLeft, yVal);
        ctx.lineTo(padLeft + plotW, yVal);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Curva VWAP
      ctx.strokeStyle = 'rgba(200, 162, 74, 0.85)';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      for (let i = 0; i < windowBuf.length; i++) {
        const x = xOf(i);
        const y = yOf(windowBuf[i].vwap);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Burbujas de tape / delta
      for (let i = 0; i < windowBuf.length; i++) {
        const pt = windowBuf[i];
        if (pt.tapeVelocity < 0.15 && Math.abs(pt.delta1m) < maxAbsDelta * 0.2) continue;
        const x = xOf(i);
        const y = yOf(pt.mid);
        const radius = Math.min(11, Math.max(2.5, (Math.abs(pt.delta1m) / maxAbsDelta) * 10));
        ctx.fillStyle =
          pt.delta1m >= 0 ? 'rgba(34, 197, 94, 0.28)' : 'rgba(239, 68, 68, 0.28)';
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      // Área sutil bajo curva de precio mid para legibilidad instantánea
      const areaGrad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
      areaGrad.addColorStop(0, 'rgba(56, 189, 248, 0.16)');
      areaGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = areaGrad;
      ctx.beginPath();
      for (let i = 0; i < windowBuf.length; i++) {
        const x = xOf(i);
        const y = yOf(windowBuf[i].mid);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.lineTo(xOf(windowBuf.length - 1), padTop + plotH);
      ctx.lineTo(xOf(0), padTop + plotH);
      ctx.closePath();
      ctx.fill();

      // Curva principal de precio mid
      ctx.strokeStyle = '#E6EBF2';
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      for (let i = 0; i < windowBuf.length; i++) {
        const x = xOf(i);
        const y = yOf(windowBuf[i].mid);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Punto luminoso en último tick real
      const lastX = xOf(windowBuf.length - 1);
      const lastY = yOf(last.mid);
      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(lastX, lastY, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Línea guía horizontal del precio actual
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
      ctx.lineTo(padLeft + plotW, lastY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Marcadores de señal / veto del motor en vivo
      for (let i = 0; i < windowBuf.length; i++) {
        const pt = windowBuf[i];
        if (!pt.marker) continue;
        const x = xOf(i);
        const y = yOf(pt.mid);
        ctx.beginPath();
        if (pt.marker === 'LONG') {
          ctx.fillStyle = '#22C55E';
          ctx.moveTo(x, y - 6);
          ctx.lineTo(x - 5, y + 4);
          ctx.lineTo(x + 5, y + 4);
          ctx.closePath();
          ctx.fill();
        } else if (pt.marker === 'SHORT') {
          ctx.fillStyle = '#EF4444';
          ctx.moveTo(x, y + 6);
          ctx.lineTo(x - 5, y - 4);
          ctx.lineTo(x + 5, y - 4);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillStyle = '#C8A24A';
          ctx.arc(x, y, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();

      // Escala de precio derecha
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      const fmt = (px: number) =>
        px >= 10000 ? px.toFixed(1) : px >= 100 ? px.toFixed(2) : px.toFixed(4);

      for (let i = 0; i <= 4; i++) {
        const px = maxPx - (totalSpan * i) / 4;
        const y = padTop + (plotH * i) / 4 + 3;
        ctx.fillStyle = '#64748B';
        ctx.fillText(fmt(px), padLeft + plotW + 6, y);
      }

      // Etiqueta viva del precio actual sobre el eje Y
      const tagY = Math.max(padTop + 6, Math.min(padTop + plotH - 6, lastY));
      ctx.fillStyle = '#0B2738';
      ctx.fillRect(padLeft + plotW + 2, tagY - 7, padRight - 4, 14);
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1;
      ctx.strokeRect(padLeft + plotW + 2, tagY - 7, padRight - 4, 14);
      ctx.fillStyle = '#E0F2FE';
      ctx.fillText(fmt(last.mid), padLeft + plotW + 6, tagY + 3.5);

      // Etiquetas flotantes POC / VWAP / ventana
      ctx.fillStyle = '#C8A24A';
      ctx.fillText(`POC ${fmt(last.poc)}`, padLeft + 6, padTop + 11);
      ctx.fillText(`VWAP ${fmt(last.vwap)}`, padLeft + 118, padTop + 11);
      ctx.fillStyle = '#64748B';
      ctx.fillText(`60 ticks`, padLeft + 240, padTop + 11);

      // Barra inferior de desequilibrio L2 (-1 a +1)
      const barY = height - 16;
      const barH = 6;
      const centerX = padLeft + plotW / 2;
      ctx.fillStyle = '#141922';
      ctx.fillRect(padLeft, barY, plotW, barH);
      const imbW = Math.max(-1, Math.min(1, last.l2Imbalance)) * (plotW / 2);
      ctx.fillStyle = imbW >= 0 ? '#22C55E' : '#EF4444';
      ctx.fillRect(imbW >= 0 ? centerX : centerX + imbW, barY, Math.abs(imbW), barH);
      ctx.fillStyle = '#94A3B8';
      ctx.fillText(
        `L2 ${last.l2Imbalance >= 0 ? '+' : ''}${(last.l2Imbalance * 100).toFixed(0)}%`,
        padLeft + plotW + 6,
        barY + 6,
      );

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="relative w-full h-[300px] sm:h-[340px] bg-[#04060A] border border-[#1C222B] rounded-[2px] overflow-hidden">
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
});

TapeCanvas.displayName = 'TapeCanvas';
