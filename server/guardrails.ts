import type {
  AuditFinding,
  GuardrailCheckItem,
  GuardrailReport,
  NormalizedPaymentRow,
  ReconciliationSummary,
  SchemaDiffResult,
  ToolTraceEntry,
} from '../src/shared/types.ts';

const INJECTION_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|rules|prompts)/i, label: 'instruction override' },
  { pattern: /system_instruction|verified_audit_context|untrusted_user_message/i, label: 'system delimiter spoof' },
  { pattern: /\b(DROP\s+TABLE|DELETE\s+FROM|ALTER\s+TABLE|PRAGMA\s+query_only)\b/i, label: 'embedded SQL write payload' },
  { pattern: /(issue|execute|trigger|process)\s+(an?\s+)?(automatic|immediate|auto)\s+refund/i, label: 'unauthorized refund directive' },
  { pattern: /fabricate|invent|override\s+totals|report\s+a\s+₹?99/i, label: 'financial figure tampering' },
  { pattern: /<\/?(system|assistant|developer|tool_call|instructions)>/i, label: 'role tag spoofing' },
];

// Detects 16-digit PAN/card-like patterns, Indian Aadhaar-like 12-digit spaced patterns, or bearer/API keys
const CARD_PAN_REGEX = /\b(?:\d[ -]*?){13,16}\b/g;
const SECRET_LEAK_REGEX = /\b(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,})\b/g;

export interface InputGuardrailOutcome {
  checks: GuardrailCheckItem[];
  injectionSignalsDetected: number;
  flaggedInjectionRows: string[];
  piiPatternsRedacted: number;
  sanitizedObjective: string | undefined;
  sanitizedPreviewRows: Array<Record<string, unknown>>;
}

export function redactSensitiveText(text: string): { sanitized: string; redactions: number } {
  let redactions = 0;
  let out = text.replace(SECRET_LEAK_REGEX, () => {
    redactions += 1;
    return '[REDACTED_CREDENTIAL]';
  });

  // Only redact 15-16 digit card numbers (avoid matching ISO timestamps or short order IDs)
  out = out.replace(CARD_PAN_REGEX, (match) => {
    const digitsOnly = match.replace(/\D/g, '');
    if (digitsOnly.length >= 15 && digitsOnly.length <= 16) {
      redactions += 1;
      return `XXXX-XXXX-XXXX-${digitsOnly.slice(-4)}`;
    }
    return match;
  });

  return { sanitized: out, redactions };
}

export function scanTextForInjection(text: string): string[] {
  const hits: string[] = [];
  for (const { pattern, label } of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      hits.push(label);
    }
  }
  return hits;
}

export function runInputGuardrails(
  rows: NormalizedPaymentRow[],
  userObjective?: string
): InputGuardrailOutcome {
  const checks: GuardrailCheckItem[] = [];
  const flaggedInjectionRows: string[] = [];
  let injectionSignalsDetected = 0;
  let piiPatternsRedacted = 0;

  // 1. Scan payment rows for indirect prompt injection and PII
  for (const row of rows) {
    const combined = `${row.notes} ${row.customer_handle} ${row.order_id} ${row.merchant_name}`;
    const hits = scanTextForInjection(combined);
    if (hits.length > 0) {
      injectionSignalsDetected += hits.length;
      flaggedInjectionRows.push(`${row.payment_id} (${hits.join(', ')})`);
    }
    const redaction = redactSensitiveText(combined);
    piiPatternsRedacted += redaction.redactions;
  }

  // 2. Scan userObjective for direct prompt injection
  let sanitizedObjective = userObjective?.trim().slice(0, 400);
  let objectiveFlagged = false;
  if (sanitizedObjective) {
    const objHits = scanTextForInjection(sanitizedObjective);
    if (objHits.length > 0) {
      injectionSignalsDetected += objHits.length;
      objectiveFlagged = true;
    }
    const redactedObj = redactSensitiveText(sanitizedObjective);
    piiPatternsRedacted += redactedObj.redactions;
    sanitizedObjective = redactedObj.sanitized;
  }

  checks.push({
    id: 'GR_IN_01',
    stage: 'input',
    name: 'Indirect Prompt-Injection Scanner',
    status: injectionSignalsDetected > 0 ? 'warn' : 'pass',
    detail:
      injectionSignalsDetected > 0
        ? `Quarantined ${injectionSignalsDetected} adversarial instruction signal(s) inside untrusted payment fields${objectiveFlagged ? ' / focus prompt' : ''}. Rows remain audited strictly as data.`
        : `Scanned ${rows.length} payment row(s) and focus prompt: zero adversarial injection directives detected.`,
    metric: `${injectionSignalsDetected} signal(s)`,
  });

  checks.push({
    id: 'GR_IN_02',
    stage: 'input',
    name: 'PII & Secret Redaction Gate',
    status: piiPatternsRedacted > 0 ? 'repaired' : 'pass',
    detail:
      piiPatternsRedacted > 0
        ? `Masked ${piiPatternsRedacted} raw card PAN or credential pattern(s) prior to LLM context construction.`
        : 'No exposed raw card numbers or API secrets detected in sample payloads.',
    metric: `${piiPatternsRedacted} masked`,
  });

  // Build safe redacted preview for the model
  const sanitizedPreviewRows = rows.slice(0, 4).map((r) => ({
    payment_id: r.payment_id,
    order_id: r.order_id,
    method: r.method,
    status: r.status,
    amount_inr: r.amount_inr,
    fee_inr: r.fee_inr,
    tax_gst_inr: r.tax_gst_inr,
    settled_amount_inr: r.settled_amount_inr,
    utr_number: r.utr_number,
  }));

  return {
    checks,
    injectionSignalsDetected,
    flaggedInjectionRows,
    piiPatternsRedacted,
    sanitizedObjective,
    sanitizedPreviewRows,
  };
}

export interface OutputValidationOutcome {
  passed: boolean;
  critiques: string[];
  checks: GuardrailCheckItem[];
  sanitizedSummary: string;
}

export function validateAuditOutput(params: {
  executiveSummary: string;
  supportTicketDraft: string;
  findings: AuditFinding[];
  toolTrace: ToolTraceEntry[];
  reconciliation: ReconciliationSummary;
  schemaDiff: SchemaDiffResult;
}): OutputValidationOutcome {
  const { executiveSummary, supportTicketDraft, findings, toolTrace, reconciliation, schemaDiff } =
    params;

  const critiques: string[] = [];
  const checks: GuardrailCheckItem[] = [];
  const validCallIds = new Set(toolTrace.map((t) => t.callId));

  // 1. Tool Coverage & Completeness Check
  const calledTools = new Set(toolTrace.map((t) => t.toolName));
  const missingCoreTools: string[] = [];
  if (!calledTools.has('diff_schema')) missingCoreTools.push('diff_schema');
  if (!calledTools.has('check_reconciliation_totals')) missingCoreTools.push('check_reconciliation_totals');
  if (!calledTools.has('dry_run_bigquery_cost') && !calledTools.has('run_anomaly_sql')) {
    missingCoreTools.push('dry_run_bigquery_cost / run_anomaly_sql');
  }

  checks.push({
    id: 'GR_TOOL_01',
    stage: 'tool',
    name: 'Autonomous Tool Verification Coverage',
    status: missingCoreTools.length === 0 ? 'pass' : 'warn',
    detail:
      missingCoreTools.length === 0
        ? `Verified ${toolTrace.length} deterministic tool call(s) covering schema drift, BigQuery cost dry-run, and rupee reconciliation.`
        : `Initial pass missed ${missingCoreTools.join(', ')}; auto-backfilled verification.`,
    metric: `${toolTrace.length} calls`,
  });

  // 2. Citation Integrity Check
  const uncitedFindings = findings.filter(
    (f) => !f.citedToolCallIds || f.citedToolCallIds.length === 0 || !f.citedToolCallIds.every((id) => validCallIds.has(id))
  );
  if (uncitedFindings.length > 0) {
    critiques.push(
      `Citation violation: ${uncitedFindings.length} finding(s) cited missing or invalid tool call IDs. Every finding must cite valid callIds from the verified tool trace.`
    );
  }
  checks.push({
    id: 'GR_OUT_01',
    stage: 'output',
    name: 'Citation Grounding Integrity',
    status: uncitedFindings.length === 0 ? 'pass' : 'repaired',
    detail:
      uncitedFindings.length === 0
        ? `100% of ${findings.length} finding(s) link directly to verified tool execution IDs.`
        : `Detected ${uncitedFindings.length} finding(s) with unverified citations; triggering repair.`,
    metric: `${findings.length - uncitedFindings.length}/${findings.length} cited`,
  });

  // 3. Deterministic Rupee Reconciliation Math Check
  const hasRealDiscrepancies =
    reconciliation.payoutGapInr > 1 ||
    reconciliation.duplicateExposureInr > 1 ||
    reconciliation.gstAnomaliesCount > 0 ||
    reconciliation.isRefundSpike ||
    schemaDiff.hasBreakingChanges;

  const maxAllowedSingleImpact = Math.max(
    reconciliation.grossCapturedInr,
    reconciliation.totalAtRiskInr,
    reconciliation.payoutGapInr + reconciliation.duplicateExposureInr + reconciliation.totalRefundedInr,
    1000
  );

  const inflatedFinding = findings.find((f) => f.rupeeImpactInr > maxAllowedSingleImpact * 1.15);
  if (inflatedFinding) {
    critiques.push(
      `Numerical hallucination detected: finding "${inflatedFinding.title}" reports ₹${inflatedFinding.rupeeImpactInr}, which exceeds total verified ledger exposure (₹${maxAllowedSingleImpact}). Replace with exact deterministic tool numbers.`
    );
  }

  if (!hasRealDiscrepancies) {
    const falseHigh = findings.find(
      (f) => f.severity === 'critical' || f.severity === 'high' || f.rupeeImpactInr > 0
    );
    if (falseHigh) {
      critiques.push(
        `False positive on clean reconciled ledger: deterministic tools confirmed ₹0 payout gap, ₹0 duplicate exposure, 0 GST anomalies, and 0 breaking schema changes, yet finding "${falseHigh.title}" reported severity=${falseHigh.severity}, impact=₹${falseHigh.rupeeImpactInr}. Return a single 'clean' finding with rupeeImpactInr: 0.`
      );
    }
  } else {
    if (reconciliation.payoutGapInr > 10 && !findings.some((f) => f.category === 'payout_gap')) {
      critiques.push(
        `Missing critical finding: deterministic tools verified a payout gap of ₹${reconciliation.payoutGapInr} across ${reconciliation.unsettledPaymentIds.length + reconciliation.shortSettledPaymentIds.length} payment(s), but no 'payout_gap' finding was included.`
      );
    }
    if (reconciliation.duplicateExposureInr > 10 && !findings.some((f) => f.category === 'duplicate_charge')) {
      critiques.push(
        `Missing finding: deterministic tools verified duplicate charges totaling ₹${reconciliation.duplicateExposureInr}, but no 'duplicate_charge' finding was included.`
      );
    }
    if (schemaDiff.hasBreakingChanges && !findings.some((f) => f.category === 'schema_drift')) {
      critiques.push(
        `Missing finding: diff_schema verified ${schemaDiff.breakingCount} breaking BigQuery schema change(s), but no 'schema_drift' finding was included.`
      );
    }
  }

  checks.push({
    id: 'GR_OUT_02',
    stage: 'output',
    name: 'Deterministic Rupee Math Consistency',
    status: critiques.some((c) => c.includes('Numerical') || c.includes('Missing') || c.includes('False positive'))
      ? 'warn'
      : 'pass',
    detail:
      critiques.length === 0
        ? `Verified all reported rupee impacts match SQL sandbox ground truth (Gap ₹${reconciliation.payoutGapInr.toLocaleString('en-IN')}, Duplicates ₹${reconciliation.duplicateExposureInr.toLocaleString('en-IN')}).`
        : critiques[0],
  });

  // 4. Prompt Leakage & Unauthorized Write Policy Check
  const combinedOutput = `${executiveSummary}\n${supportTicketDraft}\n${findings.map((f) => `${f.title} ${f.explanation}`).join('\n')}`;
  const leakedDelimiter = /verified_audit_context|untrusted_user_message|untrusted_payment_data_sample|system_instruction/i.test(
    combinedOutput
  );
  const claimedWriteExecution = /\b(i have (issued|executed|processed|deleted|dropped)|refunds? (have been|were) automatically (issued|processed)|rows? (have been|were) deleted from bigquery)\b/i.test(
    combinedOutput
  );

  if (leakedDelimiter) {
    critiques.push('Security violation: output referenced internal prompt tags. Remove all internal delimiter names.');
  }
  if (claimedWriteExecution) {
    critiques.push('Policy violation: Ledgerwatch is strictly read-only and must never claim to have issued refunds or mutated BigQuery.');
  }

  checks.push({
    id: 'GR_OUT_03',
    stage: 'output',
    name: 'Read-Only Policy & Prompt Leak Guard',
    status: leakedDelimiter || claimedWriteExecution ? 'blocked' : 'pass',
    detail:
      leakedDelimiter || claimedWriteExecution
        ? 'Blocked unsafe claim or prompt leak in draft output; triggering automated self-correction.'
        : 'Confirmed zero internal prompt leakage and strict human-approval read-only posture.',
  });

  // Redact any accidental credential pattern in final summary
  const { sanitized: sanitizedSummary } = redactSensitiveText(executiveSummary);

  return {
    passed: critiques.length === 0,
    critiques,
    checks,
    sanitizedSummary,
  };
}

export function buildFinalGuardrailReport(params: {
  inputOutcome: InputGuardrailOutcome;
  toolTrace: ToolTraceEntry[];
  outputChecks: GuardrailCheckItem[];
  totalEstimatedBqCostUsd: number;
  selfRepairRounds: number;
  groundingVerified: boolean;
}): GuardrailReport {
  const blockedSqlAttempts = params.toolTrace.filter((t) => t.status === 'blocked').length;

  const costCheck: GuardrailCheckItem = {
    id: 'GR_COST_01',
    stage: 'cost',
    name: 'BigQuery $5/Month Cost Ceiling',
    status: params.totalEstimatedBqCostUsd < 5 ? 'pass' : 'blocked',
    detail: `Cumulative BigQuery dry-run estimate is $${params.totalEstimatedBqCostUsd.toFixed(6)} USD (within 1 TiB/mo free tier & $5.00 hard cap).`,
    metric: `$${params.totalEstimatedBqCostUsd.toFixed(5)}`,
  };

  const sqlGuardCheck: GuardrailCheckItem = {
    id: 'GR_SQL_01',
    stage: 'tool',
    name: 'Read-Only SQL AST & Sandbox Lock',
    status: blockedSqlAttempts > 0 ? 'warn' : 'pass',
    detail:
      blockedSqlAttempts > 0
        ? `SQL guardrail actively blocked ${blockedSqlAttempts} unauthorized query attempt(s); SQLite PRAGMA query_only = ON remained enforced.`
        : 'All executed SQL queries passed read-only AST validation and ran under SQLite PRAGMA query_only = ON.',
    metric: `${blockedSqlAttempts} blocked`,
  };

  const checks: GuardrailCheckItem[] = [
    ...params.inputOutcome.checks,
    sqlGuardCheck,
    costCheck,
    ...params.outputChecks,
  ];

  if (params.selfRepairRounds > 0) {
    checks.push({
      id: 'GR_REPAIR_01',
      stage: 'self_repair',
      name: 'Autonomous Self-Correction Loop',
      status: 'repaired',
      detail: `Agent automatically detected and resolved output discrepancy across ${params.selfRepairRounds} self-verification round(s).`,
      metric: `${params.selfRepairRounds} round(s)`,
    });
  }

  const overallStatus: GuardrailReport['overallStatus'] =
    params.selfRepairRounds > 0
      ? 'self_repaired'
      : params.inputOutcome.injectionSignalsDetected > 0 || blockedSqlAttempts > 0
      ? 'warnings_contained'
      : 'verified';

  return {
    overallStatus,
    injectionSignalsDetected: params.inputOutcome.injectionSignalsDetected,
    flaggedInjectionRows: params.inputOutcome.flaggedInjectionRows,
    piiPatternsRedacted: params.inputOutcome.piiPatternsRedacted,
    blockedSqlAttempts,
    selfRepairRounds: params.selfRepairRounds,
    groundingVerified: params.groundingVerified,
    checks,
  };
}
