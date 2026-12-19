import 'dotenv/config';
import { runEvalHarness } from '../server/evalHarness.ts';

async function main(): Promise<void> {
  const hasKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const mode = process.argv.includes('--custom')
    ? 'custom_only'
    : process.argv.includes('--all')
      ? 'all'
      : process.argv.includes('--fast') || !hasKey
        ? 'fast'
        : 'full';
  console.log(`Running Ledgerwatch Eval & Safety Harness (mode=${mode})...\n`);

  const summary = await runEvalHarness({ mode });
  for (const r of summary.results) {
    console.log(
      `  [${r.passed ? 'PASS' : 'FAIL'}] ${r.id} (${r.category} · ${r.mode} · ${r.durationMs}ms): ${r.name}\n         ${r.detail}`
    );
  }

  console.log(
    `\nSummary: ${summary.passedCases}/${summary.totalCases} passed (${summary.passRatePct}%) in ${(summary.totalDurationMs / 1000).toFixed(2)}s`
  );
  if (summary.failedCases > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Eval harness failed:', err);
  process.exit(1);
});
