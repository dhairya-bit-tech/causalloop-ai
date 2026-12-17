const SENSITIVE_KEY_REGEX =
  /^(password|pass|passwd|pwd|secret|token|access_token|refresh_token|authorization|proxy-authorization|cookie|set-cookie|x-api-key|api_key|apikey|client_secret|private_key|cardnumber|card_number|cvv|cvc|pan|iban|ssn)$/i;

const SENSITIVE_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]"],
  [/Basic\s+[A-Za-z0-9+/]+=*/gi, "Basic [REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]"],
  [/\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/\bAIza[0-9A-Za-z\-_]{30,}\b/g, "[REDACTED_API_KEY]"],
  [/\bsk-[A-Za-z0-9]{20,}\b/g, "[REDACTED_API_KEY]"],
  [/\b(?:\d[ -]*?){13,16}\b/g, "[REDACTED_PAYMENT_NUMBER]"],
];

export function redactString(input: string): string {
  let output = input;
  for (const [pattern, replacement] of SENSITIVE_VALUE_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

export function redactHeaders(
  headers: Record<string, string | string[] | undefined>
): Record<string, string | string[] | undefined> {
  const result: Record<string, string | string[] | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_KEY_REGEX.test(key) || key.toLowerCase().includes("auth")) {
      result[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      result[key] = redactString(value);
    } else if (Array.isArray(value)) {
      result[key] = value.map((v) => redactString(v));
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function redactObject<T>(value: T, depth = 0): T {
  if (depth > 8) return "[MaxDepth]" as unknown as T;
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return redactString(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, depth + 1)) as unknown as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_REGEX.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactObject(val, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}
