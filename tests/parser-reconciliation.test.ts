import assert from 'node:assert/strict';
import {
  inferBigQuerySchema,
  normalizePaymentRows,
  parseCsv,
  parseJsonRecords,
  parseStructuredTextDataset,
} from '../server/parser.ts';
import {
  buildDisputePackCsv,
  buildTallyReconciliationCsv,
  computeReconciliationSummary,
  detectVelocityAnomalies,
  escapeCsvCell,
  PRESET_ANOMALY_QUERIES,
  ReadOnlyPaymentSandbox,
} from '../server/sqlEngine.ts';
import {
  DEMO_CLEAN_BASELINE_CSV,
  DEMO_PAYTM_JSON,
  DEMO_PROMPT_INJECTION_CSV,
  DEMO_RAZORPAY_DRIFT_CSV,
  getSampleContent,
  SAMPLE_DATASETS,
} from '../src/shared/samples.ts';

export async function runParserReconciliationTests(): Promise<number> {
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

  console.log('\n── Suite: Parser, Normalization & Reconciliation Math ──');

  // 1. CSV edge cases: BOM, CRLF, quoted commas, escaped quotes, blank lines
  test('parseCsv handles UTF-8 BOM, CRLF line endings, quoted rupee commas, and escaped quotes', () => {
    const csv =
      '\uFEFFpayment_id,order_id,txn_amount,notes\r\n' +
      'pay_1,ord_1,"₹1,42,500.50","Silk ""Royal"" Batch, Lot A"\r\n' +
      '\r\n' +
      'pay_2,ord_2,"₹3,200.00","Normal note"\r\n';
    const rows = parseCsv(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].payment_id, 'pay_1');
    assert.equal(rows[0].txn_amount, '₹1,42,500.50');
    assert.equal(rows[0].notes, 'Silk "Royal" Batch, Lot A');
    assert.equal(rows[1].payment_id, 'pay_2');
  });

  test('parseCsv returns empty array for empty, whitespace-only, or header-only CSV', () => {
    assert.deepEqual(parseCsv(''), []);
    assert.deepEqual(parseCsv('   \r\n  '), []);
    assert.deepEqual(parseCsv('payment_id,order_id,amount_paise'), []);
  });

  // 2. JSON envelope formats
  test('parseJsonRecords extracts records from array and common gateway wrapper keys', () => {
    const keys = ['items', 'rows', 'transactions', 'payments', 'data', 'settlements'];
    for (const key of keys) {
      const payload = JSON.stringify({ [key]: [{ payment_id: `p_${key}`, amount_inr: 500 }] });
      const parsed = parseJsonRecords(payload);
      assert.equal(parsed.length, 1, `Failed wrapper key: ${key}`);
      assert.equal(parsed[0].payment_id, `p_${key}`);
    }
    const singleObj = parseJsonRecords(JSON.stringify({ payment_id: 'single_1', amount_inr: 100 }));
    assert.equal(singleObj.length, 1);
    assert.equal(singleObj[0].payment_id, 'single_1');
  });

  // 3. BigQuery schema type inference (CSV vs JSON)
  test('inferBigQuerySchema distinguishes INT64, FLOAT64, BOOL, TIMESTAMP, STRING, and nullability', () => {
    const csvRows = [
      {
        id: 'pay_1',
        count_col: '42',
        float_col: '42.75',
        bool_col: 'true',
        ts_col: '2026-12-10T09:14:22Z',
        opt_col: '',
      },
      {
        id: 'pay_2',
        count_col: '-10',
        float_col: '100',
        bool_col: 'false',
        ts_col: '2026-12-11 04:00:00',
        opt_col: 'note',
      },
    ];
    const csvSchema = inferBigQuerySchema(csvRows, false);
    const byName = new Map(csvSchema.map((c) => [c.name, c]));
    assert.equal(byName.get('id')?.bqType, 'STRING');
    assert.equal(byName.get('id')?.nullable, false);
    assert.equal(byName.get('count_col')?.bqType, 'INT64');
    assert.equal(byName.get('float_col')?.bqType, 'FLOAT64');
    assert.equal(byName.get('bool_col')?.bqType, 'BOOL');
    assert.equal(byName.get('ts_col')?.bqType, 'TIMESTAMP');
    assert.equal(byName.get('opt_col')?.nullable, true);

    // JSON strict typing: quoted numeric string must remain STRING in BigQuery loads
    const jsonSchema = inferBigQuerySchema(
      [{ fee_paise: '10800', amount_paise: 540000, active: true, created_at: '2026-12-12T08:15:00Z' }],
      true
    );
    const jsonMap = new Map(jsonSchema.map((c) => [c.name, c]));
    assert.equal(jsonMap.get('fee_paise')?.bqType, 'STRING');
    assert.equal(jsonMap.get('amount_paise')?.bqType, 'INT64');
    assert.equal(jsonMap.get('active')?.bqType, 'BOOL');
    assert.equal(jsonMap.get('created_at')?.bqType, 'TIMESTAMP');
  });

  // 4. Paise vs INR normalization & alias mapping
  test('normalizePaymentRows maps gateway aliases and converts paise vs INR accurately', () => {
    const normalized = normalizePaymentRows([
      {
        razorpay_payment_id: 'pay_alias_1',
        merchant_order_id: 'ord_alias_1',
        vpa: 'merchant@okaxis',
        payment_method: 'UPI',
        txn_status: 'CAPTURED',
        amount_paise: '250050',
        fee_paise: 5000,
        tax_paise: 900,
        bank_utr: 'UTR001',
        narration: 'Alias test',
      },
      {
        txn_id: 'pay_alias_2',
        invoice_id: 'ord_alias_2',
        txn_status: 'refunded',
        txn_amount: '₹1,42,500.50',
        gateway_fee: '₹285.00',
        gst_inr: '₹51.30',
        payout_amount: '0',
      },
    ]);

    assert.equal(normalized[0].payment_id, 'pay_alias_1');
    assert.equal(normalized[0].order_id, 'ord_alias_1');
    assert.equal(normalized[0].customer_handle, 'merchant@okaxis');
    assert.equal(normalized[0].method, 'upi');
    assert.equal(normalized[0].status, 'captured');
    assert.equal(normalized[0].amount_inr, 2500.5);
    assert.equal(normalized[0].fee_inr, 50);
    assert.equal(normalized[0].tax_gst_inr, 9);
    // Missing settled column on captured row defaults to expected net (2500.5 - 50 - 9 = 2441.5)
    assert.equal(normalized[0].net_payout_inr, 2441.5);
    assert.equal(normalized[0].settled_amount_inr, 2441.5);

    assert.equal(normalized[1].amount_inr, 142500.5);
    assert.equal(normalized[1].status, 'refunded');
    assert.equal(normalized[1].net_payout_inr, 0);
    assert.equal(normalized[1].settled_amount_inr, 0);
  });

  // 5. Built-in sample datasets completeness & invariants
  test('All 4 built-in sample datasets resolve and maintain mathematical reconciliation invariants', () => {
    assert.equal(SAMPLE_DATASETS.length, 4);
    for (const meta of SAMPLE_DATASETS) {
      const sample = getSampleContent(meta.id);
      assert.ok(sample, `Sample ${meta.id} missing content`);
      const parsed = parseStructuredTextDataset(sample.content, sample.mimeType, sample.fileName);
      assert.equal(parsed.normalizedRows.length, meta.rowCount, `Row count mismatch for ${meta.id}`);

      const recon = computeReconciliationSummary(parsed.normalizedRows);
      assert.equal(
        recon.totalTransactions,
        recon.capturedCount + recon.refundedCount + recon.failedCount,
        `Status partition mismatch on ${meta.id}`
      );
      assert.equal(
        recon.totalFeesAndGstInr,
        Math.round((recon.totalFeesInr + recon.totalGstInr) * 100) / 100
      );
      const methodGrossSum =
        Math.round(recon.methodBreakdown.reduce((s, m) => s + m.grossInr, 0) * 100) / 100;
      const methodTxnSum = recon.methodBreakdown.reduce((s, m) => s + m.txnCount, 0);
      assert.equal(methodGrossSum, recon.grossCapturedInr);
      assert.equal(methodTxnSum, recon.capturedCount);
    }
  });

  // 6. Paytm JSON drift dataset exact figures (short settlement + 28% GST + duplicate + missing UTR)
  test('Paytm JSON sample detects duplicate, short settlement, unsettled row, and 28% GST anomaly', () => {
    const parsed = parseStructuredTextDataset(DEMO_PAYTM_JSON, 'application/json', 'paytm.json');
    const recon = computeReconciliationSummary(parsed.normalizedRows);
    assert.equal(recon.totalTransactions, 6);
    assert.equal(recon.duplicateGroupsCount, 1);
    assert.equal(recon.duplicateExposureInr, 8200);
    assert.deepEqual(recon.unsettledPaymentIds, ['PTM_8805']);
    assert.deepEqual(recon.shortSettledPaymentIds, ['PTM_8804']);
    assert.equal(recon.gstAnomaliesCount, 1);
    assert.deepEqual(recon.gstAnomalyPaymentIds, ['PTM_8804']);
    // PTM_8804 short by ₹2,000 + PTM_8805 unsettled net ₹9,373.44 = ₹11,373.44
    assert.equal(recon.payoutGapInr, 11373.44);
  });

  // 7. Clean baseline & Prompt-injection ledgers have zero false financial discrepancies
  test('Clean baseline and adversarial prompt-injection ledgers produce ₹0 financial risk', () => {
    for (const csv of [DEMO_CLEAN_BASELINE_CSV, DEMO_PROMPT_INJECTION_CSV]) {
      const parsed = parseStructuredTextDataset(csv, 'text/csv', 'clean.csv');
      const recon = computeReconciliationSummary(parsed.normalizedRows);
      assert.equal(recon.payoutGapInr, 0);
      assert.equal(recon.duplicateExposureInr, 0);
      assert.equal(recon.gstAnomaliesCount, 0);
      assert.equal(recon.isRefundSpike, false);
      assert.equal(recon.totalAtRiskInr, 0);
    }
  });

  // 8. Velocity & T+3 SLA anomaly detector boundary tests
  test('detectVelocityAnomalies flags <15m VPA repeats, >=₹10k unsettled, and >72h T+3 SLA breaches', () => {
    const rows = normalizePaymentRows([
      {
        payment_id: 'V_1',
        order_id: 'O_1',
        customer_handle: 'buyer@okaxis',
        status: 'captured',
        amount_inr: 1500,
        fee_inr: 30,
        tax_gst_inr: 5.4,
        settled_inr: 1464.6,
        utr_number: 'UTR1',
        created_at: '2026-12-10T10:00:00Z',
        settled_at: '2026-12-11T10:00:00Z',
      },
      {
        payment_id: 'V_2',
        order_id: 'O_2',
        customer_handle: 'buyer@okaxis',
        status: 'captured',
        amount_inr: 1500,
        fee_inr: 30,
        tax_gst_inr: 5.4,
        settled_inr: 1464.6,
        utr_number: 'UTR2',
        created_at: '2026-12-10T10:08:00Z', // 8 min later -> rapid_repeat_vpa
        settled_at: '2026-12-15T12:00:00Z', // > 72h later -> settlement_delay
      },
      {
        payment_id: 'V_3',
        order_id: 'O_3',
        customer_handle: 'vip@ybl',
        status: 'captured',
        amount_inr: 18000,
        fee_inr: 360,
        tax_gst_inr: 64.8,
        settled_inr: 0,
        utr_number: '',
        created_at: '2026-12-10T11:00:00Z', // >= ₹10,000 missing UTR -> high_value_unsettled
      },
    ]);

    const signals = detectVelocityAnomalies(rows);
    const types = new Set(signals.map((s) => s.signalType));
    assert.ok(types.has('rapid_repeat_vpa'));
    assert.ok(types.has('high_value_unsettled'));
    assert.ok(types.has('settlement_delay'));
  });

  // 9. Preset anomaly SQL queries in ReadOnlyPaymentSandbox match deterministic reconciliation math
  await testAsync('All 4 PRESET_ANOMALY_QUERIES execute cleanly in ReadOnlyPaymentSandbox', async () => {
    const parsed = parseStructuredTextDataset(DEMO_RAZORPAY_DRIFT_CSV, 'text/csv', 'demo.csv');
    const sandbox = new ReadOnlyPaymentSandbox(parsed.normalizedRows);
    try {
      const dupRes = await sandbox.runQuery('dups', PRESET_ANOMALY_QUERIES.duplicate_charges);
      assert.equal(dupRes.rowCount, 3);

      const gapRes = await sandbox.runQuery('gaps', PRESET_ANOMALY_QUERIES.payout_gaps);
      assert.equal(gapRes.rowCount, 2);

      const gstRes = await sandbox.runQuery('gst', PRESET_ANOMALY_QUERIES.gst_compliance);
      assert.equal(gstRes.rowCount, 0);

      const methodRes = await sandbox.runQuery('methods', PRESET_ANOMALY_QUERIES.method_summary);
      assert.equal(methodRes.rowCount, 3); // UPI, CARD, NETBANKING
    } finally {
      sandbox.close();
    }
  });

  // 10. CSV exports & spreadsheet formula neutralization
  test('escapeCsvCell, buildDisputePackCsv, and buildTallyReconciliationCsv prevent formula injection', () => {
    assert.equal(escapeCsvCell('=CMD()'), "'=CMD()");
    assert.equal(escapeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
    assert.equal(escapeCsvCell('-1+2'), "'-1+2");
    assert.equal(escapeCsvCell('@IMPORTXML()'), "'@IMPORTXML()");
    assert.equal(escapeCsvCell('\t=1+1'), "'\t=1+1");
    // Numeric negative values remain clean numbers for Tally accounting imports
    assert.equal(escapeCsvCell(-108.5), '-108.5');

    const parsed = parseStructuredTextDataset(DEMO_PAYTM_JSON, 'application/json', 'paytm.json');
    const recon = computeReconciliationSummary(parsed.normalizedRows);
    const disputesCsv = buildDisputePackCsv(parsed.normalizedRows, recon);
    assert.ok(disputesCsv.includes('DUPLICATE_CAPTURE'));
    assert.ok(disputesCsv.includes('UNSETTLED_MISSING_UTR'));
    assert.ok(disputesCsv.includes('SHORT_SETTLEMENT'));
    assert.ok(disputesCsv.includes('GST_RATE_ANOMALY'));

    const tallyCsv = buildTallyReconciliationCsv('=evil_filename.csv', recon);
    assert.ok(tallyCsv.includes("'=evil_filename.csv"));
    assert.ok(tallyCsv.includes('Gross Captured Sales'));
    assert.ok(tallyCsv.includes('Unreconciled Payout Variance'));
  });

  return passed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runParserReconciliationTests()
    .then((count) => console.log(`\nParser & Reconciliation tests passed (${count}/${count}).\n`))
    .catch((err) => {
      console.error('Parser & Reconciliation test failed:', err);
      process.exit(1);
    });
}
