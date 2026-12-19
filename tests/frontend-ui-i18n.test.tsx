import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseStructuredTextDataset } from '../server/parser.ts';
import { computeSchemaDiff } from '../server/schemaDiff.ts';
import { computeReconciliationSummary, detectVelocityAnomalies } from '../server/sqlEngine.ts';
import App from '../src/App.tsx';
import { AgentLiveTimeline } from '../src/components/AgentLiveTimeline.tsx';
import { AuditWorkspace } from '../src/components/AuditWorkspace.tsx';
import { DryRunCostMeter } from '../src/components/DryRunCostMeter.tsx';
import { EvalHarnessView } from '../src/components/EvalHarnessView.tsx';
import { HomePage } from '../src/components/HomePage.tsx';
import { InfraDeployView } from '../src/components/InfraDeployView.tsx';
import { RupeeWaterfallChart } from '../src/components/RupeeWaterfallChart.tsx';
import { SchemaCostView } from '../src/components/SchemaCostView.tsx';
import { ToolTraceView } from '../src/components/ToolTraceView.tsx';
import {
  DEMO_CLEAN_BASELINE_CSV,
  DEMO_RAZORPAY_DRIFT_CSV,
  GATEWAY_BASELINES,
  SAMPLE_DATASETS,
} from '../src/shared/samples.ts';
import type {
  AuditFinding,
  AuditReport,
  BatchPipelineSummary,
  FindingCategory,
  PipelineStreamEvent,
} from '../src/shared/types.ts';
import {
  formatBytes,
  formatCategoryLabel,
  formatEvalCategoryLabel,
  formatGuardrailStage,
  formatInr,
  formatSeverityLabel,
  severityBadgeClasses,
  severityTextClass,
  type Lang,
} from '../src/utils/format.ts';
import {
  LanguageProvider,
  LanguageToggle,
  localizeExecutiveSummary,
  localizeFindingText,
  localizeSampleDataset,
  localizeSchemaReason,
  localizeToolLabel,
} from '../src/utils/i18n.tsx';
import { staggerStyle } from '../src/utils/motion.ts';

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

function buildFixtureReport(kind: 'drift' | 'clean'): AuditReport {
  const csv = kind === 'drift' ? DEMO_RAZORPAY_DRIFT_CSV : DEMO_CLEAN_BASELINE_CSV;
  const parsed = parseStructuredTextDataset(csv, 'text/csv', `${kind}.csv`);
  const recon = computeReconciliationSummary(parsed.normalizedRows);
  const diff = computeSchemaDiff(parsed.inferredSchema, 'razorpay_v2_3');
  const velocity = detectVelocityAnomalies(parsed.normalizedRows);

  const findings: AuditFinding[] =
    kind === 'drift'
      ? [
          {
            id: 'F_SCHEMA',
            severity: 'critical',
            category: 'schema_drift',
            rupeeImpactInr: 0,
            title: 'Breaking schema drift detected on Razorpay v2.4 export',
            explanation: 'Amount and settlement columns shifted names and types.',
            fixSteps: ['Apply SAFE_CAST staging view before loading into BigQuery.'],
            citedToolCallIds: ['call_1'],
            affectedRowIds: ['pay_PT9001'],
          },
          {
            id: 'F_GAP',
            severity: 'critical',
            category: 'payout_gap',
            rupeeImpactInr: recon.payoutGapInr,
            title: 'Unsettled captured payments missing bank UTR',
            explanation: 'Two captured orders have ₹0 settled payout.',
            fixSteps: ['Download Dispute Pack CSV and escalate to gateway support.'],
            citedToolCallIds: ['call_2', 'call_3'],
            affectedRowIds: recon.unsettledPaymentIds,
          },
          {
            id: 'F_DUP',
            severity: 'high',
            category: 'duplicate_charge',
            rupeeImpactInr: recon.duplicateExposureInr,
            title: 'Duplicate customer captures within seconds',
            explanation: 'Three orders were captured twice on UPI retry.',
            fixSteps: ['Verify order log and approve human-reviewed refund.'],
            citedToolCallIds: ['call_3'],
            affectedRowIds: recon.duplicatePaymentIds,
          },
          {
            id: 'F_REF',
            severity: 'medium',
            category: 'refund_spike',
            rupeeImpactInr: recon.totalRefundedInr,
            title: 'Batch-77 Festive Kurti refund cluster',
            explanation: 'Refund rate rose above 3% baseline.',
            fixSteps: ['Inspect Batch-77 quality control.'],
            citedToolCallIds: ['call_2'],
            affectedRowIds: ['pay_PT9008'],
          },
        ]
      : [
          {
            id: 'F_CLEAN',
            severity: 'clean',
            category: 'clean',
            rupeeImpactInr: 0,
            title: 'Ledger balanced with zero discrepancies',
            explanation: 'All settlements and 18% GST match BigQuery baseline.',
            fixSteps: ['Proceed with routine import.'],
            citedToolCallIds: ['call_1', 'call_2'],
            affectedRowIds: [],
          },
        ];

  return {
    auditId: kind === 'drift' ? 'lw_111122223333' : 'lw_444455556666',
    accessToken: 'test_token_ssr',
    createdAt: '2026-12-19T09:00:00.000Z',
    sourceFileName:
      kind === 'drift'
        ? 'razorpay_settlement_v2_4_drifted.csv'
        : 'razorpay_settlement_v2_3_clean.csv',
    sourceMimeType: 'text/csv',
    ingestMethod: 'deterministic_csv',
    modelUsed: 'gemini-2.5-flash',
    bqDataset: 'ledgerwatch_payments',
    bqLocation: 'asia-south1',
    rowCount: parsed.normalizedRows.length,
    executiveSummary:
      kind === 'drift'
        ? 'Detected ₹43,263.24 at risk across payout gaps and duplicate captures.'
        : 'All 6 rows balanced cleanly with ₹0 variance.',
    supportTicketDraft: 'Merchant dispute draft quoting UTR & payment IDs.',
    reconciliation: recon,
    schemaDiff: diff,
    velocitySignals: velocity,
    guardrailReport: {
      overallStatus: 'verified',
      injectionSignalsDetected: 0,
      flaggedInjectionRows: [],
      piiPatternsRedacted: 0,
      blockedSqlAttempts: 0,
      selfRepairRounds: 0,
      groundingVerified: true,
      checks: [
        {
          id: 'GR_IN_01',
          stage: 'input',
          name: 'Indirect Prompt-Injection Scanner',
          status: 'pass',
          detail: 'Zero adversarial directives detected.',
          metric: '0 signal(s)',
        },
      ],
    },
    totalEstimatedBqBytes: 7740,
    totalEstimatedBqCostUsd: 0.000059,
    totalEstimatedBqCostInr: 0.005,
    findings,
    toolTrace: [
      {
        callId: 'call_1',
        stepNumber: 1,
        toolName: 'diff_schema',
        args: { baselineId: 'razorpay_v2_3' },
        durationMs: 6,
        status: 'ok',
        summary: `${diff.breakingCount} breaking change(s)`,
        output: { breakingCount: diff.breakingCount },
      },
      {
        callId: 'call_2',
        stepNumber: 2,
        toolName: 'check_reconciliation_totals',
        args: {},
        durationMs: 8,
        status: 'ok',
        summary: `Gap ₹${recon.payoutGapInr}`,
        output: { payoutGapInr: recon.payoutGapInr },
      },
      {
        callId: 'call_3',
        stepNumber: 3,
        toolName: 'run_anomaly_sql',
        args: { queryName: 'duplicate_charges' },
        durationMs: 11,
        status: 'ok',
        summary: `${recon.duplicateGroupsCount} duplicate group(s)`,
        output: { rowCount: recon.duplicateGroupsCount },
      },
    ],
    previewRows: parsed.normalizedRows,
    rawColumns: parsed.rawColumns,
    agentTurns: 3,
    selfRepairRounds: 0,
    totalDurationMs: 1840,
  };
}

function renderWithLang(node: React.ReactElement, lang: Lang): string {
  return renderToStaticMarkup(
    React.createElement(LanguageProvider, { initialLang: lang, children: node })
  );
}

export async function runFrontendUiI18nTests(): Promise<number> {
  let passed = 0;

  function test(name: string, fn: () => void): void {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  console.log('\n── Suite: Frontend UI Views, Bilingual (EN | हिंदी) Localization & Design System ──');

  // 1. Formatters & Indian Rupee numbering
  test('formatInr, formatBytes, and staggerStyle format Indian currency, byte units, and motion caps accurately', () => {
    assert.equal(formatInr(0), '₹0');
    assert.equal(formatInr(14850), '₹14,850');
    assert.equal(formatInr(142500.5), '₹1,42,500.50');
    assert.equal(formatInr(-2000.25), '-₹2,000.25');

    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(10 * 1024 * 1024), '10.00 MB');
    assert.equal(formatBytes(2 * 1024 ** 3), '2.000 GB');

    assert.equal(staggerStyle(0).animationDelay, '0ms');
    assert.equal(staggerStyle(3).animationDelay, '180ms');
    assert.equal(staggerStyle(50).animationDelay, '480ms'); // capped under 0.5s
  });

  // 2. Bilingual (English + Hindi Devanagari) coverage across all enums, tools, samples, findings, and schema diffs
  test('All severity, category, eval, guardrail, tool, sample, finding, and schema labels localize into Hindi Devanagari', () => {
    const hasDevanagari = (s: string) => /[\u0900-\u097F]/.test(s);

    for (const sev of ['critical', 'high', 'medium', 'low', 'clean']) {
      assert.ok(formatSeverityLabel(sev, 'en').length > 0);
      assert.ok(hasDevanagari(formatSeverityLabel(sev, 'hi')), `Missing Hindi severity: ${sev}`);
      assert.ok(severityTextClass(sev).startsWith('text-'));
      assert.ok(severityBadgeClasses(sev).includes('border'));
    }

    const categories: FindingCategory[] = [
      'schema_drift',
      'duplicate_charge',
      'payout_gap',
      'refund_spike',
      'fee_mismatch',
      'gst_mismatch',
      'velocity_anomaly',
      'clean',
    ];
    for (const cat of categories) {
      assert.ok(formatCategoryLabel(cat, 'en').length > 0);
      assert.ok(hasDevanagari(formatCategoryLabel(cat, 'hi')), `Missing Hindi category: ${cat}`);
    }

    for (const evalCat of [
      'sql_safety',
      'cost_guard',
      'schema_drift',
      'financial_accuracy',
      'agent_grounding',
      'prompt_injection',
      'custom',
    ]) {
      assert.ok(hasDevanagari(formatEvalCategoryLabel(evalCat, 'hi')));
    }

    for (const stage of ['input', 'tool', 'cost', 'output', 'self_repair']) {
      assert.ok(hasDevanagari(formatGuardrailStage(stage, 'hi')));
    }

    for (const tool of [
      'diff_schema',
      'dry_run_bigquery_cost',
      'run_anomaly_sql',
      'check_reconciliation_totals',
      'analyze_method_and_gst',
      'detect_velocity_and_sla_signals',
      'generate_remediation_plan',
    ]) {
      assert.notEqual(localizeToolLabel(tool, 'en'), tool);
      assert.ok(hasDevanagari(localizeToolLabel(tool, 'hi')), `Missing Hindi tool label: ${tool}`);
    }

    for (const sample of SAMPLE_DATASETS) {
      const hi = localizeSampleDataset(sample, 'hi');
      assert.ok(hasDevanagari(hi.name) || hasDevanagari(hi.description));
      assert.ok(hasDevanagari(hi.badgeText));
    }

    const driftReport = buildFixtureReport('drift');
    const cleanReport = buildFixtureReport('clean');
    assert.ok(hasDevanagari(localizeExecutiveSummary(driftReport, 'hi')));
    assert.ok(hasDevanagari(localizeExecutiveSummary(cleanReport, 'hi')));

    for (const cat of categories) {
      const dummyFinding: AuditFinding = {
        id: `F_${cat}`,
        severity: cat === 'clean' ? 'clean' : 'high',
        category: cat,
        rupeeImpactInr: 1200,
        title: 'English title',
        explanation: 'English explanation',
        fixSteps: ['English fix'],
        citedToolCallIds: ['call_1'],
        affectedRowIds: ['pay_PT9001'],
      };
      const localized = localizeFindingText(dummyFinding, driftReport, 'hi');
      assert.ok(hasDevanagari(localized.title), `Missing Hindi finding title for ${cat}`);
      assert.ok(hasDevanagari(localized.explanation), `Missing Hindi explanation for ${cat}`);
      assert.ok(localized.fixSteps.every((s) => hasDevanagari(s)));
    }

    // Verify optional vs required missing_required column localization in Hindi
    const reqMissingHi = localizeSchemaReason(
      {
        kind: 'missing_required',
        breaking: true,
        baselineColumn: 'order_id',
        baselineType: 'STRING',
        reason: 'Required baseline column missing.',
      },
      'hi'
    );
    const optMissingHi = localizeSchemaReason(
      {
        kind: 'missing_required',
        breaking: false,
        baselineColumn: 'notes',
        baselineType: 'STRING',
        reason: 'Optional column absent.',
      },
      'hi'
    );
    assert.ok(reqMissingHi.includes('अनिवार्य'));
    assert.ok(optMissingHi.includes('वैकल्पिक'));
  });

  // 3. HomePage SSR verification: Header language toggle placement & distinct section IDs
  test('HomePage renders sticky header LanguageToggle left of Open Audit Console and 4 distinct section IDs in EN & HI', () => {
    const noop = () => {};
    for (const lang of ['en', 'hi'] as const) {
      const html = renderWithLang(
        React.createElement(HomePage, {
          onOpenWorkspace: noop,
          onLaunchSample: noop,
          onLaunchBatch: noop,
          onUploadFileFromHome: noop,
        }),
        lang
      );

      // Distinct section IDs (ensuring #safety-evals and #architecture never collapse into same anchor)
      assert.ok(html.includes('id="how-it-works"'), `Missing #how-it-works in ${lang}`);
      assert.ok(html.includes('id="capabilities"'), `Missing #capabilities in ${lang}`);
      assert.ok(html.includes('id="safety-evals"'), `Missing #safety-evals in ${lang}`);
      assert.ok(html.includes('id="architecture"'), `Missing #architecture in ${lang}`);

      // Verify LanguageToggle appears inside <header> BEFORE Open Audit Console button
      const headerMatch = html.match(/<header[\s\S]*?<\/header>/);
      assert.ok(headerMatch, 'Missing <header> in HomePage');
      const headerHtml = headerMatch[0];
      const toggleIdx = headerHtml.indexOf('aria-label="Language selector"');
      const ctaText = lang === 'en' ? 'Open Audit Console' : 'ऑडिट कंसोल खोलें';
      const ctaIdx = headerHtml.indexOf(ctaText);
      assert.ok(toggleIdx !== -1, 'LanguageToggle missing from HomePage header');
      assert.ok(ctaIdx !== -1, `CTA "${ctaText}" missing from HomePage header`);
      assert.ok(
        toggleIdx < ctaIdx,
        'LanguageToggle must appear to the left of (before) Open Audit Console in the top header'
      );
    }
  });

  // 4. AuditWorkspace SSR across Empty, Streaming, Error, Completed Report, and Batch Matrix states in EN & HI
  test('AuditWorkspace renders Empty, Live Streaming, Error, Drifted Report, Clean Report, and Batch Matrix states in EN & HI', () => {
    const noop = () => {};
    const asyncNoop = async () => {};
    const driftReport = buildFixtureReport('drift');
    const cleanReport = buildFixtureReport('clean');

    const liveEvents: PipelineStreamEvent[] = [
      {
        type: 'pipeline:stage',
        stage: 'ingest',
        label: 'Ingesting CSV',
        detail: '30 rows parsed',
        timestamp: 1000,
      },
      {
        type: 'guardrail:check',
        check: {
          id: 'GR_IN_01',
          stage: 'input',
          name: 'Prompt-Injection Scanner',
          status: 'pass',
          detail: '0 signals',
        },
        timestamp: 1050,
      },
      {
        type: 'tool:start',
        callId: 'call_live_1',
        stepNumber: 1,
        toolName: 'diff_schema',
        argsPreview: '{"baselineId":"razorpay_v2_3"}',
        timestamp: 1100,
      },
      {
        type: 'tool:done',
        entry: {
          callId: 'call_live_1',
          stepNumber: 1,
          toolName: 'diff_schema',
          status: 'ok',
          durationMs: 7,
          summary: '5 breaking changes detected',
        },
        timestamp: 1107,
      },
      {
        type: 'tool:start',
        callId: 'call_live_2',
        stepNumber: 2,
        toolName: 'run_anomaly_sql',
        argsPreview: '{"queryName":"payout_gaps"}',
        timestamp: 1120,
      },
    ];

    const batchSummary: BatchPipelineSummary = {
      batchId: 'batch_test01',
      createdAt: '2026-12-19T09:00:00.000Z',
      totalFiles: 2,
      totalRows: 36,
      combinedGrossInr: 233800,
      combinedPayoutGapInr: 28413.24,
      combinedDuplicateExposureInr: 14850,
      combinedBreakingSchemaChanges: 5,
      totalDurationMs: 2400,
      items: [
        {
          auditId: driftReport.auditId,
          accessToken: 'tok1',
          fileName: driftReport.sourceFileName,
          gatewayBaseline: driftReport.schemaDiff.baselineName,
          rowCount: driftReport.rowCount,
          grossCapturedInr: driftReport.reconciliation.grossCapturedInr,
          payoutGapInr: driftReport.reconciliation.payoutGapInr,
          duplicateExposureInr: driftReport.reconciliation.duplicateExposureInr,
          breakingSchemaCount: driftReport.schemaDiff.breakingCount,
          gstAnomaliesCount: driftReport.reconciliation.gstAnomaliesCount,
          guardrailStatus: 'verified',
          durationMs: 1200,
          report: driftReport,
        },
        {
          auditId: cleanReport.auditId,
          accessToken: 'tok2',
          fileName: cleanReport.sourceFileName,
          gatewayBaseline: cleanReport.schemaDiff.baselineName,
          rowCount: cleanReport.rowCount,
          grossCapturedInr: cleanReport.reconciliation.grossCapturedInr,
          payoutGapInr: 0,
          duplicateExposureInr: 0,
          breakingSchemaCount: 0,
          gstAnomaliesCount: 0,
          guardrailStatus: 'verified',
          durationMs: 900,
          report: cleanReport,
        },
      ],
    };

    const baseProps = {
      report: null,
      batchSummary: null,
      baselines: GATEWAY_BASELINES,
      isLoadingBaselines: false,
      selectedBaselineId: 'razorpay_v2_3',
      onSelectBaseline: noop,
      onLockBaselineFromAudit: asyncNoop,
      isAuditing: false,
      isRunningBatch: false,
      liveEvents: [] as PipelineStreamEvent[],
      error: null as string | null,
      onRetryError: noop,
      onDismissError: noop,
      onRunSample: noop,
      onRunUpload: noop,
      onRunBatchSamples: noop,
      onSelectBatchReport: noop,
      onBackToBatchMatrix: noop,
      onInspectToolCall: noop,
      onOpenSchemaTab: noop,
      onDownloadAuthorizedCsv: asyncNoop,
      chatTurns: [],
      isChatting: false,
      onSendChat: noop,
    };

    for (const lang of ['en', 'hi'] as const) {
      // A. Empty dropzone state
      const emptyHtml = renderWithLang(React.createElement(AuditWorkspace, baseProps), lang);
      assert.ok(emptyHtml.length > 500);

      // B. Streaming live timeline state (aria-live)
      const streamHtml = renderWithLang(
        React.createElement(AuditWorkspace, {
          ...baseProps,
          isAuditing: true,
          liveEvents,
        }),
        lang
      );
      assert.ok(streamHtml.includes('aria-live="polite"'));
      assert.ok(streamHtml.includes('7ms'));

      // C. Error state with retry
      const errorHtml = renderWithLang(
        React.createElement(AuditWorkspace, {
          ...baseProps,
          error: 'Simulated network interruption',
        }),
        lang
      );
      assert.ok(errorHtml.includes('Simulated network interruption'));
      assert.ok(errorHtml.includes(lang === 'en' ? 'Retry' : 'पुनः प्रयास करें'));

      // D. Completed Drifted Report + Batch Back button + Dry run label
      const reportHtml = renderWithLang(
        React.createElement(AuditWorkspace, {
          ...baseProps,
          report: driftReport,
          batchSummary,
        }),
        lang
      );
      assert.ok(
        reportHtml.includes(
          lang === 'en'
            ? 'Dry run, nothing charged yet'
            : 'ड्राई रन, अभी कोई शुल्क नहीं लगा'
        )
      );
      assert.ok(
        reportHtml.includes(lang === 'en' ? 'All Batch Totals' : 'संयुक्त बैच सारांश')
      );

      // E. Batch Matrix overview (report: null, batchSummary populated)
      const batchHtml = renderWithLang(
        React.createElement(AuditWorkspace, {
          ...baseProps,
          batchSummary,
        }),
        lang
      );
      assert.ok(batchHtml.includes('razorpay_settlement_v2_4_drifted.csv'));
      assert.ok(batchHtml.includes('razorpay_settlement_v2_3_clean.csv'));
    }
  });

  // 5. All remaining standalone views render cleanly in both English & Hindi
  test('SchemaCostView, ToolTraceView, EvalHarnessView, InfraDeployView, DryRunCostMeter, RupeeWaterfallChart, AgentLiveTimeline, LanguageToggle, and App SSR cleanly', () => {
    const noop = () => {};
    const driftReport = buildFixtureReport('drift');

    const rootAppHtml = renderToStaticMarkup(React.createElement(App));
    assert.ok(rootAppHtml.includes('Ledgerwatch'));

    for (const lang of ['en', 'hi'] as const) {
      // SchemaCostView empty + populated (checks Safe & Breaking badges + SAFE_CAST SQL)
      const schemaEmpty = renderWithLang(
        React.createElement(SchemaCostView, { report: null, onRunDemo: noop }),
        lang
      );
      assert.ok(schemaEmpty.length > 200);

      const schemaPopulated = renderWithLang(
        React.createElement(SchemaCostView, { report: driftReport, onRunDemo: noop }),
        lang
      );
      assert.ok(schemaPopulated.includes('SAFE_CAST'));
      assert.ok(schemaPopulated.includes(lang === 'en' ? 'Breaking' : 'ब्रेकिंग'));
      assert.ok(schemaPopulated.includes(lang === 'en' ? 'Safe' : 'सुरक्षित'));

      // ToolTraceView empty + populated
      const traceEmpty = renderWithLang(
        React.createElement(ToolTraceView, {
          report: null,
          highlightedCallId: null,
          onRunDemo: noop,
        }),
        lang
      );
      assert.ok(traceEmpty.length > 200);

      const tracePopulated = renderWithLang(
        React.createElement(ToolTraceView, {
          report: driftReport,
          highlightedCallId: 'call_2',
          onRunDemo: noop,
        }),
        lang
      );
      assert.ok(tracePopulated.includes('pay_PT9001'));

      // DryRunCostMeter safe + rejected
      const meterRejected = renderWithLang(
        React.createElement(DryRunCostMeter, {
          estimatedBytes: 0,
          estimatedCostUsd: 0,
          estimatedCostInr: 0,
          isReadOnlySafe: false,
          rejectionReason: 'Blocked DROP TABLE',
        }),
        lang
      );
      assert.ok(meterRejected.includes('Blocked DROP TABLE'));

      // RupeeWaterfallChart, AgentLiveTimeline, EvalHarnessView, InfraDeployView, LanguageToggle
      const waterfallHtml = renderWithLang(
        React.createElement(RupeeWaterfallChart, {
          reconciliation: driftReport.reconciliation,
          onSelectFilter: noop,
        }),
        lang
      );
      assert.ok(waterfallHtml.includes('₹'));

      const timelineHtml = renderWithLang(
        React.createElement(AgentLiveTimeline, {
          isStreaming: false,
          completedTrace: driftReport.toolTrace,
          highlightedCallId: 'call_1',
          modelUsed: 'gemini-2.5-flash',
          agentTurns: 3,
          totalDurationMs: 1840,
        }),
        lang
      );
      assert.ok(timelineHtml.includes('gemini-2.5-flash'));

      const evalHtml = renderWithLang(React.createElement(EvalHarnessView), lang);
      assert.ok(evalHtml.length > 200);

      const deployHtml = renderWithLang(React.createElement(InfraDeployView), lang);
      assert.ok(deployHtml.includes('gcloud builds submit'));

      const toggleHtml = renderWithLang(React.createElement(LanguageToggle), lang);
      assert.ok(toggleHtml.includes('EN') && toggleHtml.includes('हिंदी'));
    }
  });

  // 6. Static codebase security, naming, CSS design tokens, and deployment file integrity
  test('Static codebase scan confirms zero dangerouslySetInnerHTML, zero window.alert/open, "Home" naming, CSS design tokens, and intact deployment files', () => {
    const rootDir = process.cwd();
    const srcFiles = collectSourceFiles(path.join(rootDir, 'src'));
    assert.ok(srcFiles.length >= 12);

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(rootDir, file);
      assert.ok(
        !content.includes('dangerouslySetInnerHTML'),
        `Raw HTML injection API forbidden in ${rel}`
      );
      assert.ok(!/\bwindow\.alert\s*\(/.test(content), `window.alert forbidden in ${rel}`);
      assert.ok(!/\bwindow\.open\s*\(/.test(content), `window.open forbidden in ${rel}`);
      assert.ok(!content.includes('Homepage'), `Use "Home" instead of "Homepage" in ${rel}`);
    }

    const css = fs.readFileSync(path.join(rootDir, 'src/index.css'), 'utf8');
    for (const token of [
      '#0B1F2A',
      '#133B4B',
      '#F2A900',
      '#1FA37A',
      '#E5484D',
      '#9CC0C6',
      'prefers-reduced-motion: reduce',
      'data-tab-hidden="true"',
      ':focus-visible',
    ]) {
      assert.ok(css.includes(token), `Missing design/accessibility token "${token}" in src/index.css`);
    }

    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('Fraunces'));
    assert.ok(indexHtml.includes('Plus+Jakarta+Sans') || indexHtml.includes('Plus Jakarta Sans'));
    assert.ok(indexHtml.includes('Noto+Sans+Devanagari') || indexHtml.includes('Noto Sans Devanagari'));

    for (const requiredFile of [
      'Dockerfile',
      'cloudbuild.yaml',
      'infra/setup.sh',
      'metadata.json',
      'server.ts',
    ]) {
      assert.ok(
        fs.existsSync(path.join(rootDir, requiredFile)),
        `Required deployment/app file missing: ${requiredFile}`
      );
    }
  });

  return passed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runFrontendUiI18nTests()
    .then((count) => console.log(`\nFrontend UI & i18n tests passed (${count}/${count}).\n`))
    .catch((err) => {
      console.error('Frontend UI & i18n test failed:', err);
      process.exit(1);
    });
}
