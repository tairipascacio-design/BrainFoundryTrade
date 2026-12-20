import React from 'react';
import { X } from 'lucide-react';

export type TacticalToastTone = 'brass' | 'emerald' | 'crimson' | 'cyan';

export interface TacticalToastItem {
  id: string;
  title: string;
  detail: string;
  tone: TacticalToastTone;
  ts: number;
}

interface TacticalToastsProps {
  items: TacticalToastItem[];
  onDismiss: (id: string) => void;
}

const TONE_BAR: Record<TacticalToastTone, string> = {
  brass: '#C8A24A',
  emerald: '#22C55E',
  crimson: '#EF4444',
  cyan: '#38BDF8',
};

const TONE_TEXT: Record<TacticalToastTone, string> = {
  brass: 'text-[#C8A24A]',
  emerald: 'text-[#22C55E]',
  crimson: 'text-[#EF4444]',
  cyan: 'text-[#38BDF8]',
};

export const TacticalToasts: React.FC<TacticalToastsProps> = ({ items, onDismiss }) => {
  if (items.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-[300px] max-w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {items.map((item) => (
        <div
          key={item.id}
          className="toast-enter pointer-events-auto stealth-panel relative flex items-start justify-between gap-2.5 px-3 py-2.5 text-xs shadow-lg"
          style={{ borderLeft: `2px solid ${TONE_BAR[item.tone]}` }}
        >
          <div className="min-w-0 space-y-0.5">
            <div className={`font-mono text-[10px] tracking-[0.14em] uppercase font-semibold ${TONE_TEXT[item.tone]}`}>
              {item.title}
            </div>
            <div className="text-slate-200 leading-snug break-words">{item.detail}</div>
          </div>
          <button
            type="button"
            onClick={() => onDismiss(item.id)}
            aria-label="Cerrar notificación"
            className="text-slate-500 hover:text-slate-200 cursor-pointer shrink-0 p-0.5"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
