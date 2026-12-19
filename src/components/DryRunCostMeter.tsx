import { ShieldCheck } from 'lucide-react';
import { formatBytes } from '../utils/format.ts';
import { useLanguage } from '../utils/i18n.tsx';
import { useCountUp } from '../utils/motion.ts';

interface DryRunCostMeterProps {
  estimatedBytes: number;
  estimatedCostUsd: number;
  estimatedCostInr: number;
  monthlyCapUsd?: number;
  executionMode?: 'bigquery_live_dry_run' | 'local_sandbox_bq_estimator';
  isReadOnlySafe?: boolean;
  rejectionReason?: string;
  compact?: boolean;
}

export function DryRunCostMeter({
  estimatedBytes,
  estimatedCostUsd,
  estimatedCostInr,
  monthlyCapUsd = 5.0,
  executionMode,
  isReadOnlySafe = true,
  rejectionReason,
  compact = false,
}: DryRunCostMeterProps) {
  const { t } = useLanguage();
  const animatedUsd = useCountUp(estimatedCostUsd, 680);
  const animatedBytes = useCountUp(estimatedBytes, 680);

  // Visual meter ratio against $5.00 monthly cap with a visible minimum floor (3.5%) when safe > 0 bytes
  const rawRatio = monthlyCapUsd > 0 ? estimatedCostUsd / monthlyCapUsd : 0;
  const visualRatio = !isReadOnlySafe
    ? 1
    : estimatedBytes > 0
    ? Math.min(1, Math.max(0.04, rawRatio))
    : 0.02;

  return (
    <div className={`lw-card ${compact ? 'p-4' : 'p-6'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck
              className={`w-4 h-4 shrink-0 ${
                isReadOnlySafe ? 'text-[#1FA37A]' : 'text-[#E5484D]'
              }`}
            />
            <span className="text-xs font-semibold text-[#F4F8F9]">
              {t('BigQuery Cost Estimate', 'BigQuery लागत अनुमान')}
            </span>
            <span aria-hidden="true" className="text-[#9CC0C6]/50">
              ·
            </span>
            <span className="text-xs font-medium text-[#F2A900]">
              {t('Dry run, nothing charged yet', 'ड्राई रन, अभी कोई शुल्क नहीं लगा')}
            </span>
          </div>
          {executionMode && (
            <p className="text-xs text-[#9CC0C6] mt-1">
              {executionMode === 'bigquery_live_dry_run'
                ? t(
                    'Verified via Live BigQuery Jobs Dry-Run API',
                    'लाइव BigQuery Jobs ड्राई-रन API द्वारा सत्यापित'
                  )
                : t(
                    'Verified via Columnar BigQuery Byte Estimator',
                    'कॉलमनर BigQuery बाइट अनुमानक द्वारा सत्यापित'
                  )}
            </p>
          )}
        </div>

        <div className="text-right shrink-0">
          {isReadOnlySafe ? (
            <>
              <p className="text-lg font-bold font-mono tabular-nums text-[#F4F8F9]">
                ${animatedUsd.toFixed(5)}
              </p>
              <p className="text-xs font-mono tabular-nums text-[#9CC0C6]">
                {formatBytes(Math.round(animatedBytes))} · ₹{estimatedCostInr.toFixed(3)}
              </p>
            </>
          ) : (
            <span className="inline-flex items-center px-2.5 py-1 rounded-[6px] bg-[#0B1F2A] border border-[#E5484D]/65 text-xs font-semibold text-[#FF9EA1]">
              {t('Blocked', 'रोका गया')}: {rejectionReason}
            </span>
          )}
        </div>
      </div>

      {/* Animated Compositor-Only Meter (transform: scaleX) */}
      <div className="mt-4">
        <div
          role="meter"
          aria-label={t(
            'Dry run, nothing charged yet',
            'ड्राई रन, अभी कोई शुल्क नहीं लगा'
          )}
          aria-valuemin={0}
          aria-valuemax={monthlyCapUsd}
          aria-valuenow={Number(estimatedCostUsd.toFixed(6))}
          className="h-2.5 w-full rounded-full bg-[#0B1F2A] border border-[#9CC0C6]/18 overflow-hidden"
        >
          <div
            className={`h-full w-full origin-left rounded-full transition-transform duration-500 ease-out ${
              !isReadOnlySafe
                ? 'bg-[#E5484D]'
                : rawRatio > 0.8
                ? 'bg-[#F2A900]'
                : 'bg-[#1FA37A]'
            }`}
            style={{ transform: `scaleX(${visualRatio})` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 mt-2 text-xs text-[#9CC0C6] font-mono tabular-nums">
          <span>
            {t('$0.00 (1 TiB/mo free tier)', '$0.00 (1 TiB/माह निःशुल्क सीमा)')}
          </span>
          <span>
            {t(
              `Hard ceiling: $${monthlyCapUsd.toFixed(2)}/mo`,
              `अधिकतम सीमा: $${monthlyCapUsd.toFixed(2)}/माह`
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
