import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Download,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { computeHmacSha256, verifyBrainPackage } from '../../core/releaseCrypto.ts';
import type {
  AgentLogEntry,
  FleetBotDestination,
  OrchestratorAgentStatus,
  RelaySettings,
  TugBrainPackage,
} from '../../core/types.ts';
import {
  deleteFleetBot,
  putFleetBot,
  saveRelaySettings,
} from '../../storage/foundryDb.ts';

interface FleetDistroTabProps {
  champion: TugBrainPackage;
  challenger?: TugBrainPackage | null;
  fleetBots: FleetBotDestination[];
  relaySettings: RelaySettings | null;
  orchestratorAgents: OrchestratorAgentStatus[];
  agentLogs: AgentLogEntry[];
  onRefreshFleet: () => Promise<void>;
  onRelaySettingsSaved: (settings: RelaySettings) => void;
}

function fmtTime(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('es-ES', { hour12: false });
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const FleetDistroTab: React.FC<FleetDistroTabProps> = ({
  champion,
  challenger = null,
  fleetBots,
  relaySettings,
  orchestratorAgents,
  agentLogs,
  onRefreshFleet,
  onRelaySettingsSaved,
}) => {
  // Bot registry form
  const [botId, setBotId] = useState('');
  const [cloidPrefix, setCloidPrefix] = useState('tug777:');
  const [walletAddress, setWalletAddress] = useState('');
  const [botNotes, setBotNotes] = useState('');
  const [botFeedback, setBotFeedback] = useState<string | null>(null);

  // Relay settings (persisted ONLY in local IndexedDB)
  const [endpoint, setEndpoint] = useState(relaySettings?.endpoint ?? '');
  const [bearerToken, setBearerToken] = useState(relaySettings?.bearerToken ?? '');
  const [hmacSecret, setHmacSecret] = useState(relaySettings?.hmacSecret ?? '');
  const [pkgFeedback, setPkgFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [shaStatus, setShaStatus] = useState<{ valid: boolean; reason: string } | null>(null);

  // Logs filter
  const [logAgentFilter, setLogAgentFilter] = useState<string>('ALL');
  const [logLevelFilter, setLogLevelFilter] = useState<string>('ALL');

  useEffect(() => {
    if (relaySettings) {
      setEndpoint(relaySettings.endpoint);
      setBearerToken(relaySettings.bearerToken);
      setHmacSecret(relaySettings.hmacSecret);
    }
  }, [relaySettings]);

  const exportPkg = useMemo(() => {
    if (challenger && (!champion.redTeamReport || challenger.revision >= champion.revision)) {
      return challenger;
    }
    return champion;
  }, [champion, challenger]);

  const jsonPreview = useMemo(() => JSON.stringify(exportPkg, null, 2), [exportPkg]);

  const filteredLogs = useMemo(
    () =>
      agentLogs.filter((l) => {
        if (logAgentFilter !== 'ALL' && l.agentId !== logAgentFilter) return false;
        if (logLevelFilter !== 'ALL' && l.level !== logLevelFilter) return false;
        return true;
      }),
    [agentLogs, logAgentFilter, logLevelFilter],
  );

  const handleAddBot = async () => {
    if (botId.trim().length < 2) {
      setBotFeedback('El botId es obligatorio (mín. 2 caracteres).');
      return;
    }
    if (walletAddress.trim() && !/^0x[a-fA-F0-9]{40}$/.test(walletAddress.trim())) {
      setBotFeedback('Dirección pública inválida (se espera 0x + 40 hexadecimales).');
      return;
    }
    await putFleetBot({
      id: `bot-${Date.now()}`,
      botId: botId.trim(),
      cloidPrefix: cloidPrefix.trim() || 'tug777:',
      walletAddress: walletAddress.trim(),
      notes: botNotes.trim(),
      createdAt: Date.now(),
    });
    setBotId('');
    setWalletAddress('');
    setBotNotes('');
    setBotFeedback('Bot destino guardado en IndexedDB.');
    await onRefreshFleet();
  };

  const handleDeleteBot = async (id: string) => {
    await deleteFleetBot(id);
    await onRefreshFleet();
  };

  const handleSaveRelay = async () => {
    if (endpoint.trim() && !isValidHttpUrl(endpoint.trim())) {
      setPkgFeedback({ ok: false, text: 'El endpoint debe ser una URL http:// o https:// válida.' });
      return;
    }
    const next: RelaySettings = {
      endpoint: endpoint.trim().replace(/\/+$/, ''),
      bearerToken: bearerToken.trim(),
      hmacSecret: hmacSecret.trim(),
      updatedAt: Date.now(),
    };
    await saveRelaySettings(next);
    onRelaySettingsSaved(next);
    setPkgFeedback({ ok: true, text: 'Configuración de relay guardada solo en IndexedDB local.' });
  };

  const handleVerifySha = async () => {
    const res = await verifyBrainPackage(exportPkg, hmacSecret.trim() || undefined);
    setShaStatus({ valid: res.valid, reason: res.reason });
  };

  const handleDownloadJson = () => {
    const blob = new Blob([jsonPreview], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tug777-core.tugbrain.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setPkgFeedback({ ok: true, text: 'Descargado tug777-core.tugbrain.json.' });
  };

  const handleCopySdkSnippet = async () => {
    const snippet = `import { TugBrainSdk } from './sdk/tugbrain-sdk.ts';
import initialBrain from './tug777-core.tugbrain.json';

const sdk = new TugBrainSdk({
  relayUrl: process.env.TUG_FOUNDRY_ENDPOINT,
  bearerToken: process.env.TUG_BRAIN_TOKEN,
  hmacSecret: process.env.TUG_HMAC_SECRET,
  botId: 'fleet-bot-01',
  initialBrain,
});

// En cada ciclo de mercado (< 2 ms en RAM)
const verdict = sdk.evaluate('BTC', featureVector, confluenceScore, liveRegime);

// Hot-Swap Diferido (Candado 3): solo intercambia con 0 órdenes en vuelo
await sdk.stageLatestFromRelay();`;
    try {
      await navigator.clipboard.writeText(snippet);
      setPkgFeedback({ ok: true, text: 'Snippet limpio de tugbrain-sdk.ts copiado al portapapeles.' });
    } catch {
      setPkgFeedback({ ok: false, text: 'No se pudo acceder al portapapeles del navegador.' });
    }
  };

  const handlePublishToRelay = async () => {
    const cleanEndpoint = endpoint.trim().replace(/\/+$/, '');
    if (!isValidHttpUrl(cleanEndpoint)) {
      setPkgFeedback({ ok: false, text: 'Configura una URL válida para TUG_FOUNDRY_ENDPOINT.' });
      return;
    }
    if (!bearerToken.trim()) {
      setPkgFeedback({ ok: false, text: 'Configura TUG_BRAIN_TOKEN para publicar al relay.' });
      return;
    }
    try {
      const bodyStr = JSON.stringify({
        fileName: 'tug777-core.tugbrain.json',
        brainId: exportPkg.brainId,
        revision: exportPkg.revision,
        sha256: exportPkg.sha256,
        hmacSignature: exportPkg.hmacSignature,
        brain: exportPkg,
      });
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken.trim()}`,
      };
      if (hmacSecret.trim()) {
        headers['X-TUG-Signature'] = await computeHmacSha256(bodyStr, hmacSecret.trim());
      }
      const res = await fetch(`${cleanEndpoint}/api/v1/brain/latest`, {
        method: 'POST',
        headers,
        body: bodyStr,
      });
      if (!res.ok) {
        setPkgFeedback({
          ok: false,
          text: `Relay respondió HTTP ${res.status}. Verifica que tu endpoint acepte POST /api/v1/brain/latest y que los tokens coincidan.`,
        });
        return;
      }
      setPkgFeedback({
        ok: true,
        text: `Publicado TUG777-CORE v${champion.revision} hacia ${cleanEndpoint}/api/v1/brain/latest.`,
      });
    } catch (err) {
      setPkgFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Error de red publicando al relay.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Bot Registry */}
        <section className="xl:col-span-5 stealth-panel p-5 space-y-4">
          <div className="border-b border-[#1C222B] pb-2.5">
            <h2 className="text-sm font-semibold text-slate-100">
              Registro de Bots Destino ({fleetBots.length})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Direcciones públicas de solo lectura para sincronizar fills vía CÓRTEX.
            </p>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={botId}
                onChange={(e) => setBotId(e.target.value)}
                placeholder="botId (ej. hl-main-01)"
                className="bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
              />
              <input
                type="text"
                value={cloidPrefix}
                onChange={(e) => setCloidPrefix(e.target.value)}
                placeholder="cloidPrefix"
                className="bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
              />
            </div>
            <input
              type="text"
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value)}
              placeholder="Dirección pública 0x... (solo lectura)"
              className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
            />
            <input
              type="text"
              value={botNotes}
              onChange={(e) => setBotNotes(e.target.value)}
              placeholder="Notas opcionales"
              className="w-full bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 text-slate-200"
            />
            <button
              type="button"
              onClick={() => void handleAddBot()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#C8A24A] text-[#080A0D] rounded hover:bg-[#d8b45c] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Registrar bot
            </button>
            {botFeedback && <p className="text-[11px] font-mono text-[#C8A24A]">{botFeedback}</p>}
          </div>

          <div className="divide-y divide-slate-800/50 text-xs">
            {fleetBots.length === 0 ? (
              <p className="py-4 text-slate-500">Sin bots registrados todavía.</p>
            ) : (
              fleetBots.map((b) => (
                <div key={b.id} className="py-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-slate-100 font-semibold">
                      {b.botId} <span className="text-slate-500 font-normal">({b.cloidPrefix})</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-400 truncate">
                      {b.walletAddress || 'Sin wallet pública'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteBot(b.id)}
                    aria-label={`Eliminar ${b.botId}`}
                    className="p-1 text-slate-500 hover:text-[#EF4444] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Signed Package & Clean Relay Config */}
        <section className="xl:col-span-7 stealth-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1C222B] pb-2.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Paquete tug777-core.tugbrain.json (v{exportPkg.revision})
              </h2>
              <p className="text-[11px] font-mono text-slate-400 mt-0.5 break-all">
                SHA-256: {exportPkg.sha256}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleVerifySha()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-slate-200 bg-[#080A0D] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#22C55E]" />
              Verificar firma
            </button>
          </div>

          {shaStatus && (
            <p className={`text-xs font-mono ${shaStatus.valid ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
              {shaStatus.reason}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <input
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="TUG_FOUNDRY_ENDPOINT"
              className="bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
            />
            <input
              type="password"
              value={bearerToken}
              onChange={(e) => setBearerToken(e.target.value)}
              placeholder="TUG_BRAIN_TOKEN"
              className="bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
            />
            <input
              type="password"
              value={hmacSecret}
              onChange={(e) => setHmacSecret(e.target.value)}
              placeholder="TUG_HMAC_SECRET"
              className="bg-[#080A0D] border border-slate-800 rounded px-2.5 py-1.5 font-mono text-slate-200"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSaveRelay()}
              className="px-3 py-1.5 text-xs text-slate-200 bg-[#080A0D] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
            >
              Guardar puente local
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#C8A24A] text-[#080A0D] rounded hover:bg-[#d8b45c] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Descargar .tugbrain.json
            </button>
            <button
              type="button"
              onClick={() => void handleCopySdkSnippet()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-200 bg-[#080A0D] border border-slate-700 rounded hover:bg-slate-800 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              Copiar snippet SDK
            </button>
            <button
              type="button"
              onClick={() => void handlePublishToRelay()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-200 bg-[#080A0D] border border-[#22C55E]/50 rounded hover:bg-[#22C55E]/10 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 text-[#22C55E]" />
              Publicar a /api/v1/brain/latest
            </button>
          </div>

          {pkgFeedback && (
            <p className={`text-xs font-mono ${pkgFeedback.ok ? 'text-[#22C55E]' : 'text-[#EF4444]'}`}>
              {pkgFeedback.text}
            </p>
          )}

          <pre className="max-h-[200px] overflow-auto bg-[#080A0D] border border-slate-800/80 rounded-md p-3 font-mono text-[10px] text-slate-300">
            {jsonPreview}
          </pre>
        </section>
      </div>

      {/* 8 Specialized Agents Monitor */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-100">
          Monitor de los 8 Agentes Especializados (01–08)
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {orchestratorAgents.map((ag) => (
            <div
              key={ag.agentId}
              className="stealth-panel p-3.5 space-y-1.5"
            >
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-[#C8A24A] font-semibold">AG-{ag.code}</span>
                <span
                  className={
                    ag.state === 'OK'
                      ? 'text-[#22C55E]'
                      : ag.state === 'ERROR'
                        ? 'text-[#EF4444]'
                        : ag.state === 'WARN'
                          ? 'text-[#C8A24A]'
                          : 'text-slate-400'
                  }
                >
                  {ag.state}
                </span>
              </div>
              <div className="text-xs font-semibold text-slate-100">{ag.name}</div>
              <div className="text-[11px] text-slate-400 line-clamp-2">{ag.detail}</div>
              <div className="pt-1 text-[10px] font-mono tabular-nums text-slate-500 flex justify-between">
                <span>{fmtTime(ag.lastRunAt)}</span>
                <span>{ag.lastDurationMs > 0 ? `${ag.lastDurationMs.toFixed(0)} ms` : '—'}</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Filterable forensic log viewer */}
      <section className="stealth-panel p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1C222B] pb-2.5">
          <h3 className="text-sm font-semibold text-slate-100">
            Visor de Logs Forenses ({filteredLogs.length})
          </h3>
          <div className="flex items-center gap-2 text-xs">
            <select
              value={logAgentFilter}
              onChange={(e) => setLogAgentFilter(e.target.value)}
              className="bg-[#080A0D] border border-slate-800 rounded px-2 py-1 font-mono text-slate-200"
            >
              <option value="ALL">Todos los agentes</option>
              {orchestratorAgents.map((a) => (
                <option key={a.agentId} value={a.agentId}>
                  {a.agentId}
                </option>
              ))}
            </select>
            <select
              value={logLevelFilter}
              onChange={(e) => setLogLevelFilter(e.target.value)}
              className="bg-[#080A0D] border border-slate-800 rounded px-2 py-1 font-mono text-slate-200"
            >
              <option value="ALL">Todos los niveles</option>
              <option value="INFO">INFO</option>
              <option value="WARN">WARN</option>
              <option value="ERROR">ERROR</option>
            </select>
          </div>
        </div>

        <div className="max-h-[260px] overflow-y-auto divide-y divide-slate-800/50 text-xs font-mono">
          {filteredLogs.length === 0 ? (
            <p className="py-6 text-center text-slate-500 font-sans">Sin logs que coincidan con el filtro.</p>
          ) : (
            filteredLogs.map((l) => (
              <div key={l.id} className="py-2 flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <span className="text-slate-500 tabular-nums shrink-0">{fmtTime(l.ts)}</span>
                  <span
                    className={`shrink-0 ${
                      l.level === 'ERROR'
                        ? 'text-[#EF4444]'
                        : l.level === 'WARN'
                          ? 'text-[#C8A24A]'
                          : 'text-slate-400'
                    }`}
                  >
                    [{l.agentId} · {l.level}]
                  </span>
                  <span className="text-slate-200 font-sans break-words">{l.message}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
