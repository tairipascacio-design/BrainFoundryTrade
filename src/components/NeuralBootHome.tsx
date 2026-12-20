import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ImageUp, RefreshCw, RotateCcw } from 'lucide-react';
import generatedBrainHero from '../assets/images/brain_hero_neural_1797730451368.jpg';
import { BRAIN_ID, TUG_WATERMARK } from '../core/constants.ts';
import type { FamilyBreakdown, Regime } from '../core/types.ts';
import {
  clearBrainHeroImage,
  loadBrainHeroImage,
  saveBrainHeroImage,
} from '../storage/foundryDb.ts';
import { LivingBrainCanvas } from './LivingBrainCanvas.tsx';

export type BootTabTarget =
  | '01-GhostRadar'
  | '02-CortexVault'
  | '03-MarketArchive'
  | '04-WarcoreFoundry'
  | '05-RedTeamAudit'
  | '06-FleetDistro';

const BOOT_TABS: readonly BootTabTarget[] = [
  '01-GhostRadar',
  '02-CortexVault',
  '03-MarketArchive',
  '04-WarcoreFoundry',
  '05-RedTeamAudit',
  '06-FleetDistro',
] as const;

const MAX_HERO_IMAGE_BYTES = 6 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

interface NeuralBootHomeProps {
  revision: number;
  wsConnected: boolean;
  wsLabel: string;
  regime: Regime;
  conditionalProb: number;
  familyActivity: FamilyBreakdown[];
  isCycleRunning: boolean;
  tickSignal: number;
  strategyCount: number;
  onEnterConsole: (tab?: BootTabTarget) => void;
  onRunCycle: () => void;
}

export const NeuralBootHome: React.FC<NeuralBootHomeProps> = ({
  revision,
  wsConnected,
  wsLabel,
  regime,
  conditionalProb,
  familyActivity,
  isCycleRunning,
  tickSignal,
  strategyCount,
  onEnterConsole,
  onRunCycle,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [heroSrc, setHeroSrc] = useState<string>('/brain-hero.jpg');
  const [hasCustomImage, setHasCustomImage] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    loadBrainHeroImage()
      .then((stored) => {
        if (!active) return;
        if (stored && stored.startsWith('data:image/')) {
          setHeroSrc(stored);
          setHasCustomImage(true);
        } else {
          setHeroSrc('/brain-hero.jpg');
          setHasCustomImage(false);
        }
      })
      .catch(() => {
        if (!active) return;
        setHeroSrc(generatedBrainHero);
        setHasCustomImage(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleImageError = () => {
    if (heroSrc !== generatedBrainHero) {
      setHeroSrc(generatedBrainHero);
      setHasCustomImage(false);
    }
  };

  const handlePickFile = () => {
    setUploadStatus(null);
    fileInputRef.current?.click();
  };

  const handleFileChange = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;

    if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
      setUploadStatus('Formato no válido (usa JPG, PNG, WebP o GIF)');
      return;
    }
    if (file.size > MAX_HERO_IMAGE_BYTES) {
      setUploadStatus('La imagen supera el límite de 6 MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith('data:image/')) {
        setUploadStatus('No se pudo leer la imagen seleccionada');
        return;
      }
      try {
        await saveBrainHeroImage(result);
        setHeroSrc(result);
        setHasCustomImage(true);
        setUploadStatus('Imagen guardada localmente');
        window.setTimeout(() => setUploadStatus(null), 2600);
      } catch {
        setUploadStatus('Error al guardar en IndexedDB');
      }
    };
    reader.onerror = () => {
      setUploadStatus('No se pudo leer el archivo');
    };
    reader.readAsDataURL(file);
  };

  const handleResetImage = async () => {
    try {
      await clearBrainHeroImage();
      setHeroSrc('/brain-hero.jpg');
      setHasCustomImage(false);
      setUploadStatus(null);
    } catch {
      setUploadStatus('No se pudo restablecer la imagen');
    }
  };

  return (
    <div className="relative min-h-screen w-full bg-[#04060A] text-slate-100 flex flex-col justify-between overflow-hidden">
      {/* Subtle atmospheric top 1px hairline tied to active regime */}
      <div
        className={`fixed top-0 left-0 right-0 h-px z-30 transition-colors duration-300 ${
          regime === 'CAOS'
            ? 'bg-[#EF4444] regime-chaos-pulse'
            : regime === 'IMPULSO'
              ? 'bg-[#C8A24A]/80'
              : 'bg-[#38BDF8]/70'
        }`}
        aria-hidden="true"
      />

      {/* Discrete top-right local hero image upload control (persisted in IndexedDB) */}
      <div className="fixed top-3 right-3 sm:top-4 sm:right-4 z-30 flex items-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          onChange={handleFileChange}
          className="sr-only"
          aria-label="Seleccionar imagen local del cerebro"
        />
        {uploadStatus && (
          <span className="text-[10px] font-mono text-slate-300 bg-[#0B0E13]/90 border border-[#1C222B] px-2 py-1 rounded-[2px]">
            {uploadStatus}
          </span>
        )}
        {hasCustomImage && (
          <button
            type="button"
            onClick={handleResetImage}
            title="Restablecer imagen predeterminada"
            className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono text-slate-400 hover:text-slate-200 border border-[#1C222B] bg-[#0B0E13]/75 rounded-[2px] transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span className="hidden sm:inline">Default</span>
          </button>
        )}
        <button
          type="button"
          onClick={handlePickFile}
          title="Cargar imagen local de portada (guardada en IndexedDB)"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-mono text-slate-400 hover:text-[#C8A24A] border border-[#1C222B] hover:border-[#C8A24A]/50 bg-[#0B0E13]/75 rounded-[2px] transition-colors cursor-pointer"
        >
          <ImageUp className="w-3 h-3" />
          <span className="hidden sm:inline">Cargar imagen</span>
        </button>
      </div>

      {/* Top centered identity */}
      <header className="relative z-10 pt-8 sm:pt-10 px-4 text-center space-y-2">
        <h1
          className="text-2xl sm:text-4xl lg:text-[42px] font-semibold tracking-[0.14em] text-slate-100"
          style={{
            textShadow: '0 0 28px rgba(56, 189, 248, 0.24), 0 1px 0 rgba(255,255,255,0.12)',
          }}
        >
          TUG777 BRAIN FOUNDRY
        </h1>

        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] sm:text-xs font-mono tabular-nums text-slate-400">
          <span className="text-[#C8A24A]">
            {BRAIN_ID} rev {revision}
          </span>
          <span aria-hidden="true">·</span>
          <span
            className={`inline-flex items-center gap-1.5 ${
              wsConnected ? 'text-[#22C55E]' : 'text-[#C8A24A]'
            }`}
          >
            {wsConnected && (
              <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" aria-hidden="true" />
            )}
            HYPERLIQUID {wsLabel}
          </span>
          <span aria-hidden="true">·</span>
          <span className="text-slate-300">{strategyCount} ESTRATEGIAS</span>
        </div>

        {/* Fixed plain laser-engraved watermark (no box, no border, no background, no toggle) */}
        <div className="text-[11px] font-mono tracking-[0.28em] opacity-30 text-slate-300 select-none">
          {TUG_WATERMARK}
        </div>
      </header>

      {/* Center real holographic brain image + transparent synaptic light-pulse overlay */}
      <main className="relative z-10 flex-1 w-full flex items-center justify-center min-h-[300px] sm:min-h-[390px] lg:min-h-[460px] px-2">
        <div className="relative w-full max-w-[940px] h-[320px] sm:h-[430px] lg:h-[510px] mx-auto flex items-center justify-center">
          {/* Soft deep cyan ambient glow behind the real image */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                regime === 'CAOS'
                  ? 'radial-gradient(ellipse 46% 42% at 50% 50%, rgba(239,68,68,0.16), transparent 72%)'
                  : regime === 'IMPULSO'
                    ? 'radial-gradient(ellipse 46% 42% at 50% 50%, rgba(200,162,74,0.14), transparent 72%)'
                    : 'radial-gradient(ellipse 48% 44% at 50% 50%, rgba(56,189,248,0.18), transparent 72%)',
            }}
          />

          {/* Real brain image blended cleanly into #04060A via radial CSS mask */}
          <img
            src={heroSrc}
            alt="Cerebro neural holográfico de TUG777 Brain Foundry"
            onError={handleImageError}
            draggable={false}
            className="brain-hero-breathe relative z-10 w-full h-full object-contain select-none pointer-events-none"
            style={{
              maskImage: 'radial-gradient(ellipse 68% 68% at 50% 50%, #000 50%, transparent 96%)',
              WebkitMaskImage:
                'radial-gradient(ellipse 68% 68% at 50% 50%, #000 50%, transparent 96%)',
            }}
          />

          {/* Transparent energy & synaptic flare overlay reactive to live Hyperliquid ticks */}
          <div className="absolute inset-0 z-20">
            <LivingBrainCanvas
              mode="hero"
              regime={regime}
              conditionalProb={conditionalProb}
              familyActivity={familyActivity}
              isCycleRunning={isCycleRunning}
              wsConnected={wsConnected}
              tickSignal={tickSignal}
            />
          </div>
        </div>
      </main>

      {/* Bottom tactical controls */}
      <footer className="relative z-10 pb-8 sm:pb-10 px-4 flex flex-col items-center gap-5">
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => onEnterConsole('01-GhostRadar')}
            className="inline-flex items-center gap-2.5 px-7 py-2.5 text-xs sm:text-sm font-semibold tracking-[0.14em] bg-[#C8A24A] text-[#04060A] rounded-[2px] hover:bg-[#d8b45c] transition-colors cursor-pointer whitespace-nowrap"
          >
            ENTRAR A LA CONSOLA
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            disabled={isCycleRunning}
            onClick={onRunCycle}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-mono tracking-[0.1em] border border-[#1C222B] bg-[rgba(11,14,19,0.88)] text-slate-200 rounded-[2px] hover:border-[#C8A24A]/60 hover:text-[#C8A24A] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isCycleRunning ? 'animate-spin text-[#C8A24A]' : ''}`}
            />
            {isCycleRunning ? 'EJECUTANDO CICLO…' : 'EJECUTAR CICLO CIRCULAR'}
          </button>
        </div>

        {/* Compact quick links to the 6 console tabs */}
        <nav
          aria-label="Accesos rápidos a las 6 pestañas"
          className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[11px] font-mono text-slate-400"
        >
          {BOOT_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => onEnterConsole(tab)}
              className="hover:text-[#C8A24A] transition-colors cursor-pointer whitespace-nowrap border-b border-transparent hover:border-[#C8A24A]/60 pb-0.5"
            >
              {tab}
            </button>
          ))}
        </nav>
      </footer>
    </div>
  );
};
