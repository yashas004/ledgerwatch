import { useMemo, useState } from 'react';
import { Database, Search } from 'lucide-react';
import type { AuditReport } from '../shared/types.ts';
import { formatInr } from '../utils/format.ts';
import { useLanguage } from '../utils/i18n.tsx';
import { AgentLiveTimeline } from './AgentLiveTimeline.tsx';

interface ToolTraceViewProps {
  report: AuditReport | null;
  highlightedCallId: string | null;
  onRunDemo: () => void;
}

export function ToolTraceView({
  report,
  highlightedCallId,
  onRunDemo,
}: ToolTraceViewProps) {
  const { t } = useLanguage();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'captured' | 'refunded' | 'failed'>(
    'all'
  );

  const filteredRows = useMemo(() => {
    if (!report) return [];
    const q = searchQuery.trim().toLowerCase();
    return report.previewRows.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      if (!q) return true;
      return (
        row.payment_id.toLowerCase().includes(q) ||
        row.order_id.toLowerCase().includes(q) ||
        row.customer_handle.toLowerCase().includes(q) ||
        (row.utr_number ?? '').toLowerCase().includes(q) ||
        row.notes.toLowerCase().includes(q)
      );
    });
  }, [report, searchQuery, statusFilter]);

  if (!report) {
    return (
      <div className="lw-card p-10 text-center max-w-2xl mx-auto lw-enter">
        <div className="w-12 h-12 rounded-full bg-[#0E2B38] border border-[#9CC0C6]/25 flex items-center justify-center mx-auto mb-4">
          <Database className="w-5 h-5 text-[#F2A900]" />
        </div>
        <h1 className="lw-heading-serif text-xl font-semibold text-[#F4F8F9]">
          {t('No agent tool trace recorded yet', 'अभी कोई एजेंट टूल ट्रेस दर्ज नहीं है')}
        </h1>
        <p className="text-sm text-[#9CC0C6] mt-2 max-w-md mx-auto leading-relaxed">
          {t(
            'Run an audit to inspect every tool Gemini chose to call, elapsed step times, raw JSON drawers, and normalized INR ledger rows.',
            'एजेंट द्वारा चुने गए सभी टूल्स, समय, कच्चे JSON आउटपुट और सामान्यीकृत INR पंक्तियाँ देखने के लिए ऑडिट चलाएँ।'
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

  const statusLabels: Record<string, string> = {
    all: t('All', 'सभी'),
    captured: t('Captured', 'कैप्चर'),
    refunded: t('Refunded', 'रिफंड'),
    failed: t('Failed', 'विफल'),
  };

  return (
    <div className="space-y-6">
      {/* Connected Agent Timeline with Expandable Raw Tool Output Drawers */}
      <AgentLiveTimeline
        isStreaming={false}
        completedTrace={report.toolTrace}
        highlightedCallId={highlightedCallId}
        modelUsed={report.modelUsed}
        agentTurns={report.agentTurns}
        totalDurationMs={report.totalDurationMs}
      />

      {/* Normalized Payment Ledger Table */}
      <section className="lw-card overflow-hidden">
        <div className="px-6 py-4 border-b border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9]">
              {t(
                `Ingested Payment Rows (${filteredRows.length} of ${report.rowCount})`,
                `इनजेस्ट की गई भुगतान पंक्तियाँ (${report.rowCount} में से ${filteredRows.length})`
              )}
            </h2>
            <p className="text-xs text-[#9CC0C6] mt-0.5">
              {t(
                'Normalized to INR for deterministic read-only SQL verification',
                'रीड-ओनली SQL सत्यापन के लिए INR में सामान्यीकृत'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#9CC0C6] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t(
                  'Search payment ID, order, UTR...',
                  'payment ID, ऑर्डर, UTR खोजें...'
                )}
                className="pl-8 pr-3 py-1.5 text-xs bg-[#0B1F2A] border border-[#9CC0C6]/28 rounded-[8px] text-[#F4F8F9] placeholder:text-[#9CC0C6]/55 w-56"
              />
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-[#0B1F2A] rounded-[8px] border border-[#9CC0C6]/18">
              {(['all', 'captured', 'refunded', 'failed'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-[6px] transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === status
                      ? 'bg-[#133B4B] text-[#F4F8F9]'
                      : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
                  }`}
                >
                  {statusLabels[status]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-[#F4F8F9]">
              {t(
                'No ingested rows match your current filter',
                'वर्तमान फ़िल्टर से कोई पंक्ति मेल नहीं खाती'
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                setStatusFilter('all');
                setSearchQuery('');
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
                  <th className="py-2.5 px-4 font-semibold">{t('Status', 'स्थिति')}</th>
                  <th className="py-2.5 px-4 font-semibold text-right">{t('Amount', 'राशि')}</th>
                  <th className="py-2.5 px-4 font-semibold text-right">
                    {t('Expected Net', 'अपेक्षित शुद्ध')}
                  </th>
                  <th className="py-2.5 px-4 font-semibold text-right">{t('Settled', 'सेटल')}</th>
                  <th className="py-2.5 px-4 font-semibold">Bank UTR</th>
                  <th className="py-2.5 px-4 font-semibold">{t('Notes', 'नोट्स')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#9CC0C6]/14 font-mono tabular-nums">
                {filteredRows.map((row) => {
                  const hasGap =
                    row.status === 'captured' &&
                    (row.net_payout_inr - row.settled_amount_inr > 1 || !row.utr_number);
                  return (
                    <tr
                      key={`${row.payment_id}-${row.raw_index}`}
                      className={hasGap ? 'bg-[#E5484D]/10' : 'hover:bg-[#0E2B38]/65'}
                    >
                      <td className="py-3 px-4 text-[#F4F8F9] whitespace-nowrap">
                        {row.payment_id}
                      </td>
                      <td className="py-3 px-4 text-[#9CC0C6] whitespace-nowrap">{row.order_id}</td>
                      <td className="py-3 px-4 font-sans whitespace-nowrap font-medium">
                        <span
                          className={
                            row.status === 'captured'
                              ? 'text-[#6EE7C2]'
                              : row.status === 'refunded'
                              ? 'text-[#F2A900]'
                              : 'text-[#9CC0C6]'
                          }
                        >
                          {statusLabels[row.status] ?? row.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right text-[#F4F8F9] whitespace-nowrap">
                        {formatInr(row.amount_inr)}
                      </td>
                      <td className="py-3 px-4 text-right text-[#9CC0C6] whitespace-nowrap">
                        {formatInr(row.net_payout_inr)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right whitespace-nowrap font-semibold ${
                          hasGap ? 'text-[#FF9EA1]' : 'text-[#F4F8F9]'
                        }`}
                      >
                        {formatInr(row.settled_amount_inr)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-[#9CC0C6]">
                        {row.utr_number ?? (
                          <span className="text-[#FF9EA1] font-sans font-semibold">
                            {t('Missing UTR', 'UTR गायब')}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-sans text-[#9CC0C6] max-w-xs truncate">
                        {row.notes}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
