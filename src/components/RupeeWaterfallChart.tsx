import type { ReconciliationSummary } from '../shared/types.ts';
import { formatInr } from '../utils/format.ts';
import { useLanguage } from '../utils/i18n.tsx';

export type LedgerJumpFilter = 'all' | 'payout_gap' | 'duplicate' | 'gst' | 'refund';

interface RupeeWaterfallChartProps {
  reconciliation: ReconciliationSummary;
  onSelectFilter: (filter: LedgerJumpFilter) => void;
}

export function RupeeWaterfallChart({
  reconciliation,
  onSelectFilter,
}: RupeeWaterfallChartProps) {
  const { t } = useLanguage();

  const maxVal = Math.max(
    reconciliation.grossCapturedInr,
    reconciliation.expectedNetPayoutInr,
    reconciliation.actualSettledPayoutInr,
    1
  );

  const settledRatioPct =
    reconciliation.expectedNetPayoutInr > 0
      ? Math.min(
          100,
          Math.round(
            (reconciliation.actualSettledPayoutInr / reconciliation.expectedNetPayoutInr) * 1000
          ) / 10
        )
      : 100;

  const bars: Array<{
    key: string;
    label: string;
    sublabel: string;
    displayValue: string;
    ratio: number;
    color: string;
    filter: LedgerJumpFilter;
  }> = [
    {
      key: 'gross',
      label: t('Gross Captured', 'कुल कैप्चर राशि'),
      sublabel: t(
        `${reconciliation.capturedCount} orders`,
        `${reconciliation.capturedCount} ऑर्डर`
      ),
      displayValue: formatInr(reconciliation.grossCapturedInr),
      ratio: Math.max(0.04, reconciliation.grossCapturedInr / maxVal),
      color: '#F4F8F9',
      filter: 'all',
    },
    {
      key: 'fees_gst',
      label: t('MDR Fees + 18% GST', 'MDR शुल्क + 18% जीएसटी'),
      sublabel: t(
        `${reconciliation.effectiveMdrPct}% MDR · ${reconciliation.gstAnomaliesCount} GST alert(s)`,
        `${reconciliation.effectiveMdrPct}% MDR · ${reconciliation.gstAnomaliesCount} जीएसटी अलर्ट`
      ),
      displayValue: `-${formatInr(reconciliation.totalFeesAndGstInr)}`,
      ratio: Math.max(0.03, reconciliation.totalFeesAndGstInr / maxVal),
      color: reconciliation.gstAnomaliesCount > 0 ? '#F2A900' : '#9CC0C6',
      filter: reconciliation.gstAnomaliesCount > 0 ? 'gst' : 'all',
    },
    {
      key: 'settled',
      label: t('Bank Settled (UTR)', 'बैंक सेटलमेंट (UTR)'),
      sublabel: t(
        `${settledRatioPct}% of expected net`,
        `अपेक्षित शुद्ध राशि का ${settledRatioPct}%`
      ),
      displayValue: formatInr(reconciliation.actualSettledPayoutInr),
      ratio: Math.max(0.03, reconciliation.actualSettledPayoutInr / maxVal),
      color: '#1FA37A',
      filter: 'all',
    },
    {
      key: 'payout_gap',
      label: t('Unsettled / Short Payout Gap', 'लंबित / कम सेटलमेंट अंतर'),
      sublabel: t(
        `${
          reconciliation.unsettledPaymentIds.length +
          reconciliation.shortSettledPaymentIds.length
        } order(s) to dispute`,
        `${
          reconciliation.unsettledPaymentIds.length +
          reconciliation.shortSettledPaymentIds.length
        } विवाद योग्य ऑर्डर`
      ),
      displayValue: formatInr(reconciliation.payoutGapInr),
      ratio:
        reconciliation.payoutGapInr > 0
          ? Math.max(0.04, reconciliation.payoutGapInr / maxVal)
          : 0,
      color: '#E5484D',
      filter: 'payout_gap',
    },
    {
      key: 'duplicates',
      label: t('Duplicate Capture Exposure', 'दोहरा भुगतान जोखिम'),
      sublabel: t(
        `${reconciliation.duplicateGroupsCount} duplicate order group(s)`,
        `${reconciliation.duplicateGroupsCount} दोहरे ऑर्डर समूह`
      ),
      displayValue: formatInr(reconciliation.duplicateExposureInr),
      ratio:
        reconciliation.duplicateExposureInr > 0
          ? Math.max(0.04, reconciliation.duplicateExposureInr / maxVal)
          : 0,
      color: '#F2A900',
      filter: 'duplicate',
    },
    {
      key: 'refunds',
      label: t('Refunded Volume', 'रिफंड राशि'),
      sublabel: t(
        `${reconciliation.refundRatePct}% rate vs ${reconciliation.refundBaselinePct}% baseline`,
        `${reconciliation.refundRatePct}% दर बनाम ${reconciliation.refundBaselinePct}% सामान्य`
      ),
      displayValue: formatInr(reconciliation.totalRefundedInr),
      ratio:
        reconciliation.totalRefundedInr > 0
          ? Math.max(0.04, reconciliation.totalRefundedInr / maxVal)
          : 0,
      color: reconciliation.isRefundSpike ? '#F2A900' : '#9CC0C6',
      filter: 'refund',
    },
  ];

  return (
    <div className="lw-card p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4 pb-4 border-b border-[#9CC0C6]/18">
        <div>
          <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
            {t(
              'Interactive Cashflow & Settlement Waterfall',
              'इंटरैक्टिव कैशफ़्लो और सेटलमेंट वॉटरफ़ॉल'
            )}
          </h2>
          <p className="text-xs text-[#9CC0C6] mt-1">
            {t(
              'Click any bar to inspect those exact transactions in the Forensic Workbench.',
              'संबंधित लेन-देन देखने के लिए किसी भी बार पर क्लिक करें।'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
          <span className="text-[#9CC0C6]">
            {t('Recovery', 'रिकवरी')}:{' '}
            <strong className={settledRatioPct >= 99 ? 'text-[#6EE7C2]' : 'text-[#FF9EA1]'}>
              {settledRatioPct}%
            </strong>
          </span>
          <span aria-hidden="true" className="text-[#9CC0C6]/40">
            ·
          </span>
          <span className="text-[#9CC0C6]">
            {t('Expected Net', 'अपेक्षित शुद्ध')}:{' '}
            <strong className="text-[#F4F8F9]">
              {formatInr(reconciliation.expectedNetPayoutInr)}
            </strong>
          </span>
        </div>
      </div>

      <div className="mt-4 space-y-2">
        {bars.map((bar) => (
          <button
            key={bar.key}
            type="button"
            onClick={() => onSelectFilter(bar.filter)}
            className="lw-btn w-full text-left group rounded-[8px] px-3 py-2 -mx-1 hover:bg-[#0E2B38] transition-colors"
          >
            <div className="flex items-baseline justify-between gap-4 text-xs mb-1.5">
              <div className="flex flex-wrap items-baseline gap-2 min-w-0">
                <span className="font-semibold text-[#F4F8F9] group-hover:text-[#F2A900] transition-colors">
                  {bar.label}
                </span>
                <span className="text-[#9CC0C6] truncate">{bar.sublabel}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-[11px] font-medium text-[#F2A900] opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-150 hidden sm:inline">
                  {t('Inspect rows →', 'प्रविष्टियाँ देखें →')}
                </span>
                <span className="font-mono tabular-nums font-semibold text-[#F4F8F9]">
                  {bar.displayValue}
                </span>
              </div>
            </div>
            <div className="w-full h-2.5 bg-[#0B1F2A] rounded-full overflow-hidden">
              {bar.ratio > 0 && (
                <div
                  className="h-full w-full origin-left rounded-full transition-transform duration-500 ease-out"
                  style={{
                    transform: `scaleX(${Math.min(1, bar.ratio)})`,
                    backgroundColor: bar.color,
                  }}
                />
              )}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
