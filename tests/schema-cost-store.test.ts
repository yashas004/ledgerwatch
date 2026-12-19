import assert from 'node:assert/strict';
import { generateDatasetId, resolveLocationFromRegion } from '../server/bqConfig.ts';
import { parseStructuredTextDataset } from '../server/parser.ts';
import { computeSchemaDiff } from '../server/schemaDiff.ts';
import { computeReconciliationSummary, dryRunBigQueryCost } from '../server/sqlEngine.ts';
import { store } from '../server/store.ts';
import {
  DEMO_CLEAN_BASELINE_CSV,
  DEMO_PAYTM_JSON,
  DEMO_RAZORPAY_DRIFT_CSV,
  GATEWAY_BASELINES,
} from '../src/shared/samples.ts';
import type { AuditReport, ColumnSchema, CustomEvalCase, GatewayBaseline } from '../src/shared/types.ts';

export async function runSchemaCostStoreTests(): Promise<number> {
  let passed = 0;

  function test(name: string, fn: () => void): void {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  async function testAsync(name: string, fn: () => Promise<void>): Promise<void> {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  console.log('\n── Suite: Schema Drift, BigQuery Dry-Run Cost & SQLite Store ──');

  // 1. Clean baseline match -> zero breaking & zero non-breaking changes
  test('computeSchemaDiff reports 0 breaking and 0 added changes on exact Razorpay v2.3 export', () => {
    const parsed = parseStructuredTextDataset(DEMO_CLEAN_BASELINE_CSV, 'text/csv', 'clean.csv');
    const diff = computeSchemaDiff(parsed.inferredSchema, 'razorpay_v2_3');
    assert.equal(diff.hasBreakingChanges, false);
    assert.equal(diff.breakingCount, 0);
    assert.equal(diff.nonBreakingCount, 0);
    assert.ok(diff.changes.every((c) => c.kind === 'unchanged' && !c.breaking));
  });

  // 2. Added column is non-breaking; missing nullable column is non-breaking; missing required column is breaking
  test('computeSchemaDiff distinguishes safe added/optional-missing columns from breaking required-missing columns', () => {
    const base = GATEWAY_BASELINES.find((b) => b.id === 'cashfree_v1_0')!;
    // Remove optional utr_number (nullable: true) and add extra_tag
    const safeCols: ColumnSchema[] = [
      ...base.columns.filter((c) => c.name !== 'utr_number'),
      { name: 'gateway_region', bqType: 'STRING', nullable: true, sampleValues: ['IN-WEST'] },
    ];
    const safeDiff = computeSchemaDiff(safeCols, 'cashfree_v1_0');
    assert.equal(safeDiff.hasBreakingChanges, false);
    assert.equal(safeDiff.breakingCount, 0);
    assert.equal(safeDiff.nonBreakingCount, 2); // 1 optional missing + 1 added

    // Remove required order_id (nullable: false) -> breaking
    const brokenCols = base.columns.filter((c) => c.name !== 'order_id');
    const brokenDiff = computeSchemaDiff(brokenCols, 'cashfree_v1_0');
    assert.equal(brokenDiff.hasBreakingChanges, true);
    assert.equal(brokenDiff.breakingCount, 1);
    const missingOrder = brokenDiff.changes.find((c) => c.baselineColumn === 'order_id');
    assert.equal(missingOrder?.kind, 'missing_required');
    assert.equal(missingOrder?.breaking, true);
  });

  // 3. Retyped JSON columns & SAFE_CAST staging view generation + SQL identifier sanitization
  test('computeSchemaDiff generates SAFE_CAST view SQL for retyped JSON columns and sanitizes datasetId', () => {
    const parsedJson = parseStructuredTextDataset(DEMO_PAYTM_JSON, 'application/json', 'paytm.json');
    const diff = computeSchemaDiff(parsedJson.inferredSchema, 'razorpay_v2_3', 'prod-ledger; DROP');
    assert.equal(diff.hasBreakingChanges, true);
    const feeChange = diff.changes.find((c) => c.baselineColumn === 'fee_paise');
    assert.equal(feeChange?.kind, 'retyped');
    assert.equal(feeChange?.baselineType, 'INT64');
    assert.equal(feeChange?.incomingType, 'STRING');
    assert.ok(diff.safeLoadSql.includes('SAFE_CAST'));
    assert.ok(diff.safeLoadSql.includes('`prod_ledger__DROP.v_settlements_normalized`'));
    assert.ok(!diff.safeLoadSql.includes('; DROP'));
  });

  // 4. Paise <-> Rupee unit conversion in SAFE_CAST staging SQL
  test('computeSchemaDiff emits * 100 and / 100.0 scaling expressions when paise/INR units shift', () => {
    const parsedDrift = parseStructuredTextDataset(DEMO_RAZORPAY_DRIFT_CSV, 'text/csv', 'drift.csv');
    // Razorpay baseline expects *_paise, incoming has txn_amount / fee_inr -> * 100
    const toPaiseDiff = computeSchemaDiff(parsedDrift.inferredSchema, 'razorpay_v2_3');
    assert.ok(toPaiseDiff.safeLoadSql.includes('* 100'));

    // Paytm baseline expects *_inr, incoming clean CSV has *_paise -> / 100.0
    const parsedPaise = parseStructuredTextDataset(DEMO_CLEAN_BASELINE_CSV, 'text/csv', 'clean.csv');
    const toInrDiff = computeSchemaDiff(parsedPaise.inferredSchema, 'paytm_upi_v1_8');
    assert.ok(toInrDiff.safeLoadSql.includes('/ 100.0'));
  });

  // 5. BigQuery region & dataset ID helpers
  test('generateDatasetId and resolveLocationFromRegion map GCP metadata strings deterministically', () => {
    assert.equal(generateDatasetId(null), 'ledgerwatch_payments');
    const idA = generateDatasetId('msme-audit-prod');
    const idB = generateDatasetId('msme-audit-prod');
    assert.equal(idA, idB);
    assert.match(idA, /^ledgerwatch_payments_[a-f0-9]{6}$/);

    assert.equal(resolveLocationFromRegion(null), 'asia-south1');
    assert.equal(resolveLocationFromRegion('projects/123/regions/asia-south1'), 'asia-south1');
    assert.equal(resolveLocationFromRegion('projects/123/regions/asia-east1'), 'asia-southeast1');
    assert.equal(resolveLocationFromRegion('europe-north1'), 'europe-west1');
    assert.equal(resolveLocationFromRegion('us-east4'), 'us-central1');
  });

  // 6. BigQuery dry-run cost estimator: columnar projection scaling & unsafe SQL zero-cost rejection
  await testAsync('dryRunBigQueryCost scales scanned bytes by projected columns and rejects write SQL', async () => {
    const narrow = await dryRunBigQueryCost('SELECT payment_id, status FROM payments', 5000);
    const wide = await dryRunBigQueryCost('SELECT * FROM payments', 5000);
    assert.equal(narrow.isReadOnlySafe, true);
    assert.equal(wide.isReadOnlySafe, true);
    assert.ok(
      narrow.estimatedBytesProcessed < wide.estimatedBytesProcessed,
      `Expected narrow projection (${narrow.estimatedBytesProcessed}) < SELECT * (${wide.estimatedBytesProcessed})`
    );
    assert.equal(narrow.withinFiveDollarCap, true);
    assert.ok(narrow.estimatedCostUsd < 0.01);

    const unsafe = await dryRunBigQueryCost('UPDATE payments SET settled_amount_inr = 0', 5000);
    assert.equal(unsafe.isReadOnlySafe, false);
    assert.equal(unsafe.estimatedBytesProcessed, 0);
    assert.equal(unsafe.estimatedCostUsd, 0);
    assert.ok(unsafe.rejectionReason && unsafe.rejectionReason.length > 0);
  });

  // 7. SQLite persistence store: audit session strips accessToken; custom baselines & eval cases CRUD cleanly
  test('LedgerwatchStore persists sessions without leaking accessToken and supports custom baseline/eval CRUD', () => {
    const parsed = parseStructuredTextDataset(DEMO_CLEAN_BASELINE_CSV, 'text/csv', 'clean.csv');
    const recon = computeReconciliationSummary(parsed.normalizedRows);
    const diff = computeSchemaDiff(parsed.inferredSchema, 'razorpay_v2_3');
    const testAuditId = 'lw_0000test9999';
    const testBaselineId = 'custom_test_suite_bl';
    const testEvalId = 'C_TST999';

    try {
      const mockReport: AuditReport = {
        auditId: testAuditId,
        accessToken: 'SECRET_TOKEN_MUST_NOT_PERSIST',
        createdAt: new Date().toISOString(),
        sourceFileName: 'clean.csv',
        sourceMimeType: 'text/csv',
        ingestMethod: 'deterministic_csv',
        modelUsed: 'gemini-2.5-flash',
        bqDataset: 'ledgerwatch_payments',
        bqLocation: 'asia-south1',
        rowCount: parsed.normalizedRows.length,
        executiveSummary: 'Clean test ledger.',
        supportTicketDraft: 'No issues.',
        reconciliation: recon,
        schemaDiff: diff,
        velocitySignals: [],
        guardrailReport: {
          overallStatus: 'verified',
          injectionSignalsDetected: 0,
          flaggedInjectionRows: [],
          piiPatternsRedacted: 0,
          blockedSqlAttempts: 0,
          selfRepairRounds: 0,
          groundingVerified: true,
          checks: [],
        },
        totalEstimatedBqBytes: 1548,
        totalEstimatedBqCostUsd: 0.000059,
        totalEstimatedBqCostInr: 0.005,
        findings: [],
        toolTrace: [],
        previewRows: parsed.normalizedRows,
        rawColumns: parsed.rawColumns,
        agentTurns: 2,
        selfRepairRounds: 0,
        totalDurationMs: 420,
      };

      store.saveAuditSession(mockReport, parsed.normalizedRows);
      const loadedSession = store.getAuditSession(testAuditId);
      assert.ok(loadedSession);
      assert.equal(loadedSession.report.auditId, testAuditId);
      assert.equal(
        loadedSession.report.accessToken,
        undefined,
        'Ephemeral accessToken must never be stored in SQLite'
      );
      assert.equal(loadedSession.normalizedRows.length, 6);

      // Custom Baseline CRUD
      const customBaseline: GatewayBaseline = {
        id: testBaselineId,
        name: 'Test Custom Baseline',
        gateway: 'Custom Locked Schema',
        description: 'Temporary test baseline',
        columns: parsed.inferredSchema,
        isCustom: true,
      };
      store.saveCustomBaseline(customBaseline);
      assert.equal(store.getCustomBaseline(testBaselineId)?.name, 'Test Custom Baseline');
      assert.ok(store.listCustomBaselines().some((b) => b.id === testBaselineId));
      assert.equal(store.deleteCustomBaseline(testBaselineId), true);
      assert.equal(store.getCustomBaseline(testBaselineId), undefined);

      // Custom Eval Case CRUD
      const customEval: CustomEvalCase = {
        id: testEvalId,
        name: 'Temporary SQLite Store Test Case',
        category: 'sql_safety',
        type: 'sql_guardrail',
        tags: ['unit-test'],
        source: 'user',
        enabled: true,
        createdAt: new Date().toISOString(),
        config: { sql: 'DROP TABLE payments;', expectBlocked: true },
      };
      store.saveCustomEvalCase(customEval);
      assert.ok(store.listCustomEvalCases().some((c) => c.id === testEvalId && c.enabled));
      assert.equal(store.toggleCustomEvalCase(testEvalId, false), true);
      assert.ok(store.listCustomEvalCases().some((c) => c.id === testEvalId && !c.enabled));
      assert.equal(store.deleteCustomEvalCase(testEvalId), true);
      assert.ok(!store.listCustomEvalCases().some((c) => c.id === testEvalId));
    } finally {
      store.deleteCustomBaseline(testBaselineId);
      store.deleteCustomEvalCase(testEvalId);
    }
  });

  return passed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSchemaCostStoreTests()
    .then((count) => console.log(`\nSchema, Cost & Store tests passed (${count}/${count}).\n`))
    .catch((err) => {
      console.error('Schema, Cost & Store test failed:', err);
      process.exit(1);
    });
}
