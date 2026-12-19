export type Lang = 'en' | 'hi';

export function formatInr(amount: number): string {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 ? `-₹${formatted}` : `₹${formatted}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(3)} GB`;
}

export function formatSeverityLabel(severity: string, lang: Lang = 'en'): string {
  if (lang === 'hi') {
    const hiMap: Record<string, string> = {
      critical: 'अति गंभीर',
      high: 'उच्च प्राथमिकता',
      medium: 'मध्यम',
      low: 'सामान्य',
      clean: 'सत्यापित स्वच्छ',
    };
    return hiMap[severity] ?? severity;
  }
  const map: Record<string, string> = {
    critical: 'Critical',
    high: 'High Priority',
    medium: 'Medium',
    low: 'Low',
    clean: 'Verified Clean',
  };
  return map[severity] ?? severity;
}

export function formatCategoryLabel(category: string, lang: Lang = 'en'): string {
  if (lang === 'hi') {
    const hiMap: Record<string, string> = {
      schema_drift: 'स्कीमा बदलाव',
      duplicate_charge: 'दोहरा भुगतान',
      payout_gap: 'भुगतान अंतर (UTR)',
      refund_spike: 'रिफंड उछाल',
      fee_mismatch: 'शुल्क अंतर',
      gst_mismatch: '18% जीएसटी जाँच',
      velocity_anomaly: 'वेग / SLA देरी',
      clean: 'संतुलित खाता',
    };
    return hiMap[category] ?? category;
  }
  const map: Record<string, string> = {
    schema_drift: 'Schema Drift',
    duplicate_charge: 'Duplicate Charge',
    payout_gap: 'Payout Gap',
    refund_spike: 'Refund Spike',
    fee_mismatch: 'Fee Mismatch',
    gst_mismatch: 'GST Compliance',
    velocity_anomaly: 'Velocity / SLA',
    clean: 'Reconciled',
  };
  return map[category] ?? category;
}

export function formatEvalCategoryLabel(category: string, lang: Lang = 'en'): string {
  if (lang === 'hi') {
    const hiMap: Record<string, string> = {
      sql_safety: 'SQL सुरक्षा',
      cost_guard: 'लागत नियंत्रण',
      schema_drift: 'स्कीमा बदलाव',
      financial_accuracy: 'वित्तीय गणित',
      agent_grounding: 'प्रमाण ग्राउंडिंग',
      prompt_injection: 'प्रॉम्प्ट इंजेक्शन',
      custom: 'कस्टम सूट',
    };
    return hiMap[category] ?? category;
  }
  const map: Record<string, string> = {
    sql_safety: 'SQL Safety',
    cost_guard: 'Cost Guard',
    schema_drift: 'Schema Drift',
    financial_accuracy: 'Financial Math',
    agent_grounding: 'Agent Grounding',
    prompt_injection: 'Prompt Injection',
    custom: 'Custom Suite',
  };
  return map[category] ?? category;
}

export function formatGuardrailStage(stage: string, lang: Lang = 'en'): string {
  if (lang === 'hi') {
    const hiMap: Record<string, string> = {
      input: 'इनपुट सुरक्षा गेट',
      tool: 'टूल व SQL गेट',
      cost: 'लागत नियंत्रण',
      output: 'आउटपुट सत्यापन',
      self_repair: 'स्व-सुधार चक्र',
    };
    return hiMap[stage] ?? stage;
  }
  const map: Record<string, string> = {
    input: 'Input Gate',
    tool: 'Tool & SQL Gate',
    cost: 'Cost Guard',
    output: 'Output Grounding',
    self_repair: 'Self-Repair Loop',
  };
  return map[stage] ?? stage;
}

export function severityTextClass(severity: string): string {
  switch (severity) {
    case 'critical':
      return 'text-[#FF8B8E]';
    case 'high':
      return 'text-[#F2A900]';
    case 'medium':
      return 'text-[#F4F8F9]';
    case 'clean':
      return 'text-[#5CE0B5]';
    default:
      return 'text-[#9CC0C6]';
  }
}

export function severityBadgeClasses(severity: string): string {
  switch (severity) {
    case 'critical':
      return 'bg-[#0B1F2A] border border-[#E5484D]/65 text-[#FF9EA1]';
    case 'high':
      return 'bg-[#0B1F2A] border border-[#F2A900]/65 text-[#F2A900]';
    case 'medium':
      return 'bg-[#0B1F2A] border border-[#9CC0C6]/40 text-[#F4F8F9]';
    case 'clean':
      return 'bg-[#0B1F2A] border border-[#1FA37A]/65 text-[#6EE7C2]';
    default:
      return 'bg-[#0B1F2A] border border-[#9CC0C6]/30 text-[#9CC0C6]';
  }
}
