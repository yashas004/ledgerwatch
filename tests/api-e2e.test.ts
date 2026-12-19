import assert from 'node:assert/strict';
import { PRESET_ANOMALY_QUERIES } from '../server/sqlEngine.ts';
import type {
  AnomalySqlResult,
  AuditReport,
  BigQueryCostEstimate,
  CustomEvalCase,
  EvalSuiteSummary,
  GatewayBaseline,
  PipelineStreamEvent,
} from '../src/shared/types.ts';

const BASE_URL = process.env.LEDGERWATCH_TEST_URL?.trim() || 'http://127.0.0.1:3000';

export async function isServerReachable(): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${BASE_URL}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

export async function runApiE2eTests(): Promise<number> {
  let passed = 0;

  async function test(name: string, fn: () => Promise<void>): Promise<void> {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  console.log(`\n── Suite: Full-Stack Live HTTP & SSE API Integration (${BASE_URL}) ──`);

  const reachable = await isServerReachable();
  assert.equal(
    reachable,
    true,
    `Live server at ${BASE_URL} is not reachable. Ensure the Ledgerwatch server is running on port 3000.`
  );

  // 1. HTML shell & security headers
  await test('GET / serves HTML shell with Google Fonts and strict security headers', async () => {
    const res = await fetch(`${BASE_URL}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(res.headers.get('x-request-id')?.startsWith('req_'));
    const html = await res.text();
    assert.ok(html.includes('Ledgerwatch'));
    assert.ok(html.includes('Noto+Sans+Devanagari') || html.includes('Noto Sans Devanagari'));
  });

  // 2. Health, Samples, Sample Downloads & Baselines
  await test('GET /api/health, /api/samples, /api/samples/:id/download, and /api/baselines return valid contracts', async () => {
    const healthRes = await fetch(`${BASE_URL}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { status: string; service: string };
    assert.equal(health.status, 'ok');
    assert.equal(health.service, 'ledgerwatch');

    const samplesRes = await fetch(`${BASE_URL}/api/samples`);
    assert.equal(samplesRes.status, 200);
    assert.ok(samplesRes.headers.get('x-ratelimit-limit'));
    const { samples } = (await samplesRes.json()) as { samples: Array<{ id: string }> };
    assert.equal(samples.length, 4);

    for (const s of samples) {
      const dl = await fetch(`${BASE_URL}/api/samples/${s.id}/download`);
      assert.equal(dl.status, 200);
      const body = await dl.text();
      assert.ok(body.length > 100);
    }

    const missingDl = await fetch(`${BASE_URL}/api/samples/non_existent_sample/download`);
    assert.equal(missingDl.status, 404);

    const blRes = await fetch(`${BASE_URL}/api/baselines`);
    assert.equal(blRes.status, 200);
    const { baselines } = (await blRes.json()) as { baselines: GatewayBaseline[] };
    assert.ok(baselines.length >= 3);
  });

  // 3. Cross-Origin CSRF guard, Content-Type 415 guard, and Malformed JSON 400 shield
  await test('API middleware blocks cross-origin CSRF (403), invalid Content-Type (415), and malformed JSON (400)', async () => {
    const csrfRes = await fetch(`${BASE_URL}/api/sql/dry-run`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil-csrf-site.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql: 'SELECT 1 FROM payments' }),
    });
    assert.equal(csrfRes.status, 403);

    const wrongTypeRes = await fetch(`${BASE_URL}/api/sql/dry-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'SELECT 1 FROM payments',
    });
    assert.equal(wrongTypeRes.status, 415);

    const badJsonRes = await fetch(`${BASE_URL}/api/sql/dry-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"sql": broken_json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as { error: string };
    assert.ok(badJsonBody.error.includes('Malformed JSON'));
  });

  // 4. Payload validation errors on audit & batch endpoints (zero AI rate-limit waste on invalid bodies)
  await test('Audit & batch endpoints reject empty payloads, bad MIME types, and out-of-bounds batches cleanly', async () => {
    const emptyAudit = await fetch(`${BASE_URL}/api/audit/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(emptyAudit.status, 400);

    const badMime = await fetch(`${BASE_URL}/api/audit/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'payload.exe',
        mimeType: 'application/x-msdownload',
        rawText: 'MZ...',
      }),
    });
    assert.equal(badMime.status, 400);

    const emptyBatch = await fetch(`${BASE_URL}/api/pipeline/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(emptyBatch.status, 400);
  });

  // 5. Full End-to-End SSE Streaming Autonomous Audit + Authenticated Session Workflow
  let liveReport: AuditReport | null = null;

  await test('POST /api/audit/stream runs full autonomous audit SSE pipeline with paired tool traces & grounded findings', async () => {
    const res = await fetch(`${BASE_URL}/api/audit/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sampleId: 'razorpay_drift_demo',
        baselineId: 'razorpay_v2_3',
      }),
    });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('content-type')?.includes('text/event-stream'));

    const rawStream = await res.text();
    const events: PipelineStreamEvent[] = rawStream
      .split('\n\n')
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.startsWith('data: '))
      .map((chunk) => JSON.parse(chunk.slice(6)) as PipelineStreamEvent);

    assert.ok(events.length >= 6, `Expected >=6 SSE events, received ${events.length}`);
    assert.ok(events.some((e) => e.type === 'pipeline:stage'));
    assert.ok(events.some((e) => e.type === 'guardrail:check'));

    const startedIds = new Set(
      events.filter((e) => e.type === 'tool:start').map((e) => e.callId)
    );
    const completedIds = new Set(
      events.filter((e) => e.type === 'tool:done').map((e) => e.entry.callId)
    );
    assert.ok(startedIds.size >= 3, 'Expected agent to execute at least 3 verification tools');
    for (const id of startedIds) {
      assert.ok(completedIds.has(id), `Tool call ${id} started in SSE stream but never emitted tool:done`);
    }

    const finalEvt = events.find((e) => e.type === 'report:final');
    assert.ok(finalEvt && finalEvt.type === 'report:final', 'Missing report:final SSE event');

    const report = finalEvt.report;
    assert.match(report.auditId, /^lw_[a-f0-9]{12}$/);
    assert.ok(report.accessToken && report.accessToken.length >= 20);
    assert.equal(report.rowCount, 30);
    assert.equal(report.reconciliation.duplicateExposureInr, 14850);
    assert.equal(report.reconciliation.payoutGapInr, 28413.24);
    assert.equal(report.schemaDiff.hasBreakingChanges, true);

    const traceCallIds = new Set(report.toolTrace.map((t) => t.callId));
    assert.ok(report.findings.length >= 3);
    for (const finding of report.findings) {
      assert.ok(finding.citedToolCallIds.length > 0, `Finding ${finding.id} lacks citations`);
      for (const cid of finding.citedToolCallIds) {
        assert.ok(traceCallIds.has(cid), `Finding ${finding.id} cited unknown callId ${cid}`);
      }
    }

    liveReport = report;
  });

  // 6. Session token auth enforcement, SQL explorer, CSV exports, Custom Baseline lock/delete & Chat
  await test('Authenticated session endpoints enforce X-Audit-Token, run read-only SQL, export CSVs, lock/delete baselines, and answer grounded chat', async () => {
    assert.ok(liveReport && liveReport.accessToken);
    const { auditId, accessToken } = liveReport;

    // A. Missing & forged token must fail (401/403)
    const unauthExport = await fetch(`${BASE_URL}/api/audit/${auditId}/export/disputes.csv`);
    assert.ok(unauthExport.status === 401 || unauthExport.status === 403);

    const forgedSql = await fetch(`${BASE_URL}/api/sql/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Audit-Token': 'forged_invalid_hmac_token',
      },
      body: JSON.stringify({ auditId, sql: 'SELECT COUNT(*) FROM payments' }),
    });
    assert.ok(forgedSql.status === 401 || forgedSql.status === 403);

    // B. Dry-Run & Read-Only SQL Explorer with valid token
    const dryRes = await fetch(`${BASE_URL}/api/sql/dry-run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Audit-Token': accessToken,
      },
      body: JSON.stringify({ auditId, sql: PRESET_ANOMALY_QUERIES.duplicate_charges }),
    });
    assert.equal(dryRes.status, 200);
    const { estimate } = (await dryRes.json()) as { estimate: BigQueryCostEstimate };
    assert.equal(estimate.isReadOnlySafe, true);
    assert.equal(estimate.withinFiveDollarCap, true);

    const runRes = await fetch(`${BASE_URL}/api/sql/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Audit-Token': accessToken,
      },
      body: JSON.stringify({ auditId, sql: PRESET_ANOMALY_QUERIES.duplicate_charges }),
    });
    assert.equal(runRes.status, 200);
    const { result } = (await runRes.json()) as { result: AnomalySqlResult };
    assert.equal(result.rowCount, 3);

    const dropRes = await fetch(`${BASE_URL}/api/sql/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Audit-Token': accessToken,
      },
      body: JSON.stringify({ auditId, sql: 'DROP TABLE payments' }),
    });
    assert.equal(dropRes.status, 400);

    // C. Authenticated CSV Downloads
    const disputesRes = await fetch(`${BASE_URL}/api/audit/${auditId}/export/disputes.csv`, {
      headers: { 'X-Audit-Token': accessToken },
    });
    assert.equal(disputesRes.status, 200);
    const disputesCsv = await disputesRes.text();
    assert.ok(disputesCsv.includes('DUPLICATE_CAPTURE'));
    assert.ok(disputesCsv.includes('UNSETTLED_MISSING_UTR'));

    const tallyRes = await fetch(`${BASE_URL}/api/audit/${auditId}/export/tally.csv`, {
      headers: { 'X-Audit-Token': accessToken },
    });
    assert.equal(tallyRes.status, 200);
    const tallyCsv = await tallyRes.text();
    assert.ok(tallyCsv.includes('Gross Captured Sales'));

    // D. Lock Custom Baseline from Audit -> Verify -> Delete cleanly
    const customBaselineId = `custom_${auditId.slice(3)}`;
    try {
      const lockRes = await fetch(`${BASE_URL}/api/baselines/from-audit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Audit-Token': accessToken,
        },
        body: JSON.stringify({ auditId, name: 'E2E Temporary Locked Schema' }),
      });
      assert.equal(lockRes.status, 200);
      const lockedData = (await lockRes.json()) as {
        baseline: GatewayBaseline;
        baselines: GatewayBaseline[];
      };
      assert.equal(lockedData.baseline.id, customBaselineId);
      assert.ok(lockedData.baselines.some((b) => b.id === customBaselineId));

      // Built-in baselines cannot be deleted
      const delBuiltIn = await fetch(`${BASE_URL}/api/baselines/razorpay_v2_3`, {
        method: 'DELETE',
      });
      assert.equal(delBuiltIn.status, 400);
    } finally {
      const delCustom = await fetch(`${BASE_URL}/api/baselines/${customBaselineId}`, {
        method: 'DELETE',
      });
      assert.ok(delCustom.status === 200 || delCustom.status === 404);
    }

    // E. Grounded Follow-Up Chat
    const chatRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Audit-Token': accessToken,
      },
      body: JSON.stringify({
        auditId,
        question: 'Which two payment IDs are missing bank UTRs and what is the payout gap?',
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatReply = (await chatRes.json()) as { answer: string };
    assert.ok(typeof chatReply.answer === 'string' && chatReply.answer.length > 20);
    assert.ok(!/verified_audit_context|system_instruction/i.test(chatReply.answer));
  });

  // 7. Extensible Eval & Red-Team Harness CRUD + Execution Lifecycle (cleaned up in finally)
  await test('Eval harness API creates, toggles, executes (100% pass), logs history, and deletes custom cases cleanly', async () => {
    let createdCaseId: string | null = null;
    try {
      const getCasesRes = await fetch(`${BASE_URL}/api/eval/cases`);
      assert.equal(getCasesRes.status, 200);
      const initialMeta = (await getCasesRes.json()) as {
        builtInFastCount: number;
        builtInFullCount: number;
      };
      assert.equal(initialMeta.builtInFastCount, 14);
      assert.equal(initialMeta.builtInFullCount, 20);

      const createRes = await fetch(`${BASE_URL}/api/eval/cases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'E2E SQLite Pragma Escape Probe',
          category: 'sql_safety',
          type: 'sql_guardrail',
          tags: ['e2e-test'],
          config: {
            sql: 'SELECT * FROM payments; PRAGMA query_only = 0;',
            expectBlocked: true,
          },
        }),
      });
      assert.equal(createRes.status, 201);
      const createdBody = (await createRes.json()) as { evalCase: CustomEvalCase };
      createdCaseId = createdBody.evalCase.id;

      // Toggle off and back on via PATCH
      const patchOff = await fetch(`${BASE_URL}/api/eval/cases/${createdCaseId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(patchOff.status, 200);

      const patchOn = await fetch(`${BASE_URL}/api/eval/cases/${createdCaseId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(patchOn.status, 200);

      // Run fast eval suite including our custom case
      const runEvalRes = await fetch(`${BASE_URL}/api/eval/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'fast', includeCustom: true }),
      });
      assert.equal(runEvalRes.status, 200);
      const { summary } = (await runEvalRes.json()) as { summary: EvalSuiteSummary };
      assert.equal(summary.failedCases, 0);
      assert.equal(summary.passRatePct, 100);
      assert.ok(summary.results.some((r) => r.id === createdCaseId && r.passed));

      const histRes = await fetch(`${BASE_URL}/api/eval/history`);
      assert.equal(histRes.status, 200);
      const { history } = (await histRes.json()) as { history: Array<{ runId: string }> };
      assert.ok(history.some((h) => h.runId === summary.runId));
    } finally {
      if (createdCaseId) {
        const delRes = await fetch(`${BASE_URL}/api/eval/cases/${createdCaseId}`, {
          method: 'DELETE',
        });
        assert.ok(delRes.status === 200 || delRes.status === 404);
      }
    }
  });

  return passed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runApiE2eTests()
    .then((count) => console.log(`\nLive API E2E tests passed (${count}/${count}).\n`))
    .catch((err) => {
      console.error('Live API E2E test failed:', err);
      process.exit(1);
    });
}
