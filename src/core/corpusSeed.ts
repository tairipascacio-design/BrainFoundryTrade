import type { CorpusCategory, CorpusEntry } from './types.ts';

const SEED_TIMESTAMP = 1734652800000;

export const INITIAL_CORPUS_SEED: CorpusEntry[] = [
  {
    id: 'seed-risk-kelly-heat',
    title: 'Doctrina de Riesgo: Fractional Kelly y Portfolio Heat',
    category: 'RISK_MANAGEMENT',
    format: 'md',
    tags: ['kelly', 'heat', 'drawdown', 'sizing', 'correlation'],
    summary:
      'Reglas de contención de riesgo con Fractional Kelly (0.10–0.60), normalización inversa a ATR y tope de calor agregado correlacionado con BTC.',
    content: `# Doctrina de Riesgo: Fractional Kelly y Portfolio Heat

1. **Nunca operar Full Kelly en perpetuos.** El ruido de estimación en probabilidad condicional \`p\` y payoff \`b\` provoca drawdowns ruinosos si se usa \`f* = (p*b - (1-p)) / b\` sin recorte. TUG777-CORE usa por defecto \`kellyFraction = 0.35\` (rango operativo 0.10 a 0.60).
2. **Volatility Targeting obligatorio.** El tamaño nominal debe escalar inversamente al \`atrPct\` frente a la línea base histórica (\`atrP90\`). Cuando la volatilidad se duplica, el tamaño se reduce a la mitad para mantener el riesgo en dólares estable.
3. **Portfolio Heat máximo.** La suma de riesgo abierto en R o % de equity nunca debe superar \`maxPortfolioHeatPct = 6.0%\`. Cada posición adicional debe comprobar \`btcCorrelation\` para no apilar la misma apuesta tres veces (BTC + ETH + SOL).
4. **Expiración de régimen (TTL).** Si el último régimen válido supera \`regimeTtlSec\`, no se fuerzan entradas nuevas a tamaño completo: se aplica \`DEFENSIVE_HALF\` (0.5x) o \`BLOCK_NEW_ENTRIES\`.`,
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
    isSeed: true,
  },
  {
    id: 'seed-l2-microstructure',
    title: 'Microestructura L2: Absorción, Spoofing y Selección Adversa',
    category: 'L2_MICROSTRUCTURE',
    format: 'md',
    tags: ['l2', 'spoofing', 'absorption', 'alo', 'ioc', 'cvd'],
    summary:
      'Cómo leer muros de liquidez reales frente a spoofing efímero, detectar absorción con CVD y decidir ejecución maker ALO vs taker IOC.',
    content: `# Microestructura L2: Absorción, Spoofing y Selección Adversa

1. **Desequilibrio L2 vs Acción del Tape.** Un \`l2Imbalance\` positivo por sí solo no es señal de compra: debe confirmarse con \`cvdSlope\` o absorción real (ventas agresivas sostenidas sin caída del \`mid\`).
2. **Spoof Score.** Muros desproporcionados (\`wallBidRatio\` o \`wallAskRatio\` > 2.4x del promedio de los primeros 5 niveles) que desaparecen antes de ser ejecutados elevan \`spoofScore\`. Si \`spoofScore >= 0.72\`, el cerebro veta entradas que persigan ese muro.
3. ** Selección adversa y tipo de orden.** En modo \`AUTO\`, se prioriza \`ALO\` (post-only maker) cuando el spread es estrecho y la tasa de llenado adverso es menor al umbral (\`0.35\`). Si hay expansión de spread o impulso urgente de ruptura, se recomienda \`IOC\` para no sufrir fills únicamente cuando el precio nos atraviesa.`,
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
    isSeed: true,
  },
  {
    id: 'seed-oi-funding-traps',
    title: 'Trampas de OI, Funding Z-Score y Basis Mark/Oracle',
    category: 'DERIVATIVES_TRAPS',
    format: 'md',
    tags: ['open-interest', 'funding', 'basis', 'squeeze', 'flush'],
    summary:
      'Protocolo para evitar comprar techos sobre-apalancados en Hyperliquid y explotar capitulaciones de OI/funding extremo.',
    content: `# Trampas de OI, Funding Z-Score y Basis Mark/Oracle

1. **Divergencia de OI en rupturas.** Si el precio rompe un máximo (\`donchianHigh20\` o \`pdh\`) con \`oiDeltaPct\` negativo, se trata de cobertura de cortos (short covering), no de convicción nueva. La probabilidad de fakeout aumenta drásticamente.
2. **Funding extremo.** Un \`fundingZScore > 2.2\` combinado con \`basisBps\` positivo indica posicionamiento saturado de largos; el cerebro penaliza nuevas entradas largas y favorece fade o espera de flush.
3. **Cascadas de liquidación.** Cuando \`liqCascadeScore > 0.75\`, la liquidez pasiva es barrida. TUG777-CORE aplica veto de impulso y exige estabilización de \`delta1m\` y \`spreadBps\` antes de considerar reversión.`,
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
    isSeed: true,
  },
  {
    id: 'seed-expectancy-fees',
    title: 'Disciplina de Expectancy Neta tras Comisiones y Slippage',
    category: 'EXPECTANCY_DISCIPLINE',
    format: 'md',
    tags: ['expectancy', 'fees', 'maker', 'taker', 'bayesian'],
    summary:
      'Por qué una tasa de acierto alta sin expectativa neta en R destruye capital en perpetuos y cómo pondera la Calibración Integral Bayesiana.',
    content: `# Disciplina de Expectancy Neta tras Comisiones y Slippage

1. **Fórmula neta real.** \`E[R] = (p * avgWinR) - ((1 - p) * avgLossR) - feeDragR - slippageDragR\`. Las estrategias con señales frecuentes que apenas superan 3–5 bps brutos mueren por fricción taker en Hyperliquid.
2. **Compuerta Meta-Labeling.** Solo se emite \`LONG\` o \`SHORT\` si la probabilidad condicional \`p >= metaProbabilityThreshold\` (default \`0.72\`) y al menos \`minConfluenceFamilies\` (default \`3\`) familias apuntan en la misma dirección sin veto activo.
3. **Anclaje Bayesiano.** Cada estrategia mezcla su peso a priori con su rendimiento real de flota usando \`alpha = n / (n + K)\` (\`K = 18\`), garantizando un mínimo \`minHistoricalAnchorRatio = 0.35\` para evitar sobreajuste con muestras pequeñas.`,
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
    isSeed: true,
  },
  {
    id: 'seed-wick-containment',
    title: 'Contención de Mechazos, Time-Stops y Régimen CAOS',
    category: 'WICK_CONTAINMENT',
    format: 'md',
    tags: ['wicks', 'time-stop', 'chaos', 'atr', 'stop-loss'],
    summary:
      'Protección frente a barridas de liquidez intravela (wicks), invalidación por tiempo y transición defensiva en régimen CAOS.',
    content: `# Contención de Mechazos, Time-Stops y Régimen CAOS

1. **Stops estructurados por ATR.** Colocar stops rígidos en porcentaje fijo ignora la microestructura del activo. En \`RANGO\` se usan stops más ceñidos (1.1x–1.3x ATR), mientras que en \`IMPULSO\` se da holgura (1.5x–1.9x ATR) para tolerar ruido intravela.
2. **Time-Stop obligatorio.** Si una operación no confirma tracción después de \`timeStopBars\` (default \`18\` velas de 1m), el borde estadístico se ha degradado: el capital debe liberarse aunque no haya tocado SL ni TP.
3. **Régimen CAOS.** Cuando \`atrPct\` supera \`atrP90\` con expansión violenta de spread y \`liqCascadeScore\` elevado, la prioridad absoluta es preservación de capital.`,
    createdAt: SEED_TIMESTAMP,
    updatedAt: SEED_TIMESTAMP,
    isSeed: true,
  },
];

function inferCategory(text: string): CorpusCategory {
  const lower = text.toLowerCase();
  if (lower.includes('kelly') || lower.includes('heat') || lower.includes('riesgo') || lower.includes('risk')) {
    return 'RISK_MANAGEMENT';
  }
  if (lower.includes('l2') || lower.includes('spoof') || lower.includes('cvd') || lower.includes('orderbook')) {
    return 'L2_MICROSTRUCTURE';
  }
  if (lower.includes('funding') || lower.includes('open interest') || lower.includes('oi ') || lower.includes('basis')) {
    return 'DERIVATIVES_TRAPS';
  }
  if (lower.includes('expectancy') || lower.includes('fee') || lower.includes('comision') || lower.includes('bayes')) {
    return 'EXPECTANCY_DISCIPLINE';
  }
  if (lower.includes('mechaz') || lower.includes('wick') || lower.includes('time-stop') || lower.includes('caos')) {
    return 'WICK_CONTAINMENT';
  }
  return 'CUSTOM';
}

function extractTitle(content: string, fallback: string): string {
  const headingMatch = content.match(/^#\s+(.+)$/m);
  if (headingMatch && headingMatch[1]) {
    return headingMatch[1].trim().slice(0, 120);
  }
  const firstNonEmpty = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (firstNonEmpty ?? fallback).slice(0, 120);
}

function extractSummary(content: string): string {
  const plain = content
    .replace(/^#+\s+/gm, '')
    .replace(/[`*_>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, 220);
}

function extractTags(content: string): string[] {
  const vocab = [
    'kelly',
    'atr',
    'heat',
    'cvd',
    'spoof',
    'l2',
    'alo',
    'ioc',
    'oi',
    'funding',
    'basis',
    'vwap',
    'poc',
    'wyckoff',
    'smc',
    'fvg',
    'expectancy',
    'wick',
    'caos',
    'rango',
    'impulso',
  ];
  const lower = content.toLowerCase();
  return vocab.filter((token) => lower.includes(token));
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

export function parseCorpusDocument(
  fileName: string,
  rawContent: string,
  explicitCategory?: CorpusCategory,
): CorpusEntry {
  const now = Date.now();
  const ext = fileName.toLowerCase().split('.').pop() ?? 'txt';
  const format: 'md' | 'txt' | 'json' = ext === 'md' ? 'md' : ext === 'json' ? 'json' : 'txt';
  const fallbackTitle = fileName.replace(/\.[^/.]+$/, '');

  if (format === 'json') {
    try {
      const parsed = JSON.parse(rawContent) as Record<string, unknown>;
      const title =
        typeof parsed.title === 'string' && parsed.title.trim().length > 0
          ? parsed.title.trim().slice(0, 120)
          : fallbackTitle;
      const body =
        typeof parsed.content === 'string'
          ? parsed.content
          : JSON.stringify(parsed, null, 2);
      const summary =
        typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
          ? parsed.summary.trim().slice(0, 220)
          : extractSummary(body);
      const tags = Array.isArray(parsed.tags)
        ? parsed.tags.filter((t): t is string => typeof t === 'string').slice(0, 12)
        : extractTags(body);
      const category: CorpusCategory =
        explicitCategory ??
        (typeof parsed.category === 'string'
          ? (parsed.category as CorpusCategory)
          : inferCategory(`${title} ${body}`));

      return {
        id: typeof parsed.id === 'string' && parsed.id.trim().length > 0 ? parsed.id : generateId('doc'),
        title,
        category,
        format: 'json',
        content: body,
        tags,
        summary,
        createdAt: now,
        updatedAt: now,
        isSeed: false,
      };
    } catch {
      // Si el JSON no es válido, se conserva como texto estructurado sin lanzar excepción silenciosa
      return {
        id: generateId('doc'),
        title: fallbackTitle,
        category: explicitCategory ?? 'CUSTOM',
        format: 'txt',
        content: rawContent,
        tags: extractTags(rawContent),
        summary: extractSummary(rawContent),
        createdAt: now,
        updatedAt: now,
        isSeed: false,
      };
    }
  }

  const title = extractTitle(rawContent, fallbackTitle);
  const category = explicitCategory ?? inferCategory(`${title} ${rawContent}`);
  return {
    id: generateId('doc'),
    title,
    category,
    format,
    content: rawContent,
    tags: extractTags(rawContent),
    summary: extractSummary(rawContent),
    createdAt: now,
    updatedAt: now,
    isSeed: false,
  };
}
