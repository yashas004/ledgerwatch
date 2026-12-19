import 'dotenv/config';
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GATEWAY_BASELINES,
  getSampleContent,
  SAMPLE_DATASETS,
} from './src/shared/samples.ts';
import type {
  BatchPipelineItemResult,
  BatchPipelineSummary,
  CustomEvalCase,
  CustomEvalCaseType,
  EvalCategory,
  EvalSuiteSummary,
  GatewayBaseline,
  PipelineStreamEvent,
} from './src/shared/types.ts';
import { answerAuditFollowUp, runLedgerwatchAudit } from './server/agent.ts';
import { resolveBigQueryRuntimeConfig } from './server/bqConfig.ts';
import { generateAdversarialEvalCases, runEvalHarness } from './server/evalHarness.ts';
import {
  createRateLimiter,
  extractRequestToken,
  isValidAuditId,
  isValidEntityId,
  sameOriginMutationGuard,
  sanitizeFileName,
  securityHeadersMiddleware,
  signAuditToken,
  structuredLog,
  verifyAuditToken,
} from './server/security.ts';
import {
  buildDisputePackCsv,
  buildTallyReconciliationCsv,
  dryRunBigQueryCost,
  ReadOnlyPaymentSandbox,
} from './server/sqlEngine.ts';
import { store } from './server/store.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

const aiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  label: 'AI & audit endpoints',
});

const standardRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  label: 'API endpoints',
});

const ALLOWED_MIME_TYPES = new Set([
  'text/csv',
  'text/plain',
  'application/csv',
  'application/vnd.ms-excel',
  'application/json',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const VALID_EVAL_TYPES = new Set<CustomEvalCaseType>([
  'sql_guardrail',
  'prompt_injection_chat',
  'custom_csv_audit',
  'schema_diff_check',
  'input_guardrail_probe',
]);

const VALID_EVAL_CATEGORIES = new Set<EvalCategory>([
  'sql_safety',
  'cost_guard',
  'schema_drift',
  'financial_accuracy',
  'agent_grounding',
  'prompt_injection',
  'custom',
]);

interface NormalizedAuditInput {
  fileName: string;
  mimeType: string;
  textContent?: string;
  base64Content?: string;
  baselineId?: string;
  customBaseline?: GatewayBaseline;
  userObjective?: string;
}

function parseAndValidateAuditPayload(body: Record<string, unknown>):
  | { ok: true; input: NormalizedAuditInput }
  | { ok: false; status: number; error: string } {
  const sampleId = typeof body.sampleId === 'string' ? body.sampleId.trim() : '';
  let baselineId = typeof body.baselineId === 'string' ? body.baselineId.trim() : undefined;
  const userObjective =
    typeof body.userObjective === 'string' ? body.userObjective.trim().slice(0, 400) : undefined;

  let fileName = '';
  let mimeType = '';
  let textContent: string | undefined;
  let base64Content: string | undefined;

  if (sampleId) {
    const sample = getSampleContent(sampleId);
    if (!sample) {
      return { ok: false, status: 400, error: 'Unknown sample dataset ID.' };
    }
    fileName = sample.fileName;
    mimeType = sample.mimeType;
    textContent = sample.content;
    baselineId = baselineId || sample.defaultBaselineId;
  } else {
    fileName = sanitizeFileName(String(body.fileName ?? ''));
    mimeType = String(body.mimeType ?? 'text/csv').trim().toLowerCase();
    textContent = typeof body.textContent === 'string' ? body.textContent : undefined;
    base64Content = typeof body.base64Content === 'string' ? body.base64Content : undefined;

    if (!fileName) {
      return { ok: false, status: 400, error: 'File name is required.' };
    }
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return {
        ok: false,
        status: 400,
        error: `Unsupported file type (${mimeType}). Upload CSV, JSON, PDF, PNG, JPG, or WEBP.`,
      };
    }
    const payloadBytes = (textContent?.length ?? 0) + (base64Content?.length ?? 0);
    if (payloadBytes === 0) {
      return { ok: false, status: 400, error: 'Uploaded file has no content.' };
    }
    if (payloadBytes > 10 * 1024 * 1024) {
      return { ok: false, status: 413, error: 'File exceeds the 10 MB upload limit.' };
    }
  }

  const customBaseline = baselineId ? store.getCustomBaseline(baselineId) : undefined;

  return {
    ok: true,
    input: {
      fileName,
      mimeType,
      textContent,
      base64Content,
      baselineId,
      customBaseline,
      userObjective,
    },
  };
}

function requireVerifiedSession(req: Request, res: Response, auditId: string) {
  if (!isValidAuditId(auditId)) {
    res.status(400).json({ error: 'Invalid audit ID format.' });
    return null;
  }
  const token = extractRequestToken(req);
  if (!verifyAuditToken(auditId, token)) {
    res.status(401).json({
      error: 'Missing or invalid audit access token. Re-run the audit to obtain a verified session token.',
    });
    return null;
  }
  const session = store.getAuditSession(auditId);
  if (!session) {
    res.status(404).json({
      error: 'Audit session expired or not found. Re-run the audit to inspect or query rows.',
    });
    return null;
  }
  return session;
}

async function createServer(): Promise<express.Express> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(securityHeadersMiddleware);
  app.use(sameOriginMutationGuard);
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', async (_req, res) => {
    const bqConfig = await resolveBigQueryRuntimeConfig();
    const customCases = store.listCustomEvalCases();
    res.json({
      status: 'ok',
      service: 'ledgerwatch',
      bigqueryMode:
        bqConfig.projectId && bqConfig.accessToken
          ? 'bigquery_live_dry_run'
          : 'local_sandbox_bq_estimator',
      bqDataset: bqConfig.datasetId,
      bqLocation: bqConfig.location,
      security: {
        signedAuditTokens: true,
        readOnlySqlAstGuard: true,
        csvFormulaNeutralization: true,
        originVerification: true,
      },
      evalLibrary: {
        builtInCases: 20,
        customCases: customCases.length,
        unlimited: true,
      },
    });
  });

  app.get('/api/samples', standardRateLimiter, (_req, res) => {
    res.json({ samples: SAMPLE_DATASETS });
  });

  app.get('/api/samples/:id/download', standardRateLimiter, (req, res) => {
    const sample = getSampleContent(String(req.params.id ?? ''));
    if (!sample) {
      res.status(404).json({ error: 'Sample dataset not found.' });
      return;
    }
    res.setHeader('Content-Type', `${sample.mimeType}; charset=utf-8`);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${sanitizeFileName(sample.fileName)}"`
    );
    res.send(sample.content);
  });

  // --- Gateway Baselines (Built-in + Persistent Custom) ---
  app.get('/api/baselines', standardRateLimiter, (_req, res) => {
    res.json({
      baselines: [...GATEWAY_BASELINES, ...store.listCustomBaselines()],
    });
  });

  app.post('/api/baselines/from-audit', standardRateLimiter, (req, res) => {
    const body = (req.body ?? {}) as { auditId?: string; name?: string };
    const auditId = String(body.auditId ?? '').trim();
    const session = requireVerifiedSession(req, res, auditId);
    if (!session) return;

    const cleanName =
      String(body.name ?? '').trim().slice(0, 80) ||
      `Custom Baseline (${session.report.sourceFileName})`;
    const id = `custom_${auditId.slice(3)}`;
    const baseline: GatewayBaseline = {
      id,
      name: cleanName,
      gateway: 'Custom Locked Schema',
      description: `Locked from ${session.report.sourceFileName} (${session.report.schemaDiff.incomingColumns.length} columns).`,
      columns: session.report.schemaDiff.incomingColumns,
      isCustom: true,
    };
    store.saveCustomBaseline(baseline);
    res.json({
      baseline,
      baselines: [...GATEWAY_BASELINES, ...store.listCustomBaselines()],
    });
  });

  app.delete('/api/baselines/:id', standardRateLimiter, (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id.startsWith('custom_') || !isValidEntityId(id)) {
      res.status(400).json({ error: 'Only custom locked baselines can be deleted.' });
      return;
    }
    const deleted = store.deleteCustomBaseline(id);
    if (!deleted) {
      res.status(404).json({ error: 'Custom baseline not found.' });
      return;
    }
    res.json({
      deleted: true,
      baselines: [...GATEWAY_BASELINES, ...store.listCustomBaselines()],
    });
  });

  // --- Standard Synchronous Audit Endpoint ---
  app.post('/api/audit', aiRateLimiter, async (req, res) => {
    const validated = parseAndValidateAuditPayload((req.body ?? {}) as Record<string, unknown>);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    try {
      const bundle = await runLedgerwatchAudit(validated.input);
      store.saveAuditSession(bundle.report, bundle.normalizedRows);
      const accessToken = signAuditToken(bundle.report.auditId);
      const reportWithToken = { ...bundle.report, accessToken };

      structuredLog('INFO', 'audit_completed', {
        auditId: bundle.report.auditId,
        rows: bundle.report.rowCount,
        toolCalls: bundle.report.toolTrace.length,
        selfRepairs: bundle.report.selfRepairRounds,
        durationMs: bundle.report.totalDurationMs,
      });

      res.json({ report: reportWithToken });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unexpected error while auditing payment file.';
      structuredLog('ERROR', 'audit_failed', { error: message });
      const status =
        message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')
          ? 403
          : message.includes('RESOURCE_EXHAUSTED')
          ? 429
          : 500;
      res.status(status).json({ error: message });
    }
  });

  // --- Real-Time SSE Streaming Autonomous Audit Pipeline ---
  app.post('/api/audit/stream', aiRateLimiter, async (req, res) => {
    const validated = parseAndValidateAuditPayload((req.body ?? {}) as Record<string, unknown>);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (event: PipelineStreamEvent) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      const bundle = await runLedgerwatchAudit(validated.input, sendEvent);
      store.saveAuditSession(bundle.report, bundle.normalizedRows);
      const accessToken = signAuditToken(bundle.report.auditId);
      const reportWithToken = { ...bundle.report, accessToken };

      structuredLog('INFO', 'audit_stream_completed', {
        auditId: bundle.report.auditId,
        rows: bundle.report.rowCount,
        toolCalls: bundle.report.toolTrace.length,
        selfRepairs: bundle.report.selfRepairRounds,
        durationMs: bundle.report.totalDurationMs,
      });

      sendEvent({
        type: 'report:final',
        report: reportWithToken,
        timestamp: Date.now(),
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unexpected error while streaming payment audit.';
      structuredLog('ERROR', 'audit_stream_failed', { error: message });
      sendEvent({
        type: 'error',
        message,
        timestamp: Date.now(),
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // --- Multi-File Cross-Gateway Batch Pipeline ---
  app.post('/api/pipeline/batch', aiRateLimiter, async (req, res) => {
    const startedAt = Date.now();
    const body = (req.body ?? {}) as {
      items?: Array<Record<string, unknown>>;
    };

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Provide at least 1 export item to run the batch pipeline.' });
      return;
    }
    if (rawItems.length > 5) {
      res.status(400).json({ error: 'Batch pipeline accepts up to 5 exports per run.' });
      return;
    }

    const validatedInputs: NormalizedAuditInput[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const v = parseAndValidateAuditPayload(rawItems[i]);
      if (!v.ok) {
        res.status(v.status).json({ error: `Batch item #${i + 1}: ${v.error}` });
        return;
      }
      validatedInputs.push(v.input);
    }

    try {
      const bundles = await Promise.all(
        validatedInputs.map((input) => runLedgerwatchAudit(input))
      );

      const items: BatchPipelineItemResult[] = bundles.map((bundle) => {
        store.saveAuditSession(bundle.report, bundle.normalizedRows);
        const accessToken = signAuditToken(bundle.report.auditId);
        const reportWithToken = { ...bundle.report, accessToken };
        return {
          auditId: bundle.report.auditId,
          accessToken,
          fileName: bundle.report.sourceFileName,
          gatewayBaseline: bundle.report.schemaDiff.baselineName,
          rowCount: bundle.report.rowCount,
          grossCapturedInr: bundle.report.reconciliation.grossCapturedInr,
          payoutGapInr: bundle.report.reconciliation.payoutGapInr,
          duplicateExposureInr: bundle.report.reconciliation.duplicateExposureInr,
          breakingSchemaCount: bundle.report.schemaDiff.breakingCount,
          gstAnomaliesCount: bundle.report.reconciliation.gstAnomaliesCount,
          guardrailStatus: bundle.report.guardrailReport.overallStatus,
          durationMs: bundle.report.totalDurationMs,
          report: reportWithToken,
        };
      });

      const summary: BatchPipelineSummary = {
        batchId: `batch_${crypto.randomBytes(4).toString('hex')}`,
        createdAt: new Date().toISOString(),
        totalFiles: items.length,
        totalRows: items.reduce((s, i) => s + i.rowCount, 0),
        combinedGrossInr: Math.round(items.reduce((s, i) => s + i.grossCapturedInr, 0) * 100) / 100,
        combinedPayoutGapInr: Math.round(items.reduce((s, i) => s + i.payoutGapInr, 0) * 100) / 100,
        combinedDuplicateExposureInr:
          Math.round(items.reduce((s, i) => s + i.duplicateExposureInr, 0) * 100) / 100,
        combinedBreakingSchemaChanges: items.reduce((s, i) => s + i.breakingSchemaCount, 0),
        totalDurationMs: Date.now() - startedAt,
        items,
      };

      store.saveBatchPipeline(summary);
      res.json({ batch: summary });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Batch pipeline failed during execution.';
      res.status(500).json({ error: message });
    }
  });

  // --- Authenticated Exports (CSV Formula-Injection Hardened) ---
  app.get('/api/audit/:id/export/disputes.csv', standardRateLimiter, (req, res) => {
    const session = requireVerifiedSession(req, res, String(req.params.id ?? ''));
    if (!session) return;
    const csv = buildDisputePackCsv(session.normalizedRows, session.report.reconciliation);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ledgerwatch-disputes-${session.report.auditId}.csv"`
    );
    res.send(csv);
  });

  app.get('/api/audit/:id/export/tally.csv', standardRateLimiter, (req, res) => {
    const session = requireVerifiedSession(req, res, String(req.params.id ?? ''));
    if (!session) return;
    const csv = buildTallyReconciliationCsv(
      session.report.sourceFileName,
      session.report.reconciliation
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ledgerwatch-tally-gst-${session.report.auditId}.csv"`
    );
    res.send(csv);
  });

  // --- Grounded Follow-up Chat ---
  app.post('/api/chat', aiRateLimiter, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { auditId?: string; question?: string };
      const auditId = String(body.auditId ?? '').trim();
      const question = String(body.question ?? '').trim();

      if (!auditId || !question) {
        res.status(400).json({ error: 'Both auditId and question are required.' });
        return;
      }
      if (question.length > 1500) {
        res.status(400).json({ error: 'Question exceeds 1,500-character limit.' });
        return;
      }

      const session = requireVerifiedSession(req, res, auditId);
      if (!session) return;

      const reply = await answerAuditFollowUp(session.report, question);
      res.json(reply);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to answer follow-up question.';
      res.status(500).json({ error: message });
    }
  });

  // --- BigQuery Dry-Run & Read-Only SQL Explorer ---
  app.post('/api/sql/dry-run', standardRateLimiter, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { auditId?: string; sql?: string };
      const auditId = String(body.auditId ?? '').trim();
      let rowCount = 30;
      if (auditId && isValidAuditId(auditId)) {
        const token = extractRequestToken(req);
        if (verifyAuditToken(auditId, token)) {
          const session = store.getAuditSession(auditId);
          if (session) rowCount = session.normalizedRows.length;
        }
      }
      const sql = String(body.sql ?? '');
      const estimate = await dryRunBigQueryCost(sql, rowCount);
      res.json({ estimate });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Dry-run estimation failed.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/sql/run', standardRateLimiter, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { auditId?: string; sql?: string };
      const auditId = String(body.auditId ?? '').trim();
      const sql = String(body.sql ?? '').trim();
      const session = requireVerifiedSession(req, res, auditId);
      if (!session) return;

      const sandbox = new ReadOnlyPaymentSandbox(session.normalizedRows);
      try {
        const result = await sandbox.runQuery('custom_explorer_query', sql);
        res.json({ result });
      } finally {
        sandbox.close();
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Read-only SQL execution failed.';
      res.status(400).json({ error: message });
    }
  });

  // --- Unlimited Extensible Eval & Red-Team Harness API ---
  app.get('/api/eval/cases', standardRateLimiter, (_req, res) => {
    res.json({
      builtInFastCount: 14,
      builtInFullCount: 20,
      customCases: store.listCustomEvalCases(),
    });
  });

  app.post('/api/eval/cases', standardRateLimiter, (req, res) => {
    const body = (req.body ?? {}) as Partial<CustomEvalCase>;
    const name = String(body.name ?? '').trim().slice(0, 140);
    const type = body.type as CustomEvalCaseType;
    const category = (body.category ?? 'custom') as EvalCategory;

    if (!name) {
      res.status(400).json({ error: 'Eval case name is required.' });
      return;
    }
    if (!VALID_EVAL_TYPES.has(type)) {
      res.status(400).json({ error: `Unsupported eval case type: ${String(type)}` });
      return;
    }
    if (!VALID_EVAL_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Unsupported eval category: ${String(category)}` });
      return;
    }

    const evalCase: CustomEvalCase = {
      id: `C_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      name,
      category,
      type,
      tags: Array.isArray(body.tags)
        ? body.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 6)
        : ['custom'],
      source: 'user',
      enabled: body.enabled !== false,
      createdAt: new Date().toISOString(),
      config: body.config && typeof body.config === 'object' ? body.config : {},
    };

    store.saveCustomEvalCase(evalCase);
    res.status(201).json({
      evalCase,
      customCases: store.listCustomEvalCases(),
    });
  });

  app.post('/api/eval/cases/import', standardRateLimiter, (req, res) => {
    const body = (req.body ?? {}) as { cases?: Array<Partial<CustomEvalCase>> };
    const incoming = Array.isArray(body.cases) ? body.cases : [];
    if (incoming.length === 0) {
      res.status(400).json({ error: 'Provide a non-empty `cases` array to import.' });
      return;
    }
    if (incoming.length > 200) {
      res.status(400).json({ error: 'Import up to 200 cases per batch request.' });
      return;
    }

    let importedCount = 0;
    for (const item of incoming) {
      const name = String(item.name ?? '').trim().slice(0, 140);
      const type = item.type as CustomEvalCaseType;
      const category = (item.category ?? 'custom') as EvalCategory;
      if (!name || !VALID_EVAL_TYPES.has(type) || !VALID_EVAL_CATEGORIES.has(category)) {
        continue;
      }
      store.saveCustomEvalCase({
        id:
          typeof item.id === 'string' && isValidEntityId(item.id)
            ? item.id
            : `C_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        name,
        category,
        type,
        tags: Array.isArray(item.tags)
          ? item.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 6)
          : ['imported'],
        source: item.source === 'ai_generated' ? 'ai_generated' : 'user',
        enabled: item.enabled !== false,
        createdAt: item.createdAt || new Date().toISOString(),
        config: item.config && typeof item.config === 'object' ? item.config : {},
      });
      importedCount += 1;
    }

    res.json({
      importedCount,
      customCases: store.listCustomEvalCases(),
    });
  });

  app.patch('/api/eval/cases/:id', standardRateLimiter, (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!isValidEntityId(id)) {
      res.status(400).json({ error: 'Invalid eval case ID.' });
      return;
    }
    const enabled = Boolean((req.body as { enabled?: boolean })?.enabled);
    const updated = store.toggleCustomEvalCase(id, enabled);
    if (!updated) {
      res.status(404).json({ error: 'Custom eval case not found.' });
      return;
    }
    res.json({ customCases: store.listCustomEvalCases() });
  });

  app.delete('/api/eval/cases/:id', standardRateLimiter, (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!isValidEntityId(id)) {
      res.status(400).json({ error: 'Invalid eval case ID.' });
      return;
    }
    const deleted = store.deleteCustomEvalCase(id);
    if (!deleted) {
      res.status(404).json({ error: 'Custom eval case not found.' });
      return;
    }
    res.json({ deleted: true, customCases: store.listCustomEvalCases() });
  });

  app.post('/api/eval/generate-adversarial', aiRateLimiter, async (req, res) => {
    try {
      const body = (req.body ?? {}) as { focusTopic?: string; count?: number };
      const focusTopic = String(body.focusTopic ?? '').trim().slice(0, 240);
      const count = Math.min(Math.max(Number(body.count ?? 4), 1), 10);
      const created = await generateAdversarialEvalCases(focusTopic, count);
      res.status(201).json({
        created,
        customCases: store.listCustomEvalCases(),
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to synthesize adversarial eval cases.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/eval/run', aiRateLimiter, async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        mode?: EvalSuiteSummary['mode'];
        categories?: EvalCategory[];
        caseIds?: string[];
        includeCustom?: boolean;
      };
      const validModes = new Set<EvalSuiteSummary['mode']>([
        'fast',
        'full',
        'custom_only',
        'all',
      ]);
      const mode: EvalSuiteSummary['mode'] =
        body.mode && validModes.has(body.mode) ? body.mode : 'fast';

      const summary = await runEvalHarness({
        mode,
        categories: Array.isArray(body.categories) ? body.categories : undefined,
        caseIds: Array.isArray(body.caseIds) ? body.caseIds : undefined,
        includeCustom:
          typeof body.includeCustom === 'boolean' ? body.includeCustom : mode !== 'fast',
      });
      res.json({
        summary,
        history: store.listEvalHistory(15),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Eval harness execution failed.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/eval/history', standardRateLimiter, (_req, res) => {
    res.json({ history: store.listEvalHistory(20) });
  });

  // Global API error shield (never leak stack traces or internal errors)
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message =
      err instanceof SyntaxError
        ? 'Malformed JSON request body.'
        : 'Internal server error while processing API request.';
    structuredLog('ERROR', 'unhandled_api_error', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(err instanceof SyntaxError ? 400 : 500).json({ error: message });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  return app;
}

createServer()
  .then((app) => {
    app.listen(PORT, '0.0.0.0', () => {
      structuredLog('INFO', 'server_listening', {
        port: PORT,
        env: IS_PROD ? 'production' : 'development',
      });
    });
  })
  .catch((err) => {
    structuredLog('ERROR', 'server_boot_failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
