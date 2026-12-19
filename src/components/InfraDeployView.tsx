import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useLanguage } from '../utils/i18n.tsx';

const BUDGET_ROWS = [
  {
    service: 'Cloud Run (asia-south1, min-instances=0, 512Mi)',
    freeTier: '2M requests + 180k vCPU-sec / mo',
    estMonthly: '$0.00',
    en: 'Scales to zero when idle; public HTTPS URL with rate limiting.',
    hi: 'निष्क्रिय होने पर शून्य पर स्केल होता है; रेट लिमिटिंग सहित सुरक्षित HTTPS URL।',
  },
  {
    service: 'BigQuery (asia-south1, Dry Run + Read-Only SQL)',
    freeTier: '1 TiB query scan + 10 GiB storage / mo',
    estMonthly: '$0.00',
    en: 'Dry runs are always free; 10 MiB min/query gives ~100k free queries/mo.',
    hi: 'ड्राई-रन हमेशा निःशुल्क हैं; 1 TiB/माह सीमा में ~1 लाख निःशुल्क क्वेरी।',
  },
  {
    service: 'Gemini API (Flash-class function calling)',
    freeTier: 'Free tier / low-cost Flash token pricing',
    estMonthly: '$0.30 – $1.20',
    en: 'Multimodal PDF/screenshot extraction, autonomous tool planning, and self-verification.',
    hi: 'PDF/स्क्रीनशॉट डेटा निष्कर्षण, स्वायत्त टूल चयन और स्व-सत्यापन।',
  },
  {
    service: 'Secret Manager + Artifact Registry + Cloud Storage',
    freeTier: '6 secret versions + 0.5 GB AR + 5 GB GCS',
    estMonthly: '$0.10 – $0.30',
    en: 'Stores GEMINI_API_KEY, container image, and optional raw uploads (7-day lifecycle).',
    hi: 'GEMINI_API_KEY, कंटेनर इमेज और वैकल्पिक अपलोड (7-दिन जीवनचक्र) सुरक्षित रखता है।',
  },
  {
    service: 'Cloud Logging + Monitoring + Budget Alerts',
    freeTier: '50 GiB logs / mo free',
    estMonthly: '$0.00',
    en: 'Budget alerts configured at 50% ($2.50), 90% ($4.50), and 100% ($5.00).',
    hi: '50% ($2.50), 90% ($4.50) और 100% ($5.00) पर बजट अलर्ट कॉन्फ़िगर।',
  },
];

const QUICK_DEPLOY_SCRIPT = `# 1. Bootstrap least-privilege GCP infra (APIs, SA, IAM, BigQuery, Secret Manager, $5 budget alert)
export PROJECT_ID="your-gcp-project-id"
export REGION="asia-south1"
export BILLING_ACCOUNT_ID="XXXXXX-XXXXXX-XXXXXX"
bash infra/setup.sh

# 2. Store your Gemini API key in Secret Manager (never in code or env files)
printf "%s" "$GEMINI_API_KEY" | gcloud secrets versions add ledgerwatch-gemini-key --data-file=-

# 3. Build and deploy via Cloud Build -> Artifact Registry -> Cloud Run
gcloud builds submit --config=cloudbuild.yaml --substitutions=_REGION=$REGION

# 4. Run automated unit tests + extensible guardrail & live Gemini eval harness
npm test
npm run eval`;

export function InfraDeployView() {
  const { lang, t } = useLanguage();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(QUICK_DEPLOY_SCRIPT).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="space-y-6">
      <div className="lw-card p-6">
        <p className="text-xs font-semibold text-[#F2A900]">
          {t('Cloud Run & BigQuery Deployment', 'Cloud Run व BigQuery डिप्लॉयमेंट')}
        </p>
        <h1 className="lw-heading-serif text-2xl font-semibold text-[#F4F8F9] mt-1">
          {t(
            'Google Cloud Architecture & $5/Month Budget Plan',
            'Google Cloud आर्किटेक्चर और $5/माह बजट योजना'
          )}
        </h1>
        <p className="text-sm text-[#9CC0C6] mt-2 leading-relaxed max-w-3xl">
          {t(
            'Ledgerwatch deploys as a single container on Google Cloud Run (`asia-south1`, Mumbai) with least-privilege IAM, Secret Manager, signed session tokens, and read-only BigQuery dry-run cost verification.',
            'Ledgerwatch मुंबई (`asia-south1`) में Google Cloud Run पर एकल कंटेनर के रूप में न्यूनतम-अधिकार IAM, Secret Manager और रीड-ओनली BigQuery ड्राई-रन लागत सुरक्षा के साथ चलता है।'
          )}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
          <div className="lw-card-inset p-4">
            <p className="text-xs font-mono text-[#F2A900]">01 · Frontend</p>
            <p className="text-sm font-semibold text-[#F4F8F9] mt-1">React + SSE SPA</p>
            <p className="text-xs text-[#9CC0C6] mt-1">
              {t(
                'Served from Cloud Run with real-time SSE streaming and bilingual EN/HI UI.',
                'रीयल-टाइम SSE स्ट्रीमिंग और अंग्रेज़ी/हिंदी UI के साथ।'
              )}
            </p>
          </div>
          <div className="lw-card-inset p-4">
            <p className="text-xs font-mono text-[#F2A900]">02 · Runtime</p>
            <p className="text-sm font-semibold text-[#F4F8F9] mt-1">Cloud Run Service</p>
            <p className="text-xs text-[#9CC0C6] mt-1">
              {t(
                'Express + TypeScript agent loop, signed audit tokens, rate limits, scales to zero.',
                'Express + TypeScript एजेंट लूप, हस्ताक्षरित टोकन और स्केल-टू-ज़ीरो।'
              )}
            </p>
          </div>
          <div className="lw-card-inset p-4">
            <p className="text-xs font-mono text-[#F2A900]">03 · AI Layer</p>
            <p className="text-sm font-semibold text-[#F4F8F9] mt-1">Gemini API (Flash)</p>
            <p className="text-xs text-[#9CC0C6] mt-1">
              {t(
                'Multimodal PDF/image extraction, dynamic function calling, and self-verification.',
                'PDF/इमेज निष्कर्षण, गतिशील टूल चयन और स्व-सत्यापन।'
              )}
            </p>
          </div>
          <div className="lw-card-inset p-4">
            <p className="text-xs font-mono text-[#F2A900]">04 · Data & Guard</p>
            <p className="text-sm font-semibold text-[#F4F8F9] mt-1">BigQuery Read-Only</p>
            <p className="text-xs text-[#9CC0C6] mt-1">
              {t(
                'Free dryRun: true cost check before every query; dedicated read-only SA.',
                'हर क्वेरी से पहले निःशुल्क ड्राई-रन लागत जाँच; समर्पित रीड-ओनली खाता।'
              )}
            </p>
          </div>
        </div>
      </div>

      {/* Budget Breakdown Table */}
      <div className="lw-card overflow-hidden">
        <div className="px-6 py-4 border-b border-[#9CC0C6]/18 flex flex-wrap items-center justify-between gap-2">
          <h2 className="lw-heading-serif text-lg font-semibold text-[#F4F8F9]">
            {t(
              'Monthly Cost Estimate (Hard Cap: $5.00 USD / mo)',
              'मासिक लागत अनुमान (अधिकतम सीमा: $5.00 USD / माह)'
            )}
          </h2>
          <span className="text-xs font-mono font-semibold text-[#6EE7C2]">
            {t('Estimated Total: ~$0.40 – $1.50 / month', 'अनुमानित कुल: ~$0.40 – $1.50 / माह')}
          </span>
        </div>
        <div className="overflow-x-auto lw-scroll">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#9CC0C6]/18 bg-[#0E2B38] text-[#9CC0C6]">
                <th className="py-2.5 px-4 font-semibold">{t('GCP Service', 'GCP सेवा')}</th>
                <th className="py-2.5 px-4 font-semibold">
                  {t('Free Tier Allowance', 'निःशुल्क सीमा')}
                </th>
                <th className="py-2.5 px-4 font-semibold text-right">
                  {t('Est. Monthly', 'मासिक अनुमान')}
                </th>
                <th className="py-2.5 px-4 font-semibold">
                  {t('Guardrail Notes', 'सुरक्षा विवरण')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#9CC0C6]/14">
              {BUDGET_ROWS.map((row) => (
                <tr key={row.service} className="hover:bg-[#0E2B38]/60">
                  <td className="py-3 px-4 font-semibold text-[#F4F8F9]">{row.service}</td>
                  <td className="py-3 px-4 text-[#9CC0C6] font-mono">{row.freeTier}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#F2A900] whitespace-nowrap">
                    {row.estMonthly}
                  </td>
                  <td className="py-3 px-4 text-[#9CC0C6]">{lang === 'hi' ? row.hi : row.en}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Deployment Commands */}
      <div className="lw-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="lw-heading-serif text-base font-semibold text-[#F4F8F9]">
              {t(
                'Production Deployment Commands (Files included in repo)',
                'प्रोडक्शन डिप्लॉयमेंट कमांड्स (रेपो में शामिल)'
              )}
            </h2>
            <p className="text-xs text-[#9CC0C6] mt-0.5">
              infra/setup.sh · infra/teardown.sh · Dockerfile · cloudbuild.yaml · README.md
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="lw-btn px-3.5 py-1.5 text-xs font-semibold border border-[#9CC0C6]/30 rounded-[8px] text-[#F4F8F9] bg-[#0B1F2A] hover:border-[#F2A900] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#1FA37A]" /> {t('Copied', 'कॉपी हुआ')}
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-[#F2A900]" />{' '}
                {t('Copy Commands', 'कमांड कॉपी करें')}
              </>
            )}
          </button>
        </div>
        <pre className="bg-[#0B1F2A] border border-[#9CC0C6]/18 text-[#F4F8F9] text-xs font-mono p-4 rounded-[8px] overflow-x-auto leading-relaxed lw-scroll">
          {QUICK_DEPLOY_SCRIPT}
        </pre>
      </div>
    </div>
  );
}
