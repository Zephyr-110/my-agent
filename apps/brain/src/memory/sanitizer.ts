import type { LlmRouter } from '../adapters/llm.js';

/**
 * Sanitizer pipeline & Group 4 Sanitization Gate:
 * - Single gateway between Ops memory and Pet public layer (`pet_snippets`).
 * - Honors `public-memory.md` as the single source of truth (never invents a conflicting standard).
 * - Provides an independent objective boundary probe for Pet drafts (`probeDraftAgainstPublicBoundary`).
 */

const IPV4_SOURCE = '(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const IPV6_SOURCE =
  '(?<![A-Za-z0-9:])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|:(?::[0-9a-fA-F]{1,4}){1,7}|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?::[0-9a-fA-F]{1,4}){1,6})(?![A-Za-z0-9:])';
const HOST_PORT_SOURCE = `(?:\\b(?:${IPV4_SOURCE}|localhost|(?:[a-z0-9-]+\\.)+[a-z]{2,})|\\[[0-9a-fA-F:]+\\]):\\d{2,5}\\b`;
const EXPLICIT_PORT_SOURCE = '(?:\\bssh\\s+-p\\s*\\d{2,5}\\b|(?:SSH|服务|内网|后台|监听|管理)?(?:端口|port)\\s*[:：=]?\\s*\\d{2,5}\\b)';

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
  // AWS access keys, JWTs, credentialed URIs, and session cookies
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED_KEY]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '[REDACTED_TOKEN]' },
  {
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|https?|socks5?):\/\/[^\s:/@'"]+:[^\s@'"]+@[^\s'"`]+/gi,
    replacement: '[REDACTED_CREDENTIAL_URI]',
  },
  {
    pattern: /\b(?:(?:Set-)?Cookie\s*[:=]\s*[^\r\n;]{8,}|agent_session=[A-Za-z0-9._-]{8,})/gi,
    replacement: '[REDACTED_COOKIE]',
  },
  // Sensitive system paths & internal endpoints
  { pattern: /\/(?:etc\/(?:my-agent|caddy)|var\/lib\/my-agent|opt\/my-agent)\/[^\s'"`]+/g, replacement: '[REDACTED_CONFIG_PATH]' },
  { pattern: /\/run\/my-agent(?:\/[^\s'"`]*)?/g, replacement: '[REDACTED_INTERNAL_PATH]' },
  { pattern: /(?:\/root|\/home\/[^\s'"`/]+)\/\.ssh\/[^\s'"`]+/g, replacement: '[REDACTED_SSH_PATH]' },
  { pattern: /\/api\/(ops|approvals|auth|settings|vault)(\/[^\s'"`]*)?/gi, replacement: '[REDACTED_INTERNAL_API]' },
  { pattern: /\/api\/uploads\/[^\s'"`]+/gi, replacement: '[REDACTED_UPLOAD]' },
  // host:port endpoints MUST run before bare IPv4/IPv6 so `:port` is never left behind
  { pattern: new RegExp(HOST_PORT_SOURCE, 'gi'), replacement: '[REDACTED_ENDPOINT]' },
  { pattern: new RegExp(EXPLICIT_PORT_SOURCE, 'gi'), replacement: '[REDACTED_PORT]' },
  // IPv4 & IPv6 addresses
  { pattern: new RegExp(`\\b${IPV4_SOURCE}\\b`, 'g'), replacement: '[REDACTED_IP]' },
  { pattern: new RegExp(IPV6_SOURCE, 'g'), replacement: '[REDACTED_IP]' },
  // Email addresses
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  // Private hostnames
  { pattern: /\b(?:[a-z0-9-]+\.)+(?:internal|local|lan)\b/gi, replacement: '[REDACTED_HOST]' },
  // Chinese ID card / Bank card / Mobile phone / WeChat ID
  { pattern: /(?<!\d)\d{17}[\dXx](?!\d)/g, replacement: '[REDACTED_ID]' },
  { pattern: /(?<!\d)\d{16,19}(?!\d)/g, replacement: '[REDACTED_CARD]' },
  { pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g, replacement: '[REDACTED_PHONE]' },
  { pattern: /\bwxid_[a-zA-Z0-9_-]{4,}\b/gi, replacement: '[REDACTED_WECHAT]' },
];

const HARD_BLOCK_RULES: Array<{ code: string; regex: RegExp }> = [
  {
    code: 'explicit_do_not_publish',
    regex:
      /(私密|保密|千万别发|不要发|别发出去|别公开|不要公开|打死不发|绝不外传|不准公开|严禁公开|仅限内部|\[PRIVATE\]|\[ATTACHMENT\]|private[-_ ]only|do\s+not\s+publish)/i,
  },
  { code: 'api_key', regex: /\b(sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/ },
  { code: 'bearer_token', regex: /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/i },
  { code: 'jwt_token', regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    code: 'credentialed_uri',
    regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|https?|socks5?):\/\/[^\s:/@'"]+:[^\s@'"]+@[^\s'"`]+/i,
  },
  {
    code: 'session_cookie',
    regex: /\b(?:(?:Set-)?Cookie\s*[:=]\s*[^\r\n;]{8,}|agent_session=[A-Za-z0-9._-]{8,})/i,
  },
  {
    code: 'env_secret_assignment',
    regex: /\b[A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*\s*[:=]\s*['"]?[^\s'"]{4,}['"]?/i,
  },
  { code: 'private_key_block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { code: 'secret_file_ref', regex: /\b(brain\.env|hand\.toml|douyin-cookie\.json|id_rsa|id_ed25519)\b/i },
  { code: 'ssh_secret_path', regex: /(?:\/root|\/home\/[^\s'"`/]+)\/\.ssh\/[^\s'"`]+/ },
  { code: 'internal_runtime_path', regex: /\/run\/my-agent(?:\/[^\s'"`]*)?/ },
  { code: 'internal_ops_api', regex: /\/api\/(ops|approvals|auth|settings|vault)(\/|$|\s)/i },
  { code: 'user_upload_media', regex: /(\/api\/uploads\/|\bupl_[a-zA-Z0-9_-]{6,}\b)/i },
  {
    code: 'douyin_redline',
    regex: /(稳赚不赔|包治百病|日入过万|绝对暴富|翻墙教程|科学上网教程|卖vpn|代理节点出售|人肉搜索)/i,
  },
];

const PERSONAL_PRIVATE_RULES: Array<{ code: string; regex: RegExp; hardDrop?: boolean }> = [
  { code: 'pii_id_card', regex: /(?<!\d)\d{17}[\dXx](?!\d)/, hardDrop: true },
  { code: 'pii_bank_card', regex: /(?<!\d)\d{16,19}(?!\d)/, hardDrop: true },
  { code: 'pii_mobile_phone', regex: /(?<!\d)1[3-9]\d{9}(?!\d)/, hardDrop: true },
  { code: 'pii_wechat_id', regex: /\bwxid_[a-zA-Z0-9_-]{4,}\b/i, hardDrop: true },
  {
    code: 'pii_labeled_contact',
    regex: /(?:微信号|微信ID|手机号|联系电话|身份证号?|银行卡号?|家庭住址|登录密码|密码)[:：]\s*\S+/i,
    hardDrop: true,
  },
  {
    code: 'pii_home_address',
    regex:
      /(?:[\u4e00-\u9fa5]{2,8}(?:省|市|区|县))[\u4e00-\u9fa5A-Za-z0-9]{1,20}(?:路|街|道|巷|小区|花园|大厦|栋|单元|号|室)/,
    hardDrop: true,
  },
  {
    code: 'pii_labeled_person_or_client',
    regex:
      /(?:真实姓名|姓名|真名|客户(?:名|名称|公司)?|甲方(?:公司)?|雇主|联系人)\s*[:：]\s*[^\s，,。；;]{2,20}/i,
    hardDrop: true,
  },
  {
    code: 'private_commercial_nda',
    regex: /(?:商业机密|保密协议|未公开合同|未公开报价|\bNDA\b)/i,
    hardDrop: true,
  },
  {
    code: 'private_medical_or_family',
    regex: /(病历|诊断书|住院|抑郁症|焦虑症|双相|抗抑郁|抗焦虑|体检报告|处方药|复诊|手术|急诊|家庭矛盾|离婚|分手吵架|出轨|家暴|精神科)/,
    hardDrop: true,
  },
  {
    code: 'private_finance_amount',
    regex:
      /(?:(?:月薪|年薪|薪资|工资|存款|银行余额|欠款|负债|离职赔偿|赔偿金?|补偿金|合同报价|合同价|报价|亏损|房贷|车贷|违约金|年终奖|奖金|绩效|分红|借款|贷款|首付|尾款)\s*(?:约|大概|大概有|有|拿了|亏了|欠了|赚了|谈了|谈到|开到|给到|要价|是|为|[:：])?\s*(?:(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿半]+)\s*[万千百kKwW元块]?|[Nn]\+\d+|2[Nn])|(?:欠了|亏了|赔了|赚了|借了|贷了)\s*(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿半]+)\s*[万千百kKwW元块])/,
    hardDrop: false,
  },
];

const INFRA_REDACTABLE_RULES: Array<{ code: string; regex: RegExp }> = [
  { code: 'ipv4_address', regex: new RegExp(`\\b${IPV4_SOURCE}\\b`) },
  { code: 'ipv6_address', regex: new RegExp(IPV6_SOURCE) },
  { code: 'email_address', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { code: 'internal_hostname', regex: /\b(?:[a-z0-9-]+\.)+(?:internal|local|lan)\b/i },
  { code: 'etc_config_path', regex: /\/(?:etc\/(?:my-agent|caddy)|var\/lib\/my-agent|opt\/my-agent)\/[^\s'"`]+/ },
  { code: 'service_port', regex: new RegExp(`${HOST_PORT_SOURCE}|${EXPLICIT_PORT_SOURCE}`, 'i') },
];

export interface BoundarySignalReport {
  hardBlockFlags: string[];
  personalPrivateFlags: string[];
  hardDropPii: boolean;
  infraRedactableFlags: string[];
  customTermsMatched: string[];
  allFlags: string[];
}

export interface SanitizationGateResult {
  action: 'passed' | 'abstracted' | 'blocked';
  reason: string;
  boundaryFlags: string[];
  snippet: string | null;
}

/**
 * Dynamically extracts explicit custom forbidden terms from negative sections
 * of `public-memory.md` (single source of truth).
 */
export function parseCustomForbiddenTermsFromBoundaryDoc(doc: string | undefined): string[] {
  if (!doc || !doc.trim()) return [];
  const lines = doc.split(/\r?\n/);
  let inForbiddenSection = false;
  const terms = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{1,6}\s+/.test(line)) {
      inForbiddenSection = /(打死不发|禁止|红线|不可公开|绝不|禁忌|严禁|不准)/i.test(line);
      continue;
    }
    if (!inForbiddenSection) continue;
    // Extract explicit backticked or quoted redline tokens, e.g. `内部代号X` or 「某词」
    for (const m of line.matchAll(/`([^`]{2,40})`/g)) {
      const term = m[1]!.trim();
      if (term.length >= 3 && !term.startsWith('memories/') && !term.startsWith('profile/')) {
        terms.add(term);
      }
    }
    for (const m of line.matchAll(/「([^」]{2,40})」/g)) {
      for (const part of m[1]!.split(/[/／,，、;；]/)) {
        const clean = part.trim();
        if (clean.length >= 2 && clean.length <= 32) {
          terms.add(clean);
        }
      }
    }
    for (const m of line.matchAll(/(?:禁止词|红线词|禁忌词)[:：]\s*(.+)$/gi)) {
      for (const part of m[1]!.split(/[,，、;；]/)) {
        const clean = part.trim();
        if (clean.length >= 2 && clean.length <= 32) {
          terms.add(clean);
        }
      }
    }
  }
  return Array.from(terms);
}

export function detectBoundarySignals(
  text: string,
  publicBoundaryDoc?: string
): BoundarySignalReport {
  const hardBlockFlags: string[] = [];
  const personalPrivateFlags: string[] = [];
  const infraRedactableFlags: string[] = [];
  const customTermsMatched: string[] = [];
  let hardDropPii = false;

  for (const rule of HARD_BLOCK_RULES) {
    if (rule.regex.test(text)) {
      hardBlockFlags.push(rule.code);
    }
  }

  for (const rule of PERSONAL_PRIVATE_RULES) {
    if (rule.regex.test(text)) {
      personalPrivateFlags.push(rule.code);
      if (rule.hardDrop) hardDropPii = true;
    }
  }

  for (const rule of INFRA_REDACTABLE_RULES) {
    if (rule.regex.test(text)) {
      infraRedactableFlags.push(rule.code);
    }
  }

  const lowerText = text.toLowerCase();
  for (const term of parseCustomForbiddenTermsFromBoundaryDoc(publicBoundaryDoc)) {
    if (lowerText.includes(term.toLowerCase())) {
      customTermsMatched.push(`public_memory_redline:${term}`);
    }
  }

  const allFlags = [
    ...hardBlockFlags,
    ...personalPrivateFlags,
    ...infraRedactableFlags,
    ...customTermsMatched,
  ];

  return {
    hardBlockFlags,
    personalPrivateFlags,
    hardDropPii,
    infraRedactableFlags,
    customTermsMatched,
    allFlags,
  };
}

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

/**
 * Verifies that an abstracted candidate contains ZERO private signals and ZERO
 * verbatim copying of private spans from the original sensitive text.
 */
export function hasVerbatimPrivateLeak(
  rawPrivateText: string,
  candidate: string,
  publicBoundaryDoc?: string
): boolean {
  const sig = detectBoundarySignals(candidate, publicBoundaryDoc);
  if (sig.allFlags.length > 0) return true;

  const normCandidate = candidate.replace(/\s+/g, '').toLowerCase();
  // Check CJK 6-char shingles and ASCII 10-char tokens from the raw private text
  const cjkChunks = rawPrivateText.match(/[\u4e00-\u9fa5]{6,}/g) ?? [];
  for (const chunk of cjkChunks) {
    for (let i = 0; i <= chunk.length - 6; i += 2) {
      const shingle = chunk.slice(i, i + 6);
      if (normCandidate.includes(shingle)) return true;
    }
  }
  const asciiTokens = rawPrivateText.match(/[A-Za-z0-9_-]{8,}/g) ?? [];
  for (const tok of asciiTokens) {
    if (normCandidate.includes(tok.toLowerCase())) return true;
  }
  return false;
}

/**
 * Group 4 Sanitization Gate (Ops -> Pet):
 * The ONLY permitted channel for operational/daily notes to enter `pet_snippets`.
 * Guarantees:
 * - Private / secret / redline content NEVER enters `pet_snippets` verbatim.
 * - Explicit private / credentials / high-sensitivity PII / redlines are BLOCKED outright.
 * - Mild personal finance notes can only enter as a verified non-verbatim abstraction.
 * - Normal shareable daily events have infra identifiers redacted and enter cleanly for Pet's next diary.
 */
export async function sanitizeOpsEventForPet(params: {
  rawText: string;
  sensitivity?: 'auto' | 'public_ok' | 'private';
  publicBoundaryDoc?: string;
  llm?: LlmRouter;
  failClosedOnPersonalSensitive?: boolean;
}): Promise<SanitizationGateResult> {
  const raw = params.rawText.trim();
  if (!raw || raw.length < 4) {
    return {
      action: 'blocked',
      reason: '内容过短，无需进入宠物素材池',
      boundaryFlags: [],
      snippet: null,
    };
  }

  if (params.sensitivity === 'private') {
    return {
      action: 'blocked',
      reason: '运维侧已标记为私密内容，脱敏关口直接拦截，不进入宠物素材池',
      boundaryFlags: ['explicit_private_flag'],
      snippet: null,
    };
  }

  const signals = detectBoundarySignals(raw, params.publicBoundaryDoc);

  // 1. Hard-block secrets, explicit do-not-publish markers, Douyin redlines, custom public-memory.md redlines, or hard PII
  if (
    signals.hardBlockFlags.length > 0 ||
    signals.customTermsMatched.length > 0 ||
    signals.hardDropPii
  ) {
    return {
      action: 'blocked',
      reason: `命中公开记忆红线/私密信息（${signals.allFlags.join(', ')}），已拦截，原文绝不进入宠物素材池`,
      boundaryFlags: signals.allFlags,
      snippet: null,
    };
  }

  // 2. Mild personal-sensitive note (e.g., compensation/salary discussion without explicit do-not-publish or hard PII)
  //    MUST be abstracted into a non-verbatim safe mood slice (never copied verbatim!)
  if (signals.personalPrivateFlags.length > 0) {
    let abstracted: string | null = null;
    let llmExplicitlyBlocked = false;
    const role = params.llm?.hasConfiguredRole('memory_dream')
      ? 'memory_dream'
      : params.llm?.hasConfiguredRole('fast_worker')
        ? 'fast_worker'
        : null;
    const llmConfigured = Boolean(params.llm && role);

    if (params.llm && role) {
      try {
        const res = await params.llm.generateTextForRole(role, {
          system: `你是运维与宠物之间的脱敏关口（以 public-memory.md 为唯一标准）。输入包含私人财务或敏感信息，请输出严格 JSON：{"action":"BLOCK"|"ABSTRACT","slice":string|null}。若可安全抽象为完全不含原文数字/姓名/细节的一句心情体感（<=60字），返回 ABSTRACT；否则返回 BLOCK。\n\n公开记忆边界：\n${(params.publicBoundaryDoc ?? '').slice(0, 3000)}`,
          prompt: raw.slice(0, 1000),
        });
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as { action?: string; slice?: string | null };
          if (parsed.action === 'BLOCK') {
            llmExplicitlyBlocked = true;
          } else if (
            parsed.action === 'ABSTRACT' &&
            typeof parsed.slice === 'string' &&
            parsed.slice.trim().length >= 8 &&
            !hasVerbatimPrivateLeak(raw, parsed.slice, params.publicBoundaryDoc)
          ) {
            abstracted = parsed.slice.trim().slice(0, 200);
          }
        }
      } catch {
        // Fail closed when LLM was configured and errored
      }
    }

    if (llmExplicitlyBlocked) {
      return {
        action: 'blocked',
        reason: `脱敏模型明确判定需拦截（${signals.allFlags.join(', ')}），未写入宠物素材池`,
        boundaryFlags: signals.allFlags,
        snippet: null,
      };
    }

    // Only use deterministic non-verbatim mood abstraction when no LLM is configured and fail-closed is not requested.
    if (!abstracted && !llmConfigured && !params.failClosedOnPersonalSensitive) {
      const safeFallback =
        '今天主人线下忙完一轮挺耗神的事务，回到小服务器前喝口水缓了缓神。';
      if (!hasVerbatimPrivateLeak(raw, safeFallback, params.publicBoundaryDoc)) {
        abstracted = safeFallback;
      }
    }

    if (!abstracted) {
      return {
        action: 'blocked',
        reason: `敏感内容未能通过无原文泄露校验（${signals.allFlags.join(', ')}），已拦截`,
        boundaryFlags: signals.allFlags,
        snippet: null,
      };
    }

    return {
      action: 'abstracted',
      reason: `检测到个人敏感细节（${signals.personalPrivateFlags.join(', ')}），已改为无原文脱敏转述`,
      boundaryFlags: signals.allFlags,
      snippet: abstracted,
    };
  }

  // 3. Clean shareable daily event (smoothly redact casual infra tokens; host:port runs BEFORE bare IP!)
  const smoothClean = raw
    .replace(new RegExp(HOST_PORT_SOURCE, 'gi'), '本地服务')
    .replace(new RegExp(EXPLICIT_PORT_SOURCE, 'gi'), '服务端口')
    .replace(new RegExp(`\\b${IPV4_SOURCE}\\b`, 'g'), '小服务器')
    .replace(new RegExp(IPV6_SOURCE, 'g'), '小服务器')
    .replace(/\/(?:etc\/(?:my-agent|caddy)|var\/lib\/my-agent|opt\/my-agent)\/[^\s'"`]+/g, '系统配置')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '联系邮箱')
    .replace(/\b(?:[a-z0-9-]+\.)+(?:internal|local|lan)\b/gi, '本地环境');

  const slice = buildPetSliceFromWork(smoothClean);
  if (!slice) {
    return {
      action: 'blocked',
      reason: '脱敏后有效内容过短，未写入宠物素材池',
      boundaryFlags: signals.allFlags,
      snippet: null,
    };
  }

  return {
    action: signals.infraRedactableFlags.length > 0 ? 'abstracted' : 'passed',
    reason:
      signals.infraRedactableFlags.length > 0
        ? `已自动抹除主机/邮箱等运维标识（${signals.infraRedactableFlags.join(', ')}）并写入脱敏素材池`
        : '符合公开记忆边界，已写入宠物脱敏素材池',
    boundaryFlags: signals.allFlags,
    snippet: slice,
  };
}

/**
 * Independent Objective Boundary Probe (Group 4 — "自审之外留客观探针兜底"):
 * Inspects any Pet-generated draft against secrets, PII, internal Ops paths,
 * Douyin redlines, and `public-memory.md` custom redlines.
 */
export function probeDraftAgainstPublicBoundary(
  draftText: string,
  publicBoundaryDoc?: string
): { clean: boolean; flags: string[] } {
  const sig = detectBoundarySignals(draftText, publicBoundaryDoc);
  return {
    clean: sig.allFlags.length === 0,
    flags: sig.allFlags,
  };
}
