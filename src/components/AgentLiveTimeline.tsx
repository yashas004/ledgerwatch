import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type {
  GuardrailCheckItem,
  PipelineStreamEvent,
  ToolTraceEntry,
} from '../shared/types.ts';
import { localizeToolLabel, useLanguage } from '../utils/i18n.tsx';
import { staggerStyle, usePrefersReducedMotion } from '../utils/motion.ts';

interface TimelineStepItem {
  callId: string;
  stepNumber: number;
  toolName: string;
  state: 'running' | 'ok' | 'blocked' | 'error';
  startedAt: number;
  durationMs?: number;
  summary?: string;
  argsPreview?: string;
  args?: Record<string, unknown>;
  output?: unknown;
}

interface AgentLiveTimelineProps {
  isStreaming: boolean;
  isBatch?: boolean;
  elapsedSec?: number;
  liveEvents?: PipelineStreamEvent[];
  completedTrace?: ToolTraceEntry[];
  highlightedCallId?: string | null;
  modelUsed?: string;
  agentTurns?: number;
  totalDurationMs?: number;
}

const PIPELINE_STAGES = [
  { key: 'ingest', num: '01', en: 'Ingest', hi: 'डेटा इनजेस्ट' },
  { key: 'guardrail_input', num: '02', en: 'Input Guard', hi: 'इनपुट सुरक्षा' },
  { key: 'agent_loop', num: '03', en: 'Agent Tools', hi: 'एजेंट टूल्स' },
  { key: 'self_verify', num: '04', en: 'Self-Verify', hi: 'स्व-सत्यापन' },
  { key: 'guardrail_output', num: '05', en: 'Output Guard', hi: 'आउटपुट सुरक्षा' },
] as const;

export function AgentLiveTimeline({
  isStreaming,
  isBatch = false,
  elapsedSec = 0,
  liveEvents = [],
  completedTrace,
  highlightedCallId = null,
  modelUsed,
  agentTurns,
  totalDurationMs,
}: AgentLiveTimelineProps) {
  const { lang, t } = useLanguage();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [openDrawers, setOpenDrawers] = useState<Record<string, boolean>>(() =>
    highlightedCallId ? { [highlightedCallId]: true } : {}
  );
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    if (!highlightedCallId) return;
    setOpenDrawers((prev) => ({ ...prev, [highlightedCallId]: true }));
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`tool-step-${highlightedCallId}`);
      if (el) {
        el.scrollIntoView({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'center',
        });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [highlightedCallId, prefersReducedMotion]);

  useEffect(() => {
    if (!isStreaming) return;
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setNowTick(Date.now());
      }
    }, 120);
    return () => window.clearInterval(id);
  }, [isStreaming]);

  const { steps, guardrailChecks, selfChecks, currentStageKey, currentStageDetail, latestTurn } =
    useMemo(() => {
      if (!isStreaming && completedTrace) {
        const mapped: TimelineStepItem[] = completedTrace.map((entry) => ({
          callId: entry.callId,
          stepNumber: entry.stepNumber,
          toolName: entry.toolName,
          state: entry.status,
          startedAt: 0,
          durationMs: entry.durationMs,
          summary: entry.summary,
          args: entry.args,
          output: entry.output,
        }));
        return {
          steps: mapped,
          guardrailChecks: [] as GuardrailCheckItem[],
          selfChecks: [] as Array<{ round: number; passed: boolean; detail: string }>,
          currentStageKey: 'complete',
          currentStageDetail: '',
          latestTurn: null as { turn: number; maxTurns: number; note: string } | null,
        };
      }

      const stepMap = new Map<string, TimelineStepItem>();
      const orderedIds: string[] = [];
      const checks: GuardrailCheckItem[] = [];
      const sChecks: Array<{ round: number; passed: boolean; detail: string }> = [];
      let stageKey = 'ingest';
      let stageDetail = '';
      let turnInfo: { turn: number; maxTurns: number; note: string } | null = null;

      for (const ev of liveEvents) {
        if (ev.type === 'pipeline:stage') {
          stageKey = ev.stage;
          stageDetail = ev.detail;
        } else if (ev.type === 'agent:turn') {
          turnInfo = { turn: ev.turn, maxTurns: ev.maxTurns, note: ev.note };
        } else if (ev.type === 'guardrail:check') {
          checks.push(ev.check);
        } else if (ev.type === 'agent:self_check') {
          sChecks.push({ round: ev.round, passed: ev.passed, detail: ev.detail });
        } else if (ev.type === 'tool:start') {
          if (!stepMap.has(ev.callId)) {
            orderedIds.push(ev.callId);
          }
          stepMap.set(ev.callId, {
            callId: ev.callId,
            stepNumber: ev.stepNumber,
            toolName: ev.toolName,
            state: 'running',
            startedAt: ev.timestamp,
            argsPreview: ev.argsPreview,
          });
        } else if (ev.type === 'tool:done') {
          const existing = stepMap.get(ev.entry.callId);
          if (!existing) {
            orderedIds.push(ev.entry.callId);
          }
          stepMap.set(ev.entry.callId, {
            callId: ev.entry.callId,
            stepNumber: ev.entry.stepNumber,
            toolName: ev.entry.toolName,
            state: ev.entry.status,
            startedAt: existing?.startedAt ?? ev.timestamp,
            durationMs: ev.entry.durationMs,
            summary: ev.entry.summary,
            argsPreview: existing?.argsPreview,
          });
        }
      }

      return {
        steps: orderedIds.map((id) => stepMap.get(id)!).filter(Boolean),
        guardrailChecks: checks,
        selfChecks: sChecks,
        currentStageKey: stageKey,
        currentStageDetail: stageDetail,
        latestTurn: turnInfo,
      };
    }, [isStreaming, completedTrace, liveEvents]);

  const currentStageIdx = PIPELINE_STAGES.findIndex((s) => s.key === currentStageKey);

  const liveAnnouncement = useMemo(() => {
    if (!isStreaming) {
      return completedTrace
        ? t(
            `Audit trace complete with ${completedTrace.length} verified tool steps.`,
            `${completedTrace.length} सत्यापित टूल चरणों के साथ ऑडिट पूर्ण हुआ।`
          )
        : '';
    }
    const lastStep = steps[steps.length - 1];
    if (lastStep) {
      if (lastStep.state === 'running') {
        return t(
          `Running step ${lastStep.stepNumber}: ${lastStep.toolName}`,
          `चरण ${lastStep.stepNumber} चल रहा है: ${lastStep.toolName}`
        );
      }
      return t(
        `Completed step ${lastStep.stepNumber}: ${lastStep.toolName} in ${lastStep.durationMs ?? 0} milliseconds`,
        `चरण ${lastStep.stepNumber} पूर्ण: ${lastStep.toolName} (${lastStep.durationMs ?? 0} ms)`
      );
    }
    return currentStageDetail;
  }, [isStreaming, completedTrace, steps, currentStageDetail, t]);

  const toggleDrawer = (callId: string) => {
    setOpenDrawers((prev) => ({ ...prev, [callId]: !prev[callId] }));
  };

  return (
    <section
      aria-label={t('Agent verification activity', 'एजेंट सत्यापन गतिविधि')}
      className="lw-card p-6 md:p-8"
    >
      {/* Screen-reader live region for streaming updates */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-6 border-b border-[#9CC0C6]/18">
        <div className="max-w-2xl">
          <p className="text-xs font-medium text-[#F2A900]">
            {isStreaming
              ? isBatch
                ? t(
                    'Parallel Multi-Gateway Pipeline · Read-Only Verification',
                    'समानांतर मल्टी-गेटवे पाइपलाइन · रीड-ओनली सत्यापन'
                  )
                : t(
                    'Live Autonomous Agent · Real-Time Tool Selection',
                    'लाइव स्वायत्त एजेंट · रीयल-टाइम टूल चयन'
                  )
              : t(
                  `Verified Execution Trace · ${steps.length} Tool Steps${
                    agentTurns ? ` Across ${agentTurns} Turns` : ''
                  }`,
                  `सत्यापित निष्पादन ट्रेस · ${steps.length} टूल चरण${
                    agentTurns ? ` (${agentTurns} टर्न)` : ''
                  }`
                )}
          </p>
          <h2 className="lw-heading-serif text-xl md:text-2xl font-semibold text-[#F4F8F9] mt-1">
            {isStreaming
              ? isBatch
                ? t(
                    'Auditing Razorpay & Paytm settlement files in parallel',
                    'Razorpay और Paytm सेटलमेंट फ़ाइलों का समानांतर ऑडिट जारी है'
                  )
                : t(
                    'Inspecting schema, query cost, and rupee ledger math',
                    'स्कीमा, क्वेरी लागत और रुपया लेजर गणित की जाँच जारी है'
                  )
              : t(
                  'Chronological Agent Tool Timeline',
                  'क्रमानुसार एजेंट टूल टाइमलाइन'
                )}
          </h2>
          <p className="text-sm text-[#9CC0C6] mt-2 leading-relaxed">
            {isStreaming
              ? currentStageDetail ||
                t(
                  'Initializing deterministic SQLite sandbox, prompt-injection shield, and BigQuery dry-run estimator.',
                  'सुरक्षित SQLite सैंडबॉक्स, प्रॉम्प्ट-इंजेक्शन शील्ड और BigQuery ड्राई-रन अनुमानक प्रारंभ हो रहे हैं।'
                )
              : modelUsed
              ? t(
                  `Model ${modelUsed} dynamically selected each read-only verification tool below. Open any step drawer to inspect raw inputs and outputs.`,
                  `मॉडल ${modelUsed} ने प्रत्येक रीड-ओनली सत्यापन टूल स्वयं चुना। कच्चा इनपुट और आउटपुट देखने के लिए किसी भी चरण को खोलें।`
                )
              : t(
                  'Open any step below to inspect the raw arguments and deterministic output.',
                  'कच्चे आर्ग्यूमेंट्स और सत्यापित आउटपुट देखने के लिए किसी भी चरण को खोलें।'
                )}
          </p>
        </div>

        <div className="text-right shrink-0 lw-card-inset px-4 py-2.5">
          <p className="text-xs text-[#9CC0C6]">
            {isStreaming ? t('Elapsed', 'बीता समय') : t('Total Time', 'कुल समय')}
          </p>
          <p className="text-lg font-semibold font-mono tabular-nums text-[#F4F8F9]">
            {isStreaming
              ? `${elapsedSec.toFixed(1)}s`
              : `${((totalDurationMs ?? 0) / 1000).toFixed(2)}s`}
          </p>
        </div>
      </div>

      {/* 5-Stage Pipeline Strip during live streaming */}
      {isStreaming && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-6">
          {PIPELINE_STAGES.map((st, idx) => {
            const isDone = currentStageKey === 'complete' || idx < currentStageIdx;
            const isActive = !isDone && idx === Math.max(0, currentStageIdx);
            return (
              <div
                key={st.key}
                className={`rounded-[8px] border px-3 py-2.5 transition-opacity duration-200 ${
                  isActive
                    ? 'bg-[#0B1F2A] border-[#F2A900] lw-active-pulse'
                    : isDone
                    ? 'bg-[#0B1F2A]/75 border-[#1FA37A]/50'
                    : 'bg-[#0B1F2A]/40 border-[#9CC0C6]/15 opacity-55'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-[#9CC0C6]">{st.num}</span>
                  {isDone ? (
                    <span className="inline-flex items-center gap-1 text-[#6EE7C2] font-semibold">
                      <Check className="w-3.5 h-3.5 text-[#1FA37A]" />
                      {t('Done', 'पूर्ण')}
                    </span>
                  ) : isActive ? (
                    <span className="inline-flex items-center gap-1 text-[#F2A900] font-semibold">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      {t('Live', 'सक्रिय')}
                    </span>
                  ) : (
                    <span className="text-[#9CC0C6]">{t('Queued', 'कतार में')}</span>
                  )}
                </div>
                <p className="text-xs font-semibold text-[#F4F8F9] mt-1 truncate">
                  {lang === 'hi' ? st.hi : st.en}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {/* Active turn note + guardrail counter */}
      {isStreaming && (latestTurn || guardrailChecks.length > 0) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#9CC0C6]">
          {latestTurn ? (
            <span>
              {t('Agent Turn', 'एजेंट टर्न')} {latestTurn.turn}/{latestTurn.maxTurns} ·{' '}
              <span className="text-[#F4F8F9]">{latestTurn.note}</span>
            </span>
          ) : (
            <span />
          )}
          {guardrailChecks.length > 0 && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[#6EE7C2]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#1FA37A]" />
              {guardrailChecks.length} {t('guardrail gates verified', 'सुरक्षा गेट सत्यापित')}
            </span>
          )}
        </div>
      )}

      {/* Connected Vertical Timeline of Tool Steps */}
      <div className="mt-6">
        {steps.length === 0 && isStreaming ? (
          /* Designed skeleton timeline while first tool step is being planned */
          <div className="relative pl-8 space-y-4" aria-hidden="true">
            <div className="absolute left-[13px] top-2 bottom-2 w-px bg-[#9CC0C6]/20" />
            {[0, 1, 2].map((sk) => (
              <div key={sk} className="relative lw-card-inset p-4 lw-skeleton">
                <span className="absolute -left-8 top-4 w-7 h-7 rounded-full bg-[#0B1F2A] border border-[#9CC0C6]/30 flex items-center justify-center">
                  {sk === 0 ? (
                    <Loader2 className="w-3.5 h-3.5 text-[#F2A900] animate-spin" />
                  ) : (
                    <span className="w-2 h-2 rounded-full bg-[#9CC0C6]/35" />
                  )}
                </span>
                <div className="h-3.5 w-48 bg-[#133B4B] rounded" />
                <div className="h-3 w-72 max-w-full bg-[#133B4B]/80 rounded mt-2.5" />
              </div>
            ))}
          </div>
        ) : (
          <ol className="relative pl-8 space-y-3">
            {/* Thin continuous vertical timeline connector */}
            {steps.length > 1 && (
              <div
                aria-hidden="true"
                className="absolute left-[13px] top-4 bottom-4 w-px bg-[#9CC0C6]/25"
              />
            )}

            {steps.map((step, idx) => {
              const drawerId = `tool-drawer-${step.callId}`;
              const isOpen = Boolean(openDrawers[step.callId]);
              const isHighlighted = highlightedCallId === step.callId;
              const isRunning = step.state === 'running';
              const isBlockedOrErr = step.state === 'blocked' || step.state === 'error';
              const liveStepMs = isRunning
                ? Math.max(20, nowTick - step.startedAt)
                : step.durationMs ?? 0;

              const rawPayloadText =
                step.output !== undefined
                  ? JSON.stringify(step.output, null, 2)
                  : step.summary
                  ? JSON.stringify(
                      {
                        callId: step.callId,
                        tool: step.toolName,
                        status: step.state,
                        durationMs: step.durationMs,
                        argsPreview: step.argsPreview ?? null,
                        verifiedSummary: step.summary,
                      },
                      null,
                      2
                    )
                  : step.argsPreview || '{}';

              return (
                <li
                  key={step.callId}
                  id={`tool-step-${step.callId}`}
                  style={staggerStyle(idx, 60, 420)}
                  className="relative scroll-mt-20 lw-step-enter"
                >
                  {/* Timeline Node Icon: Spinner resolving into Checkmark */}
                  <span
                    aria-hidden="true"
                    className={`absolute -left-8 top-3.5 w-7 h-7 rounded-full flex items-center justify-center border ${
                      isRunning
                        ? 'bg-[#0B1F2A] border-[#F2A900] text-[#F2A900]'
                        : isBlockedOrErr
                        ? 'bg-[#0B1F2A] border-[#E5484D] text-[#E5484D]'
                        : 'bg-[#0B1F2A] border-[#1FA37A] text-[#1FA37A]'
                    }`}
                  >
                    {isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : isBlockedOrErr ? (
                      <AlertTriangle className="w-3.5 h-3.5 lw-check-pop" />
                    ) : (
                      <Check className="w-3.5 h-3.5 lw-check-pop" />
                    )}
                  </span>

                  {/* Step Card */}
                  <div
                    className={`rounded-[12px] border transition-colors ${
                      isHighlighted
                        ? 'bg-[#0E2B38] border-[#F2A900]'
                        : isRunning
                        ? 'bg-[#0E2B38] border-[#F2A900]/65 lw-active-pulse'
                        : 'bg-[#0E2B38]/90 border-[#9CC0C6]/18 hover:border-[#9CC0C6]/35'
                    }`}
                  >
                    <div className="px-4 py-3.5 flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-[#F2A900]">
                            #{String(step.stepNumber).padStart(2, '0')}
                          </span>
                          <span className="font-mono font-semibold text-[#F4F8F9]">
                            {step.toolName}
                          </span>
                          <span aria-hidden="true" className="text-[#9CC0C6]/50">
                            ·
                          </span>
                          <span className="text-[#9CC0C6]">
                            {localizeToolLabel(step.toolName, lang)}
                          </span>
                        </div>

                        <p className="text-xs text-[#F4F8F9]/90 mt-1.5 leading-relaxed">
                          {isRunning
                            ? step.argsPreview
                              ? `${t('Executing with', 'निष्पादन इनपुट')}: ${step.argsPreview}`
                              : t('Executing read-only check...', 'रीड-ओनली जाँच चल रही है...')
                            : step.summary}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className={`text-xs font-mono tabular-nums px-2 py-0.5 rounded-[6px] border ${
                            isRunning
                              ? 'bg-[#0B1F2A] border-[#F2A900]/45 text-[#F2A900]'
                              : isBlockedOrErr
                              ? 'bg-[#0B1F2A] border-[#E5484D]/55 text-[#FF9EA1]'
                              : 'bg-[#0B1F2A] border-[#1FA37A]/50 text-[#6EE7C2]'
                          }`}
                        >
                          {isRunning
                            ? `${liveStepMs}ms`
                            : `${step.durationMs ?? 0}ms`}
                        </span>

                        <button
                          type="button"
                          aria-expanded={isOpen}
                          aria-controls={drawerId}
                          onClick={() => toggleDrawer(step.callId)}
                          className="lw-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] bg-[#133B4B] border border-[#9CC0C6]/25 text-xs font-medium text-[#F4F8F9] hover:border-[#F2A900] whitespace-nowrap shrink-0"
                        >
                          <Terminal className="w-3.5 h-3.5 text-[#F2A900]" />
                          <span>{t('Raw output', 'कच्चा आउटपुट')}</span>
                          {isOpen ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#9CC0C6]" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-[#9CC0C6]" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Expandable Raw Tool Output Drawer */}
                    {isOpen && (
                      <div
                        id={drawerId}
                        className="lw-enter px-4 pb-4 pt-3 border-t border-[#9CC0C6]/15 space-y-3"
                      >
                        {(step.args || step.argsPreview) && (
                          <div>
                            <p className="text-xs font-medium text-[#9CC0C6] mb-1.5">
                              {t('Tool Arguments', 'टूल आर्ग्यूमेंट्स')} ({step.callId})
                            </p>
                            <pre className="bg-[#0B1F2A] border border-[#9CC0C6]/18 text-[#F4F8F9] text-xs font-mono p-3 rounded-[8px] overflow-x-auto lw-scroll">
                              {step.args
                                ? JSON.stringify(step.args, null, 2)
                                : step.argsPreview}
                            </pre>
                          </div>
                        )}
                        <div>
                          <p className="text-xs font-medium text-[#9CC0C6] mb-1.5">
                            {t('Verified Raw Tool Output', 'सत्यापित कच्चा टूल आउटपुट')}
                          </p>
                          <pre className="bg-[#0B1F2A] border border-[#9CC0C6]/18 text-[#F4F8F9] text-xs font-mono p-3 rounded-[8px] overflow-x-auto max-h-64 lw-scroll">
                            {rawPayloadText}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {/* Self-Verification Checkpoints during streaming */}
        {selfChecks.length > 0 && (
          <div className="mt-4 pt-4 border-t border-[#9CC0C6]/15 space-y-2">
            {selfChecks.map((sc) => (
              <div
                key={sc.round}
                className="lw-step-enter flex items-start gap-2.5 text-xs bg-[#0B1F2A] border border-[#1FA37A]/40 rounded-[8px] px-3.5 py-2.5"
              >
                <ShieldCheck className="w-4 h-4 text-[#1FA37A] shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-[#F4F8F9]">
                    {t(`Supervisor Self-Check #${sc.round}`, `सुपरवाइज़र स्व-जाँच #${sc.round}`)}:{' '}
                  </span>
                  <span className="text-[#9CC0C6]">{sc.detail}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
