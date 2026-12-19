import type { ColumnSchema, NormalizedPaymentRow } from '../src/shared/types.ts';

export interface ParsedDataset {
  rawColumns: string[];
  rawRows: Array<Record<string, unknown>>;
  inferredSchema: ColumnSchema[];
  normalizedRows: NormalizedPaymentRow[];
}

export function parseCsv(text: string): Array<Record<string, string>> {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentField.trim());
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        currentRow.push(currentField.trim());
        rows.push(currentRow);
        currentRow = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim()).filter(Boolean);
  const records: Array<Record<string, string>> = [];

  for (let r = 1; r < rows.length; r++) {
    const line = rows[r];
    if (line.every((cell) => cell === '')) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = line[c] ?? '';
    }
    records.push(obj);
  }

  return records;
}

export function parseJsonRecords(text: string): Array<Record<string, unknown>> {
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) {
    return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const candidateKey = ['items', 'rows', 'transactions', 'payments', 'data', 'settlements'].find((k) =>
      Array.isArray(obj[k])
    );
    if (candidateKey && Array.isArray(obj[candidateKey])) {
      return (obj[candidateKey] as unknown[]).filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object')
      );
    }
    return [obj];
  }
  return [];
}

function isIsoTimestamp(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(val);
}

export function inferBigQuerySchema(
  rows: Array<Record<string, unknown>>,
  fromJson: boolean
): ColumnSchema[] {
  if (rows.length === 0) return [];
  const colNames = Array.from(
    new Set(rows.flatMap((row) => Object.keys(row)))
  );

  return colNames.map((name) => {
    const values = rows.map((r) => r[name]);
    const nonEmpty = values.filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
    const nullable = nonEmpty.length < values.length;
    const sampleValues = nonEmpty.slice(0, 3).map((v) => String(v));

    if (nonEmpty.length === 0) {
      return { name, bqType: 'STRING', nullable: true, sampleValues: [] };
    }

    // In JSON, explicit string values (e.g., fee_paise: "10800") are STRING in BigQuery loads!
    if (fromJson) {
      const hasExplicitString = nonEmpty.some((v) => typeof v === 'string');
      if (hasExplicitString) {
        if (nonEmpty.every((v) => typeof v === 'string' && isIsoTimestamp(v.trim()))) {
          return { name, bqType: 'TIMESTAMP', nullable, sampleValues };
        }
        return { name, bqType: 'STRING', nullable, sampleValues };
      }
      if (nonEmpty.every((v) => typeof v === 'boolean')) {
        return { name, bqType: 'BOOL', nullable, sampleValues };
      }
      if (nonEmpty.every((v) => typeof v === 'number' && Number.isInteger(v))) {
        return { name, bqType: 'INT64', nullable, sampleValues };
      }
      if (nonEmpty.every((v) => typeof v === 'number')) {
        return { name, bqType: 'FLOAT64', nullable, sampleValues };
      }
      return { name, bqType: 'STRING', nullable, sampleValues };
    }

    // CSV inference
    const strVals = nonEmpty.map((v) => String(v).trim());
    if (strVals.every((s) => s === 'true' || s === 'false')) {
      return { name, bqType: 'BOOL', nullable, sampleValues };
    }
    if (strVals.every((s) => isIsoTimestamp(s))) {
      return { name, bqType: 'TIMESTAMP', nullable, sampleValues };
    }
    if (strVals.every((s) => /^-?\d+$/.test(s))) {
      return { name, bqType: 'INT64', nullable, sampleValues };
    }
    if (strVals.every((s) => /^-?\d+\.\d+$/.test(s) || /^-?\d+$/.test(s))) {
      return { name, bqType: 'FLOAT64', nullable, sampleValues };
    }
    return { name, bqType: 'STRING', nullable, sampleValues };
  });
}

function parseMoneyNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw === null || raw === undefined) return 0;
  const cleaned = String(raw)
    .replace(/[₹$€£,\s]/g, '')
    .replace(/INR/gi, '')
    .trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function pickField(row: Record<string, unknown>, candidates: string[]): { key: string | null; value: unknown } {
  const lowerMap = new Map<string, string>();
  for (const key of Object.keys(row)) {
    lowerMap.set(key.toLowerCase().trim(), key);
  }
  for (const candidate of candidates) {
    const found = lowerMap.get(candidate.toLowerCase());
    if (found !== undefined) {
      return { key: found, value: row[found] };
    }
  }
  return { key: null, value: undefined };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizePaymentRows(rawRows: Array<Record<string, unknown>>): NormalizedPaymentRow[] {
  return rawRows.map((row, idx) => {
    const paymentIdPick = pickField(row, ['payment_id', 'txn_id', 'transaction_id', 'id', 'razorpay_payment_id']);
    const orderIdPick = pickField(row, ['order_id', 'merchant_order_id', 'invoice_id', 'ref_id']);
    const merchantPick = pickField(row, ['merchant_name', 'merchant', 'store_name']);
    const customerPick = pickField(row, ['customer_handle', 'vpa', 'upi_id', 'customer_email', 'email', 'customer']);
    const methodPick = pickField(row, ['method', 'payment_method', 'mode', 'channel']);
    const statusPick = pickField(row, ['status', 'txn_status', 'payment_status', 'state']);

    const amountPick = pickField(row, [
      'amount_paise',
      'amount_inr',
      'txn_amount',
      'gross_amount',
      'amount',
      'total_amount',
    ]);
    const feePick = pickField(row, ['fee_paise', 'fee_inr', 'gateway_fee', 'mdr_fee', 'fee']);
    const taxPick = pickField(row, ['tax_paise', 'tax_gst_inr', 'gst_inr', 'fee_gst', 'tax']);
    const settledPick = pickField(row, [
      'settled_amount_paise',
      'settled_inr',
      'settled_amount',
      'payout_amount',
      'credit_amount',
      'net_settled',
    ]);

    const createdPick = pickField(row, ['created_at', 'txn_date', 'payment_date', 'timestamp', 'date']);
    const settledAtPick = pickField(row, ['settled_at', 'settlement_ts', 'settlement_date', 'payout_date']);
    const utrPick = pickField(row, ['utr_number', 'bank_utr', 'utr', 'settlement_utr', 'rrn']);
    const notesPick = pickField(row, ['notes', 'description', 'narration', 'item', 'remarks']);

    const isAmountPaise = amountPick.key?.toLowerCase().includes('paise') ?? false;
    const isFeePaise = feePick.key?.toLowerCase().includes('paise') ?? false;
    const isTaxPaise = taxPick.key?.toLowerCase().includes('paise') ?? false;
    const isSettledPaise = settledPick.key?.toLowerCase().includes('paise') ?? false;

    const amountInr = round2(parseMoneyNumber(amountPick.value) / (isAmountPaise ? 100 : 1));
    const feeInr = round2(parseMoneyNumber(feePick.value) / (isFeePaise ? 100 : 1));
    const taxGstInr = round2(parseMoneyNumber(taxPick.value) / (isTaxPaise ? 100 : 1));
    const status = String(statusPick.value ?? 'captured').trim().toLowerCase();

    const expectedNet =
      status === 'captured' ? round2(Math.max(0, amountInr - feeInr - taxGstInr)) : 0;

    let settledAmountInr = round2(parseMoneyNumber(settledPick.value) / (isSettledPaise ? 100 : 1));
    if (settledPick.key === null && status === 'captured') {
      settledAmountInr = expectedNet;
    }

    const rawUtr = utrPick.value !== null && utrPick.value !== undefined ? String(utrPick.value).trim() : '';
    const rawSettledAt =
      settledAtPick.value !== null && settledAtPick.value !== undefined ? String(settledAtPick.value).trim() : '';

    return {
      payment_id: String(paymentIdPick.value ?? `ROW_${idx + 1}`).trim(),
      order_id: String(orderIdPick.value ?? `ORD_${idx + 1}`).trim(),
      merchant_name: String(merchantPick.value ?? 'MSME Merchant').trim(),
      customer_handle: String(customerPick.value ?? '').trim(),
      method: String(methodPick.value ?? 'upi').trim().toLowerCase(),
      status,
      amount_inr: amountInr,
      fee_inr: feeInr,
      tax_gst_inr: taxGstInr,
      net_payout_inr: expectedNet,
      settled_amount_inr: settledAmountInr,
      created_at: String(createdPick.value ?? new Date().toISOString()).trim(),
      settled_at: rawSettledAt || null,
      utr_number: rawUtr || null,
      notes: String(notesPick.value ?? '').trim(),
      raw_index: idx + 1,
    };
  });
}

export function parseStructuredTextDataset(
  content: string,
  mimeType: string,
  fileName: string
): ParsedDataset {
  const isJson =
    mimeType.includes('json') || fileName.toLowerCase().endsWith('.json') || content.trim().startsWith('[') || content.trim().startsWith('{');

  const rawRows = isJson ? parseJsonRecords(content) : parseCsv(content);
  const inferredSchema = inferBigQuerySchema(rawRows, isJson);
  const rawColumns = inferredSchema.map((c) => c.name);
  const normalizedRows = normalizePaymentRows(rawRows);

  return {
    rawColumns,
    rawRows,
    inferredSchema,
    normalizedRows,
  };
}
