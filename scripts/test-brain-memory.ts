import 'fake-indexeddb/auto';
import {
  BRAIN_DB_VERSION,
  BRAIN_MEMORY_STORES,
  BRAIN_SCHEMA_VERSION,
  BrainDbError,
  BrainMemoryDB,
  computeArtifactContentDigest,
  type BrainArtifactRecord,
  type PersistedRealTradeRecord,
} from '../src/core/db.ts';
import { ingestHistoricalOhlcv } from '../src/ingestion/01-history.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function expectThrows(
  fn: () => Promise<unknown>,
  expectedCode: string | null,
  label: string,
): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    if (expectedCode) {
      assert(
        err instanceof BrainDbError && err.code === expectedCode,
        `${label}: se esperaba BrainDbError(${expectedCode}), se obtuvo ${String(err)}`,
      );
    }
    return err;
  }
  throw new Error(`${label}: se esperaba excepción y no ocurrió.`);
}

async function buildSignedArtifact(
  overrides: Partial<BrainArtifactRecord> = {},
  manifestOverrides: Partial<BrainArtifactRecord['manifest']> = {},
): Promise<BrainArtifactRecord> {
  const artifactId = overrides.artifactId ?? `art_${Math.random().toString(36).slice(2, 10)}`;
  const version = overrides.version ?? '2.0.0';
  const verdict = overrides.audit?.verdict ?? 'APPROVED';
  const passed = overrides.audit?.passed ?? verdict === 'APPROVED';

  const base: BrainArtifactRecord = {
    artifactId,
    version,
    schemaVersion: BRAIN_SCHEMA_VERSION,
    artifactHash: '0'.repeat(64),
    sealed: overrides.sealed ?? verdict === 'APPROVED',
    quality: overrides.quality ?? (verdict === 'APPROVED' ? 'VERIFIED' : 'PARTIAL'),
    createdAt: 1700000000000,
    manifest: {
      artifactId,
      version,
      schemaVersion: BRAIN_SCHEMA_VERSION,
      artifactHash: '0'.repeat(64),
      watermark: 'tug777',
      createdAt: 1700000000000,
      trainingDatasetHash: 'a'.repeat(64),
      corpusVersion: 'corpus-1',
      strategyCatalogVersion: 'cat-56',
      championVersion: '1.0.0',
      validationWindow: {
        fromTs: 1699000000000,
        toTs: 1699999999000,
        foldsCount: 3,
      },
      auditReportHash: 'b'.repeat(64),
      createdFrom: 'warcore-foundry',
      signingIncluded: false,
      ...manifestOverrides,
    },
    weights: overrides.weights ?? { s01: 1.2, s02: 0.85 },
    prunedStrategies: overrides.prunedStrategies ?? ['s19'],
    bayesianAlpha: overrides.bayesianAlpha ?? { s01: 0.32, s02: 0.21 },
    audit: overrides.audit ?? {
      auditId: `aud_${artifactId}`,
      candidateVersion: version,
      championVersion: '1.0.0',
      startedAt: 1699999000000,
      finishedAt: 1699999100000,
      asOfTimestamp: 1699999999000,
      totalTradesOos: 28,
      expectancyR: 0.24,
      profitFactor: 1.42,
      sharpeOos: 1.35,
      deflatedSharpe: 0.61,
      maxDrawdownPct: 7.4,
      rejectedFutureEvents: 0,
      invalidSnapshots: 0,
      lookAheadViolations: 0,
      stressTests: {
        volatility3xPassed: true,
        spread25xPassed: true,
        doubleSlippagePassed: true,
      },
      verdict,
      passed,
      reasons: [],
    },
  };

  if (overrides.schemaVersion !== undefined) base.schemaVersion = overrides.schemaVersion;
  const digest = await computeArtifactContentDigest(base);
  base.artifactHash = overrides.artifactHash ?? digest;
  base.manifest.artifactHash = manifestOverrides.artifactHash ?? digest;
  return base;
}

function makeFill(overrides: Partial<PersistedRealTradeRecord> = {}): PersistedRealTradeRecord {
  const execTs = overrides.executionTimestamp ?? 1700000000000;
  return {
    fillId: overrides.fillId ?? `fill_${Math.random().toString(36).slice(2, 10)}`,
    canonicalFillHash: overrides.canonicalFillHash ?? `cfh_${Math.random().toString(36).slice(2, 10)}`,
    schemaVersion: BRAIN_SCHEMA_VERSION,
    accountAddress: '0xabc0000000000000000000000000000000000001',
    venue: 'hyperliquid',
    sourceApp: 'tug777-bot-a',
    exchangeOrderId: 'ord-1001',
    executionTimestamp: execTs,
    receivedAt: execTs + 50,
    symbol: 'BTC',
    side: 'LONG',
    price: 95000,
    size: 0.1,
    feeUsd: 3.3,
    fundingPaid: 0,
    realizedGrossPnlUsd: 40,
    realizedNetPnl: 36.7,
    entryStateId: null,
    exitStateId: null,
    dataQuality: 'VERIFIED',
    provenance: {
      eventId: 'ev-1',
      source: 'trades',
      venue: 'hyperliquid',
      endpoint: 'https://api.hyperliquid.xyz/info',
      accountAddress: '0xabc0000000000000000000000000000000000001',
      exchangeTimestamp: execTs,
      receivedAt: execTs + 50,
      ageMs: 50,
      readOnly: true,
    },
    ...overrides,
  };
}

async function runTests(): Promise<void> {
  const dbName = `TUG777_BRAIN_MEMORY_TEST_${Date.now()}`;
  const db = new BrainMemoryDB(dbName);
  const results: string[] = [];

  // 1. Apertura y creación exacta de los 7 almacenes (y SIN by_symbol en brain_artifacts)
  const rawDb = await db.open();
  assert(rawDb.version === BRAIN_DB_VERSION, `Version esperada ${BRAIN_DB_VERSION}, real ${rawDb.version}`);
  assert(rawDb.objectStoreNames.length === 7, `Se esperaban 7 stores, hay ${rawDb.objectStoreNames.length}`);
  for (const name of BRAIN_MEMORY_STORES) {
    assert(rawDb.objectStoreNames.contains(name), `Falta store '${name}'`);
  }
  const artStore = rawDb.transaction('brain_artifacts', 'readonly').objectStore('brain_artifacts');
  assert(!artStore.indexNames.contains('by_symbol'), 'brain_artifacts NO debe tener índice by_symbol');
  results.push('1. Apertura y 7 stores + sin by_symbol en brain_artifacts: PASS');

  // 2. Escritura y lectura vía 01-history.ts + rechazo de futuro e inválidos
  const asOf = 1700001000000;
  const histSummary = await ingestHistoricalOhlcv(db, {
    symbol: 'BTC',
    timeframe: '15m',
    asOfTimestamp: asOf,
    receivedAt: asOf + 100,
    candles: [
      { t: asOf - 900_000, T: asOf - 60_000, o: '94000', h: '94500', l: '93800', c: '94300', v: '12.5', n: 120 },
      { t: asOf - 30_000, T: asOf + 60_000, o: '94300', h: '94600', l: '94200', c: '94400', v: '8.0', n: 80 }, // look-ahead!
      { t: asOf - 1_800_000, T: asOf - 900_000, o: '94000', h: '93000', l: '95000', c: '94000', v: '5.0', n: 10 }, // high < low!
    ],
  });
  assert(histSummary.ingested === 1, `Expected 1 ingested candle, got ${histSummary.ingested}`);
  assert(histSummary.quarantined === 2, `Expected 2 quarantined candles, got ${histSummary.quarantined}`);
  const storedHist = await db.getHistorySnapshot(`hist_BTC_15m_${asOf - 60_000}`);
  assert(storedHist !== undefined && storedHist.ohlcv?.close === 94300, 'No se pudo leer snapshot histórico');
  results.push('2. Escritura/lectura + 01-history.ts + look-ahead/inválidos cuarentenados: PASS');

  // 3. Idempotencia exclusiva por canonicalFillHash (partial fills comparten exchangeOrderId)
  const partial1 = makeFill({
    fillId: 'f1',
    canonicalFillHash: 'hash-partial-1',
    exchangeOrderId: 'ord-shared',
    executionTimestamp: asOf - 10_000,
  });
  const partial2 = makeFill({
    fillId: 'f2',
    canonicalFillHash: 'hash-partial-2',
    exchangeOrderId: 'ord-shared', // MISMO orderId, distinto canonicalFillHash
    executionTimestamp: asOf - 9_000,
    size: 0.2,
  });
  const dupOf1 = makeFill({
    fillId: 'f1-dup',
    canonicalFillHash: 'hash-partial-1', // MISMO hash -> DUPLICATE
    exchangeOrderId: 'ord-shared',
    executionTimestamp: asOf - 10_000,
  });
  const r1 = await db.ingestRealTrade(partial1, asOf);
  const r2 = await db.ingestRealTrade(partial2, asOf);
  const r3 = await db.ingestRealTrade(dupOf1, asOf);
  assert(r1.status === 'INGESTED' && r2.status === 'INGESTED', 'Partial fills distintos deben coexistir');
  assert(r3.status === 'DUPLICATE', 'Fill duplicado por canonicalFillHash debe ser DUPLICATE');
  const trades = await db.getAllRealTrades();
  assert(trades.length === 2, `Se esperaban 2 partial fills, hay ${trades.length}`);
  results.push('3. Idempotencia fills por canonicalFillHash + partial fills separados: PASS');

  // 4. Doble corte temporal look-ahead en fills (provenance.exchangeTimestamp futuro)
  const futureProvFill = makeFill({
    fillId: 'f-future-prov',
    canonicalFillHash: 'hash-future-prov',
    executionTimestamp: asOf - 1_000,
    provenance: {
      eventId: 'ev-fut',
      source: 'trades',
      venue: 'hyperliquid',
      endpoint: 'https://api.hyperliquid.xyz/info',
      exchangeTimestamp: asOf + 5_000, // FUTURO en provenance
      receivedAt: asOf + 5_050,
      ageMs: 50,
      readOnly: true,
    },
  });
  const rf = await db.ingestRealTrade(futureProvFill, asOf);
  assert(rf.status === 'QUARANTINED' && rf.reasonCode === 'LOOK_AHEAD_VIOLATION', 'Look-ahead en provenance debe cuarentenarse');
  results.push('4. Doble corte temporal look-ahead en fills: PASS');

  // 5. Separación de identidades + rechazo de provenance no readOnly
  const nonReadOnly = makeFill({
    fillId: 'f-bad-ro',
    canonicalFillHash: 'hash-bad-ro',
    provenance: {
      eventId: 'ev-bad',
      source: 'trades',
      venue: 'hyperliquid',
      endpoint: 'https://api.hyperliquid.xyz/info',
      exchangeTimestamp: asOf - 1_000,
      receivedAt: asOf - 900,
      ageMs: 100,
      readOnly: false as unknown as true,
    },
  });
  const rBadRo = await db.ingestRealTrade(nonReadOnly, asOf);
  assert(rBadRo.status === 'QUARANTINED', 'Provenance readOnly !== true debe cuarentenarse');
  results.push('5. Validación de procedencia readOnly e identidad: PASS');

  // 6. Persistencia de artefacto parcial NO recuperable como verificado
  const partialArtifact = await buildSignedArtifact({
    artifactId: 'art-partial',
    version: '2.0.0-rc1',
    sealed: false,
    quality: 'PARTIAL',
    audit: {
      auditId: 'aud-partial',
      candidateVersion: '2.0.0-rc1',
      championVersion: '1.0.0',
      startedAt: 1699999000000,
      finishedAt: 1699999100000,
      asOfTimestamp: 1699999999000,
      totalTradesOos: 2,
      expectancyR: 0.1,
      profitFactor: 1.0,
      sharpeOos: 0,
      deflatedSharpe: 0,
      maxDrawdownPct: 5,
      rejectedFutureEvents: 0,
      invalidSnapshots: 0,
      lookAheadViolations: 0,
      stressTests: { volatility3xPassed: false, spread25xPassed: false, doubleSlippagePassed: false },
      verdict: 'INSUFFICIENT_SAMPLE',
      passed: false,
      reasons: ['LOW_SAMPLE'],
    },
  });
  await db.saveBrainArtifact(partialArtifact);
  const rawPartial = await db.getRawBrainArtifact('art-partial');
  assert(rawPartial !== undefined && rawPartial.sealed === false, 'Artefacto parcial debe persistirse');
  await expectThrows(
    () => db.getVerifiedBrainArtifact('art-partial'),
    'UNSEALED_ARTIFACT',
    'Recuperación de parcial como verificado',
  );
  results.push('6. Persistencia parcial bloqueada en getVerifiedBrainArtifact: PASS');

  // 7. Rechazo de invariante de auditoría violada (APPROVED con passed=false)
  const badInvariant = await buildSignedArtifact({
    artifactId: 'art-bad-inv',
    audit: {
      auditId: 'aud-bad',
      candidateVersion: '2.0.0',
      championVersion: '1.0.0',
      startedAt: 1699999000000,
      finishedAt: 1699999100000,
      asOfTimestamp: 1699999999000,
      totalTradesOos: 20,
      expectancyR: 0.2,
      profitFactor: 1.2,
      sharpeOos: 1.1,
      deflatedSharpe: 0.4,
      maxDrawdownPct: 6,
      rejectedFutureEvents: 0,
      invalidSnapshots: 0,
      lookAheadViolations: 0,
      stressTests: { volatility3xPassed: true, spread25xPassed: true, doubleSlippagePassed: true },
      verdict: 'APPROVED',
      passed: false,
      reasons: [],
    },
  });
  await expectThrows(
    () => db.saveBrainArtifact(badInvariant),
    'INVALID_AUDIT_INVARIANT',
    'Invariante APPROVED/passed=false',
  );
  results.push('7. Invariante ShadowAuditReport forzada: PASS');

  // 8. Sellado y recuperación verificada de artefacto aprobado
  const approvedArtifact = await buildSignedArtifact({
    artifactId: 'art-sealed-ok',
    version: '2.1.0',
  });
  const saveRes = await db.saveBrainArtifact(approvedArtifact);
  assert(saveRes.sealed === true && saveRes.quality === 'VERIFIED', 'Artefacto aprobado debe sellarse');
  const verified = await db.getVerifiedBrainArtifact('art-sealed-ok');
  assert(verified.artifactHash === approvedArtifact.artifactHash, 'Hash verificado coincide');
  results.push('8. Sellado y lectura verificada SHA-256: PASS');

  // 9. Rechazo de sobrescritura de artefacto sellado
  const overwriteAttempt = await buildSignedArtifact({
    artifactId: 'art-sealed-ok',
    version: '2.1.1',
    weights: { s01: 9.9 },
  });
  await expectThrows(
    () => db.saveBrainArtifact(overwriteAttempt),
    'IMMUTABLE_ARTIFACT',
    'Sobrescritura de artefacto sellado',
  );
  const stillOriginal = await db.getVerifiedBrainArtifact('art-sealed-ok');
  assert(stillOriginal.version === '2.1.0', 'Artefacto sellado original permaneció intacto');
  results.push('9. Inmutabilidad contra sobrescritura: PASS');

  // 10. Dos escrituras concurrentes sobre el mismo artifactId
  const concA = await buildSignedArtifact({
    artifactId: 'art-concurrent',
    version: '3.0.0-a',
    weights: { s01: 1.0 },
  });
  const concB = await buildSignedArtifact({
    artifactId: 'art-concurrent',
    version: '3.0.0-b',
    weights: { s01: 2.0 },
  });
  const settled = await Promise.allSettled([
    db.saveBrainArtifact(concA),
    db.saveBrainArtifact(concB),
  ]);
  const fulfilled = settled.filter((s) => s.status === 'fulfilled');
  const rejected = settled.filter((s) => s.status === 'rejected');
  assert(fulfilled.length === 1 && rejected.length === 1, `Carrera concurrente: esperado 1 ok / 1 error, got ${fulfilled.length}/${rejected.length}`);
  const rejReason = (rejected[0] as PromiseRejectedResult).reason;
  assert(
    rejReason instanceof BrainDbError && rejReason.code === 'IMMUTABLE_ARTIFACT',
    `Error concurrente esperado IMMUTABLE_ARTIFACT, real ${String(rejReason)}`,
  );
  results.push('10. Dos escrituras concurrentes sobre mismo artifactId: PASS');

  // 11. Rechazo de artefacto con hash incorrecto
  const badHashArt = await buildSignedArtifact({ artifactId: 'art-bad-hash' });
  badHashArt.artifactHash = 'f'.repeat(64);
  badHashArt.manifest.artifactHash = 'f'.repeat(64);
  await expectThrows(
    () => db.saveBrainArtifact(badHashArt),
    'HASH_MISMATCH',
    'Artefacto con SHA-256 incorrecto',
  );
  results.push('11. Rechazo de hash SHA-256 incorrecto: PASS');

  // 12. Detección de alteración directa de contenido y metadatos en IndexedDB (sin modificar el original)
  const tamperTarget = await buildSignedArtifact({ artifactId: 'art-tamper', version: '4.0.0' });
  await db.saveBrainArtifact(tamperTarget);
  // Alterar weights directamente en store crudo simulando corrupción externa
  await new Promise<void>((resolve, reject) => {
    const tx = rawDb.transaction('brain_artifacts', 'readwrite');
    const st = tx.objectStore('brain_artifacts');
    const getReq = st.get('art-tamper');
    getReq.onsuccess = () => {
      const rec = getReq.result as BrainArtifactRecord;
      rec.weights.s01 = 777.0;
      st.put(rec);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await expectThrows(
    () => db.getVerifiedBrainArtifact('art-tamper'),
    'ARTIFACT_TAMPERED',
    'Detección de alteración de contenido',
  );
  const tamperedStillThere = await db.getRawBrainArtifact('art-tamper');
  assert(tamperedStillThere?.weights.s01 === 777.0, 'El artefacto original no fue modificado por getVerifiedBrainArtifact');

  // Alterar metadata version en otro artefacto
  const metaTarget = await buildSignedArtifact({ artifactId: 'art-meta-tamper', version: '4.1.0' });
  await db.saveBrainArtifact(metaTarget);
  await new Promise<void>((resolve, reject) => {
    const tx = rawDb.transaction('brain_artifacts', 'readwrite');
    const st = tx.objectStore('brain_artifacts');
    const getReq = st.get('art-meta-tamper');
    getReq.onsuccess = () => {
      const rec = getReq.result as BrainArtifactRecord;
      rec.version = '9.9.9';
      st.put(rec);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await expectThrows(
    () => db.getVerifiedBrainArtifact('art-meta-tamper'),
    'ARTIFACT_TAMPERED',
    'Detección de alteración de metadatos',
  );
  results.push('12. Detección de alteración de contenido y metadatos sin mutar original: PASS');

  // 13. Propagación de error real de transacción (no absorción silenciosa)
  const errArt = await buildSignedArtifact({ artifactId: 'art-tx-err', version: '5.0.0' });
  const origTx = rawDb.transaction.bind(rawDb);
  let injectedTxError = false;
  rawDb.transaction = ((storeNames: string | string[], mode?: IDBTransactionMode) => {
    const tx = origTx(storeNames, mode);
    if (!injectedTxError && storeNames === 'brain_artifacts' && mode === 'readwrite') {
      injectedTxError = true;
      const origPut = tx.objectStore('brain_artifacts').put.bind(tx.objectStore('brain_artifacts'));
      tx.objectStore('brain_artifacts').put = (() => {
        throw new DOMException('Simulated quota exceeded', 'QuotaExceededError');
      }) as typeof origPut;
    }
    return tx;
  }) as typeof rawDb.transaction;
  const txErrCaught = await expectThrows(
    () => db.saveBrainArtifact(errArt),
    null,
    'Propagación de error real de transacción',
  );
  rawDb.transaction = origTx;
  assert(
    txErrCaught instanceof DOMException && txErrCaught.name === 'QuotaExceededError',
    `Se esperaba QuotaExceededError real, se obtuvo ${String(txErrCaught)}`,
  );
  results.push('13. Propagación de error real de transacción (QuotaExceededError): PASS');

  // 14. Verificar cuarentena registrada en trading_corpus tras finalizar transacciones
  const quarantines = await db.listQuarantineRecords();
  assert(quarantines.length >= 6, `Se esperaban >= 6 registros de cuarentena, hay ${quarantines.length}`);
  assert(
    quarantines.every((q) => q.kind === 'QUARANTINE' && q.quality === 'QUARANTINED'),
    'Todos los registros de cuarentena deben tener kind=QUARANTINE y quality=QUARANTINED',
  );
  const conflictQuarantine = quarantines.find(
    (q) => q.artifactId === 'art-concurrent' && (q.reasonCode === 'SEALED_OVERWRITE_CONFLICT' || q.reasonCode === 'SEALED_OVERWRITE_ATTEMPT'),
  );
  assert(conflictQuarantine !== undefined, 'Debe existir registro de cuarentena tras el conflicto concurrente');
  results.push(`14. Cuarentena centralizada en trading_corpus (${quarantines.length} registros): PASS`);

  const counts = await db.getStoreCounts();
  await db.close();
  globalThis.indexedDB.deleteDatabase(dbName);

  console.log('=== TUG777 BRAIN MEMORY DB — RESULTADOS DE INTEGRACIÓN ===');
  for (const line of results) console.log(line);
  console.log('Conteos finales:', JSON.stringify(counts));
}

runTests().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  throw err;
});
