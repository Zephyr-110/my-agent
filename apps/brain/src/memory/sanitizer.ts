/**
 * Sanitizer pipeline: strips IPs, API keys, tokens, secret paths, emails, and credentials
 * before any operational/dev log can become a pet social snippet.
 */

const REDACTION_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // API keys and bearer tokens
  { pattern: /\b(sk-[a-zA-Z0-9_-]{12,})\b/g, replacement: '[REDACTED_KEY]' },
  { pattern: /\b(AIza[0-9A-Za-z_-]{20,})\b/g, replacement: '[REDACTED_KEY]' },
  { pattern: /\b(gh[pousr]_[A-Za-z0-9_]{20,})\b/g, replacement: '[REDACTED_TOKEN]' },
  { pattern: /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, replacement: '[REDACTED_TOKEN]' },
  { pattern: /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, replacement: 'Bearer [REDACTED]' },
  // Secret env assignments
  {
    pattern: /\b([A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*)\s*[:=]\s*['"]?[^\s'"]+['"]?/gi,
    replacement: '$1=[REDACTED]',
  },
  // Sensitive system paths
  { pattern: /\/etc\/my-agent\/[^\s'"`]+/g, replacement: '[REDACTED_CONFIG_PATH]' },
  { pattern: /\/root\/\.ssh\/[^\s'"`]+/g, replacement: '[REDACTED_SSH_PATH]' },
  // IPv4 addresses
  {
    pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    replacement: '[REDACTED_IP]',
  },
  // Email addresses
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  // Internal ports / private hostnames
  { pattern: /\b(?:[a-z0-9-]+\.)+(?:internal|local|lan)\b/gi, replacement: '[REDACTED_HOST]' },
];

export function sanitizeForPet(raw: string): string {
  let out = raw;
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function buildPetSliceFromWork(summary: string): string | null {
  const clean = sanitizeForPet(summary);
  if (clean.length < 8) return null;
  const trimmed = clean.length > 260 ? `${clean.slice(0, 257)}...` : clean;
  return `今天主人又在小服务器里折腾：${trimmed}`;
}
