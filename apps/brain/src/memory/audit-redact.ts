const PEM_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

const ENV_SECRET_ASSIGNMENT_RE =
  /\b(MASTER_TOKEN|HAND_HMAC_SECRET|hmac_secret|BACKUP_PASSPHRASE|NTFY_TOKEN|X_API_SECRET|X_ACCESS_SECRET|LLM_[A-Z0-9_]+_API_KEY)[ \t]*([:=])[ \t]*(?:"(?:\\.|[^"\\\r\n])*"?|'[^'\r\n]*'?|(?:\\.|[^\s'"\\])+)/gi;

const TOKEN_PATTERNS: ReadonlyArray<{ regex: RegExp; replacement: string }> = [
  { regex: /\bsk-[a-zA-Z0-9_-]{16,}\b/g, replacement: '***' },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '***' },
  { regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, replacement: '***' },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '***' },
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, replacement: 'Bearer ***' },
];

export function redactOpsAuditText(
  text: string,
  liveSecrets: readonly RegExp[] = []
): string {
  if (!text) return text;

  let out = text
    .replace(PEM_BLOCK_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(ENV_SECRET_ASSIGNMENT_RE, '$1$2***');

  for (const { regex, replacement } of TOKEN_PATTERNS) {
    out = out.replace(regex, replacement);
  }

  for (const pattern of liveSecrets) {
    out = out.replace(pattern, '***');
  }

  return out;
}
