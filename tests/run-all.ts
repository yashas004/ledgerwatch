import { isServerReachable, runApiE2eTests } from './api-e2e.test.ts';
import { runCoreAuditSmokeTests } from './audit.test.ts';
import { runFrontendUiI18nTests } from './frontend-ui-i18n.test.tsx';
import { runParserReconciliationTests } from './parser-reconciliation.test.ts';
import { runSchemaCostStoreTests } from './schema-cost-store.test.ts';
import { runSecurityGuardrailTests } from './security-guardrails.test.ts';

async function main(): Promise<void> {
  const startedAt = Date.now();
  const requireE2e = process.argv.includes('--require-e2e');
  const skipE2e = process.argv.includes('--unit-only');

  console.log('================================================================');
  console.log('  LEDGERWATCH MASTER VERIFICATION & SANITY TEST RUNNER');
  console.log('================================================================\n');

  const results: Array<{ suite: string; passed: number }> = [];

  results.push({
    suite: 'Core Smoke & Regression Suite (tests/audit.test.ts)',
    passed: await runCoreAuditSmokeTests(),
  });

  results.push({
    suite: 'Parser, Normalization & Reconciliation Math (tests/parser-reconciliation.test.ts)',
    passed: await runParserReconciliationTests(),
  });

  results.push({
    suite: 'Schema Drift, BigQuery Dry-Run Cost & SQLite Store (tests/schema-cost-store.test.ts)',
    passed: await runSchemaCostStoreTests(),
  });

  results.push({
    suite: 'SQL AST Guardrails, Prompt-Injection & HTTP Security (tests/security-guardrails.test.ts)',
    passed: await runSecurityGuardrailTests(),
  });

  results.push({
    suite: 'Frontend UI SSR, English/Hindi i18n & Design Tokens (tests/frontend-ui-i18n.test.tsx)',
    passed: await runFrontendUiI18nTests(),
  });

  if (!skipE2e) {
    const serverUp = await isServerReachable();
    if (serverUp || requireE2e) {
      results.push({
        suite: 'Full-Stack Live HTTP & SSE API Integration (tests/api-e2e.test.ts)',
        passed: await runApiE2eTests(),
      });
    } else {
      console.log(
        '\n[Info] Live dev server on port 3000 not detected — skipped live HTTP E2E suite (pass --require-e2e to enforce).'
      );
    }
  }

  const totalPassed = results.reduce((sum, r) => sum + r.passed, 0);
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);

  console.log('\n================================================================');
  console.log('  SUMMARY BY TEST SUITE');
  console.log('================================================================');
  for (const r of results) {
    console.log(`  [PASS] ${String(r.passed).padStart(2, ' ')} checks  ·  ${r.suite}`);
  }
  console.log('----------------------------------------------------------------');
  console.log(
    `  ALL ${totalPassed} RIGOROUS CHECKS PASSED ACROSS ${results.length} SUITES (${elapsedSec}s)`
  );
  console.log('================================================================\n');
}

main().catch((err) => {
  console.error('\n[FATAL] Master verification suite failed:', err);
  process.exit(1);
});
