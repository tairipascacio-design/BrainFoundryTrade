import React, { useEffect, useState } from 'react';
import { Database, Download, Trash2 } from 'lucide-react';
import { HL_UNIVERSE_TOP54 } from '../../core/constants.ts';
import type { AgentStatus, ArchiveSymbolStat, CandleInterval } from '../../core/types.ts';
import { clearSymbolArchive, getArchiveStats } from '../../storage/foundryDb.ts';

interface MarketArchiveTabProps {
  harvesterAgent: AgentStatus | undefined;
  onRequestBackfill: (symbol: string, interval: CandleInterval, bars: number) => void;
  onRequestFundingBackfill: (symbol: string, days?: number) => void;
  onArchiveChanged: () => Promise<void>;
}

function fmtDate(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('es-ES', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const MarketArchiveTab: React.FC<MarketArchiveTabProps> = ({
  harvesterAgent,
  onRequestBackfill,
  onRequestFundingBackfill,
  onArchiveChanged,
}) => {
  const [stats, setStats] = useState<ArchiveSymbolStat[]>([]);
  const [universeSize, setUniverseSize] = useState<10 | 25 | 54>(10);
  const [storageUsage, setStorageUsage] = useState<{ usage: number; quota: number } | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadStats = async () => {
    const data = await getArchiveStats();
    setStats(data);
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        setStorageUsage({ usage: est.usage ?? 0, quota: est.quota ?? 0 });
      } catch {
        setStorageUsage(null);
      }
    }
  };

  useEffect(() => {
    void loadStats();
    const timer = setInterval(() => void loadStats(), 5000);
    return () => clearInterval(timer);
  }, []);

  const handleBulkBackfill = () => {
    const symbols = HL_UNIVERSE_TOP54.slice(0, universeSize);
    setBusy(true);
    for (const sym of symbols) {
      onRequestBackfill(sym, '15m', 1344); // 14 días
      onRequestBackfill(sym, '1h', 336);   // 14 días
      onRequestBackfill(sym, '5m', 576);   // 48 h
      onRequestBackfill(sym, '1m', 480);   // 8 h
      onRequestFundingBackfill(sym, 14);   // 14 días de fundingHistory
    }
    setStatusMsg(
      `Encoladas ${symbols.length * 5} solicitudes incrementales (15m/1h 14d · 5m · 1m · funding 14d) para Top ${universeSize} en la cola anti-429.`,
    );
    void onArchiveChanged();
    setTimeout(() => {
      setBusy(false);
      void loadStats();
    }, 1500);
  };

  const handleClearSymbol = async (symbol?: string) => {
    const removed = await clearSymbolArchive(symbol);
    setStatusMsg(
      symbol
        ? `Limpiados ${removed} registros históricos de ${symbol}.`
        : `Limpiados ${removed} registros históricos totales de IndexedDB.`,
    );
    await loadStats();
    await onArchiveChanged();
  };

  const queueDepth = harvesterAgent?.queueDepth ?? 0;
  const backoffMs = harvesterAgent?.rateLimitBackoffMs ?? 0;

  return (
    <div className="space-y-6">
      <section className="stealth-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1C222B] pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-[#C8A24A]" />
              Base Histórica Incremental en IndexedDB
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Velas reales <span className="font-mono">1m / 5m / 15m / 1h</span> e historial de funding para ancla de WarCore (Candado 1).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {([10, 25, 54] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setUniverseSize(sz)}
                className={`px-3 py-1.5 text-xs font-mono rounded transition-colors cursor-pointer ${
                  universeSize === sz
                    ? 'bg-slate-700 text-slate-100'
                    : 'bg-[#080A0D] text-slate-400 border border-slate-800 hover:border-slate-700'
                }`}
              >
                Top {sz}
              </button>
            ))}
            <button
              type="button"
              disabled={busy}
              onClick={handleBulkBackfill}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium bg-[#C8A24A] text-[#04060A] rounded-[2px] hover:bg-[#d8b45c] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Descargar / Actualizar Base Histórica
            </button>
          </div>
        </div>

        {/* Anti-429 queue & storage bar */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs font-mono tabular-nums">
          <div className="stealth-subpanel p-3">
            <div className="text-slate-500">Cola anti-429 (máx 2 en vuelo)</div>
            <div className="mt-1 text-slate-200 flex justify-between">
              <span>{queueDepth} pendientes</span>
              <span className={backoffMs > 0 ? 'text-[#C8A24A]' : 'text-[#22C55E]'}>
                {backoffMs > 0 ? `Backoff ${Math.round(backoffMs / 1000)}s` : 'Nominal'}
              </span>
            </div>
            <div className="mt-2 h-1.5 bg-[#04060A] border border-[#1C222B] overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${backoffMs > 0 ? 'bg-[#C8A24A]' : 'bg-[#22C55E]'}`}
                style={{ width: `${queueDepth > 0 ? Math.min(100, Math.max(8, queueDepth * 2)) : 0}%` }}
              />
            </div>
          </div>

          <div className="stealth-subpanel p-3">
            <div className="text-slate-500">Uso IndexedDB estimado</div>
            <div className="mt-1 text-slate-200">
              {storageUsage
                ? `${fmtBytes(storageUsage.usage)} / ${fmtBytes(storageUsage.quota)}`
                : 'No disponible'}
            </div>
          </div>

          <div className="stealth-subpanel p-3 flex items-center justify-between gap-2">
            <div>
              <div className="text-slate-500">Pares cacheados</div>
              <div className="mt-1 text-slate-200">{stats.length} símbolos</div>
            </div>
            <button
              type="button"
              onClick={() => void handleClearSymbol(undefined)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] text-[#EF4444] border border-[#EF4444]/40 rounded hover:bg-[#EF4444]/10 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3 h-3" />
              Limpiar todo
            </button>
          </div>
        </div>

        {statusMsg && <p className="text-xs font-mono text-[#C8A24A]">{statusMsg}</p>}
      </section>

      <section className="stealth-panel p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-100 border-b border-[#1C222B] pb-2.5">
          Inventario por par almacenado
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs font-mono tabular-nums">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-800/70">
                <th className="py-2 pr-3 font-medium">Par</th>
                <th className="py-2 px-2 font-medium text-right">1m</th>
                <th className="py-2 px-2 font-medium text-right">5m</th>
                <th className="py-2 px-2 font-medium text-right">15m</th>
                <th className="py-2 px-2 font-medium text-right">1h</th>
                <th className="py-2 px-2 font-medium text-right">Funding</th>
                <th className="py-2 px-2 font-medium">Rango</th>
                <th className="py-2 pl-2 font-medium text-right">Acción</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50">
              {stats.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500 font-sans">
                    No hay velas cacheadas todavía. Selecciona un universo y pulsa Descargar / Actualizar Base Histórica.
                  </td>
                </tr>
              ) : (
                stats.map((row) => (
                  <tr key={row.symbol} className="hover:bg-slate-800/20">
                    <td className="py-2 pr-3 text-slate-100 font-semibold">{row.symbol}</td>
                    <td className="py-2 px-2 text-right text-slate-300">{row.count1m}</td>
                    <td className="py-2 px-2 text-right text-slate-300">{row.count5m}</td>
                    <td className="py-2 px-2 text-right text-slate-300">{row.count15m}</td>
                    <td className="py-2 px-2 text-right text-slate-300">{row.count1h}</td>
                    <td className="py-2 px-2 text-right text-[#C8A24A]">{row.fundingCount}</td>
                    <td className="py-2 px-2 text-slate-400 whitespace-nowrap">
                      {fmtDate(row.minTime)} → {fmtDate(row.maxTime)}
                    </td>
                    <td className="py-2 pl-2 text-right">
                      <button
                        type="button"
                        onClick={() => void handleClearSymbol(row.symbol)}
                        className="text-slate-500 hover:text-[#EF4444] cursor-pointer"
                        aria-label={`Borrar caché de ${row.symbol}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
