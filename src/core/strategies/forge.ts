import { NUMERIC_SNAPSHOT_FIELDS } from '../constants.ts';
import type {
  CustomStrategyCondition,
  CustomStrategyRule,
  MarketSnapshot,
  NumericSnapshotKey,
  StrategyReading,
} from '../types.ts';

const ALLOWED_FIELDS = new Set<string>(NUMERIC_SNAPSHOT_FIELDS);

function readNumericField(snap: MarketSnapshot, key: NumericSnapshotKey): number {
  const value = snap[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function validateCustomRule(raw: unknown): { ok: true; rule: CustomStrategyRule } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'La regla debe ser un objeto JSON válido.' };
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim().length >= 2 ? obj.id.trim() : '';
  const name = typeof obj.name === 'string' && obj.name.trim().length >= 2 ? obj.name.trim() : '';
  if (!id || !name) {
    return { ok: false, error: 'Campos obligatorios: id y name.' };
  }

  const direction = obj.direction === 'LONG' || obj.direction === 'SHORT' ? obj.direction : null;
  if (!direction) {
    return { ok: false, error: 'direction debe ser "LONG" o "SHORT".' };
  }

  const logic = obj.logic === 'ALL' || obj.logic === 'ANY' ? obj.logic : 'ALL';
  if (!Array.isArray(obj.conditions) || obj.conditions.length === 0) {
    return { ok: false, error: 'conditions debe ser un arreglo no vacío.' };
  }

  const conditions: CustomStrategyCondition[] = [];
  for (let i = 0; i < obj.conditions.length; i++) {
    const c = obj.conditions[i] as Record<string, unknown>;
    if (!c || typeof c !== 'object') {
      return { ok: false, error: `Condición #${i + 1} inválida.` };
    }
    const field = typeof c.field === 'string' ? c.field : '';
    if (!ALLOWED_FIELDS.has(field)) {
      return { ok: false, error: `Campo numérico no permitido en condición #${i + 1}: "${field}".` };
    }
    const operator = c.operator;
    if (operator !== 'gt' && operator !== 'lt' && operator !== 'between' && operator !== 'cross') {
      return { ok: false, error: `Operador inválido en condición #${i + 1}: "${String(operator)}".` };
    }

    if (operator === 'gt' || operator === 'lt') {
      if (typeof c.value !== 'number' || !Number.isFinite(c.value)) {
        return { ok: false, error: `Condición #${i + 1} (${operator}) requiere "value" numérico.` };
      }
      conditions.push({ field: field as NumericSnapshotKey, operator, value: c.value });
    } else if (operator === 'between') {
      if (
        typeof c.min !== 'number' ||
        !Number.isFinite(c.min) ||
        typeof c.max !== 'number' ||
        !Number.isFinite(c.max) ||
        c.min > c.max
      ) {
        return { ok: false, error: `Condición #${i + 1} (between) requiere "min" <= "max" numéricos.` };
      }
      conditions.push({ field: field as NumericSnapshotKey, operator, min: c.min, max: c.max });
    } else {
      const hasCompareField = typeof c.compareField === 'string' && ALLOWED_FIELDS.has(c.compareField);
      const hasValue = typeof c.value === 'number' && Number.isFinite(c.value);
      if (!hasCompareField && !hasValue) {
        return {
          ok: false,
          error: `Condición #${i + 1} (cross) requiere "compareField" permitido o "value" numérico.`,
        };
      }
      const crossDirection = c.crossDirection === 'BELOW' ? 'BELOW' : 'ABOVE';
      conditions.push({
        field: field as NumericSnapshotKey,
        operator,
        compareField: hasCompareField ? (c.compareField as NumericSnapshotKey) : undefined,
        value: hasValue ? (c.value as number) : undefined,
        crossDirection,
      });
    }
  }

  const scoreMagnitude =
    typeof obj.scoreMagnitude === 'number' && Number.isFinite(obj.scoreMagnitude)
      ? Math.max(0.1, Math.min(1, obj.scoreMagnitude))
      : 0.75;
  const confidence =
    typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
      ? Math.max(0.1, Math.min(1, obj.confidence))
      : 0.72;
  const now = Date.now();

  return {
    ok: true,
    rule: {
      id,
      name,
      description: typeof obj.description === 'string' ? obj.description : '',
      enabled: obj.enabled !== false,
      family: 'FORGE_CUSTOM',
      direction,
      logic,
      conditions,
      scoreMagnitude,
      confidence,
      createdAt: typeof obj.createdAt === 'number' ? obj.createdAt : now,
      updatedAt: now,
    },
  };
}

function evaluateCondition(
  cond: CustomStrategyCondition,
  snap: MarketSnapshot,
  prev?: MarketSnapshot | null,
): boolean {
  const currVal = readNumericField(snap, cond.field);

  switch (cond.operator) {
    case 'gt':
      return typeof cond.value === 'number' && currVal > cond.value;
    case 'lt':
      return typeof cond.value === 'number' && currVal < cond.value;
    case 'between':
      return (
        typeof cond.min === 'number' &&
        typeof cond.max === 'number' &&
        currVal >= cond.min &&
        currVal <= cond.max
      );
    case 'cross': {
      if (!prev) return false;
      const prevVal = readNumericField(prev, cond.field);
      const currRef = cond.compareField ? readNumericField(snap, cond.compareField) : (cond.value ?? 0);
      const prevRef = cond.compareField ? readNumericField(prev, cond.compareField) : (cond.value ?? 0);
      if (cond.crossDirection === 'BELOW') {
        return prevVal >= prevRef && currVal < currRef;
      }
      return prevVal <= prevRef && currVal > currRef;
    }
    default:
      return false;
  }
}

export function evaluateCustomRule(
  rule: CustomStrategyRule,
  snap: MarketSnapshot,
  prev?: MarketSnapshot | null,
): StrategyReading {
  if (!rule.enabled || rule.conditions.length === 0) {
    return {
      id: rule.id,
      family: 'FORGE_CUSTOM',
      score: 0,
      confidence: 0,
      active: false,
      reason: 'Regla desactivada',
    };
  }

  let matched = 0;
  for (let i = 0; i < rule.conditions.length; i++) {
    if (evaluateCondition(rule.conditions[i], snap, prev)) {
      matched++;
    }
  }

  const triggered = rule.logic === 'ALL' ? matched === rule.conditions.length : matched > 0;
  if (!triggered) {
    return {
      id: rule.id,
      family: 'FORGE_CUSTOM',
      score: 0,
      confidence: 0,
      active: false,
      reason: `${matched}/${rule.conditions.length} condiciones`,
    };
  }

  const sign = rule.direction === 'LONG' ? 1 : -1;
  return {
    id: rule.id,
    family: 'FORGE_CUSTOM',
    score: sign * Math.max(0.1, Math.min(1, rule.scoreMagnitude)),
    confidence: Math.max(0.1, Math.min(1, rule.confidence)),
    active: true,
    reason: `Forja ${rule.direction} (${matched}/${rule.conditions.length})`,
  };
}

export function evaluateForgeStrategies(
  rules: CustomStrategyRule[],
  snap: MarketSnapshot,
  prev?: MarketSnapshot | null,
): StrategyReading[] {
  const out: StrategyReading[] = [];
  for (let i = 0; i < rules.length; i++) {
    if (rules[i].enabled) {
      out.push(evaluateCustomRule(rules[i], snap, prev));
    }
  }
  return out;
}

export const SAMPLE_FORGE_RULE: CustomStrategyRule = {
  id: 'forge-cvd-vwap-reclaim',
  name: 'CVD + Reclaim VWAP (Ejemplo JSON)',
  description: 'Detecta presión compradora agresiva sobre VWAP con spread contenido.',
  enabled: true,
  family: 'FORGE_CUSTOM',
  direction: 'LONG',
  logic: 'ALL',
  conditions: [
    { field: 'aggressiveBuyRatio', operator: 'gt', value: 0.56 },
    { field: 'spreadBps', operator: 'lt', value: 6.0 },
    { field: 'l2Imbalance', operator: 'between', min: 0.05, max: 1.0 },
  ],
  scoreMagnitude: 0.78,
  confidence: 0.75,
  createdAt: 1734652800000,
  updatedAt: 1734652800000,
};
