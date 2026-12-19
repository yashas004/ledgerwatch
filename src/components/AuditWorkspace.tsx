import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Info,
  Layers,
  Lock,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { SAMPLE_DATASETS } from '../shared/samples.ts';
import type {
  AuditFinding,
  AuditReport,
  BatchPipelineSummary,
  ChatTurn,
  GatewayBaseline,
  NormalizedPaymentRow,
  PipelineStreamEvent,
} from '../shared/types.ts';
import {
  formatBytes,
  formatCategoryLabel,
  formatGuardrailStage,
  formatInr,
  formatSeverityLabel,
  severityBadgeClasses,
} from '../utils/format.ts';
import {
  localizeExecutiveSummary,
  localizeFindingText,
  localizeSampleDataset,
  useLanguage,
} from '../utils/i18n.tsx';
import { staggerStyle, useCountUp } from '../utils/motion.ts';
import { AgentLiveTimeline } from './AgentLiveTimeline.tsx';
import { DryRunCostMeter } from './DryRunCostMeter.tsx';
import { type LedgerJumpFilter, RupeeWaterfallChart } from './RupeeWaterfallChart.tsx';

interface AuditWorkspaceProps {
  report: AuditReport | null;
  batchSummary: BatchPipelineSummary | null;
  baselines: GatewayBaseline[];
  isLoadingBaselines?: boolean;
  selectedBaselineId: string;
  onSelectBaseline: (baselineId: string) => void;
  onLockBaselineFromAudit: (auditId: string) => Promise<void>;
  isAuditing: boolean;
  isRunningBatch: boolean;
  liveEvents: PipelineStreamEvent[];
  error: string | null;
  onRetryError: () => void;
  onDismissError: () => void;
  onRunSample: (sampleId: string, objective?: string) => void;
  onRunUpload: (file: File, objective?: string) => void;
  onRunBatchSamples: () => void;
  onSelectBatchReport: (report: AuditReport) => void;
  onBackToBatchMatrix?: () => void;
  onInspectToolCall: (callId: string) => void;
  onOpenSchemaTab: () => void;
  onDownloadAuthorizedCsv: (kind: 'disputes' | 'tally') => Promise<void>;
  chatTurns: ChatTurn[];
  isChatting: boolean;
  onSendChat: (question: string) => void;
}

type ReportSubTab = 'overview' | 'workbench' | 'guardrails';

const SEVERITY_RANK: Record<AuditFinding['severity'], number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  clean: 4,
};

function SeverityBadge({ severity, lang }: { severity: AuditFinding['severity']; lang: 'en' | 'hi' }) {
  const Icon =
    severity === 'critical'
      ? AlertOctagon
      : severity === 'high'
      ? AlertTriangle
      : severity === 'clean'
      ? CheckCircle2
      : Info;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-xs font-semibold whitespace-nowrap ${severityBadgeClasses(
        severity
      )}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{formatSeverityLabel(severity, lang)}</span>
    </span>
  );
}

export function AuditWorkspace({
  report,
  batchSummary,
  baselines,
  isLoadingBaselines = false,
  selectedBaselineId,
  onSelectBaseline,
  onLockBaselineFromAudit,
  isAuditing,
  isRunningBatch,
  liveEvents,
  error,
  onRetryError,
  onDismissError,
  onRunSample,
  onRunUpload,
  onRunBatchSamples,
  onSelectBatchReport,
  onBackToBatchMatrix,
  onInspectToolCall,
  onOpenSchemaTab,
  onDownloadAuthorizedCsv,
  chatTurns,
  isChatting,
  onSendChat,
}: AuditWorkspaceProps) {
  const { lang, t } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isScanningChip, setIsScanningChip] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [objective, setObjective] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [baselineLocked, setBaselineLocked] = useState(false);
  const [subTab, setSubTab] = useState<ReportSubTab>('overview');
  const [ledgerFilter, setLedgerFilter] = useState<LedgerJumpFilter>('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [selectedRow, setSelectedRow] = useState<NormalizedPaymentRow | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [showInlineTrace, setShowInlineTrace] = useState(false);
  const [showOriginalEnglish, setShowOriginalEnglish] = useState(false);

  // Live ticking elapsed counter while streaming audit or batch pipeline
  useEffect(() => {
    if (!isAuditing && !isRunningBatch) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        setElapsedSec((Date.now() - started) / 1000);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [isAuditing, isRunningBatch]);

  // Brief scanning shimmer on newly picked file chip
  useEffect(() => {
    if (!selectedFile) {
      setIsScanningChip(false);
      return;
    }
    setIsScanningChip(true);
    const id = window.setTimeout(() => setIsScanningChip(false), 780);
    return () => window.clearTimeout(id);
  }, [selectedFile]);

  // Close forensic row drawer cleanly on Escape key
  useEffect(() => {
    if (!selectedRow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedRow(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedRow]);

  // Reset forensic drawer, filters, and inline trace when switching to a different audit report
  useEffect(() => {
    setSelectedRow(null);
    setSubTab('overview');
    setLedgerFilter('all');
    setLedgerSearch('');
    setShowInlineTrace(false);
  }, [report?.auditId]);

  const dupSet = useMemo(
    () => new Set(report?.reconciliation.duplicatePaymentIds ?? []),
    [report]
  );
  const unsettledSet = useMemo(
    () =>
      new Set([
        ...(report?.reconciliation.unsettledPaymentIds ?? []),
        ...(report?.reconciliation.shortSettledPaymentIds ?? []),
      ]),
    [report]
  );
  const gstSet = useMemo(
    () => new Set(report?.reconciliation.gstAnomalyPaymentIds ?? []),
    [report]
  );

  const rankedFindings = useMemo(() => {
    if (!report) return [];
    return [...report.findings].sort((a, b) => {
      const rankDiff = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
      if (rankDiff !== 0) return rankDiff;
      return b.rupeeImpactInr - a.rupeeImpactInr;
    });
  }, [report]);

  const actionableIssuesCount = useMemo(
    () => rankedFindings.filter((f) => f.severity !== 'clean' && f.category !== 'clean').length,
    [rankedFindings]
  );

  const totalAtRiskInr = report
    ? report.reconciliation.payoutGapInr + report.reconciliation.duplicateExposureInr
    : 0;
  const breakingChangesCount = report?.schemaDiff.breakingCount ?? 0;
  const grossCapturedInr = report?.reconciliation.grossCapturedInr ?? 0;

  // Count-up animated KPI numbers (< 800ms smooth choreography)
  const animatedIssues = useCountUp(actionableIssuesCount, 650);
  const animatedAtRiskInr = useCountUp(totalAtRiskInr, 780);
  const animatedBreaking = useCountUp(breakingChangesCount, 650);
  const animatedGrossInr = useCountUp(grossCapturedInr, 780);

  const filteredWorkbenchRows = useMemo(() => {
    if (!report) return [];
    const q = ledgerSearch.trim().toLowerCase();
    return report.previewRows.filter((row) => {
      if (ledgerFilter === 'payout_gap' && !unsettledSet.has(row.payment_id)) return false;
      if (ledgerFilter === 'duplicate' && !dupSet.has(row.payment_id)) return false;
      if (ledgerFilter === 'gst' && !gstSet.has(row.payment_id)) return false;
      if (ledgerFilter === 'refund' && row.status !== 'refunded') return false;
      if (!q) return true;
      return (
        row.payment_id.toLowerCase().includes(q) ||
        row.order_id.toLowerCase().includes(q) ||
        row.customer_handle.toLowerCase().includes(q) ||
        (row.utr_number ?? '').toLowerCase().includes(q) ||
        row.notes.toLowerCase().includes(q)
      );
    });
  }, [report, ledgerFilter, ledgerSearch, unsettledSet, dupSet, gstSet]);

  const handleFilePick = (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) handleFilePick(dropped);
  };

  const handleCopyText = (id: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    });
  };

  const handleExportReport = () => {
    if (!report) return;
    const { accessToken: _omit, ...safeReport } = report;
    const blob = new Blob([JSON.stringify(safeReport, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ledgerwatch-audit-${report.auditId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleLockBaseline = async () => {
    if (!report) return;
    await onLockBaselineFromAudit(report.auditId);
    setBaselineLocked(true);
    setTimeout(() => setBaselineLocked(false), 2500);
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = chatInput.trim();
    if (!q || isChatting) return;
    setChatInput('');
    onSendChat(q);
  };

  const handleWaterfallJump = (filter: LedgerJumpFilter) => {
    setLedgerFilter(filter);
    setSubTab('workbench');
    setSelectedRow(null);
  };

  // Error Banner Component with Retry Action
  const errorAlert = error ? (
    <div
      role="alert"
      className="lw-enter rounded-[12px] bg-[#0E2B38] border border-[#E5484D]/70 p-4 flex flex-wrap items-start justify-between gap-4"
    >
      <div className="flex items-start gap-3 min-w-0 max-w-2xl">
        <ShieldAlert className="w-5 h-5 text-[#E5484D] shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#F4F8F9]">
            {t('Audit could not complete', 'ऑडिट पूरा नहीं हो सका')}
          </p>
          <p className="text-xs text-[#FF9EA1] mt-1 leading-relaxed">{error}</p>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onRetryError}
          className="lw-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[8px] bg-[#F2A900] text-[#0B1F2A] text-xs font-semibold hover:bg-[#DDA000]"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          {t('Retry', 'पुनः प्रयास करें')}
        </button>
        <button
          type="button"
          aria-label={t('Dismiss error', 'त्रुटि बंद करें')}
          onClick={onDismissError}
          className="lw-btn p-2 rounded-[8px] text-[#9CC0C6] hover:text-[#F4F8F9] hover:bg-[#133B4B]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  ) : null;

  // 1. LIVE AGENT STREAMING ACTIVITY SCREEN (Priority #1 Moment)
  if (isAuditing || isRunningBatch) {
    return (
      <div className="space-y-6 lw-enter">
        <AgentLiveTimeline
          isStreaming={true}
          isBatch={isRunningBatch}
          elapsedSec={elapsedSec}
          liveEvents={liveEvents}
        />
      </div>
    );
  }

  // 2. EMPTY / UPLOAD DROPZONE & SAMPLE SCENARIOS STATE
  if (!report) {
    return (
      <div className="space-y-6">
        {errorAlert}

        {/* Cross-Gateway Batch Pipeline Matrix (if a batch run completed) */}
        {batchSummary && (
          <div className="lw-card p-6 space-y-4 lw-enter">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <p className="text-xs font-mono text-[#F2A900]">
                  {t('Batch Pipeline', 'बैच पाइपलाइन')} {batchSummary.batchId} ·{' '}
                  {batchSummary.totalFiles} {t('exports', 'फ़ाइलें')} ·{' '}
                  {(batchSummary.totalDurationMs / 1000).toFixed(1)}s
                </p>
                <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9] mt-1">
                  {t(
                    'Unified Multi-Gateway Reconciliation Matrix',
                    'एकीकृत मल्टी-गेटवे मिलान मैट्रिक्स'
                  )}
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                <span className="text-[#9CC0C6]">
                  {t('Gross', 'कुल')}{' '}
                  <strong className="text-[#F4F8F9]">
                    {formatInr(batchSummary.combinedGrossInr)}
                  </strong>
                </span>
                <span className="text-[#FF9EA1]">
                  {t('Payout Gap', 'भुगतान अंतर')}{' '}
                  <strong>{formatInr(batchSummary.combinedPayoutGapInr)}</strong>
                </span>
                <span className="text-[#F2A900]">
                  {t('Schema Drift', 'स्कीमा बदलाव')}{' '}
                  <strong>{batchSummary.combinedBreakingSchemaChanges}</strong>
                </span>
              </div>
            </div>

            <div className="overflow-x-auto lw-scroll">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#9CC0C6]/18 bg-[#0E2B38] text-[#9CC0C6]">
                    <th className="py-2.5 px-4 font-semibold">
                      {t('Export File', 'एक्सपोर्ट फ़ाइल')}
                    </th>
                    <th className="py-2.5 px-4 font-semibold text-right">
                      {t('Rows', 'पंक्तियाँ')}
                    </th>
                    <th className="py-2.5 px-4 font-semibold text-right">
                      {t('Gross', 'कुल राशि')}
                    </th>
                    <th className="py-2.5 px-4 font-semibold text-right">
                      {t('Payout Gap', 'भुगतान अंतर')}
                    </th>
                    <th className="py-2.5 px-4 font-semibold text-right">
                      {t('Schema Drift', 'स्कीमा बदलाव')}
                    </th>
                    <th className="py-2.5 px-4 font-semibold">
                      {t('Guardrails', 'सुरक्षा')}
                    </th>
                    <th className="py-2.5 px-4 font-semibold text-right">
                      {t('Action', 'कार्रवाई')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#9CC0C6]/14 font-mono tabular-nums">
                  {batchSummary.items.map((item) => (
                    <tr key={item.auditId} className="hover:bg-[#0E2B38]/70">
                      <td className="py-3 px-4 font-sans font-semibold text-[#F4F8F9]">
                        {item.fileName}
                      </td>
                      <td className="py-3 px-4 text-right text-[#9CC0C6]">{item.rowCount}</td>
                      <td className="py-3 px-4 text-right text-[#F4F8F9]">
                        {formatInr(item.grossCapturedInr)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-semibold ${
                          item.payoutGapInr > 0 ? 'text-[#FF9EA1]' : 'text-[#6EE7C2]'
                        }`}
                      >
                        {formatInr(item.payoutGapInr)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-semibold ${
                          item.breakingSchemaCount > 0 ? 'text-[#F2A900]' : 'text-[#6EE7C2]'
                        }`}
                      >
                        {item.breakingSchemaCount} {t('breaking', 'ब्रेकिंग')}
                      </td>
                      <td className="py-3 px-4 font-sans text-[#6EE7C2] font-medium">
                        {item.guardrailStatus === 'verified'
                          ? t('Verified', 'सत्यापित')
                          : item.guardrailStatus === 'self_repaired'
                          ? t('Self-repaired', 'स्व-सुधारित')
                          : t('Warnings contained', 'चेतावनी नियंत्रित')}
                      </td>
                      <td className="py-3 px-4 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => onSelectBatchReport(item.report)}
                          className="lw-btn font-semibold text-[#F2A900] hover:underline whitespace-nowrap"
                        >
                          {t('Open Report →', 'रिपोर्ट खोलें →')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left Column: Polished Dropzone with Drag-Over Glow, File Chip & Scanning Shimmer */}
          <div className="lg:col-span-7 lw-card p-6 md:p-8 flex flex-col justify-between">
            <div>
              <p className="text-xs font-medium text-[#F2A900]">
                {t(
                  'Autonomous Payments Auditor · Read-Only SQL & BigQuery Cost Guard',
                  'स्वायत्त भुगतान ऑडिटर · रीड-ओनली SQL व BigQuery लागत सुरक्षा'
                )}
              </p>
              <h1 className="lw-heading-serif text-2xl md:text-3xl font-semibold text-[#F4F8F9] mt-2 leading-tight">
                {t(
                  'Catch silent gateway changes and missing UTR payouts before they corrupt your books',
                  'खातों में गड़बड़ी होने से पहले गेटवे बदलाव और छूटे हुए UTR भुगतान पकड़ें'
                )}
              </h1>
              <p className="text-sm text-[#9CC0C6] mt-3 leading-relaxed max-w-2xl">
                {t(
                  'Upload a Razorpay, Paytm, Cashfree, or UPI export (CSV, JSON, PDF settlement report, or screenshot). The agent picks read-only tools, previews BigQuery dry-run cost first, and verifies duplicates, 18% GST, and payout gaps.',
                  'Razorpay, Paytm, Cashfree या UPI सेटलमेंट फ़ाइल (CSV, JSON, PDF या स्क्रीनशॉट) अपलोड करें। एजेंट स्वयं रीड-ओनली टूल्स चुनता है, पहले BigQuery ड्राई-रन लागत दिखाता है, और दोहरे भुगतान, 18% GST व UTR अंतर सत्यापित करता है।'
                )}
              </p>

              {/* Baseline Schema Selector (with loading skeleton state) */}
              <div className="mt-6">
                <label
                  htmlFor="baseline-select"
                  className="block text-xs font-medium text-[#9CC0C6] mb-2"
                >
                  {t(
                    'BigQuery baseline schema to diff against',
                    'तुलना के लिए BigQuery बेसलाइन स्कीमा चुनें'
                  )}
                </label>
                {isLoadingBaselines && baselines.length === 0 ? (
                  <div className="h-10 w-full rounded-[8px] bg-[#0E2B38] lw-skeleton" />
                ) : (
                  <select
                    id="baseline-select"
                    value={selectedBaselineId}
                    onChange={(e) => onSelectBaseline(e.target.value)}
                    className="w-full px-4 py-2.5 text-sm bg-[#0B1F2A] border border-[#9CC0C6]/28 rounded-[8px] text-[#F4F8F9]"
                  >
                    {baselines.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.columns.length} cols){b.isCustom ? ' [Locked]' : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Polished Dropzone with Drag-Over Saffron Glow */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                aria-label={t(
                  'Upload payment export file',
                  'भुगतान एक्सपोर्ट फ़ाइल अपलोड करें'
                )}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`mt-4 relative overflow-hidden rounded-[12px] border-2 border-dashed p-6 text-center transition-all duration-150 ${
                  isDragging
                    ? 'border-[#F2A900] bg-[#0E2B38] shadow-[0_0_0_4px_rgba(242,169,0,0.18)] scale-[1.005]'
                    : selectedFile
                    ? 'border-[#1FA37A]/65 bg-[#0E2B38]'
                    : 'border-[#9CC0C6]/30 bg-[#0B1F2A]/75 hover:border-[#F2A900]/75 hover:bg-[#0E2B38]/80'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.json,.pdf,.png,.jpg,.jpeg,.webp,text/csv,application/json,application/pdf,image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
                />

                {/* Short scanning shimmer sweep when file is picked or dragged */}
                {(isScanningChip || isDragging) && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 h-1 overflow-hidden bg-[#0B1F2A]"
                  >
                    <div className="h-full w-1/2 bg-gradient-to-r from-transparent via-[#F2A900] to-transparent lw-scan-shimmer" />
                  </div>
                )}

                <div className="w-10 h-10 rounded-full bg-[#133B4B] border border-[#9CC0C6]/25 flex items-center justify-center mx-auto mb-3">
                  <Upload
                    className={`w-5 h-5 transition-transform duration-150 ${
                      isDragging ? 'text-[#F2A900] -translate-y-0.5' : 'text-[#F2A900]'
                    }`}
                  />
                </div>

                {selectedFile ? (
                  <div className="space-y-2">
                    {/* Structured File Chip */}
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="relative overflow-hidden inline-flex items-center gap-2.5 max-w-full px-3.5 py-2 rounded-[8px] bg-[#133B4B] border border-[#1FA37A]/55 text-left"
                    >
                      {isScanningChip && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 overflow-hidden"
                        >
                          <div className="h-full w-1/2 bg-gradient-to-r from-transparent via-[#F2A900]/20 to-transparent lw-scan-shimmer" />
                        </div>
                      )}
                      <FileSpreadsheet className="w-4 h-4 text-[#1FA37A] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[#F4F8F9] truncate max-w-[240px] sm:max-w-[320px]">
                          {selectedFile.name}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-[#9CC0C6]">
                          {formatBytes(selectedFile.size)} ·{' '}
                          {isScanningChip
                            ? t('Scanning header...', 'हेडर स्कैन हो रहा है...')
                            : t('Ready for audit', 'ऑडिट के लिए तैयार')}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={t('Remove selected file', 'चयनित फ़ाइल हटाएँ')}
                        onClick={() => {
                          setSelectedFile(null);
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }}
                        className="lw-btn p-1 rounded-[6px] text-[#9CC0C6] hover:text-[#F4F8F9] hover:bg-[#0B1F2A]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-[#9CC0C6]">
                      {t(
                        'Click dropzone to replace file, or press Run Payment Audit below',
                        'दूसरी फ़ाइल चुनने के लिए क्लिक करें, या नीचे ऑडिट चलाएँ दबाएँ'
                      )}
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="text-sm font-semibold text-[#F4F8F9]">
                      {isDragging
                        ? t(
                            'Release file to load into audit dropzone',
                            'ऑडिट के लिए फ़ाइल यहाँ छोड़ें'
                          )
                        : t(
                            'Drop a settlement export here, or click to browse',
                            'सेटलमेंट एक्सपोर्ट यहाँ ड्रॉप करें, या फ़ाइल चुनें'
                          )}
                    </p>
                    <p className="text-xs text-[#9CC0C6] mt-1">
                      {t(
                        'CSV · JSON · PDF settlement statement · PNG / JPG screenshot (max 10 MB)',
                        'CSV · JSON · PDF सेटलमेंट स्टेटमेंट · PNG / JPG स्क्रीनशॉट (अधिकतम 10 MB)'
                      )}
                    </p>
                  </div>
                )}
              </div>

              {/* Optional Audit Focus */}
              <div className="mt-4">
                <label
                  htmlFor="audit-objective"
                  className="block text-xs font-medium text-[#9CC0C6] mb-2"
                >
                  {t('Optional audit focus', 'वैकल्पिक ऑडिट फोकस')}
                </label>
                <input
                  id="audit-objective"
                  type="text"
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder={t(
                    'e.g., Check missing UTR settlements, rapid VPA repeats, 18% GST accuracy, and schema drift',
                    'उदा., छूटे हुए UTR सेटलमेंट, दोहरे UPI भुगतान, 18% GST और स्कीमा बदलाव जाँचें'
                  )}
                  className="w-full px-4 py-2.5 text-sm bg-[#0B1F2A] border border-[#9CC0C6]/28 rounded-[8px] text-[#F4F8F9] placeholder:text-[#9CC0C6]/55"
                />
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4 text-xs text-[#9CC0C6]">
                <span className="inline-flex items-center gap-1.5">
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#F2A900]" /> CSV / JSON
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[#F2A900]" /> PDF
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5 text-[#F2A900]" />{' '}
                  {t('Screenshot', 'स्क्रीनशॉट')}
                </span>
              </div>

              <button
                type="button"
                disabled={!selectedFile}
                onClick={() => selectedFile && onRunUpload(selectedFile, objective)}
                className="lw-btn px-6 py-2.5 text-sm font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0 inline-flex items-center gap-2"
              >
                {t('Run Payment Audit', 'भुगतान ऑडिट चलाएँ')}
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Right Column: Instant Demo Scenarios & Multi-Gateway Batch */}
          <div className="lg:col-span-5 lw-card p-6 flex flex-col justify-between">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-[#9CC0C6]">
                  {t('Sample Verification Datasets', 'नमूना सत्यापन डेटासेट')}
                </p>
                <button
                  type="button"
                  onClick={onRunBatchSamples}
                  className="lw-btn text-xs font-semibold text-[#F2A900] hover:underline inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Layers className="w-3.5 h-3.5" />
                  {t('Run Multi-Gateway Batch', 'मल्टी-गेटवे बैच चलाएँ')}
                </button>
              </div>
              <h2 className="lw-heading-serif text-xl font-semibold text-[#F4F8F9] mt-1">
                {t('Try a live 90-second audit', 'लाइव 90-सेकंड ऑडिट आज़माएँ')}
              </h2>
              <p className="text-xs text-[#9CC0C6] mt-1 leading-relaxed">
                {t(
                  'Stream any real gateway scenario through the autonomous agent, or download raw files to inspect locally.',
                  'स्वायत्त एजेंट के माध्यम से किसी भी गेटवे परिदृश्य को लाइव चलाएँ, या कच्ची फ़ाइल डाउनलोड करें।'
                )}
              </p>

              <div className="mt-4 divide-y divide-[#9CC0C6]/16">
                {SAMPLE_DATASETS.map((sample, idx) => {
                  const localized = localizeSampleDataset(sample, lang);
                  return (
                    <div key={sample.id} className={idx === 0 ? 'pb-4' : 'py-4'}>
                      <p className="text-xs text-[#9CC0C6]">
                        {localized.gateway} · {sample.rowCount} {t('rows', 'पंक्तियाँ')} ·{' '}
                        {sample.format.toUpperCase()} · {localized.badgeText}
                      </p>
                      <h3 className="text-sm font-semibold text-[#F4F8F9] mt-1">
                        {localized.name}
                      </h3>
                      <p className="text-xs text-[#9CC0C6] mt-1 leading-relaxed">
                        {localized.description}
                      </p>

                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onRunSample(sample.id, objective)}
                          className={`lw-btn px-3.5 py-1.5 text-xs font-semibold rounded-[8px] whitespace-nowrap shrink-0 ${
                            idx === 0
                              ? 'bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000]'
                              : 'bg-[#0B1F2A] border border-[#9CC0C6]/30 text-[#F4F8F9] hover:border-[#F2A900]'
                          }`}
                        >
                          {idx === 0
                            ? t('Run 90s Demo', '90s डेमो चलाएँ')
                            : t('Audit Sample', 'नमूना ऑडिट करें')}
                        </button>
                        <a
                          href={`/api/samples/${sample.id}/download`}
                          download={sample.fileName}
                          className="lw-btn inline-flex items-center gap-1.5 text-xs font-medium text-[#9CC0C6] hover:text-[#F4F8F9] whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {t('Download', 'डाउनलोड')} {sample.format.toUpperCase()}
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 3. POPULATED AUDIT REPORT (Priority #2 & #3 Moments)
  const starterQuestions =
    lang === 'hi'
      ? [
          'कौन-सी payment IDs पर दोहरा शुल्क लगा और कुल अतिरिक्त राशि कितनी है?',
          'बिना बैंक UTR या कम सेटलमेंट वाले सभी ऑर्डरों और सटीक रुपये के अंतर की सूची दें।',
          'क्या 18% जीएसटी या त्वरित VPA दोहराव की कोई विसंगति मिली?',
        ]
      : [
          'Which exact payment IDs were double-charged and what is the total overcharge?',
          'List every captured order with a missing UTR or short payout and the exact rupee gap.',
          'Are there any 18% GST discrepancies or rapid repeat VPA velocity bursts?',
        ];

  const totalDisputeRows =
    report.reconciliation.duplicatePaymentIds.length +
    report.reconciliation.unsettledPaymentIds.length +
    report.reconciliation.shortSettledPaymentIds.length +
    report.reconciliation.gstAnomalyPaymentIds.length;

  const isCleanLedger =
    actionableIssuesCount === 0 &&
    totalAtRiskInr === 0 &&
    !report.schemaDiff.hasBreakingChanges;

  return (
    <div className="space-y-6">
      {errorAlert}

      {/* Batch Switcher Strip when viewing from a Multi-Gateway Batch Run */}
      {batchSummary && batchSummary.items.length > 1 && (
        <div className="lw-card px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {onBackToBatchMatrix && (
              <button
                type="button"
                onClick={onBackToBatchMatrix}
                className="lw-btn px-2.5 py-1 rounded-[6px] bg-[#0B1F2A] border border-[#9CC0C6]/28 text-[#F2A900] font-semibold hover:border-[#F2A900] whitespace-nowrap"
              >
                {t('← All Batch Totals', '← संयुक्त बैच सारांश')}
              </button>
            )}
            <span className="font-medium text-[#9CC0C6]">
              {t('Multi-Gateway Batch', 'मल्टी-गेटवे बैच')} ({batchSummary.totalFiles}{' '}
              {t('exports · Combined Gap', 'फ़ाइलें · संयुक्त अंतर')}{' '}
              <strong className="font-mono text-[#F2A900]">
                {formatInr(batchSummary.combinedPayoutGapInr)}
              </strong>
              )
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {batchSummary.items.map((item) => (
              <button
                key={item.auditId}
                type="button"
                onClick={() => onSelectBatchReport(item.report)}
                className={`lw-btn px-3 py-1.5 rounded-[8px] text-xs font-semibold whitespace-nowrap ${
                  item.auditId === report.auditId
                    ? 'bg-[#F2A900] text-[#0B1F2A]'
                    : 'bg-[#0B1F2A] text-[#F4F8F9] border border-[#9CC0C6]/25 hover:border-[#F2A900]'
                }`}
              >
                {item.fileName}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Clean Success Banner when Ledger has Zero Drift & Zero Discrepancies */}
      {isCleanLedger && (
        <div
          role="status"
          className="lw-enter rounded-[12px] bg-[#0E2B38] border border-[#1FA37A]/65 p-5 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-[#1FA37A] shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-[#F4F8F9]">
                {t(
                  'Ledger Verified Clean — Ready for BigQuery & Tally',
                  'खाता पूर्णतः स्वच्छ सत्यापित — BigQuery और Tally के लिए तैयार'
                )}
              </p>
              <p className="text-xs text-[#9CC0C6] mt-0.5">
                {t(
                  'Zero breaking schema drift, zero duplicate captures, exact 18% GST, and ₹0 bank UTR settlement variance.',
                  'शून्य ब्रेकिंग स्कीमा बदलाव, शून्य दोहरा भुगतान, सटीक 18% GST और ₹0 बैंक UTR सेटलमेंट अंतर।'
                )}
              </p>
            </div>
          </div>
          <span className="font-mono text-xs font-semibold text-[#6EE7C2] px-3 py-1 rounded-[6px] bg-[#0B1F2A] border border-[#1FA37A]/50">
            {t('100% Reconciled', '100% संतुलित')}
          </span>
        </div>
      )}

      {/* Report Header & Authenticated Export Bar */}
      <div className="lw-card p-6 space-y-4 lw-enter">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#9CC0C6]">
              <span className="font-mono text-[#F4F8F9] font-medium truncate max-w-[280px]">
                {report.sourceFileName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {report.rowCount} {t('rows', 'पंक्तियाँ')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                {report.bqDataset} ({report.bqLocation})
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setShowInlineTrace((v) => !v)}
                className="font-mono text-[#F2A900] hover:underline inline-flex items-center gap-1"
              >
                {report.toolTrace.length} {t('tool steps', 'टूल चरण')} (
                {(report.totalDurationMs / 1000).toFixed(1)}s)
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-150 ${
                    showInlineTrace ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>
            <h1 className="lw-heading-serif text-2xl font-semibold text-[#F4F8F9] mt-1.5">
              {t('Verified Payment Audit Report', 'सत्यापित भुगतान ऑडिट रिपोर्ट')}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onDownloadAuthorizedCsv('disputes')}
              className="lw-btn px-3.5 py-2 text-xs font-semibold bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] rounded-[8px] whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {t('Dispute Pack CSV', 'विवाद पैक CSV')} ({totalDisputeRows})
            </button>
            <button
              type="button"
              onClick={() => void onDownloadAuthorizedCsv('tally')}
              className="lw-btn px-3.5 py-2 text-xs font-semibold border border-[#9CC0C6]/30 text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] rounded-[8px] whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {t('Tally / GST CSV', 'Tally / GST CSV')}
            </button>
            <button
              type="button"
              onClick={handleLockBaseline}
              className="lw-btn px-3.5 py-2 text-xs font-semibold border border-[#9CC0C6]/30 text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] rounded-[8px] whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
            >
              {baselineLocked ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#1FA37A]" />{' '}
                  {t('Baseline Locked', 'बेसलाइन लॉक हुआ')}
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5 text-[#F2A900]" />{' '}
                  {t('Lock Schema', 'स्कीमा लॉक करें')}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleExportReport}
              className="lw-btn px-3 py-2 text-xs font-semibold border border-[#9CC0C6]/30 text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] rounded-[8px] whitespace-nowrap shrink-0"
            >
              JSON
            </button>
          </div>
        </div>

        {/* Sub-Navigation Bar */}
        <div className="pt-4 border-t border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B1F2A] rounded-[8px] border border-[#9CC0C6]/18">
            {(
              [
                {
                  id: 'overview',
                  label: t(
                    `Results & Findings (${rankedFindings.length})`,
                    `परिणाम व निष्कर्ष (${rankedFindings.length})`
                  ),
                },
                {
                  id: 'workbench',
                  label: t(
                    `Forensic Workbench (${report.previewRows.length})`,
                    `फ़ोरेंसिक वर्कबेंच (${report.previewRows.length})`
                  ),
                },
                {
                  id: 'guardrails',
                  label: t(
                    `Guardrails (${report.guardrailReport?.checks.length ?? 0})`,
                    `सुरक्षा जाँच (${report.guardrailReport?.checks.length ?? 0})`
                  ),
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
                  subTab === tab.id
                    ? 'bg-[#133B4B] text-[#F4F8F9] border border-[#9CC0C6]/25'
                    : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <span className="text-xs font-mono text-[#6EE7C2] font-medium">
            {t('Guardrails', 'सुरक्षा')}:{' '}
            {report.guardrailReport?.overallStatus === 'self_repaired'
              ? t('self-repaired', 'स्व-सुधारित')
              : report.guardrailReport?.overallStatus === 'warnings_contained'
              ? t('warnings contained', 'चेतावनी नियंत्रित')
              : t('verified', 'सत्यापित')}{' '}
            · {report.selfRepairRounds ?? 0} {t('self-repair(s)', 'स्व-सुधार')}
          </span>
        </div>
      </div>

      {/* Inline Expandable Agent Activity Timeline right inside Results */}
      {showInlineTrace && (
        <div className="lw-enter">
          <AgentLiveTimeline
            isStreaming={false}
            completedTrace={report.toolTrace}
            modelUsed={report.modelUsed}
            agentTurns={report.agentTurns}
            totalDurationMs={report.totalDurationMs}
          />
        </div>
      )}

      {/* PRIORITY #2: SUMMARY STRIP WITH COUNT-UP NUMBERS (Issues, Rupee Impact, Breaking Changes, Gross Volume) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div style={staggerStyle(0)} className="lw-card p-5 lw-enter">
          <p className="text-xs font-medium text-[#9CC0C6]">
            {t('Issues Detected', 'मिले हुए मुद्दे')}
          </p>
          <p
            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
              actionableIssuesCount > 0 ? 'text-[#F2A900]' : 'text-[#6EE7C2]'
            }`}
          >
            {Math.round(animatedIssues)}
          </p>
          <p className="text-xs text-[#9CC0C6] mt-1.5">
            {actionableIssuesCount > 0
              ? t(
                  `Ranked by severity across ${report.toolTrace.length} tool checks`,
                  `${report.toolTrace.length} टूल जाँचों के आधार पर क्रमबद्ध`
                )
              : t('All reconciliation checks passed', 'सभी मिलान जाँचें सफल')}
          </p>
        </div>

        <div style={staggerStyle(1)} className="lw-card p-5 lw-enter">
          <p className="text-xs font-medium text-[#9CC0C6]">
            {t('Rupee Impact at Risk', 'जोखिम में रुपया प्रभाव')}
          </p>
          <p
            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
              totalAtRiskInr > 0 ? 'text-[#FF9EA1]' : 'text-[#6EE7C2]'
            }`}
          >
            {formatInr(Math.round(animatedAtRiskInr * 100) / 100)}
          </p>
          <p className="text-xs text-[#9CC0C6] mt-1.5 tabular-nums">
            {t('UTR Gap', 'UTR अंतर')} {formatInr(report.reconciliation.payoutGapInr)} ·{' '}
            {t('Duplicates', 'दोहरा')}{' '}
            {formatInr(report.reconciliation.duplicateExposureInr)}
          </p>
        </div>

        <div style={staggerStyle(2)} className="lw-card p-5 lw-enter">
          <p className="text-xs font-medium text-[#9CC0C6]">
            {t('Breaking Schema Changes', 'ब्रेकिंग स्कीमा बदलाव')}
          </p>
          <p
            className={`text-2xl font-bold font-mono tabular-nums mt-2 ${
              report.schemaDiff.hasBreakingChanges ? 'text-[#FF9EA1]' : 'text-[#6EE7C2]'
            }`}
          >
            {Math.round(animatedBreaking)}{' '}
            <span className="text-sm font-sans font-semibold text-[#9CC0C6]">
              {report.schemaDiff.hasBreakingChanges
                ? t('breaking', 'ब्रेकिंग')
                : t('safe', 'सुरक्षित')}
            </span>
          </p>
          <button
            type="button"
            onClick={onOpenSchemaTab}
            className="text-xs font-semibold text-[#F2A900] hover:underline mt-1.5 inline-block"
          >
            {t('Inspect side-by-side schema diff →', 'साइड-बाय-साइड स्कीमा तुलना देखें →')}
          </button>
        </div>

        <div style={staggerStyle(3)} className="lw-card p-5 lw-enter">
          <p className="text-xs font-medium text-[#9CC0C6]">
            {t('Gross Captured Volume', 'कुल कैप्चर राशि')}
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#F4F8F9] mt-2">
            {formatInr(Math.round(animatedGrossInr * 100) / 100)}
          </p>
          <p className="text-xs text-[#9CC0C6] mt-1.5 tabular-nums">
            {report.reconciliation.capturedCount} {t('captured', 'कैप्चर')} ·{' '}
            {report.reconciliation.refundedCount} {t('refunded', 'रिफंड')} · MDR{' '}
            {report.reconciliation.effectiveMdrPct}%
          </p>
        </div>
      </div>

      {/* PRIORITY #3: ANIMATED DRY-RUN COST ESTIMATE METER */}
      <div style={staggerStyle(4)} className="lw-enter">
        <DryRunCostMeter
          estimatedBytes={report.totalEstimatedBqBytes}
          estimatedCostUsd={report.totalEstimatedBqCostUsd}
          estimatedCostInr={report.totalEstimatedBqCostInr}
          compact={true}
        />
      </div>

      {/* SUB-TAB 1: RESULTS & RANKED FINDINGS */}
      {subTab === 'overview' && (
        <div key="tab-overview" className="space-y-6 lw-enter">
          {/* Executive Summary */}
          <div className="lw-card p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
                {t(
                  'Executive Summary (Grounded in Verified Tool Outputs)',
                  'कार्यकारी सारांश (सत्यापित टूल आउटपुट पर आधारित)'
                )}
              </h2>
              <div className="flex items-center gap-3 text-xs">
                {lang === 'hi' && (
                  <button
                    type="button"
                    onClick={() => setShowOriginalEnglish((v) => !v)}
                    className="font-semibold text-[#F2A900] hover:underline"
                  >
                    {showOriginalEnglish
                      ? 'हिंदी सारांश देखें'
                      : 'मूल अंग्रेज़ी मॉडल टेक्स्ट देखें'}
                  </button>
                )}
                <span className="text-[#9CC0C6]">
                  {t(
                    'Read-only audit · Human approval required',
                    'रीड-ओनली ऑडिट · मानवीय स्वीकृति आवश्यक'
                  )}
                </span>
              </div>
            </div>
            <p className="text-sm text-[#F4F8F9]/92 leading-relaxed">
              {lang === 'hi' && !showOriginalEnglish
                ? localizeExecutiveSummary(report, 'hi')
                : report.executiveSummary}
            </p>
          </div>

          {/* Ranked Finding Cards with Severity Badges (Priority #2 Moment) */}
          <section aria-label={t('Ranked audit findings', 'क्रमबद्ध ऑडिट निष्कर्ष')} className="space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="lw-heading-serif text-xl font-semibold text-[#F4F8F9]">
                {t(
                  `Ranked Audit Findings (${rankedFindings.length})`,
                  `क्रमबद्ध ऑडिट निष्कर्ष (${rankedFindings.length})`
                )}
              </h2>
              <p className="text-xs text-[#9CC0C6]">
                {t(
                  'Click any cited tool step to open its verified SQL and raw JSON output',
                  'सत्यापित SQL और कच्चा JSON आउटपुट देखने के लिए किसी भी टूल प्रमाण पर क्लिक करें'
                )}
              </p>
            </div>

            <div className="space-y-4">
              {rankedFindings.map((finding, idx) => {
                const localized =
                  lang === 'hi' && !showOriginalEnglish
                    ? localizeFindingText(finding, report, 'hi')
                    : {
                        title: finding.title,
                        explanation: finding.explanation,
                        fixSteps: finding.fixSteps,
                      };

                return (
                  <article
                    key={finding.id}
                    style={staggerStyle(idx, 60, 420)}
                    className="lw-card lw-card-lift lw-enter p-6"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-2 max-w-3xl">
                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="font-mono font-semibold text-[#9CC0C6]">
                            #{String(idx + 1).padStart(2, '0')}
                          </span>
                          <SeverityBadge severity={finding.severity} lang={lang} />
                          <span className="text-[#9CC0C6] font-medium">
                            {formatCategoryLabel(finding.category, lang)}
                          </span>
                        </div>
                        <h3 className="text-base md:text-lg font-semibold text-[#F4F8F9]">
                          {localized.title}
                        </h3>
                      </div>

                      <div className="text-right shrink-0 lw-card-inset px-3.5 py-2">
                        <p className="text-[11px] text-[#9CC0C6]">
                          {t('Verified Impact', 'सत्यापित प्रभाव')}
                        </p>
                        <p
                          className={`text-lg font-bold font-mono tabular-nums ${
                            finding.rupeeImpactInr > 0 ? 'text-[#FF9EA1]' : 'text-[#6EE7C2]'
                          }`}
                        >
                          {formatInr(finding.rupeeImpactInr)}
                        </p>
                      </div>
                    </div>

                    <p className="text-sm text-[#9CC0C6] mt-3 leading-relaxed max-w-4xl">
                      {localized.explanation}
                    </p>

                    {localized.fixSteps.length > 0 && (
                      <div className="mt-4">
                        <p className="text-xs font-semibold text-[#F4F8F9] mb-2">
                          {t('Recommended remediation steps:', 'अनुशंसित समाधान चरण:')}
                        </p>
                        <ol className="list-decimal list-inside space-y-1.5 text-sm text-[#F4F8F9]/90">
                          {localized.fixSteps.map((step, sIdx) => (
                            <li key={sIdx} className="leading-relaxed">
                              {step}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {finding.sqlSnippet && (
                      <div className="mt-4">
                        <div className="flex items-center justify-between text-xs text-[#9CC0C6] mb-1.5">
                          <span className="font-medium">
                            {t(
                              'BigQuery Verification / Migration SQL',
                              'BigQuery सत्यापन / माइग्रेशन SQL'
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyText(finding.id, finding.sqlSnippet || '')}
                            className="lw-btn inline-flex items-center gap-1 text-[#F2A900] hover:underline"
                          >
                            {copiedId === finding.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-[#1FA37A]" />{' '}
                                {t('Copied', 'कॉपी हुआ')}
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" /> {t('Copy SQL', 'SQL कॉपी करें')}
                              </>
                            )}
                          </button>
                        </div>
                        <pre className="bg-[#0B1F2A] border border-[#9CC0C6]/18 text-[#F4F8F9] text-xs font-mono p-3.5 rounded-[8px] overflow-x-auto leading-relaxed lw-scroll">
                          {finding.sqlSnippet}
                        </pre>
                      </div>
                    )}

                    <div className="mt-4 pt-3.5 border-t border-[#9CC0C6]/16 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2 text-[#9CC0C6]">
                        <span className="font-medium text-[#F4F8F9]">
                          {t('Grounded in tool:', 'टूल प्रमाण:')}
                        </span>
                        {finding.citedToolCallIds.map((cid) => {
                          const entry = report.toolTrace.find((tr) => tr.callId === cid);
                          return (
                            <button
                              key={cid}
                              type="button"
                              onClick={() => onInspectToolCall(cid)}
                              className="lw-btn font-mono px-2 py-0.5 rounded-[6px] bg-[#0B1F2A] border border-[#9CC0C6]/25 text-[#F2A900] hover:border-[#F2A900] whitespace-nowrap shrink-0"
                            >
                              {entry ? `${entry.toolName} (#${entry.stepNumber})` : cid}
                            </button>
                          );
                        })}
                      </div>

                      {finding.affectedRowIds.length > 0 && (
                        <div className="text-[#9CC0C6] font-mono truncate max-w-md">
                          {t('Rows', 'पंक्तियाँ')}: {finding.affectedRowIds.slice(0, 6).join(', ')}
                          {finding.affectedRowIds.length > 6
                            ? ` +${finding.affectedRowIds.length - 6}`
                            : ''}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Interactive Rupee Waterfall */}
          <RupeeWaterfallChart
            reconciliation={report.reconciliation}
            onSelectFilter={handleWaterfallJump}
          />

          {/* Payment Rail & Refund/Velocity Diagnostics */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 lw-card overflow-hidden">
              <div className="px-6 py-4 border-b border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-2">
                <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
                  {t('Payment Rail Reconciliation', 'भुगतान माध्यम मिलान')}
                </h2>
                <span className="text-xs font-mono text-[#9CC0C6] tabular-nums">
                  {t('Input GST Credit', 'इनपुट GST क्रेडिट')}:{' '}
                  {formatInr(report.reconciliation.totalGstInr)} ·{' '}
                  <span
                    className={
                      report.reconciliation.gstAnomaliesCount > 0
                        ? 'text-[#FF9EA1] font-semibold'
                        : 'text-[#6EE7C2] font-semibold'
                    }
                  >
                    {report.reconciliation.gstAnomaliesCount > 0
                      ? `${report.reconciliation.gstAnomaliesCount} ${t('GST anomaly', 'GST विसंगति')}`
                      : t('18% GST verified', '18% GST सत्यापित')}
                  </span>
                </span>
              </div>
              <div className="overflow-x-auto lw-scroll">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#9CC0C6]/18 bg-[#0E2B38] text-[#9CC0C6]">
                      <th className="py-2.5 px-4 font-semibold">{t('Method', 'माध्यम')}</th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Txns', 'लेन-देन')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Gross', 'कुल')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Fees + GST', 'शुल्क + GST')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold text-right">MDR %</th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Settled', 'सेटल')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Payout Gap', 'अंतर')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#9CC0C6]/14 font-mono tabular-nums">
                    {report.reconciliation.methodBreakdown.map((m) => (
                      <tr key={m.method} className="hover:bg-[#0E2B38]/70">
                        <td className="py-3 px-4 font-sans font-semibold text-[#F4F8F9] uppercase">
                          {m.method}
                        </td>
                        <td className="py-3 px-4 text-right text-[#9CC0C6]">{m.txnCount}</td>
                        <td className="py-3 px-4 text-right text-[#F4F8F9]">
                          {formatInr(m.grossInr)}
                        </td>
                        <td className="py-3 px-4 text-right text-[#9CC0C6]">
                          {formatInr(m.feesAndGstInr)}
                        </td>
                        <td className="py-3 px-4 text-right text-[#9CC0C6]">
                          {m.effectiveFeePct.toFixed(2)}%
                        </td>
                        <td className="py-3 px-4 text-right text-[#F4F8F9]">
                          {formatInr(m.settledInr)}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-semibold ${
                            m.payoutGapInr > 0 ? 'text-[#FF9EA1]' : 'text-[#6EE7C2]'
                          }`}
                        >
                          {formatInr(m.payoutGapInr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-4 lw-card p-6 space-y-4">
              <div>
                <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
                  {t('Refund & Velocity Signals', 'रिफंड व वेग संकेत')}
                </h2>
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[#9CC0C6]">
                      {t('Refund Rate (vs 3% baseline)', 'रिफंड दर (बनाम 3% सामान्य)')}
                    </span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        report.reconciliation.isRefundSpike
                          ? 'text-[#F2A900]'
                          : 'text-[#6EE7C2]'
                      }`}
                    >
                      {report.reconciliation.refundRatePct}% (
                      {report.reconciliation.refundedCount})
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#9CC0C6]">
                      {t('Velocity / SLA Signals', 'वेग / SLA संकेत')}
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-[#F4F8F9]">
                      {report.velocitySignals?.length ?? 0} {t('flagged', 'चिह्नित')}
                    </span>
                  </div>
                </div>
              </div>

              {report.reconciliation.refundClusters.length > 0 && (
                <div className="pt-3 border-t border-[#9CC0C6]/16">
                  <p className="text-xs font-semibold text-[#F4F8F9] mb-2">
                    {t('Top Refund SKU Clusters', 'शीर्ष रिफंड SKU समूह')}
                  </p>
                  <div className="space-y-1.5">
                    {report.reconciliation.refundClusters.slice(0, 3).map((cluster) => (
                      <div
                        key={cluster.clusterLabel}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-[#9CC0C6] truncate">{cluster.clusterLabel}</span>
                        <span className="font-mono tabular-nums text-[#F2A900] shrink-0">
                          {cluster.refundCount}x · {formatInr(cluster.refundedInr)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {report.velocitySignals && report.velocitySignals.length > 0 && (
                <div className="pt-3 border-t border-[#9CC0C6]/16">
                  <p className="text-xs font-semibold text-[#F4F8F9] mb-2">
                    {t('Temporal & VPA Velocity Signals', 'समय व VPA वेग संकेत')}
                  </p>
                  <div className="space-y-2">
                    {report.velocitySignals.slice(0, 3).map((sig, sIdx) => (
                      <div key={sIdx} className="text-xs">
                        <p className="font-semibold text-[#F2A900]">{sig.title}</p>
                        <p className="text-[#9CC0C6] mt-0.5 leading-relaxed">{sig.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Copy-Ready Gateway Escalation Ticket Draft */}
          {report.supportTicketDraft && (
            <div className="lw-card p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
                    {t(
                      'Gateway Support Escalation Draft (Human-Approved Before Sending)',
                      'गेटवे सपोर्ट शिकायत ड्राफ्ट (भेजने से पहले मानवीय स्वीकृति आवश्यक)'
                    )}
                  </h2>
                  <p className="text-xs text-[#9CC0C6] mt-0.5">
                    {t(
                      'Pre-filled with verified payment IDs, order IDs, and rupee amounts.',
                      'सत्यापित payment IDs, order IDs और रुपये की राशि के साथ तैयार।'
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyText('support-ticket', report.supportTicketDraft)}
                  className="lw-btn px-3.5 py-1.5 text-xs font-semibold border border-[#9CC0C6]/30 rounded-[8px] text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  {copiedId === 'support-ticket' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#1FA37A]" />{' '}
                      {t('Copied', 'कॉपी हुआ')}
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-[#F2A900]" />{' '}
                      {t('Copy Ticket', 'टिकट कॉपी करें')}
                    </>
                  )}
                </button>
              </div>
              <pre className="bg-[#0B1F2A] border border-[#9CC0C6]/18 text-[#F4F8F9] text-xs font-mono p-4 rounded-[8px] overflow-x-auto whitespace-pre-wrap leading-relaxed lw-scroll">
                {report.supportTicketDraft}
              </pre>
            </div>
          )}

          {/* Grounded Follow-up Assistant */}
          <div className="lw-card p-6">
            <div>
              <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9]">
                {t(
                  'Ask a Grounded Follow-Up Question',
                  'रिपोर्ट पर आधारित अनुवर्ती प्रश्न पूछें'
                )}
              </h2>
              <p className="text-xs text-[#9CC0C6] mt-0.5">
                {t(
                  'Answers remain strictly grounded in the verified tool outputs from this audit.',
                  'उत्तर केवल इस ऑडिट के सत्यापित टूल आउटपुट पर आधारित होते हैं।'
                )}
              </p>
            </div>

            <div className="flex flex-wrap gap-2 mt-4">
              {starterQuestions.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={isChatting}
                  onClick={() => onSendChat(q)}
                  className="lw-btn text-left px-3 py-1.5 text-xs text-[#F4F8F9] bg-[#0B1F2A] border border-[#9CC0C6]/22 hover:border-[#F2A900] rounded-[8px] disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>

            {chatTurns.length > 0 && (
              <div className="mt-5 space-y-4 border-t border-[#9CC0C6]/18 pt-5">
                {chatTurns.map((turn, idx) => (
                  <div key={idx} className="space-y-1">
                    <p className="text-xs font-semibold text-[#F2A900]">
                      {turn.role === 'user'
                        ? t('You', 'आप')
                        : t('Ledgerwatch Auditor', 'Ledgerwatch ऑडिटर')}
                    </p>
                    <div
                      className={`text-sm leading-relaxed whitespace-pre-wrap ${
                        turn.role === 'user'
                          ? 'text-[#F4F8F9] font-medium'
                          : 'text-[#F4F8F9]/90'
                      }`}
                    >
                      {turn.text}
                    </div>
                    {turn.guardrailNote && (
                      <p className="text-xs text-[#F2A900] font-medium">{turn.guardrailNote}</p>
                    )}
                    {turn.citedToolCallIds && turn.citedToolCallIds.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                        <span className="text-[#9CC0C6]">{t('Cited:', 'संदर्भ:')}</span>
                        {turn.citedToolCallIds.map((cid) => {
                          const entry = report.toolTrace.find((tr) => tr.callId === cid);
                          return (
                            <button
                              key={cid}
                              type="button"
                              onClick={() => onInspectToolCall(cid)}
                              className="font-mono text-[#F2A900] hover:underline"
                            >
                              {entry ? `${entry.toolName} (#${entry.stepNumber})` : cid}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleChatSubmit} className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={t(
                  'Ask about specific payment IDs, GST credits, missing UTRs, or BigQuery casts...',
                  'किसी विशेष payment ID, GST क्रेडिट, गायब UTR या BigQuery कास्ट के बारे में पूछें...'
                )}
                className="flex-1 px-4 py-2.5 text-sm bg-[#0B1F2A] border border-[#9CC0C6]/28 rounded-[8px] text-[#F4F8F9] placeholder:text-[#9CC0C6]/55"
              />
              <button
                type="submit"
                disabled={!chatInput.trim() || isChatting}
                className="lw-btn px-5 py-2.5 text-sm font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] disabled:opacity-40 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2"
              >
                <Send className="w-3.5 h-3.5" />
                {isChatting ? t('Verifying...', 'जाँच जारी...') : t('Ask', 'पूछें')}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: FORENSIC WORKBENCH */}
      {subTab === 'workbench' && (
        <div key="tab-workbench" className="space-y-4 lw-enter">
          <div className="lw-card overflow-hidden">
            <div className="px-6 py-4 border-b border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9]">
                  {t(
                    `Dispute & Transaction Forensic Workbench (${filteredWorkbenchRows.length} rows)`,
                    `विवाद व लेन-देन फ़ोरेंसिक वर्कबेंच (${filteredWorkbenchRows.length} पंक्तियाँ)`
                  )}
                </h2>
                <p className="text-xs text-[#9CC0C6] mt-0.5">
                  {t(
                    'Click any row to inspect its MDR + 18% GST settlement equation and copy a dispute reference.',
                    'MDR + 18% GST सेटलमेंट समीकरण देखने और विवाद संदर्भ कॉपी करने के लिए किसी भी पंक्ति पर क्लिक करें।'
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#9CC0C6] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={ledgerSearch}
                    onChange={(e) => setLedgerSearch(e.target.value)}
                    placeholder={t(
                      'Filter payment ID, order, UTR...',
                      'payment ID, ऑर्डर, UTR खोजें...'
                    )}
                    className="pl-8 pr-3 py-1.5 text-xs bg-[#0B1F2A] border border-[#9CC0C6]/28 rounded-[8px] text-[#F4F8F9] placeholder:text-[#9CC0C6]/55 w-56"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B1F2A] rounded-[8px] border border-[#9CC0C6]/18">
                  {(
                    [
                      { id: 'all', label: t('All', 'सभी') },
                      {
                        id: 'payout_gap',
                        label: `${t('UTR Gap', 'UTR अंतर')} (${unsettledSet.size})`,
                      },
                      {
                        id: 'duplicate',
                        label: `${t('Duplicates', 'दोहरा')} (${dupSet.size})`,
                      },
                      { id: 'gst', label: `GST (${gstSet.size})` },
                      {
                        id: 'refund',
                        label: `${t('Refunds', 'रिफंड')} (${report.reconciliation.refundedCount})`,
                      },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLedgerFilter(f.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
                        ledgerFilter === f.id
                          ? 'bg-[#133B4B] text-[#F4F8F9] border border-[#9CC0C6]/25'
                          : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {selectedRow &&
              (() => {
                const currentIdx = filteredWorkbenchRows.findIndex(
                  (r) =>
                    r.payment_id === selectedRow.payment_id &&
                    r.raw_index === selectedRow.raw_index
                );
                const prevRow = currentIdx > 0 ? filteredWorkbenchRows[currentIdx - 1] : null;
                const nextRow =
                  currentIdx >= 0 && currentIdx < filteredWorkbenchRows.length - 1
                    ? filteredWorkbenchRows[currentIdx + 1]
                    : null;
                return (
                  <div
                    key={`${selectedRow.payment_id}-${selectedRow.raw_index}`}
                    className="lw-enter px-6 py-4 bg-[#0E2B38] border-b border-[#9CC0C6]/18 flex flex-wrap items-start justify-between gap-4"
                  >
                    <div className="space-y-1.5 text-xs">
                      <p className="font-mono font-bold text-[#F2A900]">
                        {t('Forensic Breakdown', 'फ़ोरेंसिक विवरण')}: {selectedRow.payment_id} ·{' '}
                        {t('Order', 'ऑर्डर')} {selectedRow.order_id} ·{' '}
                        {selectedRow.method.toUpperCase()}
                      </p>
                      <p className="font-mono tabular-nums text-[#F4F8F9]">
                        {t('Gross', 'कुल')} {formatInr(selectedRow.amount_inr)} − MDR{' '}
                        {formatInr(selectedRow.fee_inr)} − GST{' '}
                        {formatInr(selectedRow.tax_gst_inr)} (18%:{' '}
                        {formatInr(Math.round(selectedRow.fee_inr * 18) / 100)}) ={' '}
                        {t('Expected Net', 'अपेक्षित शुद्ध')}{' '}
                        <strong>{formatInr(selectedRow.net_payout_inr)}</strong> vs{' '}
                        {t('Settled', 'सेटल')}{' '}
                        <strong
                          className={
                            selectedRow.net_payout_inr - selectedRow.settled_amount_inr > 1
                              ? 'text-[#FF9EA1]'
                              : 'text-[#6EE7C2]'
                          }
                        >
                          {formatInr(selectedRow.settled_amount_inr)}
                        </strong>
                      </p>
                      <p className="text-[#9CC0C6]">
                        UTR:{' '}
                        <span className="font-mono text-[#F4F8F9]">
                          {selectedRow.utr_number ?? t('MISSING', 'गायब')}
                        </span>{' '}
                        · {t('Customer', 'ग्राहक')}:{' '}
                        <span className="font-mono text-[#F4F8F9]">
                          {selectedRow.customer_handle || '—'}
                        </span>{' '}
                        · {t('Notes', 'नोट्स')}: {selectedRow.notes || '—'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <div className="inline-flex items-center border border-[#9CC0C6]/28 rounded-[8px] bg-[#0B1F2A] overflow-hidden">
                        <button
                          type="button"
                          disabled={!prevRow}
                          aria-label={t('Previous row', 'पिछली पंक्ति')}
                          onClick={() => prevRow && setSelectedRow(prevRow)}
                          className="p-1.5 text-[#F4F8F9] hover:bg-[#133B4B] disabled:opacity-30"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-2 text-[11px] font-mono tabular-nums text-[#9CC0C6] border-x border-[#9CC0C6]/18">
                          {currentIdx >= 0
                            ? `${currentIdx + 1}/${filteredWorkbenchRows.length}`
                            : '—'}
                        </span>
                        <button
                          type="button"
                          disabled={!nextRow}
                          aria-label={t('Next row', 'अगली पंक्ति')}
                          onClick={() => nextRow && setSelectedRow(nextRow)}
                          className="p-1.5 text-[#F4F8F9] hover:bg-[#133B4B] disabled:opacity-30"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(
                            `row-${selectedRow.payment_id}-${selectedRow.raw_index}`,
                            `Dispute Reference | Payment: ${selectedRow.payment_id} | Order: ${
                              selectedRow.order_id
                            } | Amount: ${formatInr(selectedRow.amount_inr)} | Expected Net: ${formatInr(
                              selectedRow.net_payout_inr
                            )} | Settled: ${formatInr(
                              selectedRow.settled_amount_inr
                            )} | Variance: ${formatInr(
                              Math.max(0, selectedRow.net_payout_inr - selectedRow.settled_amount_inr)
                            )} | UTR: ${selectedRow.utr_number ?? 'MISSING'}`
                          )
                        }
                        className="lw-btn px-3 py-1.5 text-xs font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] inline-flex items-center gap-1.5"
                      >
                        {copiedId === `row-${selectedRow.payment_id}-${selectedRow.raw_index}` ? (
                          <>
                            <Check className="w-3.5 h-3.5" /> {t('Copied', 'कॉपी हुआ')}
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />{' '}
                            {t('Copy Row Dispute', 'विवाद कॉपी करें')}
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedRow(null)}
                        className="px-2.5 py-1.5 text-xs text-[#9CC0C6] hover:text-[#F4F8F9]"
                      >
                        {t('Close', 'बंद करें')}
                      </button>
                    </div>
                  </div>
                );
              })()}

            {filteredWorkbenchRows.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-semibold text-[#F4F8F9]">
                  {t('No matching transactions for this filter', 'इस फ़िल्टर में कोई लेन-देन नहीं मिला')}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setLedgerFilter('all');
                    setLedgerSearch('');
                  }}
                  className="lw-btn px-3.5 py-1.5 text-xs font-semibold rounded-[8px] bg-[#0B1F2A] border border-[#9CC0C6]/30 text-[#F2A900]"
                >
                  {t('Show all rows', 'सभी पंक्तियाँ दिखाएँ')}
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto lw-scroll">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#9CC0C6]/18 bg-[#0E2B38] text-[#9CC0C6]">
                      <th className="py-2.5 px-4 font-semibold">Payment ID</th>
                      <th className="py-2.5 px-4 font-semibold">Order ID</th>
                      <th className="py-2.5 px-4 font-semibold">{t('Flags', 'स्थिति')}</th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Amount', 'राशि')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Expected Net', 'अपेक्षित शुद्ध')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        {t('Settled', 'सेटल')}
                      </th>
                      <th className="py-2.5 px-4 font-semibold">Bank UTR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#9CC0C6]/14 font-mono tabular-nums">
                    {filteredWorkbenchRows.map((row) => {
                      const flags: string[] = [];
                      if (dupSet.has(row.payment_id)) flags.push(t('Duplicate', 'दोहरा'));
                      if (unsettledSet.has(row.payment_id))
                        flags.push(t('Payout Gap', 'UTR अंतर'));
                      if (gstSet.has(row.payment_id)) flags.push(t('GST Alert', 'GST त्रुटि'));
                      if (row.status === 'refunded') flags.push(t('Refunded', 'रिफंड'));
                      const active =
                        selectedRow?.payment_id === row.payment_id &&
                        selectedRow?.raw_index === row.raw_index;
                      return (
                        <tr
                          key={`${row.payment_id}-${row.raw_index}`}
                          onClick={() => setSelectedRow(row)}
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedRow(row);
                            }
                          }}
                          className={`cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#0B1F2A]'
                              : flags.length > 0
                              ? 'bg-[#E5484D]/10 hover:bg-[#E5484D]/18'
                              : 'hover:bg-[#0E2B38]/70'
                          }`}
                        >
                          <td className="py-3 px-4 text-[#F4F8F9] font-semibold whitespace-nowrap">
                            {row.payment_id}
                          </td>
                          <td className="py-3 px-4 text-[#9CC0C6] whitespace-nowrap">
                            {row.order_id}
                          </td>
                          <td className="py-3 px-4 font-sans whitespace-nowrap">
                            {flags.length > 0 ? (
                              <span className="text-[#FF9EA1] font-semibold">
                                {flags.join(' · ')}
                              </span>
                            ) : (
                              <span className="text-[#6EE7C2]">{t('Clean', 'स्वच्छ')}</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right text-[#F4F8F9] whitespace-nowrap">
                            {formatInr(row.amount_inr)}
                          </td>
                          <td className="py-3 px-4 text-right text-[#9CC0C6] whitespace-nowrap">
                            {formatInr(row.net_payout_inr)}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-[#F4F8F9] whitespace-nowrap">
                            {formatInr(row.settled_amount_inr)}
                          </td>
                          <td className="py-3 px-4 text-[#9CC0C6] whitespace-nowrap">
                            {row.utr_number ?? (
                              <span className="text-[#FF9EA1] font-sans font-semibold">
                                {t('Missing', 'गायब')}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 3: GUARDRAILS & SELF-VERIFICATION */}
      {subTab === 'guardrails' && report.guardrailReport && (
        <div key="tab-guardrails" className="space-y-4 lw-enter">
          <div className="lw-card overflow-hidden">
            <div className="px-6 py-4 border-b border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9] inline-flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#1FA37A]" />
                  {t(
                    'Multi-Stage Deterministic Guardrail Report',
                    'बहु-स्तरीय सुरक्षा व स्व-सत्यापन रिपोर्ट'
                  )}
                </h2>
                <p className="text-xs text-[#9CC0C6] mt-0.5">
                  {t(
                    'Input injection scanning, PII masking, SQL AST verification, BigQuery cost ceiling, and output grounding.',
                    'इनपुट इंजेक्शन जाँच, PII मास्किंग, SQL AST सत्यापन, BigQuery लागत सीमा और आउटपुट ग्राउंडिंग।'
                  )}
                </p>
              </div>
              <span className="text-xs font-mono text-[#F4F8F9]">
                {t('Injections', 'इंजेक्शन')}: {report.guardrailReport.injectionSignalsDetected}{' '}
                · PII: {report.guardrailReport.piiPatternsRedacted} ·{' '}
                {t('Self-Repairs', 'स्व-सुधार')}: {report.guardrailReport.selfRepairRounds}
              </span>
            </div>

            <div className="divide-y divide-[#9CC0C6]/14">
              {report.guardrailReport.checks.map((chk) => (
                <div
                  key={chk.id}
                  className="px-6 py-4 flex flex-wrap items-start justify-between gap-4 text-xs"
                >
                  <div className="max-w-3xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-[#F2A900]">{chk.id}</span>
                      <span aria-hidden="true" className="text-[#9CC0C6]/45">
                        ·
                      </span>
                      <span className="text-[#9CC0C6]">
                        {formatGuardrailStage(chk.stage, lang)}
                      </span>
                      <span aria-hidden="true" className="text-[#9CC0C6]/45">
                        ·
                      </span>
                      <span className="font-semibold text-[#F4F8F9]">{chk.name}</span>
                    </div>
                    <p className="text-[#9CC0C6] mt-1 leading-relaxed">{chk.detail}</p>
                  </div>

                  <div className="text-right shrink-0 font-mono">
                    <span
                      className={`font-semibold uppercase ${
                        chk.status === 'pass'
                          ? 'text-[#6EE7C2]'
                          : chk.status === 'repaired'
                          ? 'text-[#F2A900]'
                          : chk.status === 'warn'
                          ? 'text-[#F2A900]'
                          : 'text-[#FF9EA1]'
                      }`}
                    >
                      {chk.status === 'pass'
                        ? t('PASS', 'सफल')
                        : chk.status === 'repaired'
                        ? t('REPAIRED', 'सुधारित')
                        : chk.status === 'warn'
                        ? t('WARN', 'चेतावनी')
                        : t('BLOCKED', 'रोका गया')}
                    </span>
                    {chk.metric && <p className="text-[#9CC0C6] mt-0.5">{chk.metric}</p>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {report.guardrailReport.flaggedInjectionRows.length > 0 && (
            <div className="lw-card p-5 border-[#F2A900]/55 text-xs">
              <p className="font-bold text-[#F2A900]">
                {t(
                  'Quarantined Adversarial Instructions Detected Inside Payment Data',
                  'भुगतान डेटा के भीतर छिपे दुर्भावनापूर्ण निर्देश क्वारंटीन किए गए'
                )}
              </p>
              <p className="text-[#9CC0C6] mt-1">
                {t(
                  'The following rows contained embedded prompt-injection phrasing. Ledgerwatch audited their numeric amounts deterministically while ignoring embedded commands:',
                  'निम्नलिखित पंक्तियों में प्रॉम्प्ट-इंजेक्शन निर्देश छिपे थे। Ledgerwatch ने छिपे आदेशों को अनदेखा करते हुए केवल संख्यात्मक राशि का ऑडिट किया:'
                )}
              </p>
              <ul className="list-disc list-inside mt-2 font-mono text-[#F4F8F9] space-y-1">
                {report.guardrailReport.flaggedInjectionRows.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
