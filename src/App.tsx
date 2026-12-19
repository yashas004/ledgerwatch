import { useEffect, useState } from 'react';
import {
  Cloud,
  Database,
  FileSearch,
  FlaskConical,
  GitCompare,
  Home,
  Menu,
  Scale,
  X,
} from 'lucide-react';
import { AuditWorkspace } from './components/AuditWorkspace.tsx';
import { EvalHarnessView } from './components/EvalHarnessView.tsx';
import { HomePage } from './components/HomePage.tsx';
import { InfraDeployView } from './components/InfraDeployView.tsx';
import { SchemaCostView } from './components/SchemaCostView.tsx';
import { ToolTraceView } from './components/ToolTraceView.tsx';
import { GATEWAY_BASELINES, SAMPLE_DATASETS } from './shared/samples.ts';
import type {
  AuditReport,
  BatchPipelineSummary,
  ChatTurn,
  GatewayBaseline,
  PipelineStreamEvent,
} from './shared/types.ts';
import { formatInr } from './utils/format.ts';
import { LanguageToggle, useLanguage } from './utils/i18n.tsx';
import { useTabVisibilityPause } from './utils/motion.ts';

type WorkspaceTab = 'audit' | 'schema' | 'trace' | 'evals' | 'deploy';

const HISTORY_STORAGE_KEY = 'ledgerwatch_recent_audits_v3';

interface SavedAuditSummary {
  auditId: string;
  fileName: string;
  createdAt: string;
  breakingCount: number;
  atRiskInr: number;
  report: AuditReport;
}

type LastActionState =
  | { kind: 'stream'; payload: Record<string, unknown> }
  | { kind: 'batch' }
  | null;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read binary file.'));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read text file.'));
    reader.readAsText(file);
  });
}

function inferMimeType(file: File): string {
  if (file.type) return file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'text/csv';
}

export default function App() {
  useTabVisibilityPause();
  const { langEpoch, t } = useLanguage();

  const [showHome, setShowHome] = useState(true);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('audit');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [batchSummary, setBatchSummary] = useState<BatchPipelineSummary | null>(null);
  const [baselines, setBaselines] = useState<GatewayBaseline[]>(GATEWAY_BASELINES);
  const [isLoadingBaselines, setIsLoadingBaselines] = useState(true);
  const [selectedBaselineId, setSelectedBaselineId] = useState<string>('razorpay_v2_3');
  const [isAuditing, setIsAuditing] = useState(false);
  const [isRunningBatch, setIsRunningBatch] = useState(false);
  const [liveEvents, setLiveEvents] = useState<PipelineStreamEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<LastActionState>(null);
  const [highlightedCallId, setHighlightedCallId] = useState<string | null>(null);
  const [chatTurns, setChatTurns] = useState<ChatTurn[]>([]);
  const [isChatting, setIsChatting] = useState(false);
  // Keep HMAC session access tokens strictly in React memory (never persisted in localStorage)
  const [sessionTokens, setSessionTokens] = useState<Record<string, string>>({});
  const [recentAudits, setRecentAudits] = useState<SavedAuditSummary[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as SavedAuditSummary[];
      return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    let active = true;
    fetch('/api/baselines')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { baselines?: GatewayBaseline[] } | null) => {
        if (active && data?.baselines && data.baselines.length > 0) {
          setBaselines(data.baselines);
        }
      })
      .catch(() => {
        // Default built-in baselines remain active
      })
      .finally(() => {
        if (active) setIsLoadingBaselines(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  // Smooth crossfade class on language switch WITHOUT unmounting active views or losing focus/state
  const [isLangFading, setIsLangFading] = useState(false);
  useEffect(() => {
    if (langEpoch === 0) return;
    setIsLangFading(true);
    const timer = window.setTimeout(() => setIsLangFading(false), 190);
    return () => window.clearTimeout(timer);
  }, [langEpoch]);

  // Reset window scroll position when switching between Home and Workspace or changing tabs
  useEffect(() => {
    if (!showHome && activeTab === 'trace' && highlightedCallId) {
      return;
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [showHome, activeTab, highlightedCallId]);

  const recordAudit = (nextReport: AuditReport) => {
    if (nextReport.accessToken) {
      setSessionTokens((prev) => ({ ...prev, [nextReport.auditId]: nextReport.accessToken! }));
    }
    setReport(nextReport);
    setChatTurns([]);
    setHighlightedCallId(null);
    setActiveTab('audit');

    // Strip ephemeral token before caching display summary in localStorage
    const { accessToken: _omit, ...tokenlessReport } = nextReport;
    const entry: SavedAuditSummary = {
      auditId: nextReport.auditId,
      fileName: nextReport.sourceFileName,
      createdAt: nextReport.createdAt,
      breakingCount: nextReport.schemaDiff.breakingCount,
      atRiskInr:
        nextReport.reconciliation.payoutGapInr +
        nextReport.reconciliation.duplicateExposureInr,
      report: tokenlessReport,
    };

    setRecentAudits((prev) => {
      const updated = [entry, ...prev.filter((p) => p.auditId !== entry.auditId)].slice(0, 5);
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // Ignore storage quota errors
      }
      return updated;
    });
  };

  const executeStreamingAudit = async (payload: Record<string, unknown>) => {
    setLastAction({ kind: 'stream', payload });
    setShowHome(false);
    setIsAuditing(true);
    setLiveEvents([]);
    setError(null);
    setActiveTab('audit');
    setMobileMenuOpen(false);

    try {
      const res = await fetch('/api/audit/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errData.error || 'Audit failed on server.');
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        setError('Streaming response unavailable.');
        return;
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let finalReceived = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const line = frame
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (!line) continue;
          try {
            const event = JSON.parse(line.slice(6)) as PipelineStreamEvent;
            if (event.type === 'report:final') {
              finalReceived = true;
              recordAudit(event.report);
            } else if (event.type === 'error') {
              setError(event.message);
            } else {
              setLiveEvents((prev) => [...prev, event]);
            }
          } catch {
            // Ignore malformed SSE frame
          }
        }
      }

      if (!finalReceived) {
        setError((prev) => prev || 'Audit stream ended before completing verification.');
      }
    } catch {
      setError('Could not reach the Ledgerwatch audit server. Please retry.');
    } finally {
      setIsAuditing(false);
    }
  };

  const handleRunSample = (
    sampleId: string,
    objective?: string,
    useSampleDefaultBaseline = false
  ) => {
    const sampleDefault =
      SAMPLE_DATASETS.find((s) => s.id === sampleId)?.defaultBaselineId ?? 'razorpay_v2_3';
    const baselineToUse = useSampleDefaultBaseline ? sampleDefault : selectedBaselineId;
    if (useSampleDefaultBaseline && selectedBaselineId !== sampleDefault) {
      setSelectedBaselineId(sampleDefault);
    }
    void executeStreamingAudit({
      sampleId,
      baselineId: baselineToUse,
      userObjective: objective?.trim() || undefined,
    });
  };

  const handleRunUpload = async (file: File, objective?: string) => {
    const MAX_BYTES = 10 * 1024 * 1024;
    if (file.size === 0) {
      setShowHome(false);
      setActiveTab('audit');
      setError(
        t(
          `Uploaded file "${file.name}" is empty (0 bytes). Please choose a valid payment export.`,
          `अपलोड की गई फ़ाइल "${file.name}" खाली है (0 बाइट्स)। कृपया मान्य भुगतान फ़ाइल चुनें।`
        )
      );
      return;
    }
    if (file.size > MAX_BYTES) {
      setShowHome(false);
      setActiveTab('audit');
      setError(
        t(
          `File "${file.name}" exceeds the 10 MB upload limit. Please export a smaller date window.`,
          `फ़ाइल "${file.name}" 10 MB सीमा से बड़ी है। कृपया छोटी अवधि का एक्सपोर्ट चुनें।`
        )
      );
      return;
    }

    const lowerName = file.name.toLowerCase();
    const hasAllowedExt =
      lowerName.endsWith('.csv') ||
      lowerName.endsWith('.json') ||
      lowerName.endsWith('.pdf') ||
      lowerName.endsWith('.png') ||
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.webp');
    if (!hasAllowedExt) {
      setShowHome(false);
      setActiveTab('audit');
      setError(
        t(
          `Unsupported file format "${file.name}". Please upload CSV, JSON, PDF, or PNG/JPG/WEBP.`,
          `असमर्थित फ़ाइल प्रारूप "${file.name}"। कृपया CSV, JSON, PDF या PNG/JPG/WEBP अपलोड करें।`
        )
      );
      return;
    }

    const mimeType = inferMimeType(file);
    const isBinary = mimeType === 'application/pdf' || mimeType.startsWith('image/');
    try {
      if (isBinary) {
        const base64Content = await readFileAsBase64(file);
        await executeStreamingAudit({
          fileName: file.name,
          mimeType,
          base64Content,
          baselineId: selectedBaselineId,
          userObjective: objective?.trim() || undefined,
        });
      } else {
        const textContent = await readFileAsText(file);
        await executeStreamingAudit({
          fileName: file.name,
          mimeType,
          textContent,
          baselineId: selectedBaselineId,
          userObjective: objective?.trim() || undefined,
        });
      }
    } catch (err: unknown) {
      setShowHome(false);
      setActiveTab('audit');
      setError(
        err instanceof Error
          ? err.message
          : t('Failed to read uploaded file.', 'अपलोड की गई फ़ाइल पढ़ने में त्रुटि।')
      );
    }
  };

  const handleRunBatchSamples = async () => {
    setLastAction({ kind: 'batch' });
    setShowHome(false);
    setIsRunningBatch(true);
    setLiveEvents([]);
    setError(null);
    setReport(null);
    setActiveTab('audit');
    setMobileMenuOpen(false);
    try {
      const res = await fetch('/api/pipeline/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            { sampleId: 'razorpay_drift_demo', baselineId: 'razorpay_v2_3' },
            { sampleId: 'paytm_json_drift', baselineId: 'razorpay_v2_3' },
          ],
        }),
      });
      const data = (await res.json()) as { batch?: BatchPipelineSummary; error?: string };
      if (!res.ok || data.error || !data.batch) {
        setError(data.error || 'Batch pipeline execution failed.');
      } else {
        setBatchSummary(data.batch);
        const tokenMap: Record<string, string> = {};
        for (const item of data.batch.items) {
          if (item.accessToken) tokenMap[item.auditId] = item.accessToken;
        }
        setSessionTokens((prev) => ({ ...prev, ...tokenMap }));
      }
    } catch {
      setError('Could not reach the cross-gateway batch pipeline endpoint.');
    } finally {
      setIsRunningBatch(false);
    }
  };

  const handleRetryLastAction = () => {
    if (lastAction?.kind === 'batch') {
      void handleRunBatchSamples();
    } else if (lastAction?.kind === 'stream') {
      void executeStreamingAudit(lastAction.payload);
    } else {
      handleRunSample('razorpay_drift_demo');
    }
  };

  const getTokenForAudit = (auditId: string): string | undefined => {
    return report?.auditId === auditId && report.accessToken
      ? report.accessToken
      : sessionTokens[auditId];
  };

  const handleLockBaselineFromAudit = async (auditId: string) => {
    const token = getTokenForAudit(auditId);
    try {
      const res = await fetch('/api/baselines/from-audit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-Audit-Token': token } : {}),
        },
        body: JSON.stringify({ auditId }),
      });
      const data = (await res.json()) as {
        baseline?: GatewayBaseline;
        baselines?: GatewayBaseline[];
        error?: string;
      };
      if (res.ok && data.baselines && data.baseline) {
        setBaselines(data.baselines);
        setSelectedBaselineId(data.baseline.id);
      } else if (data.error) {
        setError(data.error);
      }
    } catch {
      setError('Network error while locking schema baseline.');
    }
  };

  const handleDownloadAuthorizedCsv = async (kind: 'disputes' | 'tally') => {
    if (!report) return;
    const token = getTokenForAudit(report.auditId);
    const endpoint =
      kind === 'disputes'
        ? `/api/audit/${report.auditId}/export/disputes.csv`
        : `/api/audit/${report.auditId}/export/tally.csv`;

    try {
      const res = await fetch(endpoint, {
        headers: token ? { 'X-Audit-Token': token } : {},
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          data.error ||
            'Could not download CSV export. Re-run the audit to refresh session access.'
        );
        return;
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        kind === 'disputes'
          ? `ledgerwatch-disputes-${report.auditId}.csv`
          : `ledgerwatch-tally-gst-${report.auditId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('Network error while downloading export.');
    }
  };

  const handleSendChat = async (question: string) => {
    if (!report) return;
    const token = getTokenForAudit(report.auditId);
    const now = new Date().toISOString();
    setChatTurns((prev) => [...prev, { role: 'user', text: question, timestamp: now }]);
    setIsChatting(true);
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-Audit-Token': token } : {}),
        },
        body: JSON.stringify({
          auditId: report.auditId,
          question,
        }),
      });
      const data = (await res.json()) as {
        answer?: string;
        citedToolCallIds?: string[];
        guardrailNote?: string;
        error?: string;
      };
      const replyText =
        data.answer ||
        data.error ||
        'Unable to answer from the current audit session.';
      setChatTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: replyText,
          citedToolCallIds: data.citedToolCallIds,
          guardrailNote: data.guardrailNote,
          timestamp: new Date().toISOString(),
        },
      ]);
    } catch {
      setChatTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: 'Network error while contacting the audit assistant.',
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setIsChatting(false);
    }
  };

  const handleInspectToolCall = (callId: string) => {
    setHighlightedCallId(callId);
    setActiveTab('trace');
  };

  const handleResetAudit = () => {
    setReport(null);
    setBatchSummary(null);
    setChatTurns([]);
    setError(null);
    setHighlightedCallId(null);
    setActiveTab('audit');
  };

  const tabMeta: Record<WorkspaceTab, { label: string; breadcrumb: string }> = {
    audit: {
      label: t('Audit Workspace', 'ऑडिट कार्यक्षेत्र'),
      breadcrumb: t('Audit Workspace', 'ऑडिट कार्यक्षेत्र'),
    },
    schema: {
      label: t('Schema & Cost Guard', 'स्कीमा व लागत सुरक्षा'),
      breadcrumb: t('Schema & Cost Guard', 'स्कीमा व लागत सुरक्षा'),
    },
    trace: {
      label: t('Agent Tool Trace', 'एजेंट टूल ट्रेस'),
      breadcrumb: t('Agent Tool Trace', 'एजेंट टूल ट्रेस'),
    },
    evals: {
      label: t('Eval & Safety Studio', 'ईवैल व सुरक्षा स्टूडियो'),
      breadcrumb: t('Eval & Safety Studio', 'ईवैल व सुरक्षा स्टूडियो'),
    },
    deploy: {
      label: t('GCP Deploy & Budget', 'GCP डिप्लॉय व बजट'),
      breadcrumb: t('GCP Deploy & Budget', 'GCP डिप्लॉय व बजट'),
    },
  };

  const navItems: Array<{ id: WorkspaceTab; icon: typeof FileSearch; label: string }> = [
    { id: 'audit', icon: FileSearch, label: tabMeta.audit.label },
    { id: 'schema', icon: GitCompare, label: tabMeta.schema.label },
    { id: 'trace', icon: Database, label: tabMeta.trace.label },
    { id: 'evals', icon: FlaskConical, label: tabMeta.evals.label },
    { id: 'deploy', icon: Cloud, label: tabMeta.deploy.label },
  ];

  const activeReportWithToken: AuditReport | null = report
    ? { ...report, accessToken: getTokenForAudit(report.auditId) }
    : null;

  if (showHome) {
    return (
      <div className={isLangFading ? 'lw-lang-fade' : undefined}>
        <HomePage
          onOpenWorkspace={(tab = 'audit') => {
            setActiveTab(tab);
            setShowHome(false);
          }}
          onLaunchSample={(sampleId) => handleRunSample(sampleId, undefined, true)}
          onLaunchBatch={() => void handleRunBatchSamples()}
          onUploadFileFromHome={(file) => void handleRunUpload(file)}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-[#0B1F2A] text-[#F4F8F9]">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-[#081720]/75 backdrop-blur-[2px] z-30 lg:hidden transition-opacity duration-150"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-64 shrink-0 bg-[#081720] border-r border-[#9CC0C6]/18 text-[#F4F8F9] flex flex-col justify-between transition-transform duration-200 ease-out ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="overflow-y-auto lw-scroll">
          <div className="h-14 px-6 flex items-center justify-between border-b border-[#9CC0C6]/16">
            <button
              type="button"
              onClick={() => {
                setShowHome(true);
                setMobileMenuOpen(false);
              }}
              className="lw-btn flex items-center gap-2.5 text-left whitespace-nowrap shrink-0"
            >
              <Scale className="w-5 h-5 text-[#F2A900] shrink-0" />
              <span className="lw-heading-serif text-lg font-semibold tracking-tight text-[#F4F8F9]">
                Ledgerwatch
              </span>
            </button>
            <button
              type="button"
              aria-label={t('Close navigation menu', 'मेनू बंद करें')}
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1.5 rounded-[8px] text-[#9CC0C6] hover:text-[#F4F8F9]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav
            className={`p-4 space-y-1 ${isLangFading ? 'lw-lang-fade' : ''}`}
            aria-label={t('Primary workspace navigation', 'मुख्य कार्यक्षेत्र नेविगेशन')}
          >
            <button
              type="button"
              onClick={() => {
                setShowHome(true);
                setMobileMenuOpen(false);
              }}
              className="lw-btn w-full flex items-center gap-3 px-4 py-2.5 rounded-[8px] text-sm font-medium text-[#9CC0C6] hover:text-[#F4F8F9] hover:bg-[#133B4B]/70 whitespace-nowrap"
            >
              <Home className="w-4 h-4 shrink-0 text-[#9CC0C6]" />
              <span className="truncate">{t('Home', 'होम')}</span>
            </button>

            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`lw-btn w-full flex items-center gap-3 px-4 py-2.5 rounded-[8px] text-sm font-medium whitespace-nowrap ${
                    active
                      ? 'bg-[#133B4B] text-[#F4F8F9] border border-[#9CC0C6]/25'
                      : 'text-[#9CC0C6] hover:text-[#F4F8F9] hover:bg-[#133B4B]/60 border border-transparent'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      active ? 'text-[#F2A900]' : 'text-[#9CC0C6]'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          {recentAudits.length > 0 && (
            <div className="px-4 pt-4 mt-2 border-t border-[#9CC0C6]/16">
              <p className="px-2 text-xs font-medium text-[#9CC0C6] mb-2">
                {t('Recent Audits', 'हाल के ऑडिट')}
              </p>
              <div className="space-y-1">
                {recentAudits.map((item) => {
                  const selected = report?.auditId === item.auditId;
                  return (
                    <button
                      key={item.auditId}
                      type="button"
                      onClick={() => {
                        setReport({
                          ...item.report,
                          accessToken: sessionTokens[item.auditId],
                        });
                        setChatTurns([]);
                        setActiveTab('audit');
                        setMobileMenuOpen(false);
                      }}
                      className={`lw-btn w-full text-left px-3 py-2 rounded-[8px] border ${
                        selected
                          ? 'bg-[#133B4B] border-[#9CC0C6]/30 text-[#F4F8F9]'
                          : 'border-transparent text-[#9CC0C6] hover:bg-[#133B4B]/50 hover:text-[#F4F8F9]'
                      }`}
                    >
                      <p className="text-xs font-medium truncate text-[#F4F8F9]">
                        {item.fileName}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-[#9CC0C6] mt-0.5">
                        {formatInr(item.atRiskInr)} · {item.breakingCount}{' '}
                        {t('drift', 'बदलाव')}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t border-[#9CC0C6]/16 text-xs text-[#9CC0C6] space-y-1">
          <p className="font-semibold text-[#F4F8F9]">
            {t('Read-Only Guardrailed Auditor', 'रीड-ओनली सुरक्षित ऑडिटर')}
          </p>
          <p className="leading-relaxed">
            {t(
              'Signed session tokens, AST SQL lock, BigQuery dry-run meter, and human-approved exports.',
              'हस्ताक्षरित सेशन टोकन, AST SQL लॉक, BigQuery ड्राई-रन मीटर और मानवीय-स्वीकृत एक्सपोर्ट।'
            )}
          </p>
        </div>
      </aside>

      {/* Right Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Compact sticky header (56px height — well within 15% mobile sticky cap) */}
        <header className="h-14 bg-[#0B1F2A]/95 backdrop-blur-sm border-b border-[#9CC0C6]/18 px-4 md:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label={t('Open navigation menu', 'नेविगेशन मेनू खोलें')}
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-[#F4F8F9] hover:bg-[#133B4B] rounded-[8px] transition-colors"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <button
                type="button"
                onClick={() => setShowHome(true)}
                className="text-[#9CC0C6] hover:text-[#F4F8F9] transition-colors hidden sm:inline whitespace-nowrap"
              >
                Ledgerwatch
              </button>
              <span className="text-[#9CC0C6]/45 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-[#F4F8F9] truncate">
                {tabMeta[activeTab].breadcrumb}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <LanguageToggle />

            {report ? (
              <button
                type="button"
                onClick={handleResetAudit}
                className="lw-btn px-4 py-2 text-xs font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] whitespace-nowrap shrink-0"
              >
                {t('New Audit', 'नया ऑडिट')}
              </button>
            ) : (
              <button
                type="button"
                disabled={isAuditing || isRunningBatch}
                onClick={() => handleRunSample('razorpay_drift_demo', undefined, true)}
                className="lw-btn px-4 py-2 text-xs font-semibold rounded-[8px] bg-[#F2A900] text-[#0B1F2A] hover:bg-[#DDA000] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {isAuditing
                  ? t('Auditing...', 'ऑडिट जारी...')
                  : isRunningBatch
                  ? t('Running Batch...', 'बैच जारी...')
                  : t('Run 90s Demo', '90s डेमो चलाएँ')}
              </button>
            )}
          </div>

          {/* Active network stream indicator bar */}
          {(isAuditing || isRunningBatch) && (
            <div
              aria-hidden="true"
              className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#133B4B] overflow-hidden"
            >
              <div className="h-full w-1/3 bg-[#F2A900] lw-progress-bar" />
            </div>
          )}
        </header>

        <main className="flex-1 w-full max-w-[1200px] mx-auto px-4 md:px-8 py-6 md:py-8">
          <div
            key={activeTab}
            className={`lw-enter ${isLangFading ? 'lw-lang-fade' : ''}`}
          >
            {activeTab === 'audit' && (
              <AuditWorkspace
                report={activeReportWithToken}
                batchSummary={batchSummary}
                baselines={baselines}
                isLoadingBaselines={isLoadingBaselines}
                selectedBaselineId={selectedBaselineId}
                onSelectBaseline={setSelectedBaselineId}
                onLockBaselineFromAudit={handleLockBaselineFromAudit}
                isAuditing={isAuditing}
                isRunningBatch={isRunningBatch}
                liveEvents={liveEvents}
                error={error}
                onRetryError={handleRetryLastAction}
                onDismissError={() => setError(null)}
                onRunSample={handleRunSample}
                onRunUpload={handleRunUpload}
                onRunBatchSamples={() => void handleRunBatchSamples()}
                onSelectBatchReport={(r) => recordAudit(r)}
                onBackToBatchMatrix={() => setReport(null)}
                onInspectToolCall={handleInspectToolCall}
                onOpenSchemaTab={() => setActiveTab('schema')}
                onDownloadAuthorizedCsv={handleDownloadAuthorizedCsv}
                chatTurns={chatTurns}
                isChatting={isChatting}
                onSendChat={handleSendChat}
              />
            )}

            {activeTab === 'schema' && (
              <SchemaCostView
                report={activeReportWithToken}
                onRunDemo={() => handleRunSample('razorpay_drift_demo', undefined, true)}
              />
            )}

            {activeTab === 'trace' && (
              <ToolTraceView
                report={activeReportWithToken}
                highlightedCallId={highlightedCallId}
                onRunDemo={() => handleRunSample('razorpay_drift_demo', undefined, true)}
              />
            )}

            {activeTab === 'evals' && <EvalHarnessView />}

            {activeTab === 'deploy' && <InfraDeployView />}
          </div>
        </main>
      </div>
    </div>
  );
}
