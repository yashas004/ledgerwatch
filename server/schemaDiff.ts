import { getBaselineById } from '../src/shared/samples.ts';
import type {
  ColumnSchema,
  GatewayBaseline,
  SchemaDiffItem,
  SchemaDiffResult,
} from '../src/shared/types.ts';

const KNOWN_ALIASES: Record<string, string[]> = {
  payment_id: ['txn_id', 'transaction_id', 'razorpay_payment_id', 'id'],
  order_id: ['merchant_order_id', 'invoice_id', 'ref_id'],
  customer_handle: ['vpa', 'upi_id', 'customer_email', 'customer'],
  method: ['payment_method', 'mode', 'channel'],
  status: ['txn_status', 'payment_status', 'state'],
  amount_paise: ['txn_amount', 'amount_inr', 'gross_amount', 'amount', 'total_amount'],
  amount_inr: ['txn_amount', 'amount_paise', 'gross_amount', 'amount'],
  fee_paise: ['fee_inr', 'gateway_fee', 'mdr_fee', 'fee'],
  fee_inr: ['fee_paise', 'gateway_fee', 'mdr_fee', 'fee'],
  tax_paise: ['tax_gst_inr', 'gst_inr', 'fee_gst', 'tax'],
  tax_gst_inr: ['tax_paise', 'gst_inr', 'fee_gst', 'tax'],
  settled_amount_paise: ['settled_inr', 'settled_amount', 'payout_amount', 'credit_amount'],
  settled_inr: ['settled_amount_paise', 'settled_amount', 'payout_amount', 'credit_amount'],
  created_at: ['txn_date', 'payment_date', 'timestamp', 'date'],
  settled_at: ['settlement_ts', 'settlement_date', 'payout_date'],
  utr_number: ['bank_utr', 'utr', 'settlement_utr', 'rrn'],
  notes: ['description', 'narration', 'remarks'],
};

function sanitizeSqlIdentifier(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, '_');
}

function buildBigQueryCastExpression(
  incomingCol: ColumnSchema,
  baselineCol: ColumnSchema
): string {
  const safeIn = `\`${sanitizeSqlIdentifier(incomingCol.name)}\``;
  const safeOut = `\`${sanitizeSqlIdentifier(baselineCol.name)}\``;

  if (baselineCol.name.endsWith('_paise') && !incomingCol.name.endsWith('_paise')) {
    if (incomingCol.bqType === 'STRING') {
      return `CAST(ROUND(SAFE_CAST(REGEXP_REPLACE(${safeIn}, r'[^0-9.-]', '') AS NUMERIC) * 100) AS INT64) AS ${safeOut}`;
    }
    return `CAST(ROUND(SAFE_CAST(${safeIn} AS NUMERIC) * 100) AS INT64) AS ${safeOut}`;
  }

  if (!baselineCol.name.endsWith('_paise') && incomingCol.name.endsWith('_paise')) {
    return `ROUND(SAFE_CAST(${safeIn} AS FLOAT64) / 100.0, 2) AS ${safeOut}`;
  }

  if (incomingCol.bqType !== baselineCol.bqType) {
    if (baselineCol.bqType === 'INT64') {
      return `SAFE_CAST(REGEXP_REPLACE(CAST(${safeIn} AS STRING), r'[^0-9-]', '') AS INT64) AS ${safeOut}`;
    }
    if (baselineCol.bqType === 'FLOAT64') {
      return `SAFE_CAST(REGEXP_REPLACE(CAST(${safeIn} AS STRING), r'[^0-9.-]', '') AS FLOAT64) AS ${safeOut}`;
    }
    if (baselineCol.bqType === 'TIMESTAMP') {
      return `SAFE_CAST(${safeIn} AS TIMESTAMP) AS ${safeOut}`;
    }
    return `SAFE_CAST(${safeIn} AS ${baselineCol.bqType}) AS ${safeOut}`;
  }

  if (incomingCol.name !== baselineCol.name) {
    return `${safeIn} AS ${safeOut}`;
  }
  return safeOut;
}

export function computeSchemaDiff(
  incomingColumns: ColumnSchema[],
  baselineInput?: GatewayBaseline | string,
  datasetId = 'ledgerwatch_payments'
): SchemaDiffResult {
  const baseline: GatewayBaseline =
    typeof baselineInput === 'string'
      ? getBaselineById(baselineInput)
      : baselineInput ?? getBaselineById('razorpay_v2_3');

  const safeDataset = sanitizeSqlIdentifier(datasetId);
  const incomingByLower = new Map<string, ColumnSchema>();
  for (const col of incomingColumns) {
    incomingByLower.set(col.name.toLowerCase(), col);
  }

  const matchedIncoming = new Set<string>();
  const changes: SchemaDiffItem[] = [];
  const selectExprs: string[] = [];

  for (const baseCol of baseline.columns) {
    const exact = incomingByLower.get(baseCol.name.toLowerCase());
    if (exact) {
      matchedIncoming.add(exact.name.toLowerCase());
      if (exact.bqType !== baseCol.bqType) {
        const expr = buildBigQueryCastExpression(exact, baseCol);
        selectExprs.push(`  ${expr}`);
        changes.push({
          kind: 'retyped',
          breaking: true,
          baselineColumn: baseCol.name,
          incomingColumn: exact.name,
          baselineType: baseCol.bqType,
          incomingType: exact.bqType,
          reason: `Column \`${baseCol.name}\` changed type from ${baseCol.bqType} to ${exact.bqType} (sample: "${exact.sampleValues[0] ?? ''}"). Direct BigQuery load will fail without casting.`,
          bigqueryFixExpr: expr,
        });
      } else {
        selectExprs.push(`  \`${sanitizeSqlIdentifier(baseCol.name)}\``);
        changes.push({
          kind: 'unchanged',
          breaking: false,
          baselineColumn: baseCol.name,
          incomingColumn: exact.name,
          baselineType: baseCol.bqType,
          incomingType: exact.bqType,
          reason: 'Matches BigQuery baseline column name and type.',
        });
      }
      continue;
    }

    const aliases = KNOWN_ALIASES[baseCol.name] ?? [];
    const matchedAlias = aliases
      .map((a) => incomingByLower.get(a.toLowerCase()))
      .find((col): col is ColumnSchema => Boolean(col && !matchedIncoming.has(col.name.toLowerCase())));

    if (matchedAlias) {
      matchedIncoming.add(matchedAlias.name.toLowerCase());
      const typeChanged = matchedAlias.bqType !== baseCol.bqType;
      const unitChanged =
        (baseCol.name.endsWith('_paise') && !matchedAlias.name.endsWith('_paise')) ||
        (!baseCol.name.endsWith('_paise') && matchedAlias.name.endsWith('_paise'));
      const expr = buildBigQueryCastExpression(matchedAlias, baseCol);
      selectExprs.push(`  ${expr}`);

      changes.push({
        kind: 'renamed',
        breaking: true,
        baselineColumn: baseCol.name,
        incomingColumn: matchedAlias.name,
        baselineType: baseCol.bqType,
        incomingType: matchedAlias.bqType,
        reason: unitChanged
          ? `Breaking rename + unit/type shift: \`${baseCol.name}\` (${baseCol.bqType}) became \`${matchedAlias.name}\` (${matchedAlias.bqType}, sample "${matchedAlias.sampleValues[0] ?? ''}"). Loading raw values causes 100x corruption or BigQuery schema rejection.`
          : typeChanged
          ? `Breaking rename + retype: \`${baseCol.name}\` (${baseCol.bqType}) became \`${matchedAlias.name}\` (${matchedAlias.bqType}).`
          : `Breaking column rename: \`${baseCol.name}\` was renamed to \`${matchedAlias.name}\`. Downstream BigQuery SQL queries referencing \`${baseCol.name}\` will break.`,
        bigqueryFixExpr: expr,
      });
      continue;
    }

    const isBreakingMissing = !baseCol.nullable;
    selectExprs.push(`  CAST(NULL AS ${baseCol.bqType}) AS \`${sanitizeSqlIdentifier(baseCol.name)}\``);
    changes.push({
      kind: 'missing_required',
      breaking: isBreakingMissing,
      baselineColumn: baseCol.name,
      baselineType: baseCol.bqType,
      reason: isBreakingMissing
        ? `Required baseline column \`${baseCol.name}\` (${baseCol.bqType}) is missing from the incoming export.`
        : `Optional column \`${baseCol.name}\` is absent in this export (nullable in BigQuery).`,
    });
  }

  for (const incCol of incomingColumns) {
    if (!matchedIncoming.has(incCol.name.toLowerCase())) {
      changes.push({
        kind: 'added',
        breaking: false,
        incomingColumn: incCol.name,
        incomingType: incCol.bqType,
        reason: `New non-breaking column \`${incCol.name}\` (${incCol.bqType}) detected. Safe with BigQuery --schema_update_option=ALLOW_FIELD_ADDITION.`,
      });
    }
  }

  const breakingCount = changes.filter((c) => c.breaking).length;
  const nonBreakingCount = changes.filter((c) => !c.breaking && c.kind !== 'unchanged').length;

  const safeLoadSql = [
    `-- Ledgerwatch Safe Staging View (maps drifted export into ${baseline.name})`,
    `CREATE OR REPLACE VIEW \`${safeDataset}.v_settlements_normalized\` AS`,
    'SELECT',
    selectExprs.join(',\n'),
    `FROM \`${safeDataset}.raw_gateway_staging\`;`,
  ].join('\n');

  return {
    baselineId: baseline.id,
    baselineName: baseline.name,
    hasBreakingChanges: breakingCount > 0,
    breakingCount,
    nonBreakingCount,
    incomingColumns,
    baselineColumns: baseline.columns,
    changes,
    safeLoadSql,
  };
}
