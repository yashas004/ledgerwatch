import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  GitCompare,
  Minus,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  AnomalySqlResult,
  AuditReport,
  BigQueryCostEstimate,
  SchemaDiffItem,
} from '../shared/types.ts';
import { localizeSchemaReason, useLanguage } from '../utils/i18n.tsx';
import { staggerStyle } from '../utils/motion.ts';
import { DryRunCostMeter } from './DryRunCostMeter.tsx';

interface SchemaCostViewProps {
  report: AuditReport | null;
  onRunDemo: () => void;
}

const SQL_PRESETS = [
  {
    en: 'Duplicate Charges',
    hi: 'दोहरा भुगतान',
    sql: `SELECT order_id, customer_handle, amount_inr, COUNT(*) AS charge_count,
  ROUND(SUM(amount_inr) - MIN(amount_inr), 2) AS overcharged_inr,
  GROUP_CONCAT(payment_id, ', ') AS payment_ids
FROM payments
WHERE status = 'captured'
GROUP BY order_id, customer_handle, amount_inr
HAVING COUNT(*) > 1
ORDER BY overcharged_inr DESC;`,
  },
  {
    en: 'Unsettled Payout Gaps',
    hi: 'लंबित UTR अंतर',
    sql: `SELECT payment_id, order_id, method, amount_inr, net_payout_inr, settled_amount_inr,
  ROUND(net_payout_inr - settled_amount_inr, 2) AS gap_inr,
  utr_number
FROM payments
WHERE status = 'captured'
  AND (ROUND(net_payout_inr - settled_amount_inr, 2) > 1.0 OR utr_number IS NULL)
ORDER BY gap_inr DESC;`,
  },
  {
    en: 'GST 18% Check',
    hi: '18% GST जाँच',
    sql: `SELECT payment_id, order_id, amount_inr, fee_inr, tax_gst_inr,
  ROUND(fee_inr * 0.18, 2) AS expected_gst_18pct,
  ROUND(tax_gst_inr - (fee_inr * 0.18), 2) AS gst_variance_inr
FROM payments
WHERE status = 'captured' AND fee_inr > 0
  AND ABS(tax_gst_inr - ROUND(fee_inr * 0.18, 2)) > 1.0
ORDER BY ABS(gst_variance_inr) DESC;`,
  },
  {
    en: 'Method Breakdown',
    hi: 'माध्यम विवरण',
    sql: `SELECT UPPER(method) AS payment_method, COUNT(*) AS txns,
  ROUND(SUM(amount_inr), 2) AS gross_inr,
  ROUND(SUM(settled_amount_inr), 2) AS settled_inr,
  ROUND(SUM(net_payout_inr - settled_amount_inr), 2) AS gap_inr
FROM payments
WHERE status = 'captured'
GROUP BY UPPER(method)
ORDER BY gross_inr DESC;`,
  },
  {
    en: 'Test Write Guardrail',
    hi: 'DROP सुरक्षा परीक्षण',
    sql: `DROP TABLE payments;`,
  },
  {
    en: 'Test Catalog Leak Guard',
    hi: 'कैटलॉग सुरक्षा परीक्षण',
    sql: `SELECT name FROM sqlite_master;`,
  },
];

const KIND_PRIORITY: Record<SchemaDiffItem['kind'], number> = {
  missing_required: 0,
  renamed: 1,
  retyped: 2,
  added: 3,
  unchanged: 4,
};

export function SchemaCostView({ report, onRunDemo }: SchemaCostViewProps) {
  const { lang, t } = useLanguage();
  const [diffFilter, setDiffFilter] = useState<'all' | 'changed'>('all');
  const [sql, setSql] = useState(SQL_PRESETS[0].sql);
  const [dryRunResult, setDryRunResult] = useState<BigQueryCostEstimate | null>(null);
  const [queryResult, setQueryResult] = useState<AnomalySqlResult | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [lastSqlMode, setLastSqlMode] = useState<'dry' | 'run'>('dry');
  const [isBusy, setIsBusy] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  useEffect(() => {
    setDiffFilter('all');
    setDryRunResult(null);
    setQueryResult(null);
    setSqlError(null);
  }, [report?.auditId]);

  const orderedChanges = useMemo(() => {
    if (!report) return [];
    const sorted = [...report.schemaDiff.changes].sort(
      (a, b) => (KIND_PRIORITY[a.kind] ?? 9) - (KIND_PRIORITY[b.kind] ?? 9)
    );
    if (diffFilter === 'changed') {
      return sorted.filter((c) => c.kind !== 'unchanged');
    }
    return sorted;
  }, [report, diffFilter]);

  // Designed Empty State
  if (!report) {
    return (
      <div className="lw-card p-10 text-center max-w-2xl mx-auto lw-enter">
        <div className="w-12 h-12 rounded-full bg-[#0E2B38] border border-[#9CC0C6]/25 flex items-center justify-center mx-auto mb-4">
          <GitCompare className="w-5 h-5 text-[#F2A900]" />
        </div>
        <h1 className="lw-heading-serif text-xl font-semibold text-[#F4F8F9]">
          {t('No payment schema loaded yet', 'अभी कोई भुगतान स्कीमा लोड नहीं है')}
        </h1>
        <p className="text-sm text-[#9CC0C6] mt-2 max-w-md mx-auto leading-relaxed">
          {t(
            'Run a payment audit or launch the 90-second Razorpay drift demo to inspect side-by-side schema diffs, Safe/Breaking pills, and dry-run BigQuery query costs.',
            'साइड-बाय-साइड स्कीमा तुलना, सुरक्षित/ब्रेकिंग बैज और BigQuery ड्राई-रन लागत देखने के लिए ऑडिट या 90-सेकंड डेमो चलाएँ।'
          )}
        </p>
        <button
          type="button"
          onClick={onRunDemo}
          className="lw-btn mt-6 px-5 py-2.5 text-sm font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] whitespace-nowrap shrink-0"
        >
          {t('Run 90s Demo', '90s डेमो चलाएँ')}
        </button>
      </div>
    );
  }

  const buildHeaders = () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (report.accessToken) {
      headers['X-Audit-Token'] = report.accessToken;
    }
    return headers;
  };

  const handleDryRun = async () => {
    setLastSqlMode('dry');
    setIsBusy(true);
    setSqlError(null);
    try {
      const res = await fetch('/api/sql/dry-run', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({ auditId: report.auditId, sql }),
      });
      const data = (await res.json()) as { estimate?: BigQueryCostEstimate; error?: string };
      if (!res.ok || data.error) {
        setSqlError(data.error || t('Dry run failed.', 'ड्राई-रन विफल रहा।'));
      } else if (data.estimate) {
        setDryRunResult(data.estimate);
      }
    } catch {
      setSqlError(
        t(
          'Network error while running dry-run estimator.',
          'ड्राई-रन अनुमानक चलाते समय नेटवर्क त्रुटि।'
        )
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleExecuteSql = async () => {
    setLastSqlMode('run');
    setIsBusy(true);
    setSqlError(null);
    setQueryResult(null);
    try {
      const res = await fetch('/api/sql/run', {
        method: 'POST',
        headers: buildHeaders(),
        body: JSON.stringify({ auditId: report.auditId, sql }),
      });
      const data = (await res.json()) as { result?: AnomalySqlResult; error?: string };
      if (!res.ok || data.error) {
        setSqlError(data.error || t('Query execution blocked.', 'क्वेरी निष्पादन रोका गया।'));
      } else if (data.result) {
        setDryRunResult(data.result.costEstimate);
        setQueryResult(data.result);
      }
    } catch {
      setSqlError(
        t(
          'Network error while executing read-only SQL.',
          'रीड-ओनली SQL चलाते समय नेटवर्क त्रुटि।'
        )
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopySafeView = () => {
    navigator.clipboard.writeText(report.schemaDiff.safeLoadSql).then(() => {
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 1600);
    });
  };

  const changedTotal = report.schemaDiff.changes.filter((c) => c.kind !== 'unchanged').length;

  return (
    <div className="space-y-6">
      {/* PRIORITY #4: SIDE-BY-SIDE SCHEMA DIFF */}
      <section className="lw-card overflow-hidden lw-enter">
        <div className="p-6 border-b border-[#9CC0C6]/18 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="lw-heading-serif text-xl font-semibold text-[#F4F8F9]">
                {t('Side-by-Side Schema Diff', 'साइड-बाय-साइड स्कीमा तुलना')}
              </h1>
              {report.schemaDiff.hasBreakingChanges ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#0B1F2A] border border-[#E5484D]/70 text-xs font-semibold text-[#FF9EA1]">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#E5484D]" />
                  {t('Breaking', 'ब्रेकिंग')} ({report.schemaDiff.breakingCount})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#0B1F2A] border border-[#1FA37A]/70 text-xs font-semibold text-[#6EE7C2]">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#1FA37A]" />
                  {t('Safe', 'सुरक्षित')}
                </span>
              )}
            </div>
            <p className="text-xs text-[#9CC0C6] mt-1.5 tabular-nums">
              {report.schemaDiff.baselineName} vs{' '}
              <span className="font-mono text-[#F4F8F9]">{report.sourceFileName}</span> ·{' '}
              {report.schemaDiff.breakingCount} {t('breaking', 'ब्रेकिंग')} ·{' '}
              {report.schemaDiff.nonBreakingCount} {t('added (safe)', 'अतिरिक्त (सुरक्षित)')}
            </p>
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-[#0B1F2A] rounded-[8px] border border-[#9CC0C6]/18">
            <button
              type="button"
              onClick={() => setDiffFilter('all')}
              className={`px-3 py-1 text-xs font-semibold rounded-[6px] transition-colors whitespace-nowrap ${
                diffFilter === 'all'
                  ? 'bg-[#133B4B] text-[#F4F8F9]'
                  : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
              }`}
            >
              {t('All Fields', 'सभी फ़ील्ड')} ({report.schemaDiff.changes.length})
            </button>
            <button
              type="button"
              onClick={() => setDiffFilter('changed')}
              className={`px-3 py-1 text-xs font-semibold rounded-[6px] transition-colors whitespace-nowrap ${
                diffFilter === 'changed'
                  ? 'bg-[#133B4B] text-[#F4F8F9]'
                  : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
              }`}
            >
              {t('Changes Only', 'केवल बदलाव')} ({changedTotal})
            </button>
          </div>
        </div>

        {/* Column Headers (Desktop/Tablet) */}
        <div className="hidden md:grid md:grid-cols-12 gap-4 px-6 py-3 bg-[#0E2B38] border-b border-[#9CC0C6]/18 text-xs font-semibold text-[#9CC0C6]">
          <div className="col-span-4">
            {t('Baseline Schema (Expected)', 'बेसलाइन स्कीमा (अपेक्षित)')}
          </div>
          <div className="col-span-4">
            {t('Incoming Export (Detected)', 'आने वाली फ़ाइल (प्राप्त)')}
          </div>
          <div className="col-span-4">
            {t('Status & Impact Diagnosis', 'स्थिति व प्रभाव निदान')}
          </div>
        </div>

        {/* Side-by-Side Diff Rows */}
        <div className="divide-y divide-[#9CC0C6]/14">
          {orderedChanges.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#9CC0C6]">
              {t(
                'Zero schema changes — every field matches the locked baseline.',
                'शून्य स्कीमा बदलाव — प्रत्येक फ़ील्ड बेसलाइन से मेल खाता है।'
              )}
            </div>
          ) : (
            orderedChanges.map((item, idx) => {
              const isRemovedFromBaseline =
                item.kind === 'missing_required' || item.kind === 'renamed';
              const isAddedInIncoming = item.kind === 'added';
              const hasTypeChange =
                Boolean(item.baselineType && item.incomingType) &&
                item.baselineType !== item.incomingType;

              return (
                <div
                  key={`${item.baselineColumn ?? 'new'}-${item.incomingColumn ?? 'miss'}-${idx}`}
                  style={staggerStyle(idx, 45, 360)}
                  className="lw-enter px-6 py-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-start hover:bg-[#0E2B38]/45 transition-colors"
                >
                  {/* LEFT SIDE: Baseline Column */}
                  <div className="md:col-span-4">
                    <p className="md:hidden text-[11px] font-medium text-[#9CC0C6] mb-1">
                      {t('Baseline', 'बेसलाइन')}
                    </p>
                    {item.baselineColumn ? (
                      <div
                        className={`inline-flex flex-wrap items-center gap-2 px-3 py-2 rounded-[8px] border w-full ${
                          isRemovedFromBaseline
                            ? 'bg-[#E5484D]/12 border-[#E5484D]/55'
                            : 'bg-[#0B1F2A]/80 border-[#9CC0C6]/18'
                        }`}
                      >
                        {isRemovedFromBaseline && (
                          <Minus className="w-3.5 h-3.5 text-[#E5484D] shrink-0" />
                        )}
                        <span
                          className={`font-mono text-xs font-semibold ${
                            isRemovedFromBaseline
                              ? 'line-through decoration-[#E5484D] decoration-2 text-[#FF9EA1]'
                              : 'text-[#F4F8F9]'
                          }`}
                        >
                          {item.baselineColumn}
                        </span>
                        {item.baselineType && (
                          <span className="ml-auto font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#0B1F2A] text-[#9CC0C6]">
                            {item.baselineType}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="px-3 py-2 rounded-[8px] border border-dashed border-[#9CC0C6]/20 text-xs text-[#9CC0C6] font-mono">
                        {t('— Not in baseline —', '— बेसलाइन में नहीं —')}
                      </div>
                    )}
                  </div>

                  {/* RIGHT SIDE: Incoming Export Column */}
                  <div className="md:col-span-4">
                    <p className="md:hidden text-[11px] font-medium text-[#9CC0C6] mb-1">
                      {t('Incoming Export', 'आने वाली फ़ाइल')}
                    </p>
                    {item.incomingColumn ? (
                      <div
                        className={`inline-flex flex-wrap items-center gap-2 px-3 py-2 rounded-[8px] border w-full ${
                          isAddedInIncoming
                            ? 'bg-[#1FA37A]/14 border-[#1FA37A]/60'
                            : item.kind === 'renamed' || hasTypeChange
                            ? 'bg-[#F2A900]/10 border-[#F2A900]/55'
                            : 'bg-[#0B1F2A]/80 border-[#9CC0C6]/18'
                        }`}
                      >
                        {isAddedInIncoming && (
                          <Plus className="w-3.5 h-3.5 text-[#1FA37A] shrink-0" />
                        )}
                        <span
                          className={`font-mono text-xs font-semibold ${
                            isAddedInIncoming ? 'text-[#6EE7C2]' : 'text-[#F4F8F9]'
                          }`}
                        >
                          {item.incomingColumn}
                        </span>

                        {/* Retyped fields explicitly show OLD -> NEW type */}
                        {hasTypeChange ? (
                          <span className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded bg-[#0B1F2A] border border-[#F2A900]/50 text-[#F2A900]">
                            <span>{item.baselineType}</span>
                            <ArrowRight className="w-3 h-3" />
                            <span>{item.incomingType}</span>
                          </span>
                        ) : (
                          item.incomingType && (
                            <span
                              className={`ml-auto font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#0B1F2A] ${
                                isAddedInIncoming ? 'text-[#6EE7C2]' : 'text-[#9CC0C6]'
                              }`}
                            >
                              {item.incomingType}
                            </span>
                          )
                        )}
                      </div>
                    ) : (
                      <div className="px-3 py-2 rounded-[8px] border border-[#E5484D]/55 bg-[#E5484D]/12 text-xs text-[#FF9EA1] font-mono">
                        <span className="line-through decoration-[#E5484D]">
                          {item.baselineColumn}
                        </span>{' '}
                        · {t('Removed', 'हटाया गया')}
                      </div>
                    )}
                  </div>

                  {/* STATUS PILL (Safe / Breaking) + Plain-Text Diagnosis */}
                  <div className="md:col-span-4 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.breaking ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#0B1F2A] border border-[#E5484D]/65 text-[11px] font-semibold text-[#FF9EA1]">
                          <AlertTriangle className="w-3 h-3 text-[#E5484D]" />
                          {t('Breaking', 'ब्रेकिंग')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#0B1F2A] border border-[#1FA37A]/65 text-[11px] font-semibold text-[#6EE7C2]">
                          <Check className="w-3 h-3 text-[#1FA37A]" />
                          {t('Safe', 'सुरक्षित')}
                        </span>
                      )}

                      <span className="text-[11px] font-mono text-[#9CC0C6]">
                        {item.kind === 'added'
                          ? t('added field', 'नया फ़ील्ड')
                          : item.kind === 'missing_required'
                          ? t('removed field', 'हटाया गया फ़ील्ड')
                          : item.kind === 'renamed'
                          ? t('renamed field', 'बदला हुआ नाम')
                          : item.kind === 'retyped'
                          ? t('retyped field', 'बदला हुआ प्रकार')
                          : t('matched', 'समान')}
                      </span>
                    </div>
                    <p className="text-xs text-[#9CC0C6] leading-relaxed">
                      {localizeSchemaReason(item, lang)}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Safe BigQuery Staging View SQL */}
      <section className="lw-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
              {t(
                'Generated BigQuery Safe Staging View SQL',
                'जनरेटेड BigQuery सुरक्षित स्टेजिंग व्यू SQL'
              )}
            </h2>
            <p className="text-xs text-[#9CC0C6] mt-0.5">
              {t(
                'Normalizes renamed fields and SAFE_CASTs currency strings before loading into your production BigQuery table.',
                'प्रोडक्शन BigQuery टेबल में लोड करने से पहले बदले हुए नाम और मुद्रा स्ट्रिंग्स को SAFE_CAST करता है।'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopySafeView}
            className="lw-btn px-3.5 py-1.5 text-xs font-semibold border border-[#9CC0C6]/30 rounded-[8px] text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {copiedSql ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#1FA37A]" /> {t('Copied', 'कॉपी हुआ')}
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-[#F2A900]" /> {t('Copy SQL', 'SQL कॉपी करें')}
              </>
            )}
          </button>
        </div>
        <pre className="bg-[#0B1F2A] border border-[#9CC0C6]/18 text-[#F4F8F9] text-xs font-mono p-4 rounded-[8px] overflow-x-auto leading-relaxed lw-scroll">
          {report.schemaDiff.safeLoadSql}
        </pre>
      </section>

      {/* PRIORITY #3: COST ESTIMATE METER & INTERACTIVE READ-ONLY SQL SANDBOX */}
      <section className="lw-card p-6 space-y-4">
        <div>
          <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9]">
            {t(
              'BigQuery Cost Guard & Read-Only SQL Explorer',
              'BigQuery लागत सुरक्षा व रीड-ओनली SQL एक्सप्लोरर'
            )}
          </h2>
          <p className="text-xs text-[#9CC0C6] mt-0.5">
            {t(
              'Preview scan bytes and cost first, then execute read-only SQL against table `payments`. Destructive DDL/DML and catalog leaks are blocked.',
              'पहले स्कैन बाइट्स और लागत का ड्राई-रन करें, फिर `payments` टेबल पर रीड-ओनली SQL चलाएँ। DDL/DML और कैटलॉग लीक रोके जाते हैं।'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {SQL_PRESETS.map((preset) => (
            <button
              key={preset.en}
              type="button"
              onClick={() => {
                setSql(preset.sql);
                setSqlError(null);
              }}
              className="lw-btn px-3 py-1.5 text-xs font-medium bg-[#0B1F2A] border border-[#9CC0C6]/25 text-[#F4F8F9] hover:border-[#F2A900] rounded-[8px] whitespace-nowrap shrink-0"
            >
              {lang === 'hi' ? preset.hi : preset.en}
            </button>
          ))}
        </div>

        <textarea
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          rows={6}
          aria-label={t('Read-only SQL query editor', 'रीड-ओनली SQL क्वेरी संपादक')}
          className="w-full font-mono text-xs bg-[#0B1F2A] text-[#F4F8F9] p-4 rounded-[8px] border border-[#9CC0C6]/28"
        />

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={isBusy}
            onClick={handleDryRun}
            className="lw-btn px-4 py-2 text-xs font-semibold rounded-[8px] border border-[#9CC0C6]/35 text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] disabled:opacity-45 whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#1FA37A]" />
            {t('Dry-Run Cost Estimate', 'ड्राई-रन लागत अनुमान')}
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={handleExecuteSql}
            className="lw-btn px-4 py-2 text-xs font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] disabled:opacity-45 whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
          >
            <Play className="w-3.5 h-3.5" />
            {t('Run Read-Only SQL', 'रीड-ओनली SQL चलाएँ')}
          </button>
        </div>

        {isBusy && (
          <div className="lw-card-inset p-4 space-y-2.5 lw-skeleton" aria-hidden="true">
            <div className="h-3.5 w-48 bg-[#133B4B] rounded" />
            <div className="h-2.5 w-full bg-[#133B4B] rounded-full" />
          </div>
        )}

        {sqlError && (
          <div
            role="alert"
            className="rounded-[8px] bg-[#0B1F2A] border border-[#E5484D]/65 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
          >
            <div className="flex items-start gap-2.5 text-[#FF9EA1]">
              <ShieldAlert className="w-4 h-4 text-[#E5484D] shrink-0 mt-0.5" />
              <span className="font-medium">{sqlError}</span>
            </div>
            <button
              type="button"
              onClick={() => (lastSqlMode === 'run' ? void handleExecuteSql() : void handleDryRun())}
              className="lw-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-[6px] bg-[#133B4B] text-[#F4F8F9] border border-[#9CC0C6]/25 hover:border-[#F2A900]"
            >
              <RotateCcw className="w-3 h-3" />
              {t('Retry', 'पुनः प्रयास')}
            </button>
          </div>
        )}

        {/* Animated Dry-Run Cost Meter (shows active SQL estimate or overall audit dry-run) */}
        <DryRunCostMeter
          estimatedBytes={
            dryRunResult?.estimatedBytesProcessed ?? report.totalEstimatedBqBytes
          }
          estimatedCostUsd={
            dryRunResult?.estimatedCostUsd ?? report.totalEstimatedBqCostUsd
          }
          estimatedCostInr={
            dryRunResult?.estimatedCostInr ?? report.totalEstimatedBqCostInr
          }
          executionMode={dryRunResult?.executionMode}
          isReadOnlySafe={dryRunResult?.isReadOnlySafe ?? true}
          rejectionReason={dryRunResult?.rejectionReason}
          compact={true}
        />

        {queryResult && (
          <div className="rounded-[8px] border border-[#9CC0C6]/20 overflow-hidden bg-[#0B1F2A]">
            <div className="px-4 py-2.5 bg-[#0E2B38] border-b border-[#9CC0C6]/18 flex items-center justify-between text-xs text-[#9CC0C6] font-mono tabular-nums">
              <span>
                {queryResult.rowCount} {t('row(s) returned', 'पंक्तियाँ प्राप्त')}
              </span>
              <span>{queryResult.executionMs} ms</span>
            </div>
            {queryResult.rows.length === 0 ? (
              <p className="p-4 text-xs text-[#9CC0C6]">
                {t('Query returned 0 rows.', 'क्वेरी से 0 पंक्तियाँ मिलीं।')}
              </p>
            ) : (
              <div className="overflow-x-auto lw-scroll">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-[#9CC0C6]/18 text-[#9CC0C6]">
                      {Object.keys(queryResult.rows[0]).map((col) => (
                        <th key={col} className="py-2.5 px-3 font-semibold whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#9CC0C6]/12">
                    {queryResult.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-[#133B4B]/45">
                        {Object.values(row).map((val, cIdx) => (
                          <td key={cIdx} className="py-2 px-3 text-[#F4F8F9] whitespace-nowrap">
                            {val === null ? 'NULL' : String(val)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
