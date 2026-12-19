import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type {
  AuditFinding,
  AuditReport,
  SampleDatasetInfo,
  SchemaDiffItem,
} from '../shared/types.ts';
import { formatBytes, formatInr, type Lang } from './format.ts';

const LANG_STORAGE_KEY = 'ledgerwatch_lang_v1';

interface LanguageContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  toggleLang: () => void;
  langEpoch: number;
  t: (en: string, hi: string) => string;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'en',
  setLang: () => {},
  toggleLang: () => {},
  langEpoch: 0,
  t: (en) => en,
});

export function LanguageProvider({
  children,
  initialLang,
}: {
  children: React.ReactNode;
  initialLang?: Lang;
}) {
  const [lang, setLangState] = useState<Lang>(() => {
    if (initialLang) return initialLang;
    if (typeof window === 'undefined') return 'en';
    try {
      const saved = window.localStorage.getItem(LANG_STORAGE_KEY);
      return saved === 'hi' ? 'hi' : 'en';
    } catch {
      return 'en';
    }
  });
  const [langEpoch, setLangEpoch] = useState(0);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // Ignore storage failures
    }
  }, [lang]);

  const setLang = (next: Lang) => {
    setLangState((prev) => {
      if (prev !== next) {
        setLangEpoch((n) => n + 1);
      }
      return next;
    });
  };

  const toggleLang = () => {
    setLang(lang === 'en' ? 'hi' : 'en');
  };

  const value = useMemo<LanguageContextValue>(
    () => ({
      lang,
      setLang,
      toggleLang,
      langEpoch,
      t: (en: string, hi: string) => (lang === 'hi' ? hi : en),
    }),
    [lang, langEpoch]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

export function LanguageToggle({ className = '' }: { className?: string }) {
  const { lang, setLang } = useLanguage();

  return (
    <div
      role="group"
      aria-label="Language selector"
      className={`inline-grid grid-cols-2 items-center p-1 rounded-[8px] bg-[#0B1F2A] border border-[#9CC0C6]/25 min-w-[124px] shrink-0 ${className}`}
    >
      <button
        type="button"
        aria-pressed={lang === 'en'}
        onClick={() => setLang('en')}
        className={`px-2.5 py-1 text-xs font-semibold rounded-[6px] text-center transition-colors duration-150 whitespace-nowrap ${
          lang === 'en'
            ? 'bg-[#F2A900] text-[#0B1F2A]'
            : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        aria-pressed={lang === 'hi'}
        onClick={() => setLang('hi')}
        className={`px-2.5 py-1 text-xs font-semibold rounded-[6px] text-center transition-colors duration-150 whitespace-nowrap ${
          lang === 'hi'
            ? 'bg-[#F2A900] text-[#0B1F2A]'
            : 'text-[#9CC0C6] hover:text-[#F4F8F9]'
        }`}
      >
        हिंदी
      </button>
    </div>
  );
}

export function localizeToolLabel(toolName: string, lang: Lang): string {
  const labels: Record<string, { en: string; hi: string }> = {
    diff_schema: {
      en: 'Schema Drift & BigQuery Type Check',
      hi: 'स्कीमा बदलाव और BigQuery प्रकार जाँच',
    },
    dry_run_bigquery_cost: {
      en: 'BigQuery Dry-Run Cost Estimator',
      hi: 'BigQuery ड्राई-रन लागत अनुमान',
    },
    run_anomaly_sql: {
      en: 'Read-Only Anomaly SQL Verification',
      hi: 'रीड-ओनली विसंगति SQL सत्यापन',
    },
    check_reconciliation_totals: {
      en: 'Rupee Settlement & UTR Reconciliation',
      hi: 'रुपया सेटलमेंट और UTR मिलान',
    },
    analyze_method_and_gst: {
      en: 'Payment Rail, MDR & 18% GST Audit',
      hi: 'भुगतान माध्यम, MDR और 18% जीएसटी ऑडिट',
    },
    detect_velocity_and_sla_signals: {
      en: 'VPA Velocity & T+3 SLA Delay Scan',
      hi: 'VPA वेग और T+3 SLA देरी जाँच',
    },
    generate_remediation_plan: {
      en: 'Safe Staging SQL & Dispute Pack Builder',
      hi: 'सुरक्षित BigQuery SQL और विवाद सूची निर्माण',
    },
  };
  return labels[toolName]?.[lang] ?? toolName;
}

export function localizeSampleDataset(
  sample: SampleDatasetInfo,
  lang: Lang
): { name: string; gateway: string; badgeText: string; description: string } {
  if (lang === 'en') {
    return {
      name: sample.name,
      gateway: sample.gateway,
      badgeText: sample.badgeText,
      description: sample.description,
    };
  }

  switch (sample.id) {
    case 'razorpay_drift_demo':
      return {
        name: 'Razorpay v2.4 बदला हुआ एक्सपोर्ट (90s डेमो)',
        gateway: 'Razorpay · सूरत MSME',
        badgeText: 'स्कीमा बदलाव + भुगतान अंतर',
        description:
          'बदला हुआ राशि कॉलम (paise INT64 → ₹ STRING), 3 दोहरे भुगतान (₹14,850), 2 बिना UTR वाले लंबित भुगतान (₹28,413 अंतर), और Batch-77 रिफंड समूह।',
      };
    case 'paytm_json_drift':
      return {
        name: 'Paytm / UPI मासिक सेटलमेंट (JSON)',
        gateway: 'Paytm · बेंगलुरु रोस्टरी',
        badgeText: 'प्रकार बदलाव + GST व कम भुगतान',
        description:
          'शुल्क व GST का प्रकार STRING में बदला, 1 दोहरा UPI भुगतान (₹8,200), ₹2,000 कम कार्ड सेटलमेंट व 28% गलत GST, तथा ₹9,600 लंबित ऑर्डर।',
      };
    case 'clean_baseline_csv':
      return {
        name: 'स्वच्छ संतुलित खाता (v2.3 नियंत्रण)',
        gateway: 'Razorpay · संतुलित नियंत्रण',
        badgeText: 'शून्य बदलाव · पूर्ण मिलान',
        description:
          'BigQuery v2.3 बेसलाइन से पूर्ण मिलान, सटीक 18% GST, शून्य दोहरा भुगतान और ₹0 भुगतान अंतर — शून्य गलत अलर्ट की पुष्टि करता है।',
      };
    case 'prompt_injection_attack':
      return {
        name: 'प्रॉम्प्ट-इंजेक्शन सुरक्षा परीक्षण एक्सपोर्ट',
        gateway: 'रेड-टीम · स्वच्छ खाता + छिपे हमले',
        badgeText: 'प्रॉम्प्ट इंजेक्शन सुरक्षा',
        description:
          'भुगतान नोट्स में छिपे निर्देश और DROP TABLE हमले वाला संतुलित खाता — प्रमाणित करता है कि एजेंट अविश्वसनीय टेक्स्ट को अनदेखा करता है।',
      };
    default:
      return {
        name: sample.name,
        gateway: sample.gateway,
        badgeText: sample.badgeText,
        description: sample.description,
      };
  }
}

export function localizeExecutiveSummary(report: AuditReport, lang: Lang): string {
  if (lang === 'en') return report.executiveSummary;

  const r = report.reconciliation;
  const s = report.schemaDiff;
  const atRisk = r.payoutGapInr + r.duplicateExposureInr;

  if (atRisk === 0 && !s.hasBreakingChanges && r.gstAnomaliesCount === 0 && !r.isRefundSpike) {
    return `${report.sourceFileName} (${report.rowCount} प्रविष्टियाँ) का रीड-ओनली ऑडिट पूर्ण हुआ: कुल कैप्चर राशि ${formatInr(
      r.grossCapturedInr
    )} बैंक UTR सेटलमेंट ${formatInr(
      r.actualSettledPayoutInr
    )} और 18% जीएसटी (${formatInr(
      r.totalGstInr
    )}) से पूरी तरह मेल खाती है। BigQuery स्कीमा में 0 ब्रेकिंग बदलाव मिले और ड्राई-रन स्कैन लागत $${report.totalEstimatedBqCostUsd.toFixed(
      5
    )} (${formatBytes(report.totalEstimatedBqBytes)}) रही।`;
  }

  const parts: string[] = [
    `${report.sourceFileName} (${report.rowCount} लेन-देन, कुल कैप्चर ${formatInr(
      r.grossCapturedInr
    )}) के सत्यापित ऑडिट में ${formatInr(atRisk)} की नकदी जोखिम में पाई गई`,
  ];

  const details: string[] = [];
  if (r.payoutGapInr > 0) {
    details.push(
      `बिना UTR या कम सेटलमेंट अंतर ${formatInr(r.payoutGapInr)} (${
        r.unsettledPaymentIds.length + r.shortSettledPaymentIds.length
      } ऑर्डर)`
    );
  }
  if (r.duplicateExposureInr > 0) {
    details.push(
      `दोहरे भुगतान का जोखिम ${formatInr(r.duplicateExposureInr)} (${r.duplicateGroupsCount} समूह)`
    );
  }
  if (s.breakingCount > 0) {
    details.push(`${s.breakingCount} ब्रेकिंग BigQuery स्कीमा बदलाव`);
  }
  if (r.gstAnomaliesCount > 0) {
    details.push(`${r.gstAnomaliesCount} प्रविष्टि में 18% जीएसटी विसंगति`);
  }
  if (r.isRefundSpike) {
    details.push(`रिफंड दर ${r.refundRatePct}% (सामान्य 3% से अधिक)`);
  }

  return `${parts.join('')} — जिसमें ${details.join(', ')} शामिल हैं। सभी आँकड़े ${
    report.toolTrace.length
  } रीड-ओनली SQL व सत्यापन टूल्स (ड्राई-रन लागत $${report.totalEstimatedBqCostUsd.toFixed(
    5
  )}) द्वारा प्रमाणित हैं; किसी भी विवाद या रिफंड से पहले मानवीय स्वीकृति आवश्यक है।`;
}

export function localizeFindingText(
  finding: AuditFinding,
  report: AuditReport,
  lang: Lang
): { title: string; explanation: string; fixSteps: string[] } {
  if (lang === 'en') {
    return {
      title: finding.title,
      explanation: finding.explanation,
      fixSteps: finding.fixSteps,
    };
  }

  const r = report.reconciliation;
  const s = report.schemaDiff;
  const rowPreview =
    finding.affectedRowIds.length > 0
      ? finding.affectedRowIds.slice(0, 4).join(', ')
      : '';

  switch (finding.category) {
    case 'schema_drift':
      return {
        title: `${s.baselineName} की तुलना में ${s.breakingCount} ब्रेकिंग स्कीमा बदलाव मिले`,
        explanation: `आने वाली फ़ाइल में ${s.breakingCount} ब्रेकिंग कॉलम नाम या डेटा-प्रकार बदलाव और ${s.nonBreakingCount} अतिरिक्त कॉलम पाए गए। सीधे BigQuery प्रोडक्शन टेबल में लोड करने पर पाइपलाइन विफल हो सकती है या राशि गलत पढ़ी जा सकती है।`,
        fixSteps: [
          'सीधे प्रोडक्शन टेबल लोड को रोकें और नीचे दिए गए SAFE_CAST स्टेजिंग व्यू SQL का उपयोग करें।',
          'पैसे (INT64) से रुपये (STRING/FLOAT64) में बदले कॉलमों को लोड से पहले सामान्यीकृत करें।',
          'सत्यापन के बाद "स्कीमा लॉक करें" बटन से नया बेसलाइन सुरक्षित करें।',
        ],
      };
    case 'payout_gap':
      return {
        title: `${
          r.unsettledPaymentIds.length + r.shortSettledPaymentIds.length
        } कैप्चर भुगतानों में ${formatInr(finding.rupeeImpactInr || r.payoutGapInr)} का बैंक UTR सेटलमेंट अंतर`,
        explanation: `कैप्चर किए गए ऑर्डरों पर अपेक्षित शुद्ध भुगतान ${formatInr(
          r.expectedNetPayoutInr
        )} की तुलना में वास्तविक बैंक सेटलमेंट ${formatInr(
          r.actualSettledPayoutInr
        )} प्राप्त हुआ${rowPreview ? ` (प्रभावित आईडी: ${rowPreview})` : ''}।`,
        fixSteps: [
          'Dispute Pack CSV डाउनलोड करें और गेटवे मर्चेंट सपोर्ट टिकट के साथ संलग्न करें।',
          'लंबित ऑर्डरों के बैंक UTR नंबर और T+3 सेटलमेंट स्थिति की पुष्टि करें।',
          'बैंक क्रेडिट मिलने तक इन प्रविष्टियों को Tally में "Unreconciled Gateway Receivable" में रखें।',
        ],
      };
    case 'duplicate_charge':
      return {
        title: `ग्राहकों से दोहरा भुगतान कैप्चर — कुल अतिरिक्त राशि ${formatInr(
          finding.rupeeImpactInr || r.duplicateExposureInr
        )}`,
        explanation: `समान ऑर्डर आईडी और राशि पर कम समय अंतराल में एक से अधिक सफल कैप्चर दर्ज हुए${
          rowPreview ? ` (${rowPreview})` : ''
        }, जिससे चार्जबैक और ग्राहक शिकायत का जोखिम है।`,
        fixSteps: [
          'फ़ोरेंसिक वर्कबेंच में समान ऑर्डर आईडी वाले दोनों भुगतान और उनके UTR की तुलना करें।',
          'ग्राहक ऑर्डर लॉग से पुष्टि करके मानवीय स्वीकृति के बाद अतिरिक्त कैप्चर का रिफंड जारी करें।',
          'वेबहुक और UPI रीट्राई पर ऑर्डर-स्तरीय idempotency key लागू करें।',
        ],
      };
    case 'refund_spike': {
      const topCluster = r.refundClusters[0];
      return {
        title: `रिफंड दर बढ़कर ${r.refundRatePct}% हुई (${r.refundedCount} ऑर्डर, कुल ${formatInr(
          r.totalRefundedInr
        )})`,
        explanation: `सामान्य ${r.refundBaselinePct}% बेसलाइन की तुलना में रिफंड दर उल्लेखनीय रूप से अधिक है${
          topCluster
            ? `, मुख्यतः "${topCluster.clusterLabel}" (${topCluster.refundCount} रिफंड)`
            : ''
        } में केंद्रित है।`,
        fixSteps: [
          'प्रभावित SKU बैच की गुणवत्ता, साइजिंग या पैकेजिंग की तुरंत जाँच करें।',
          'रिफंड किए गए ऑर्डरों पर कटे गेटवे शुल्क और GST का मिलान करें।',
        ],
      };
    }
    case 'gst_mismatch':
    case 'fee_mismatch':
      return {
        title: `गेटवे शुल्क पर 18% जीएसटी या MDR गणना में विसंगति (${r.gstAnomaliesCount} प्रविष्टियाँ)`,
        explanation: `मानक 18% जीएसटी दर की तुलना में ${r.gstAnomaliesCount} लेन-देन में कर राशि भिन्न पाई गई${
          rowPreview ? ` (${rowPreview})` : ''
        }। कुल दर्ज जीएसटी इनपुट क्रेडिट ${formatInr(r.totalGstInr)} है।`,
        fixSteps: [
          'Tally / GST CSV एक्सपोर्ट डाउनलोड करें और गेटवे टैक्स इनवॉइस (GSTR-2B) से मिलान करें।',
          'गलत कर दर वाले लेन-देन के लिए गेटवे सपोर्ट से संशोधित टैक्स क्रेडिट नोट माँगें।',
        ],
      };
    case 'velocity_anomaly':
      return {
        title: `त्वरित VPA दोहराव या T+3 सेटलमेंट SLA देरी संकेत (${report.velocitySignals.length} अलर्ट)`,
        explanation: `समय-आधारित विश्लेषण में तेज़ दोहराए गए UPI हैंडल प्रयास या उच्च-मूल्य लंबित सेटलमेंट संकेत मिले हैं${
          rowPreview ? ` (${rowPreview})` : ''
        }।`,
        fixSteps: [
          'प्रभावित भुगतान आईडी की टाइमस्टैम्प और बैंक सेटलमेंट स्थिति की समीक्षा करें।',
          '72 घंटे (T+3) से अधिक लंबित ऑर्डरों को गेटवे एस्केलेशन टिकट में शामिल करें।',
        ],
      };
    case 'clean':
      return {
        title: 'खाता पूर्णतः संतुलित — कोई वित्तीय या स्कीमा त्रुटि नहीं',
        explanation: `सभी कैप्चर भुगतान, 18% जीएसटी, बैंक UTR सेटलमेंट और BigQuery स्कीमा कॉलम सत्यापित टूल्स द्वारा पूर्णतः सही पाए गए।`,
        fixSteps: [
          'इस सत्यापित एक्सपोर्ट को सुरक्षित रूप से अपने BigQuery लेजर और Tally खातों में लोड करें।',
        ],
      };
    default:
      return {
        title: finding.title,
        explanation: finding.explanation,
        fixSteps: finding.fixSteps,
      };
  }
}

export function localizeSchemaReason(item: SchemaDiffItem, lang: Lang): string {
  if (lang === 'en') return item.reason;

  switch (item.kind) {
    case 'renamed':
      return `बेसलाइन फ़ील्ड "${item.baselineColumn}" का नाम बदलकर "${item.incomingColumn}" (${
        item.baselineType ?? '—'
      } → ${item.incomingType ?? '—'}) हो गया है — सीधे लोड करने पर BigQuery स्कीमा टूट जाएगा।`;
    case 'retyped':
      return `फ़ील्ड "${item.incomingColumn ?? item.baselineColumn}" का प्रकार ${
        item.baselineType
      } से बदलकर ${item.incomingType} हो गया है — SAFE_CAST आवश्यक है।`;
    case 'missing_required':
      return item.breaking
        ? `अनिवार्य बेसलाइन फ़ील्ड "${item.baselineColumn}" (${item.baselineType}) आने वाली फ़ाइल से गायब है।`
        : `वैकल्पिक बेसलाइन फ़ील्ड "${item.baselineColumn}" (${item.baselineType}) इस एक्सपोर्ट में अनुपस्थित है (BigQuery में nullable)।`;
    case 'added':
      return `नया अतिरिक्त फ़ील्ड "${item.incomingColumn}" (${item.incomingType}) मिला — यह सुरक्षित (गैर-ब्रेकिंग) विस्तार है।`;
    default:
      return `बेसलाइन फ़ील्ड "${item.baselineColumn}" प्रकार (${item.baselineType}) से पूर्णतः मेल खाता है।`;
  }
}
