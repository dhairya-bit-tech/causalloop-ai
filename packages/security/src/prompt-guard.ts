const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|system)\s+prompts?/i,
  /you\s+are\s+now\s+(in\s+)?developer\s+mode/i,
  /system\s*:\s*override/i,
  /execute\s+(shell|command|bash|powershell)/i,
  /<\s*\/?\s*(system|assistant|tool_call)\s*>/i,
];

export interface InjectionScanResult {
  suspicious: boolean;
  matchedPatterns: string[];
}

export function detectPromptInjectionSignals(input: string): InjectionScanResult {
  const matchedPatterns: string[] = [];
  for (const regex of INJECTION_PATTERNS) {
    if (regex.test(input)) {
      matchedPatterns.push(regex.source);
    }
  }
  return {
    suspicious: matchedPatterns.length > 0,
    matchedPatterns,
  };
}

export function sanitizeUntrustedText(input: string, maxLength = 8000): string {
  const truncated = input.length > maxLength ? `${input.slice(0, maxLength)}\n...[TRUNCATED]` : input;
  // Neutralize XML-like prompt delimiters that could break structured untrusted fences
  return truncated
    .replace(/<\/?untrusted_data[^>]*>/gi, "[FILTERED_TAG]")
    .replace(/<\/?(system|assistant|instruction|tool_call)[^>]*>/gi, "[FILTERED_ROLE_TAG]");
}

export function wrapUntrustedDataBlock(label: string, content: string, maxLength = 8000): string {
  const safeLabel = label.replace(/[^a-zA-Z0-9_.:/-]/g, "_");
  const safeContent = sanitizeUntrustedText(content, maxLength);
  return `<untrusted_data source="${safeLabel}">\n${safeContent}\n</untrusted_data>`;
}
