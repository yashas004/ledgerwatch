import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AuditReport,
  BatchPipelineSummary,
  CustomEvalCase,
  EvalRunHistoryEntry,
  EvalSuiteSummary,
  GatewayBaseline,
  NormalizedPaymentRow,
} from '../src/shared/types.ts';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_STORED_AUDITS = 80;
const MAX_EVAL_HISTORY = 100;

function resolveDbPath(): string {
  const requested = process.env.LEDGERWATCH_DB_PATH?.trim();
  const safeBaseDir = path.resolve(os.tmpdir());
  if (requested) {
    const resolved = path.resolve(safeBaseDir, path.basename(requested));
    if (resolved.startsWith(safeBaseDir + path.sep)) {
      return resolved;
    }
  }
  return path.join(safeBaseDir, 'ledgerwatch_state_v2.db');
}

class LedgerwatchStore {
  private db: DatabaseSync;

  constructor() {
    this.db = new DatabaseSync(resolveDbPath());
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS audit_sessions (
        audit_id TEXT PRIMARY KEY,
        file_name TEXT NOT NULL,
        report_json TEXT NOT NULL,
        rows_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS custom_baselines (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        gateway TEXT NOT NULL,
        description TEXT NOT NULL,
        columns_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS custom_eval_cases (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        type TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        source TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        config_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS eval_run_history (
        run_id TEXT PRIMARY KEY,
        executed_at TEXT NOT NULL,
        mode TEXT NOT NULL,
        total_cases INTEGER NOT NULL,
        passed_cases INTEGER NOT NULL,
        failed_cases INTEGER NOT NULL,
        pass_rate_pct INTEGER NOT NULL,
        total_duration_ms INTEGER NOT NULL,
        custom_case_count INTEGER NOT NULL,
        summary_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS batch_pipelines (
        batch_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        summary_json TEXT NOT NULL
      );
    `);
  }

  // --- Audit Sessions ---
  saveAuditSession(report: AuditReport, normalizedRows: NormalizedPaymentRow[]): void {
    const now = Date.now();
    this.db.prepare('DELETE FROM audit_sessions WHERE expires_at < ?').run(now);

    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM audit_sessions')
      .get() as { cnt: number };
    if (countRow.cnt >= MAX_STORED_AUDITS) {
      this.db
        .prepare(
          'DELETE FROM audit_sessions WHERE audit_id IN (SELECT audit_id FROM audit_sessions ORDER BY created_at ASC LIMIT ?)'
        )
        .run(Math.max(1, countRow.cnt - MAX_STORED_AUDITS + 1));
    }

    // Never persist ephemeral accessToken inside DB record
    const reportWithoutToken: AuditReport = { ...report };
    delete reportWithoutToken.accessToken;

    this.db
      .prepare(`
        INSERT OR REPLACE INTO audit_sessions (
          audit_id, file_name, report_json, rows_json, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        report.auditId,
        report.sourceFileName,
        JSON.stringify(reportWithoutToken),
        JSON.stringify(normalizedRows),
        now,
        now + SESSION_TTL_MS
      );
  }

  getAuditSession(auditId: string): { report: AuditReport; normalizedRows: NormalizedPaymentRow[] } | null {
    const now = Date.now();
    const row = this.db
      .prepare(
        'SELECT report_json, rows_json, expires_at FROM audit_sessions WHERE audit_id = ?'
      )
      .get(auditId) as { report_json: string; rows_json: string; expires_at: number } | undefined;

    if (!row) return null;
    if (row.expires_at < now) {
      this.db.prepare('DELETE FROM audit_sessions WHERE audit_id = ?').run(auditId);
      return null;
    }

    return {
      report: JSON.parse(row.report_json) as AuditReport,
      normalizedRows: JSON.parse(row.rows_json) as NormalizedPaymentRow[],
    };
  }

  // --- Custom Baselines ---
  saveCustomBaseline(baseline: GatewayBaseline): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO custom_baselines (
          id, name, gateway, description, columns_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        baseline.id,
        baseline.name,
        baseline.gateway,
        baseline.description,
        JSON.stringify(baseline.columns),
        Date.now()
      );
  }

  listCustomBaselines(): GatewayBaseline[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, gateway, description, columns_json FROM custom_baselines ORDER BY created_at DESC'
      )
      .all() as Array<{
      id: string;
      name: string;
      gateway: string;
      description: string;
      columns_json: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      gateway: r.gateway,
      description: r.description,
      columns: JSON.parse(r.columns_json),
      isCustom: true,
    }));
  }

  getCustomBaseline(id: string): GatewayBaseline | undefined {
    const r = this.db
      .prepare(
        'SELECT id, name, gateway, description, columns_json FROM custom_baselines WHERE id = ?'
      )
      .get(id) as
      | {
          id: string;
          name: string;
          gateway: string;
          description: string;
          columns_json: string;
        }
      | undefined;

    if (!r) return undefined;
    return {
      id: r.id,
      name: r.name,
      gateway: r.gateway,
      description: r.description,
      columns: JSON.parse(r.columns_json),
      isCustom: true,
    };
  }

  deleteCustomBaseline(id: string): boolean {
    const res = this.db.prepare('DELETE FROM custom_baselines WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Unlimited Custom Eval Cases ---
  saveCustomEvalCase(evalCase: CustomEvalCase): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO custom_eval_cases (
          id, name, category, type, tags_json, source, enabled, config_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        evalCase.id,
        evalCase.name,
        evalCase.category,
        evalCase.type,
        JSON.stringify(evalCase.tags),
        evalCase.source,
        evalCase.enabled ? 1 : 0,
        JSON.stringify(evalCase.config),
        evalCase.createdAt
      );
  }

  listCustomEvalCases(): CustomEvalCase[] {
    const rows = this.db
      .prepare(
        'SELECT id, name, category, type, tags_json, source, enabled, config_json, created_at FROM custom_eval_cases ORDER BY created_at DESC'
      )
      .all() as Array<{
      id: string;
      name: string;
      category: CustomEvalCase['category'];
      type: CustomEvalCase['type'];
      tags_json: string;
      source: CustomEvalCase['source'];
      enabled: number;
      config_json: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      type: r.type,
      tags: JSON.parse(r.tags_json),
      source: r.source,
      enabled: r.enabled === 1,
      config: JSON.parse(r.config_json),
      createdAt: r.created_at,
    }));
  }

  toggleCustomEvalCase(id: string, enabled: boolean): boolean {
    const res = this.db
      .prepare('UPDATE custom_eval_cases SET enabled = ? WHERE id = ?')
      .run(enabled ? 1 : 0, id);
    return Number(res.changes ?? 0) > 0;
  }

  deleteCustomEvalCase(id: string): boolean {
    const res = this.db.prepare('DELETE FROM custom_eval_cases WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // --- Eval Run History ---
  saveEvalRun(summary: EvalSuiteSummary): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO eval_run_history (
          run_id, executed_at, mode, total_cases, passed_cases, failed_cases,
          pass_rate_pct, total_duration_ms, custom_case_count, summary_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        summary.runId,
        summary.executedAt,
        summary.mode,
        summary.totalCases,
        summary.passedCases,
        summary.failedCases,
        summary.passRatePct,
        summary.totalDurationMs,
        summary.customCaseCount,
        JSON.stringify(summary)
      );

    // Keep history bounded cleanly
    this.db
      .prepare(`
        DELETE FROM eval_run_history WHERE run_id NOT IN (
          SELECT run_id FROM eval_run_history ORDER BY executed_at DESC LIMIT ?
        )
      `)
      .run(MAX_EVAL_HISTORY);
  }

  listEvalHistory(limit = 20): EvalRunHistoryEntry[] {
    const rows = this.db
      .prepare(`
        SELECT run_id, executed_at, mode, total_cases, passed_cases, failed_cases,
               pass_rate_pct, total_duration_ms, custom_case_count
        FROM eval_run_history
        ORDER BY executed_at DESC
        LIMIT ?
      `)
      .all(Math.min(Math.max(limit, 1), 100)) as Array<{
      run_id: string;
      executed_at: string;
      mode: EvalSuiteSummary['mode'];
      total_cases: number;
      passed_cases: number;
      failed_cases: number;
      pass_rate_pct: number;
      total_duration_ms: number;
      custom_case_count: number;
    }>;

    return rows.map((r) => ({
      runId: r.run_id,
      executedAt: r.executed_at,
      mode: r.mode,
      totalCases: r.total_cases,
      passedCases: r.passed_cases,
      failedCases: r.failed_cases,
      passRatePct: r.pass_rate_pct,
      totalDurationMs: r.total_duration_ms,
      customCaseCount: r.custom_case_count,
    }));
  }

  // --- Batch Pipelines ---
  saveBatchPipeline(summary: BatchPipelineSummary): void {
    const stripped: BatchPipelineSummary = {
      ...summary,
      items: summary.items.map((item) => ({
        ...item,
        accessToken: '',
        report: { ...item.report, accessToken: undefined },
      })),
    };
    this.db
      .prepare(`
        INSERT OR REPLACE INTO batch_pipelines (batch_id, created_at, summary_json)
        VALUES (?, ?, ?)
      `)
      .run(summary.batchId, summary.createdAt, JSON.stringify(stripped));
  }
}

export const store = new LedgerwatchStore();
