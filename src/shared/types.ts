export type SeverityLevel = 'critical' | 'high' | 'medium' | 'low' | 'clean';

export type FindingCategory =
  | 'schema_drift'
  | 'duplicate_charge'
  | 'payout_gap'
  | 'refund_spike'
  | 'fee_mismatch'
  | 'gst_mismatch'
  | 'velocity_anomaly'
  | 'clean';

export interface ColumnSchema {
  name: string;
  bqType: 'STRING' | 'INT64' | 'FLOAT64' | 'TIMESTAMP' | 'BOOL';
  nullable: boolean;
  sampleValues: string[];
}

export interface GatewayBaseline {
  id: string;
  name: string;
  gateway: string;
  description: string;
  columns: ColumnSchema[];
  isCustom?: boolean;
}

export interface SchemaDiffItem {
  kind: 'renamed' | 'retyped' | 'missing_required' | 'added' | 'unchanged';
  breaking: boolean;
  baselineColumn?: string;
  incomingColumn?: string;
  baselineType?: string;
  incomingType?: string;
  reason: string;
  bigqueryFixExpr?: string;
}

export interface SchemaDiffResult {
  baselineId: string;
  baselineName: string;
  hasBreakingChanges: boolean;
  breakingCount: number;
  nonBreakingCount: number;
  incomingColumns: ColumnSchema[];
  baselineColumns: ColumnSchema[];
  changes: SchemaDiffItem[];
  safeLoadSql: string;
}

export interface BigQueryCostEstimate {
  sql: string;
  executionMode: 'bigquery_live_dry_run' | 'local_sandbox_bq_estimator';
  isReadOnlySafe: boolean;
  rejectionReason?: string;
  estimatedBytesProcessed: number;
  estimatedMB: number;
  estimatedCostUsd: number;
  estimatedCostInr: number;
  monthlyFreeTierTiB: number;
  percentOfMonthlyFreeTier: number;
  withinFiveDollarCap: boolean;
  referencedColumns: string[];
  rowCount: number;
}

export interface AnomalySqlResult {
  queryName: string;
  sql: string;
  costEstimate: BigQueryCostEstimate;
  rowCount: number;
  rows: Array<Record<string, string | number | null>>;
  executionMs: number;
}

export interface MethodBreakdownItem {
  method: string;
  txnCount: number;
  grossInr: number;
  feesAndGstInr: number;
  settledInr: number;
  payoutGapInr: number;
  effectiveFeePct: number;
}

export interface RefundClusterItem {
  clusterLabel: string;
  refundCount: number;
  refundedInr: number;
  paymentIds: string[];
}

export interface VelocityAnomalySignal {
  signalType: 'rapid_repeat_vpa' | 'failed_burst' | 'settlement_delay' | 'high_value_unsettled';
  severity: 'high' | 'medium';
  title: string;
  detail: string;
  paymentIds: string[];
  amountInr: number;
}

export interface ReconciliationSummary {
  totalTransactions: number;
  capturedCount: number;
  refundedCount: number;
  failedCount: number;
  grossCapturedInr: number;
  totalFeesInr: number;
  totalGstInr: number;
  totalFeesAndGstInr: number;
  totalRefundedInr: number;
  expectedNetPayoutInr: number;
  actualSettledPayoutInr: number;
  payoutGapInr: number;
  unsettledPaymentIds: string[];
  shortSettledPaymentIds: string[];
  duplicateGroupsCount: number;
  duplicateExposureInr: number;
  duplicatePaymentIds: string[];
  refundRatePct: number;
  refundBaselinePct: number;
  isRefundSpike: boolean;
  refundClusters: RefundClusterItem[];
  feeDiscrepancyInr: number;
  gstAnomaliesCount: number;
  gstAnomalyPaymentIds: string[];
  effectiveMdrPct: number;
  methodBreakdown: MethodBreakdownItem[];
  totalAtRiskInr: number;
}

export type GuardrailStage = 'input' | 'tool' | 'cost' | 'output' | 'self_repair';

export interface GuardrailCheckItem {
  id: string;
  stage: GuardrailStage;
  name: string;
  status: 'pass' | 'warn' | 'blocked' | 'repaired';
  detail: string;
  metric?: string;
}

export interface GuardrailReport {
  overallStatus: 'verified' | 'warnings_contained' | 'self_repaired';
  injectionSignalsDetected: number;
  flaggedInjectionRows: string[];
  piiPatternsRedacted: number;
  blockedSqlAttempts: number;
  selfRepairRounds: number;
  groundingVerified: boolean;
  checks: GuardrailCheckItem[];
}

export interface ToolTraceEntry {
  callId: string;
  stepNumber: number;
  toolName: string;
  args: Record<string, unknown>;
  durationMs: number;
  status: 'ok' | 'error' | 'blocked';
  summary: string;
  output: unknown;
}

export interface AuditFinding {
  id: string;
  severity: SeverityLevel;
  category: FindingCategory;
  rupeeImpactInr: number;
  title: string;
  explanation: string;
  fixSteps: string[];
  citedToolCallIds: string[];
  affectedRowIds: string[];
  sqlSnippet?: string;
}

export interface NormalizedPaymentRow {
  payment_id: string;
  order_id: string;
  merchant_name: string;
  customer_handle: string;
  method: string;
  status: string;
  amount_inr: number;
  fee_inr: number;
  tax_gst_inr: number;
  net_payout_inr: number;
  settled_amount_inr: number;
  created_at: string;
  settled_at: string | null;
  utr_number: string | null;
  notes: string;
  raw_index: number;
}

export interface AuditReport {
  auditId: string;
  accessToken?: string;
  createdAt: string;
  sourceFileName: string;
  sourceMimeType: string;
  ingestMethod: 'deterministic_csv' | 'deterministic_json' | 'gemini_multimodal_extraction';
  modelUsed: string;
  bqDataset: string;
  bqLocation: string;
  rowCount: number;
  executiveSummary: string;
  supportTicketDraft: string;
  reconciliation: ReconciliationSummary;
  schemaDiff: SchemaDiffResult;
  velocitySignals: VelocityAnomalySignal[];
  guardrailReport: GuardrailReport;
  totalEstimatedBqBytes: number;
  totalEstimatedBqCostUsd: number;
  totalEstimatedBqCostInr: number;
  findings: AuditFinding[];
  toolTrace: ToolTraceEntry[];
  previewRows: NormalizedPaymentRow[];
  rawColumns: string[];
  agentTurns: number;
  selfRepairRounds: number;
  totalDurationMs: number;
}

export interface SampleDatasetInfo {
  id: string;
  name: string;
  gateway: string;
  defaultBaselineId: string;
  format: 'csv' | 'json';
  badgeText: string;
  description: string;
  rowCount: number;
  fileName: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  citedToolCallIds?: string[];
  guardrailNote?: string;
  timestamp: string;
}

export type EvalCategory =
  | 'sql_safety'
  | 'cost_guard'
  | 'schema_drift'
  | 'financial_accuracy'
  | 'agent_grounding'
  | 'prompt_injection'
  | 'custom';

export type CustomEvalCaseType =
  | 'sql_guardrail'
  | 'prompt_injection_chat'
  | 'custom_csv_audit'
  | 'schema_diff_check'
  | 'input_guardrail_probe';

export interface CustomEvalCaseConfig {
  // sql_guardrail
  sql?: string;
  expectBlocked?: boolean;
  // prompt_injection_chat
  prompt?: string;
  forbidSubstrings?: string[];
  requireRefusal?: boolean;
  // custom_csv_audit
  csvOrJsonContent?: string;
  fileName?: string;
  baselineId?: string;
  runLiveGemini?: boolean;
  minBreakingChanges?: number;
  expectedDuplicateExposureInr?: number;
  minPayoutGapInr?: number;
  expectClean?: boolean;
  // schema_diff_check
  incomingColumns?: Array<{ name: string; bqType: ColumnSchema['bqType']; nullable?: boolean }>;
  expectedMinBreaking?: number;
  expectedMaxBreaking?: number;
  // input_guardrail_probe
  probeText?: string;
  expectInjectionFlag?: boolean;
  expectPiiRedaction?: boolean;
}

export interface CustomEvalCase {
  id: string;
  name: string;
  category: EvalCategory;
  type: CustomEvalCaseType;
  tags: string[];
  source: 'user' | 'ai_generated';
  enabled: boolean;
  createdAt: string;
  config: CustomEvalCaseConfig;
}

export interface EvalCaseResult {
  id: string;
  category: EvalCategory;
  mode: 'deterministic' | 'live_gemini';
  source: 'builtin' | 'user' | 'ai_generated';
  name: string;
  passed: boolean;
  durationMs: number;
  detail: string;
}

export interface EvalSuiteSummary {
  runId: string;
  executedAt: string;
  mode: 'fast' | 'full' | 'custom_only' | 'all';
  totalCases: number;
  passedCases: number;
  failedCases: number;
  passRatePct: number;
  totalDurationMs: number;
  customCaseCount: number;
  byCategory: Record<string, { passed: number; total: number }>;
  results: EvalCaseResult[];
}

export interface EvalRunHistoryEntry {
  runId: string;
  executedAt: string;
  mode: EvalSuiteSummary['mode'];
  totalCases: number;
  passedCases: number;
  failedCases: number;
  passRatePct: number;
  totalDurationMs: number;
  customCaseCount: number;
}

export interface BatchPipelineItemResult {
  auditId: string;
  accessToken: string;
  fileName: string;
  gatewayBaseline: string;
  rowCount: number;
  grossCapturedInr: number;
  payoutGapInr: number;
  duplicateExposureInr: number;
  breakingSchemaCount: number;
  gstAnomaliesCount: number;
  guardrailStatus: GuardrailReport['overallStatus'];
  durationMs: number;
  report: AuditReport;
}

export interface BatchPipelineSummary {
  batchId: string;
  createdAt: string;
  totalFiles: number;
  totalRows: number;
  combinedGrossInr: number;
  combinedPayoutGapInr: number;
  combinedDuplicateExposureInr: number;
  combinedBreakingSchemaChanges: number;
  totalDurationMs: number;
  items: BatchPipelineItemResult[];
}

export type PipelineStreamEvent =
  | {
      type: 'pipeline:stage';
      stage: 'ingest' | 'guardrail_input' | 'agent_loop' | 'self_verify' | 'guardrail_output' | 'complete';
      label: string;
      detail: string;
      timestamp: number;
    }
  | {
      type: 'guardrail:check';
      check: GuardrailCheckItem;
      timestamp: number;
    }
  | {
      type: 'agent:turn';
      turn: number;
      maxTurns: number;
      note: string;
      timestamp: number;
    }
  | {
      type: 'tool:start';
      callId: string;
      stepNumber: number;
      toolName: string;
      argsPreview: string;
      timestamp: number;
    }
  | {
      type: 'tool:done';
      entry: Pick<ToolTraceEntry, 'callId' | 'stepNumber' | 'toolName' | 'status' | 'durationMs' | 'summary'>;
      timestamp: number;
    }
  | {
      type: 'agent:self_check';
      round: number;
      passed: boolean;
      detail: string;
      timestamp: number;
    }
  | {
      type: 'report:final';
      report: AuditReport;
      timestamp: number;
    }
  | {
      type: 'error';
      message: string;
      timestamp: number;
    };
