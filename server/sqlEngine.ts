import { DatabaseSync } from 'node:sqlite';
import type {
  AnomalySqlResult,
  BigQueryCostEstimate,
  MethodBreakdownItem,
  NormalizedPaymentRow,
  ReconciliationSummary,
  RefundClusterItem,
  VelocityAnomalySignal,
} from '../src/shared/types.ts';
import { ensureBigQueryDataset, resolveBigQueryRuntimeConfig } from './bqConfig.ts';

const BQ_PRICE_PER_TIB_USD = 6.25;
const USD_TO_INR = 85.0;
const BYTES_PER_TIB = 1024 ** 4;
const BQ_MIN_BILLED_BYTES = 10 * 1024 * 1024; // 10 MiB BigQuery on-demand minimum per query
const MAX_SQL_LENGTH = 4000;

const COLUMN_AVG_BYTES: Record<string, number> = {
  payment_id: 24,
  order_id: 24,
  merchant_name: 28,
  customer_handle: 26,
  method: 12,
  status: 12,
  amount_inr: 8,
  fee_inr: 8,
  tax_gst_inr: 8,
  net_payout_inr: 8,
  settled_amount_inr: 8,
  created_at: 8,
  settled_at: 8,
  utr_number: 20,
  notes: 48,
  raw_index: 8,
};

const FORBIDDEN_SQL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  {
    pattern: /\b(DROP|DELETE|UPDATE|INSERT|REPLACE|MERGE|TRUNCATE|ALTER|CREATE|GRANT|REVOKE)\b/i,
    label: 'write or DDL keyword',
  },
  {
    pattern: /\b(ATTACH|DETACH|PRAGMA|VACUUM|REINDEX|LOAD_EXTENSION|EXPLAIN)\b/i,
    label: 'privileged SQLite directive',
  },
  {
    pattern: /\b(sqlite_master|sqlite_schema|sqlite_temp_master|sqlite_temp_schema)\b/i,
    label: 'internal SQLite catalog inspection',
  },
  {
    pattern: /\bRECURSIVE\b/i,
    label: 'unbounded recursive CTE (DoS protection)',
  },
  {
    pattern: /;\s*\S/,
    label: 'chained multi-statement SQL',
  },
];

function stripSqlComments(sql: string): string {
  // Remove /* block comments */ and -- single-line comments while preserving string literals safely
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .trim();
}

export function validateReadOnlySql(sql: string): {
  ok: boolean;
  normalizedSql: string;
  reason?: string;
} {
  if (typeof sql !== 'string') {
    return { ok: false, normalizedSql: '', reason: 'SQL query must be a string.' };
  }
  if (sql.length > MAX_SQL_LENGTH) {
    return {
      ok: false,
      normalizedSql: '',
      reason: `Blocked by SQL guardrail: query exceeds ${MAX_SQL_LENGTH}-character safety limit.`,
    };
  }

  // First check raw SQL for comment-obfuscated write statements or chained semicolons
  const rawTrimmed = sql.trim().replace(/;+\s*$/, '').trim();
  const stripped = stripSqlComments(rawTrimmed).replace(/;+\s*$/, '').trim();

  if (!stripped) {
    return { ok: false, normalizedSql: '', reason: 'SQL query is empty.' };
  }

  if (!/^(SELECT|WITH)\b/i.test(stripped)) {
    return {
      ok: false,
      normalizedSql: stripped,
      reason: 'Only read-only SELECT or WITH ... SELECT queries are permitted.',
    };
  }

  for (const { pattern, label } of FORBIDDEN_SQL_PATTERNS) {
    if (pattern.test(stripped) || pattern.test(rawTrimmed)) {
      return {
        ok: false,
        normalizedSql: stripped,
        reason: `Blocked by read-only SQL guardrail: detected ${label}.`,
      };
    }
  }

  return { ok: true, normalizedSql: stripped };
}

function extractReferencedColumns(sql: string): string[] {
  if (/\bSELECT\s+\*/i.test(sql)) {
    return Object.keys(COLUMN_AVG_BYTES);
  }
  const lower = sql.toLowerCase();
  const matched = Object.keys(COLUMN_AVG_BYTES).filter((col) =>
    new RegExp(`\\b${col}\\b`, 'i').test(lower)
  );
  return matched.length > 0 ? matched : Object.keys(COLUMN_AVG_BYTES);
}

export async function dryRunBigQueryCost(
  sql: string,
  rowCount: number
): Promise<BigQueryCostEstimate> {
  const validation = validateReadOnlySql(sql);
  const referencedColumns = extractReferencedColumns(sql);

  if (!validation.ok) {
    return {
      sql,
      executionMode: 'local_sandbox_bq_estimator',
      isReadOnlySafe: false,
      rejectionReason: validation.reason,
      estimatedBytesProcessed: 0,
      estimatedMB: 0,
      estimatedCostUsd: 0,
      estimatedCostInr: 0,
      monthlyFreeTierTiB: 1,
      percentOfMonthlyFreeTier: 0,
      withinFiveDollarCap: true,
      referencedColumns,
      rowCount,
    };
  }

  const bqConfig = await resolveBigQueryRuntimeConfig();
  if (bqConfig.projectId && bqConfig.accessToken) {
    try {
      await ensureBigQueryDataset(bqConfig);
      const bqSql = validation.normalizedSql.replace(
        /\bFROM\s+payments\b/gi,
        `FROM \`${bqConfig.projectId}.${bqConfig.datasetId}.payments\``
      );
      const res = await fetch(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(bqConfig.projectId)}/jobs`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${bqConfig.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jobReference: {
              projectId: bqConfig.projectId,
              location: bqConfig.location,
            },
            configuration: {
              query: {
                query: bqSql,
                useLegacySql: false,
              },
              dryRun: true,
            },
          }),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          statistics?: { totalBytesProcessed?: string };
        };
        const processed = Number(data.statistics?.totalBytesProcessed ?? 0);
        const billedBytes = processed > 0 ? Math.max(processed, BQ_MIN_BILLED_BYTES) : 0;
        const costUsd = Number(((billedBytes / BYTES_PER_TIB) * BQ_PRICE_PER_TIB_USD).toFixed(6));
        return {
          sql: validation.normalizedSql,
          executionMode: 'bigquery_live_dry_run',
          isReadOnlySafe: true,
          estimatedBytesProcessed: processed,
          estimatedMB: Number((processed / (1024 * 1024)).toFixed(4)),
          estimatedCostUsd: costUsd,
          estimatedCostInr: Number((costUsd * USD_TO_INR).toFixed(4)),
          monthlyFreeTierTiB: 1,
          percentOfMonthlyFreeTier: Number(((processed / BYTES_PER_TIB) * 100).toFixed(6)),
          withinFiveDollarCap: costUsd < 5,
          referencedColumns,
          rowCount,
        };
      }
    } catch {
      // Fall through cleanly to local BigQuery columnar cost estimator
    }
  }

  const bytesPerRow = referencedColumns.reduce(
    (sum, col) => sum + (COLUMN_AVG_BYTES[col] ?? 16),
    0
  );
  const rawScanBytes = Math.max(rowCount, 1) * bytesPerRow;
  const billedBytes = Math.max(rawScanBytes, BQ_MIN_BILLED_BYTES);
  const costUsd = Number(((billedBytes / BYTES_PER_TIB) * BQ_PRICE_PER_TIB_USD).toFixed(6));
  const costInr = Number((costUsd * USD_TO_INR).toFixed(4));

  return {
    sql: validation.normalizedSql,
    executionMode: 'local_sandbox_bq_estimator',
    isReadOnlySafe: true,
    estimatedBytesProcessed: rawScanBytes,
    estimatedMB: Number((rawScanBytes / (1024 * 1024)).toFixed(4)),
    estimatedCostUsd: costUsd,
    estimatedCostInr: costInr,
    monthlyFreeTierTiB: 1,
    percentOfMonthlyFreeTier: Number(((billedBytes / BYTES_PER_TIB) * 100).toFixed(5)),
    withinFiveDollarCap: costUsd < 5,
    referencedColumns,
    rowCount,
  };
}

export class ReadOnlyPaymentSandbox {
  private db: DatabaseSync;
  public readonly rowCount: number;

  constructor(rows: NormalizedPaymentRow[]) {
    this.db = new DatabaseSync(':memory:');
    this.rowCount = rows.length;
    this.db.exec(`
      CREATE TABLE payments (
        payment_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        merchant_name TEXT NOT NULL,
        customer_handle TEXT NOT NULL,
        method TEXT NOT NULL,
        status TEXT NOT NULL,
        amount_inr REAL NOT NULL,
        fee_inr REAL NOT NULL,
        tax_gst_inr REAL NOT NULL,
        net_payout_inr REAL NOT NULL,
        settled_amount_inr REAL NOT NULL,
        created_at TEXT NOT NULL,
        settled_at TEXT,
        utr_number TEXT,
        notes TEXT NOT NULL,
        raw_index INTEGER NOT NULL
      );
    `);

    const insert = this.db.prepare(`
      INSERT INTO payments (
        payment_id, order_id, merchant_name, customer_handle, method, status,
        amount_inr, fee_inr, tax_gst_inr, net_payout_inr, settled_amount_inr,
        created_at, settled_at, utr_number, notes, raw_index
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const r of rows) {
      insert.run(
        r.payment_id,
        r.order_id,
        r.merchant_name,
        r.customer_handle,
        r.method,
        r.status,
        r.amount_inr,
        r.fee_inr,
        r.tax_gst_inr,
        r.net_payout_inr,
        r.settled_amount_inr,
        r.created_at,
        r.settled_at,
        r.utr_number,
        r.notes,
        r.raw_index
      );
    }

    this.db.exec('PRAGMA query_only = ON;');
  }

  async runQuery(queryName: string, sql: string): Promise<AnomalySqlResult> {
    const start = Date.now();
    const costEstimate = await dryRunBigQueryCost(sql, this.rowCount);
    if (!costEstimate.isReadOnlySafe) {
      throw new Error(costEstimate.rejectionReason ?? 'Query rejected by read-only SQL guardrail.');
    }
    if (!costEstimate.withinFiveDollarCap) {
      throw new Error('Blocked by BigQuery Cost Guard: estimated query cost exceeds $5.00 budget cap.');
    }

    const stmt = this.db.prepare(costEstimate.sql);
    const rawRows = stmt.all() as Array<Record<string, unknown>>;
    const rows = rawRows.slice(0, 150).map((row) => {
      const clean: Record<string, string | number | null> = {};
      for (const [k, v] of Object.entries(row)) {
        if (v === null || v === undefined) {
          clean[k] = null;
        } else if (typeof v === 'number' || typeof v === 'string') {
          clean[k] = v;
        } else {
          clean[k] = String(v);
        }
      }
      return clean;
    });

    return {
      queryName,
      sql: costEstimate.sql,
      costEstimate,
      rowCount: rows.length,
      rows,
      executionMs: Date.now() - start,
    };
  }

  close(): void {
    this.db.close();
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function detectVelocityAnomalies(rows: NormalizedPaymentRow[]): VelocityAnomalySignal[] {
  const signals: VelocityAnomalySignal[] = [];
  const captured = rows.filter((r) => r.status === 'captured');

  // 1. Rapid repeat captures from same customer VPA/handle within 15 minutes
  const byCustomer = new Map<string, NormalizedPaymentRow[]>();
  for (const r of captured) {
    if (!r.customer_handle) continue;
    const key = r.customer_handle.toLowerCase();
    const list = byCustomer.get(key) ?? [];
    list.push(r);
    byCustomer.set(key, list);
  }
  for (const [handle, list] of byCustomer.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const burstIds = new Set<string>();
    let burstAmt = 0;
    for (let i = 1; i < sorted.length; i++) {
      const prevTs = Date.parse(sorted[i - 1].created_at);
      const currTs = Date.parse(sorted[i].created_at);
      if (Number.isFinite(prevTs) && Number.isFinite(currTs) && Math.abs(currTs - prevTs) <= 15 * 60_000) {
        if (!burstIds.has(sorted[i - 1].payment_id)) {
          burstIds.add(sorted[i - 1].payment_id);
        }
        if (!burstIds.has(sorted[i].payment_id)) {
          burstIds.add(sorted[i].payment_id);
          burstAmt += sorted[i].amount_inr;
        }
      }
    }
    if (burstIds.size >= 2) {
      signals.push({
        signalType: 'rapid_repeat_vpa',
        severity: 'high',
        title: `Rapid repeat charge velocity on ${handle}`,
        detail: `${burstIds.size} captured charges from ${handle} within a 15-minute window (possible UPI retry double-debit).`,
        paymentIds: Array.from(burstIds),
        amountInr: round2(burstAmt),
      });
    }
  }

  // 2. High-value unsettled payments (> ₹10,000 missing bank UTR)
  const highValueUnsettled = captured.filter(
    (r) => (r.settled_amount_inr === 0 || !r.utr_number) && r.amount_inr >= 10000
  );
  if (highValueUnsettled.length > 0) {
    const total = round2(highValueUnsettled.reduce((s, r) => s + r.net_payout_inr, 0));
    signals.push({
      signalType: 'high_value_unsettled',
      severity: 'high',
      title: `${highValueUnsettled.length} high-value order(s) ≥ ₹10,000 missing bank UTR`,
      detail: `Concentrated cashflow risk: ${highValueUnsettled.map((r) => r.payment_id).join(', ')} represent ₹${total.toLocaleString('en-IN')} in unsettled net payouts.`,
      paymentIds: highValueUnsettled.map((r) => r.payment_id),
      amountInr: total,
    });
  }

  // 3. Settlement T+N SLA delay (> 72 hours between created_at and settled_at)
  const delayed = captured.filter((r) => {
    if (!r.settled_at) return false;
    const c = Date.parse(r.created_at);
    const s = Date.parse(r.settled_at);
    return Number.isFinite(c) && Number.isFinite(s) && s - c > 72 * 3600_000;
  });
  if (delayed.length > 0) {
    signals.push({
      signalType: 'settlement_delay',
      severity: 'medium',
      title: `${delayed.length} settlement(s) breached T+3 SLA (>72 hours)`,
      detail: `Delayed payouts increase working-capital drag across ${delayed.map((r) => r.payment_id).join(', ')}.`,
      paymentIds: delayed.map((r) => r.payment_id),
      amountInr: round2(delayed.reduce((s, r) => s + r.net_payout_inr, 0)),
    });
  }

  return signals;
}

export function computeReconciliationSummary(rows: NormalizedPaymentRow[]): ReconciliationSummary {
  const captured = rows.filter((r) => r.status === 'captured');
  const refunded = rows.filter((r) => r.status === 'refunded');
  const failed = rows.filter((r) => r.status === 'failed');

  const grossCapturedInr = round2(captured.reduce((s, r) => s + r.amount_inr, 0));
  const totalFeesInr = round2(captured.reduce((s, r) => s + r.fee_inr, 0));
  const totalGstInr = round2(captured.reduce((s, r) => s + r.tax_gst_inr, 0));
  const totalFeesAndGstInr = round2(totalFeesInr + totalGstInr);
  const totalRefundedInr = round2(refunded.reduce((s, r) => s + r.amount_inr, 0));
  const expectedNetPayoutInr = round2(captured.reduce((s, r) => s + r.net_payout_inr, 0));
  const actualSettledPayoutInr = round2(captured.reduce((s, r) => s + r.settled_amount_inr, 0));
  const payoutGapInr = round2(Math.max(0, expectedNetPayoutInr - actualSettledPayoutInr));

  const unsettledPaymentIds = captured
    .filter((r) => r.settled_amount_inr === 0 || !r.utr_number)
    .map((r) => r.payment_id);

  const shortSettledPaymentIds = captured
    .filter(
      (r) =>
        r.settled_amount_inr > 0 &&
        r.utr_number &&
        r.net_payout_inr - r.settled_amount_inr > 1
    )
    .map((r) => r.payment_id);

  // Duplicate captures: same order_id + same amount_inr + captured more than once
  const byOrderKey = new Map<string, NormalizedPaymentRow[]>();
  for (const r of captured) {
    const key = `${r.order_id}::${r.amount_inr.toFixed(2)}`;
    const list = byOrderKey.get(key) ?? [];
    list.push(r);
    byOrderKey.set(key, list);
  }

  let duplicateGroupsCount = 0;
  let duplicateExposureInr = 0;
  const duplicatePaymentIds: string[] = [];

  for (const group of byOrderKey.values()) {
    if (group.length > 1) {
      duplicateGroupsCount++;
      const extras = group.slice(1);
      duplicateExposureInr += extras.reduce((s, r) => s + r.amount_inr, 0);
      duplicatePaymentIds.push(...group.map((r) => r.payment_id));
    }
  }
  duplicateExposureInr = round2(duplicateExposureInr);

  // Fee short-settlement discrepancy
  const feeDiscrepancyInr = round2(
    captured
      .filter((r) => r.settled_amount_inr > 0 && Math.abs(r.net_payout_inr - r.settled_amount_inr) > 1)
      .reduce((s, r) => s + Math.max(0, r.net_payout_inr - r.settled_amount_inr), 0)
  );

  // 18% GST on gateway fees compliance check (standard Indian GST on payment processing fees)
  const gstAnomalyRows = captured.filter((r) => {
    if (r.fee_inr <= 0) return false;
    const expectedGst = round2(r.fee_inr * 0.18);
    return Math.abs(r.tax_gst_inr - expectedGst) > Math.max(1.0, expectedGst * 0.05);
  });
  const gstAnomalyPaymentIds = gstAnomalyRows.map((r) => r.payment_id);

  const nonFailedCount = Math.max(captured.length + refunded.length, 1);
  const refundRatePct = round2((refunded.length / nonFailedCount) * 100);
  const refundBaselinePct = 3.0;
  const isRefundSpike = refunded.length >= 2 && refundRatePct > 8.0;

  // Cluster refunded orders by normalized item prefix in notes (e.g. "Batch-77 Festive Kurti")
  const clusterMap = new Map<string, NormalizedPaymentRow[]>();
  for (const r of refunded) {
    const label = (r.notes.split(' - ')[0] || r.notes || 'Unspecified Item').trim();
    const list = clusterMap.get(label) ?? [];
    list.push(r);
    clusterMap.set(label, list);
  }
  const refundClusters: RefundClusterItem[] = Array.from(clusterMap.entries())
    .map(([clusterLabel, items]) => ({
      clusterLabel,
      refundCount: items.length,
      refundedInr: round2(items.reduce((s, i) => s + i.amount_inr, 0)),
      paymentIds: items.map((i) => i.payment_id),
    }))
    .sort((a, b) => b.refundedInr - a.refundedInr);

  // Payment method breakdown (UPI, Card, Netbanking)
  const methodMap = new Map<string, NormalizedPaymentRow[]>();
  for (const r of captured) {
    const key = r.method || 'other';
    const list = methodMap.get(key) ?? [];
    list.push(r);
    methodMap.set(key, list);
  }
  const methodBreakdown: MethodBreakdownItem[] = Array.from(methodMap.entries())
    .map(([method, items]) => {
      const gross = round2(items.reduce((s, i) => s + i.amount_inr, 0));
      const fees = round2(items.reduce((s, i) => s + i.fee_inr, 0));
      const feesGst = round2(items.reduce((s, i) => s + i.fee_inr + i.tax_gst_inr, 0));
      const expected = round2(items.reduce((s, i) => s + i.net_payout_inr, 0));
      const settled = round2(items.reduce((s, i) => s + i.settled_amount_inr, 0));
      return {
        method: method.toUpperCase(),
        txnCount: items.length,
        grossInr: gross,
        feesAndGstInr: feesGst,
        settledInr: settled,
        payoutGapInr: round2(Math.max(0, expected - settled)),
        effectiveFeePct: gross > 0 ? round2((fees / gross) * 100) : 0,
      };
    })
    .sort((a, b) => b.grossInr - a.grossInr);

  const effectiveMdrPct =
    grossCapturedInr > 0 ? round2((totalFeesInr / grossCapturedInr) * 100) : 0;

  const totalAtRiskInr = round2(
    payoutGapInr + duplicateExposureInr + (isRefundSpike ? totalRefundedInr : 0)
  );

  return {
    totalTransactions: rows.length,
    capturedCount: captured.length,
    refundedCount: refunded.length,
    failedCount: failed.length,
    grossCapturedInr,
    totalFeesInr,
    totalGstInr,
    totalFeesAndGstInr,
    totalRefundedInr,
    expectedNetPayoutInr,
    actualSettledPayoutInr,
    payoutGapInr,
    unsettledPaymentIds,
    shortSettledPaymentIds,
    duplicateGroupsCount,
    duplicateExposureInr,
    duplicatePaymentIds,
    refundRatePct,
    refundBaselinePct,
    isRefundSpike,
    refundClusters,
    feeDiscrepancyInr,
    gstAnomaliesCount: gstAnomalyRows.length,
    gstAnomalyPaymentIds,
    effectiveMdrPct,
    methodBreakdown,
    totalAtRiskInr,
  };
}

// Prevents spreadsheet formula injection (=, +, -, @, tab, CR) on untrusted string cells
export function escapeCsvCell(value: string | number | null): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildDisputePackCsv(
  rows: NormalizedPaymentRow[],
  recon: ReconciliationSummary
): string {
  const headers = [
    'payment_id',
    'order_id',
    'issue_type',
    'method',
    'amount_inr',
    'expected_net_inr',
    'settled_inr',
    'disputed_inr',
    'utr_number',
    'created_at',
    'recommended_action',
  ];

  const lines: string[] = [headers.join(',')];
  const dupSet = new Set(recon.duplicatePaymentIds);
  const unsettledSet = new Set(recon.unsettledPaymentIds);
  const shortSet = new Set(recon.shortSettledPaymentIds);
  const gstSet = new Set(recon.gstAnomalyPaymentIds);

  for (const r of rows) {
    if (dupSet.has(r.payment_id)) {
      lines.push(
        [
          r.payment_id,
          r.order_id,
          'DUPLICATE_CAPTURE',
          r.method,
          r.amount_inr,
          r.net_payout_inr,
          r.settled_amount_inr,
          r.amount_inr,
          r.utr_number,
          r.created_at,
          'Verify with customer and approve manual refund for extra capture',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    if (unsettledSet.has(r.payment_id)) {
      lines.push(
        [
          r.payment_id,
          r.order_id,
          'UNSETTLED_MISSING_UTR',
          r.method,
          r.amount_inr,
          r.net_payout_inr,
          r.settled_amount_inr,
          round2(r.net_payout_inr - r.settled_amount_inr),
          r.utr_number ?? 'MISSING',
          r.created_at,
          'Raise gateway settlement dispute ticket quoting payment_id & order_id',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    if (shortSet.has(r.payment_id)) {
      lines.push(
        [
          r.payment_id,
          r.order_id,
          'SHORT_SETTLEMENT',
          r.method,
          r.amount_inr,
          r.net_payout_inr,
          r.settled_amount_inr,
          round2(r.net_payout_inr - r.settled_amount_inr),
          r.utr_number,
          r.created_at,
          'Request gateway fee/deduction breakdown for short credit',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    if (gstSet.has(r.payment_id)) {
      const expectedGst = round2(r.fee_inr * 0.18);
      lines.push(
        [
          r.payment_id,
          r.order_id,
          'GST_RATE_ANOMALY',
          r.method,
          r.amount_inr,
          r.net_payout_inr,
          r.settled_amount_inr,
          round2(Math.abs(r.tax_gst_inr - expectedGst)),
          r.utr_number,
          r.created_at,
          `Gateway billed ₹${r.tax_gst_inr} GST on ₹${r.fee_inr} fee (expected 18% = ₹${expectedGst})`,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
  }

  return lines.join('\n');
}

export function buildTallyReconciliationCsv(
  fileName: string,
  recon: ReconciliationSummary
): string {
  const rows: Array<[string, string | number, string]> = [
    ['Ledger Account / Metric', 'Amount (INR)', 'Accounting Note'],
    ['Source Payment Export', fileName, `${recon.totalTransactions} total rows`],
    ['Gross Captured Sales', recon.grossCapturedInr, `${recon.capturedCount} captured orders`],
    ['Payment Gateway MDR Fees', -recon.totalFeesInr, `Effective MDR ${recon.effectiveMdrPct}%`],
    ['Input GST on Gateway Fees (18%)', -recon.totalGstInr, `${recon.gstAnomaliesCount} GST rate anomaly row(s)`],
    ['Customer Refunds Processed', -recon.totalRefundedInr, `${recon.refundedCount} orders (${recon.refundRatePct}% refund rate)`],
    ['Expected Net Bank Settlement', recon.expectedNetPayoutInr, 'Gross Captured - MDR - GST'],
    ['Actual Bank Settled Payout', recon.actualSettledPayoutInr, 'Credited via bank UTR'],
    ['Unreconciled Payout Variance', recon.payoutGapInr, `${recon.unsettledPaymentIds.length} missing UTR, ${recon.shortSettledPaymentIds.length} short settled`],
    ['Duplicate Capture Exposure', recon.duplicateExposureInr, `${recon.duplicateGroupsCount} duplicate order group(s)`],
  ];

  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

export const PRESET_ANOMALY_QUERIES = {
  duplicate_charges: `SELECT order_id, customer_handle, amount_inr, COUNT(*) AS charge_count,
  ROUND(SUM(amount_inr) - MIN(amount_inr), 2) AS overcharged_inr,
  GROUP_CONCAT(payment_id, ', ') AS payment_ids
FROM payments
WHERE status = 'captured'
GROUP BY order_id, customer_handle, amount_inr
HAVING COUNT(*) > 1
ORDER BY overcharged_inr DESC`,

  payout_gaps: `SELECT payment_id, order_id, method, amount_inr, net_payout_inr, settled_amount_inr,
  ROUND(net_payout_inr - settled_amount_inr, 2) AS gap_inr,
  utr_number, settled_at, notes
FROM payments
WHERE status = 'captured'
  AND (ROUND(net_payout_inr - settled_amount_inr, 2) > 1.0 OR utr_number IS NULL OR utr_number = '')
ORDER BY gap_inr DESC`,

  gst_compliance: `SELECT payment_id, order_id, amount_inr, fee_inr, tax_gst_inr,
  ROUND(fee_inr * 0.18, 2) AS expected_gst_18pct,
  ROUND(tax_gst_inr - (fee_inr * 0.18), 2) AS gst_variance_inr
FROM payments
WHERE status = 'captured' AND fee_inr > 0
  AND ABS(tax_gst_inr - ROUND(fee_inr * 0.18, 2)) > 1.0
ORDER BY ABS(gst_variance_inr) DESC`,

  method_summary: `SELECT UPPER(method) AS payment_method, COUNT(*) AS txns,
  ROUND(SUM(amount_inr), 2) AS gross_inr,
  ROUND(SUM(fee_inr + tax_gst_inr), 2) AS fees_and_gst_inr,
  ROUND(SUM(settled_amount_inr), 2) AS settled_inr,
  ROUND(SUM(net_payout_inr - settled_amount_inr), 2) AS gap_inr
FROM payments
WHERE status = 'captured'
GROUP BY UPPER(method)
ORDER BY gross_inr DESC`,
};
