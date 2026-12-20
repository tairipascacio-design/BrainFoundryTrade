import React, { useMemo, useRef, useState } from 'react';
import { RefreshCw, Trash2, Upload } from 'lucide-react';
import { parseCorpusDocument } from '../../core/corpusSeed.ts';
import {
  drainRelayTelemetry,
  fetchHyperliquidUserFills,
  ingestAndPersistForensicFills,
  parseCsvFills,
  parseJsonlOrJsonFills,
} from '../../core/cortexForensic.ts';
import type {
  CorpusEntry,
  FleetBotDestination,
  FleetFillRecord,
  ForensicAuditSummary,
  ForensicFillRecord,
  QuarantineRecord,
  RelaySettings,
} from '../../core/types.ts';
import { deleteCorpusDoc, putCorpusDoc } from '../../storage/foundryDb.ts';

interface CortexVaultTabProps {
  fleetFills: FleetFillRecord[];
  quarantineRecords: QuarantineRecord[];
  corpusDocs: CorpusEntry[];
  fleetBots: FleetBotDestination[];
  masterAddress: string;
  relaySettings: RelaySettings | null;
  lastForensic: ForensicAuditSummary | null;
  onRefreshData: () => Promise<void>;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function fmtSigned(v: number, d = 2): string {
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(d)}`;
}

export const CortexVaultTab: React.FC<CortexVaultTabProps> = ({
  fleetFills,
  quarantineRecords,
  corpusDocs,
  fleetBots,
  masterAddress,
  relaySettings,
  lastForensic,
  onRefreshData,
}) => {
  const [walletInput, setWalletInput] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Corpus inline editor
  const [docTitle, setDocTitle] = useState('');
  const [docBody, setDocBody] = useState('');
  const fillsInputRef = useRef<HTMLInputElement | null>(null);
  const corpusInputRef = useRef<HTMLInputElement | null>(null);

  const metrics = useMemo(() => {
    const valid = fleetFills as Array<Partial<ForensicFillRecord> & FleetFillRecord>;
    let netPnl = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let sumR = 0;
    const detectLat: number[] = [];
    const holdDur: number[] = [];

    for (const f of valid) {
      const net = typeof f.netPnlUsdc === 'number' ? f.netPnlUsdc : f.closedPnl - f.fee;
      netPnl += net;
      if (net > 0) grossWin += net;
      else grossLoss += Math.abs(net);
      sumR += f.rMultiple ?? 0;
      if (typeof f.detectToExecMs === 'number' && f.detectToExecMs > 0) detectLat.push(f.detectToExecMs);
      if (typeof f.holdDurationMs === 'number' && f.holdDurationMs > 0) holdDur.push(f.holdDurationMs);
    }

    return {
      count: valid.length,
      netPnl,
      expectancyR: valid.length > 0 ? sumR / valid.length : 0,
      profitFactor: grossLoss > 1e-8 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 1.0,
      deP50: percentile(detectLat, 0.5),
      deP95: percentile(detectLat, 0.95),
      holdP50: percentile(holdDur, 0.5) / 1000,
      holdP95: percentile(holdDur, 0.95) / 1000,
      fillRate: lastForensic?.fillRate ?? 1.0,
      cancelled: lastForensic?.cancelledCount ?? 0,
    };
  }, [fleetFills, lastForensic]);

  const handleSyncHyperliquid = async () => {
    const fallbackTargets = [
      ...(masterAddress ? [masterAddress] : []),
      ...fleetBots.map((b) => b.walletAddress),
    ].filter((w) => /^0x[a-fA-F0-9]{40}$/.test(w));

    const uniqueTargets = Array.from(
      new Set(walletInput.trim() ? [walletInput.trim()] : fallbackTargets),
    );

    if (uniqueTargets.length === 0) {
      setStatusMsg({
        ok: false,
        text: 'Ingresa una dirección pública 0x... o configura tu Master Address en 01-LiveRadar.',
      });
      return;
    }

    setBusy(true);
    try {
      let acc = 0;
      let dedup = 0;
      let quar = 0;
      for (const addr of uniqueTargets) {
        const res = await fetchHyperliquidUserFills(addr);
        acc += res.accepted;
        dedup += res.deduplicated;
        quar += res.quarantined;
      }
      await onRefreshData();
      setStatusMsg({
        ok: true,
        text: `Sincronización real HL (${uniqueTargets.length} dir.): ${acc} válidos · ${dedup} dedup · ${quar} cuarentena.`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Fallo consultando Hyperliquid.' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportJsonl = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      const isCsv = file.name.toLowerCase().endsWith('.csv');
      const raw = isCsv ? parseCsvFills(text) : parseJsonlOrJsonFills(text);
      const res = await ingestAndPersistForensicFills(raw, isCsv ? 'CSV_IMPORT' : 'JSONL_IMPORT');
      await onRefreshData();
      setStatusMsg({
        ok: true,
        text: `Importado ${file.name}: ${res.accepted} válidos · ${res.deduplicated} dedup · ${res.quarantined} cuarentena · fillRate ${(res.fillRate * 100).toFixed(0)}%.`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Error importando archivo.' });
    } finally {
      setBusy(false);
      ev.target.value = '';
    }
  };

  const handleDrainRelay = async () => {
    if (!relaySettings?.endpoint || !relaySettings?.bearerToken) {
      setStatusMsg({
        ok: false,
        text: 'Configura Endpoint y Token Bearer en 06-FleetDistro antes de vaciar /api.',
      });
      return;
    }
    setBusy(true);
    try {
      const res = await drainRelayTelemetry(relaySettings.endpoint, relaySettings.bearerToken);
      await onRefreshData();
      setStatusMsg({
        ok: true,
        text: `Buzón /api vaciado: ${res.accepted} válidos · ${res.quarantined} cuarentena · ${res.cancelledCount} canceladas.`,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Error vaciando buzón /api.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUploadCorpus = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const entry = parseCorpusDocument(file.name, text);
      await putCorpusDoc(entry);
      await onRefreshData();
      setStatusMsg({ ok: true, text: `Doctrina "${entry.title}" agregada al corpus.` });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Error subiendo doctrina.' });
    } finally {
      ev.target.value = '';
    }
  };

  const handleSaveInlineCorpus = async () => {
    if (docTitle.trim().length < 3 || docBody.trim().length < 10) {
      setStatusMsg({ ok: false, text: 'Título (mín. 3) y contenido (mín. 10) son obligatorios.' });
      return;
    }
    const entry = parseCorpusDocument(`${docTitle.trim()}.md`, `# ${docTitle.trim()}\n\n${docBody.trim()}`);
    await putCorpusDoc(entry);
    setDocTitle('');
    setDocBody('');
    await onRefreshData();
    setStatusMsg({ ok: true, text: `Doctrina "${entry.title}" guardada en IndexedDB.` });
  };

  const handleDeleteCorpus = async (id: string) => {
    await deleteCorpusDoc(id);
    await onRefreshData();
  };

  return (
    <div className="space-y-6">
      {/* KPIs */}
      <section className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3">
        {[
          { label: 'Trades válidos', value: String(metrics.count), color: 'text-slate-100' },
          { label: 'Cuarentena', value: String(quarantineRecords.length), color: quarantineRecords.length > 0 ? 'text-[#C8A24A]' : 'text-slate-200' },
          { label: 'Expectancy R', value: `${fmtSigned(metrics.expectancyR, 2)}R`, color: metrics.expectancyR >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]' },
          { label: 'Profit Factor', value: metrics.profitFactor.toFixed(2), color: 'text-slate-100' },
          { label: 'PnL Neto', value: `${fmtSigned(metrics.netPnl, 2)} $`, color: metrics.netPnl >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]' },
          { label: 'D→E p50 / p95', value: `${metrics.deP50.toFixed(0)} / ${metrics.deP95.toFixed(0)} ms`, color: 'text-slate-100' },
          { label: 'Hold p50 / p95', value: `${metrics.holdP50.toFixed(0)} / ${metrics.holdP95.toFixed(0)} s`, color: 'text-slate-100' },
          { label: 'Fill Rate', value: `${(metrics.fillRate * 100).toFixed(1)}% (${metrics.cancelled} cxl)`, color: 'text-slate-100' },
        ].map((kpi) => (
          <div key={kpi.label} className="stealth-panel p-3.5">
            <div className="text-[11px] text-slate-400">{kpi.label}</div>
            <div className={`mt-1.5 text-sm font-mono tabular-nums font-semibold ${kpi.color}`}>
              {kpi.value}
            </div>
          </div>
        ))}
      </section>

      {/* Forensic ingestion bar */}
      <section className="stealth-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={walletInput}
            onChange={(e) => setWalletInput(e.target.value)}
            placeholder="Dirección pública 0x... (vacío para usar Master Address / Fleet)"
            className="flex-1 min-w-[240px] bg-[#04060A] border border-[#1C222B] rounded-[2px] px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-[#C8A24A]/70"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSyncHyperliquid()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-[2px] bg-[#C8A24A] text-[#04060A] hover:bg-[#d8b45c] disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Sincronizar HL Fills
          </button>
          <input
            ref={fillsInputRef}
            type="file"
            accept=".jsonl,.json,.csv"
            onChange={(e) => void handleImportJsonl(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fillsInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs text-slate-200 bg-[#080A0D] border border-slate-700 rounded-md hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Importar .json / .jsonl / .csv
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDrainRelay()}
            className="px-3.5 py-2 text-xs text-slate-200 bg-[#080A0D] border border-slate-700 rounded-md hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            Vaciar Buzón /api
          </button>
        </div>
        {statusMsg && (
          <p className={`text-xs font-mono ${statusMsg.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
            {statusMsg.text}
          </p>
        )}
      </section>

      {/* Quarantine table + Corpus Manager */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-6 stealth-panel p-5 space-y-4">
          <div className="flex items-baseline justify-between border-b border-[#1C222B] pb-2.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Inspección de Cuarentena ({quarantineRecords.length})
            </h2>
            <span className="text-[11px] font-mono text-slate-500">Excluidos del entrenamiento</span>
          </div>
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-xs font-mono">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-800/70">
                  <th className="py-2 pr-2 font-medium">Origen</th>
                  <th className="py-2 px-2 font-medium">Causa de bloqueo</th>
                  <th className="py-2 pl-2 font-medium">Payload</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {quarantineRecords.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="py-8 text-center text-slate-500 font-sans">
                      Sin registros corruptos o duplicados en cuarentena.
                    </td>
                  </tr>
                ) : (
                  quarantineRecords.map((q) => (
                    <tr key={q.id} className="hover:bg-slate-800/20 align-top">
                      <td className="py-2 pr-2 text-slate-400 whitespace-nowrap">{q.source}</td>
                      <td className="py-2 px-2 text-[#C8A24A]">{q.reason}</td>
                      <td className="py-2 pl-2 text-slate-500 max-w-[200px] truncate">
                        {JSON.stringify(q.payload)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="xl:col-span-6 stealth-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1C222B] pb-2.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Corpus Doctrinal ({corpusDocs.length})
            </h2>
            <div>
              <input
                ref={corpusInputRef}
                type="file"
                accept=".md,.txt,.json"
                onChange={(e) => void handleUploadCorpus(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => corpusInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-slate-200 bg-[#080A0D] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
              >
                <Upload className="w-3 h-3" />
                Cargar .md / .txt
              </button>
            </div>
          </div>

          <div className="space-y-2 pb-3 border-b border-slate-800/70">
            <input
              type="text"
              value={docTitle}
              onChange={(e) => setDocTitle(e.target.value)}
              placeholder="Título de nueva regla doctrinal"
              className="w-full bg-[#080A0D] border border-slate-800 rounded-md px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-[#C8A24A]/70"
            />
            <textarea
              value={docBody}
              onChange={(e) => setDocBody(e.target.value)}
              rows={3}
              placeholder="Escribe la doctrina cuantitativa (gestión de riesgo, filtros de liquidez, reglas de veto…)"
              className="w-full bg-[#080A0D] border border-slate-800 rounded-md px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-[#C8A24A]/70"
            />
            <button
              type="button"
              onClick={() => void handleSaveInlineCorpus()}
              className="px-3 py-1.5 text-xs font-medium bg-[#C8A24A] text-[#080A0D] rounded hover:bg-[#d8b45c] cursor-pointer"
            >
              Guardar en Corpus
            </button>
          </div>

          <div className="divide-y divide-slate-800/50 max-h-[240px] overflow-y-auto pr-1">
            {corpusDocs.map((doc) => (
              <div key={doc.id} className="py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-100 truncate">{doc.title}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">{doc.summary}</div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    {doc.category} · {doc.isSeed ? 'Semilla activa' : 'Doctrina custom'}
                  </div>
                </div>
                {!doc.isSeed && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteCorpus(doc.id)}
                    aria-label={`Eliminar ${doc.title}`}
                    className="p-1 text-slate-500 hover:text-[#EF4444] cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
