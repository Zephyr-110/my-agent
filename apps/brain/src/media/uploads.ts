import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  UPLOAD_DISK_MAX_USED_PCT,
  UPLOAD_MAX_FILE_BYTES,
  UPLOAD_MAX_IMAGE_BYTES,
  UPLOAD_MAX_VIDEO_BYTES,
  type UploadDto,
  type UploadKind,
  type UploadPurpose,
} from '@my-agent/shared';
import type { BrainConfig } from '../config.js';
import type { AgentDatabase } from '../memory/db.js';
import { makeId } from '../utils/id.js';
import { inspectAttachment, isDocumentExtension } from './inspect-attachment.js';

export class UploadError extends Error {
  constructor(
    public readonly status: 400 | 404 | 413 | 415 | 416 | 507,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

const OUTBOX_DISPLAY_NAME_MAX_LEN = 120;

export function sanitizeOutboxDisplayName(raw: string): string {
  const base = path
    .basename(raw.replace(/\\/g, '/'))
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '')
    .replace(/^\.+/, '')
    .trim();
  if (!base) return 'artifact.bin';
  if (base.length <= OUTBOX_DISPLAY_NAME_MAX_LEN) return base;
  const ext = path.extname(base);
  const safeExt = ext.length > 0 && ext.length <= 16 ? ext : '';
  const stemBudget = Math.max(1, OUTBOX_DISPLAY_NAME_MAX_LEN - safeExt.length);
  return `${base.slice(0, stemBudget)}${safeExt}`;
}

const FORBIDDEN_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.sh',
  '.bash',
  '.zsh',
  '.bat',
  '.cmd',
  '.ps1',
  '.msi',
  '.apk',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.appimage',
  '.so',
  '.dylib',
  '.com',
  '.scr',
  '.vbs',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.svgz',
  '.php',
  '.phtml',
  '.py',
  '.rb',
  '.pl',
  '.jar',
  '.war',
  '.jsp',
  '.asp',
  '.aspx',
  '.hta',
  '.lnk',
  '.reg',
]);

const IMAGE_EXTENSIONS: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.apng': 'image/apng',
};

const VIDEO_EXTENSIONS: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const FILE_EXTENSIONS: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'application/yaml; charset=utf-8',
  '.yml': 'application/yaml; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.7z': 'application/x-7z-compressed',
};

const TEXT_FILE_EXTS = new Set(['.txt', '.md', '.csv', '.json', '.yaml', '.yml', '.log', '.xml']);

const HEADER_SNIFF_LIMIT = 65_536; // 64 KB cap for magic-byte + animation sniffing

function sanitizeOriginalFilename(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, '/')).replace(/[\r\n\0]/g, '').trim();
  if (!base) return 'upload.bin';
  return base.slice(0, 180);
}

function sanitizeSegment(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return clean || 'general';
}

export interface UploadPolicyErrorSpec {
  status: 400 | 404 | 413 | 415 | 416 | 507;
  code: string;
  message: string;
}

export interface UploadStoragePathContext {
  uploadId: string;
  ext: string;
  today: string;
  sessionSegment: string;
  purpose: UploadPurpose;
}

export interface UploadPurposePolicy {
  allowedKinds?: readonly UploadKind[];
  allowedExtensions?: readonly string[];
  maxBytesByKind?: Partial<Record<UploadKind, number>>;
  unsupportedTypeError?: UploadPolicyErrorSpec;
  maxCount?: number;
  maxCountError?: UploadPolicyErrorSpec;
  buildRelPath?: (ctx: UploadStoragePathContext) => string;
}

const DEFAULT_ALLOWED_KINDS: readonly UploadKind[] = ['image', 'video', 'file'];

const DEFAULT_MAX_BYTES_BY_KIND: Record<UploadKind, number> = {
  image: UPLOAD_MAX_IMAGE_BYTES,
  video: UPLOAD_MAX_VIDEO_BYTES,
  file: UPLOAD_MAX_FILE_BYTES,
};

function classifyByExtension(
  filename: string,
  policy?: UploadPurposePolicy
): { ext: string; kind: UploadKind; fallbackMime: string; maxBytes: number } {
  const ext = path.extname(filename).toLowerCase();
  if (!ext) {
    throw new UploadError(400, 'BAD_REQUEST', '文件名缺少扩展名，无法校验文件类型。');
  }
  if (FORBIDDEN_EXTENSIONS.has(ext)) {
    throw new UploadError(
      415,
      'FORBIDDEN_FILE_TYPE',
      `出于安全策略，禁止上传 ${ext} 类型文件（不允许 SVG、HTML、脚本与可执行程序）。`
    );
  }

  let matched: { kind: UploadKind; fallbackMime: string } | null = null;
  if (ext in IMAGE_EXTENSIONS) {
    matched = { kind: 'image', fallbackMime: IMAGE_EXTENSIONS[ext]! };
  } else if (ext in VIDEO_EXTENSIONS) {
    matched = { kind: 'video', fallbackMime: VIDEO_EXTENSIONS[ext]! };
  } else if (ext in FILE_EXTENSIONS) {
    matched = { kind: 'file', fallbackMime: FILE_EXTENSIONS[ext]! };
  }

  const allowedKinds = policy?.allowedKinds ?? DEFAULT_ALLOWED_KINDS;
  const extAllowed = !policy?.allowedExtensions || policy.allowedExtensions.includes(ext);
  if (matched && allowedKinds.includes(matched.kind) && extAllowed) {
    const maxBytes =
      policy?.maxBytesByKind?.[matched.kind] ?? DEFAULT_MAX_BYTES_BY_KIND[matched.kind];
    return {
      ext,
      kind: matched.kind,
      fallbackMime: matched.fallbackMime,
      maxBytes,
    };
  }

  if (policy?.unsupportedTypeError) {
    throw new UploadError(
      policy.unsupportedTypeError.status,
      policy.unsupportedTypeError.code,
      policy.unsupportedTypeError.message
    );
  }

  throw new UploadError(
    415,
    'UNSUPPORTED_FILE_TYPE',
    `不支持的文件后缀 ${ext}。仅支持常见图片（jpg/png/webp/gif/apng）、视频（mp4/webm/mov）及文档/日志/压缩包。`
  );
}

function hasExecutableMagic(buf: Buffer): boolean {
  if (buf.length < 2) return false;
  // PE/MZ (Windows exe/dll)
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  // ELF (Linux binary)
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return true;
  }
  // Mach-O
  if (
    buf.length >= 4 &&
    ((buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && (buf[3] === 0xce || buf[3] === 0xcf)) ||
      (buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe) ||
      (buf[0] === 0xce && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe))
  ) {
    return true;
  }
  return false;
}

function looksLikeSvgOrHtml(buf: Buffer): boolean {
  const head = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return (
    head.startsWith('<svg') ||
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    (head.startsWith('<?xml') && head.includes('<svg'))
  );
}

function verifyMagicAndSniff(
  head: Buffer,
  ext: string,
  kind: UploadKind,
  fallbackMime: string
): { mimeType: string; isAnimated: boolean } {
  if (head.length === 0) {
    throw new UploadError(400, 'EMPTY_FILE', '不能上传空文件。');
  }

  if (kind === 'image') {
    if (looksLikeSvgOrHtml(head)) {
      throw new UploadError(415, 'FORBIDDEN_FILE_TYPE', '检测到伪装的 SVG/HTML 内容，已拒绝上传。');
    }
    // JPEG: FF D8 FF
    if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
      return { mimeType: 'image/jpeg', isAnimated: false };
    }
    // PNG / APNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      head.length >= 8 &&
      head[0] === 0x89 &&
      head[1] === 0x50 &&
      head[2] === 0x4e &&
      head[3] === 0x47 &&
      head[4] === 0x0d &&
      head[5] === 0x0a &&
      head[6] === 0x1a &&
      head[7] === 0x0a
    ) {
      const hasAcTL = head.includes(Buffer.from('acTL', 'ascii'));
      return {
        mimeType: hasAcTL || ext === '.apng' ? 'image/apng' : 'image/png',
        isAnimated: hasAcTL || ext === '.apng',
      };
    }
    // GIF: GIF87a / GIF89a
    const gifSig = head.subarray(0, 6).toString('ascii');
    if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
      return { mimeType: 'image/gif', isAnimated: true };
    }
    // WebP: RIFF....WEBP
    if (
      head.length >= 12 &&
      head.subarray(0, 4).toString('ascii') === 'RIFF' &&
      head.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      const vp8xIdx = head.indexOf(Buffer.from('VP8X', 'ascii'));
      const hasAnimFlag = vp8xIdx >= 0 && vp8xIdx + 8 < head.length && (head[vp8xIdx + 8]! & 0x02) !== 0;
      const hasAnimChunk = head.includes(Buffer.from('ANIM', 'ascii'));
      return { mimeType: 'image/webp', isAnimated: hasAnimFlag || hasAnimChunk };
    }
    throw new UploadError(
      415,
      'INVALID_MAGIC_BYTES',
      '文件内容与声明的图片格式不匹配（魔数校验未通过），仅支持真实 jpg/png/webp/gif/apng。'
    );
  }

  if (kind === 'video') {
    // WebM: EBML header 1A 45 DF A3
    if (
      head.length >= 4 &&
      head[0] === 0x1a &&
      head[1] === 0x45 &&
      head[2] === 0xdf &&
      head[3] === 0xa3
    ) {
      return { mimeType: 'video/webm', isAnimated: true };
    }
    // MP4 / MOV: ISO BMFF box (ftyp / moov / mdat / wide / free) at bytes 4..7
    const boxType = head.length >= 8 ? head.subarray(4, 8).toString('ascii') : '';
    if (
      boxType === 'ftyp' ||
      boxType === 'moov' ||
      boxType === 'mdat' ||
      boxType === 'wide' ||
      boxType === 'free'
    ) {
      return {
        mimeType: ext === '.mov' ? 'video/quicktime' : 'video/mp4',
        isAnimated: true,
      };
    }
    throw new UploadError(
      415,
      'INVALID_MAGIC_BYTES',
      '文件内容与声明的视频格式不匹配（魔数校验未通过），仅支持真实 mp4/webm/mov。'
    );
  }

  // Regular allowlisted files
  if (hasExecutableMagic(head)) {
    throw new UploadError(
      415,
      'FORBIDDEN_FILE_TYPE',
      '检测到可执行二进制文件头（PE/ELF/Mach-O），已拒绝上传。'
    );
  }

  if (ext === '.pdf') {
    if (head.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', 'PDF 文件头魔数校验未通过。');
    }
    return { mimeType: 'application/pdf', isAnimated: false };
  }

  if (ext === '.zip' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx') {
    const isPk =
      head.length >= 4 &&
      head[0] === 0x50 &&
      head[1] === 0x4b &&
      (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);
    if (!isPk) {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', `${ext} 文件魔数校验未通过。`);
    }
    return { mimeType: fallbackMime, isAnimated: false };
  }

  if (ext === '.doc' || ext === '.xls' || ext === '.ppt') {
    const isOle =
      head.length >= 8 &&
      head[0] === 0xd0 &&
      head[1] === 0xcf &&
      head[2] === 0x11 &&
      head[3] === 0xe0;
    const isPk = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03;
    if (!isOle && !isPk) {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', `${ext} 文档魔数校验未通过。`);
    }
    return { mimeType: fallbackMime, isAnimated: false };
  }

  if (ext === '.gz' || ext === '.tgz') {
    if (head.length < 2 || head[0] !== 0x1f || head[1] !== 0x8b) {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', 'GZIP 压缩包魔数校验未通过。');
    }
    return { mimeType: 'application/gzip', isAnimated: false };
  }

  if (ext === '.7z') {
    const sig7z = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
    if (head.length < 6 || !head.subarray(0, 6).equals(sig7z)) {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', '7z 压缩包魔数校验未通过。');
    }
    return { mimeType: 'application/x-7z-compressed', isAnimated: false };
  }

  if (ext === '.tar') {
    if (head.length >= 263 && head.subarray(257, 262).toString('ascii') !== 'ustar') {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', 'TAR 归档魔数校验未通过。');
    }
    return { mimeType: 'application/x-tar', isAnimated: false };
  }

  if (TEXT_FILE_EXTS.has(ext)) {
    // Reject binary files masquerading as plain text (check NUL byte in sniffed prefix)
    if (head.includes(0x00)) {
      throw new UploadError(415, 'INVALID_MAGIC_BYTES', `文本文件 ${ext} 包含非法二进制数据，已拒绝。`);
    }
    return { mimeType: fallbackMime, isAnimated: false };
  }

  return { mimeType: fallbackMime, isAnimated: false };
}

function writeChunkWithBackpressure(stream: fs.WriteStream, chunk: Buffer): Promise<void> {
  if (chunk.length === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onErr = (err: Error) => reject(err);
    stream.once('error', onErr);
    const ok = stream.write(chunk);
    if (ok) {
      stream.removeListener('error', onErr);
      resolve();
    } else {
      stream.once('drain', () => {
        stream.removeListener('error', onErr);
        resolve();
      });
    }
  });
}

function finishWriteStream(stream: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.once('finish', () => resolve());
    stream.end();
  });
}

function extractMultipartBoundary(contentType: string): string | null {
  const m = contentType.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
  return m?.[1] || m?.[2] || null;
}

function parseMultipartFilename(headerText: string): string | null {
  const star = headerText.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      return star[1].trim().replace(/^"|"$/g, '');
    }
  }
  const plain = headerText.match(/filename\s*=\s*"([^"]+)"/i) ?? headerText.match(/filename\s*=\s*([^;\r\n]+)/i);
  return plain?.[1]?.trim() || null;
}

function formatSizeMb(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10}MB`;
}

function encodeContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export class UploadService {
  private readonly policies = new Map<UploadPurpose, UploadPurposePolicy>();

  constructor(
    private readonly config: BrainConfig,
    private readonly db: AgentDatabase,
    initialPolicies?: Partial<Record<UploadPurpose, UploadPurposePolicy>>
  ) {
    fs.mkdirSync(this.config.uploadsDir, { recursive: true });
    fs.mkdirSync(this.config.outboxDir, { recursive: true });
    if (initialPolicies) {
      for (const [purpose, policy] of Object.entries(initialPolicies)) {
        if (policy) {
          this.policies.set(purpose as UploadPurpose, policy);
        }
      }
    }
  }

  registerPolicy(purpose: UploadPurpose, policy: UploadPurposePolicy): void {
    this.policies.set(purpose, policy);
  }

  getPolicy(purpose: UploadPurpose): UploadPurposePolicy | undefined {
    return this.policies.get(purpose);
  }

  /**
   * Checks host root/uploads filesystem usage (> 85% rejects new uploads with clear reason).
   */
  checkDiskSpaceGuard(): void {
    fs.mkdirSync(this.config.uploadsDir, { recursive: true });
    try {
      const stat = fs.statfsSync(this.config.uploadsDir);
      if (stat.blocks > 0) {
        const usedPct = ((stat.blocks - stat.bavail) / stat.blocks) * 100;
        if (usedPct > UPLOAD_DISK_MAX_USED_PCT) {
          throw new UploadError(
            507,
            'INSUFFICIENT_STORAGE',
            `服务器磁盘占用已达 ${usedPct.toFixed(1)}%（超过 ${UPLOAD_DISK_MAX_USED_PCT}% 安全上限），已拒绝新上传，请先清理空间。`
          );
        }
      }
    } catch (err) {
      if (err instanceof UploadError) throw err;
      // Ignore statfs unsupported environments cleanly
    }
  }

  resolveAbsolutePath(relPath: string): string {
    const root = path.resolve(this.config.uploadsDir);
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const target = path.resolve(root, normalized);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      throw new UploadError(400, 'BAD_REQUEST', 'Invalid upload storage path');
    }
    return target;
  }

  /**
   * Streams incoming HTTP body directly to disk without buffering the full payload in RAM.
   * Supports both raw binary streaming (UI primary via XHR) and streaming `multipart/form-data`.
   */
  async handleStreamingUpload(input: {
    body: ReadableStream<Uint8Array> | null;
    contentType: string;
    contentLengthHeader?: string;
    queryFilename?: string;
    headerFilename?: string;
    purpose: UploadPurpose;
    sessionId?: string | null;
  }): Promise<UploadDto> {
    this.checkDiskSpaceGuard();

    const policy = this.policies.get(input.purpose);
    if (policy?.maxCount !== undefined) {
      const existingCount = this.db.countUploads(input.purpose);
      if (existingCount >= policy.maxCount) {
        const errSpec = policy.maxCountError ?? {
          status: 400 as const,
          code: 'MAX_UPLOADS_REACHED',
          message: `已达到上传数量上限（${policy.maxCount}），请先清理旧文件后再上传。`,
        };
        throw new UploadError(errSpec.status, errSpec.code, errSpec.message);
      }
    }

    if (!input.body) {
      throw new UploadError(400, 'BAD_REQUEST', '上传请求体为空。');
    }

    const totalUsedBefore = this.db.getTotalUploadBytes();
    const remainingQuota = this.config.uploadMaxTotalBytes - totalUsedBefore;
    if (remainingQuota <= 0) {
      throw new UploadError(
        413,
        'QUOTA_EXCEEDED',
        `上传总存储空间已达到 ${formatSizeMb(this.config.uploadMaxTotalBytes)} 上限，请清理旧文件后再试。`
      );
    }

    const boundary = input.contentType.toLowerCase().includes('multipart/form-data')
      ? extractMultipartBoundary(input.contentType)
      : null;

    let decodedHeaderName: string | undefined;
    if (input.headerFilename) {
      try {
        decodedHeaderName = decodeURIComponent(input.headerFilename);
      } catch {
        decodedHeaderName = input.headerFilename;
      }
    }
    const initialRawName = input.queryFilename || decodedHeaderName || '';

    // Pre-check Content-Length if known and not multipart (or conservatively for multipart)
    const declaredLen = input.contentLengthHeader ? Number(input.contentLengthHeader) : NaN;
    let preClassified: ReturnType<typeof classifyByExtension> | null = null;
    if (initialRawName) {
      preClassified = classifyByExtension(sanitizeOriginalFilename(initialRawName), policy);
      if (Number.isFinite(declaredLen) && declaredLen > 0) {
        const overhead = boundary ? 4096 : 0;
        if (declaredLen - overhead > preClassified.maxBytes) {
          throw new UploadError(
            413,
            'PAYLOAD_TOO_LARGE',
            `文件过大：当前类型上限为 ${formatSizeMb(preClassified.maxBytes)}。`
          );
        }
        if (declaredLen - overhead > remainingQuota) {
          throw new UploadError(
            413,
            'QUOTA_EXCEEDED',
            `超出上传总存储配额（上限 ${formatSizeMb(this.config.uploadMaxTotalBytes)}）。`
          );
        }
      }
    }

    const uploadId = makeId('upl');
    const tmpDir = path.join(this.config.uploadsDir, '.tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, `${uploadId}.part`);
    const ws = fs.createWriteStream(tmpPath, { flags: 'wx' });
    const hasher = crypto.createHash('sha256');
    const headChunks: Buffer[] = [];
    let headLen = 0;
    let writtenBytes = 0;
    let resolvedFilename = initialRawName ? sanitizeOriginalFilename(initialRawName) : '';
    let classified = preClassified;

    const appendFileBytes = async (chunk: Buffer) => {
      if (chunk.length === 0) return;
      if (!classified) {
        throw new UploadError(400, 'BAD_REQUEST', '无法识别上传文件名。');
      }
      writtenBytes += chunk.length;
      if (writtenBytes > classified.maxBytes) {
        throw new UploadError(
          413,
          'PAYLOAD_TOO_LARGE',
          `文件体积超过上限（${formatSizeMb(classified.maxBytes)}），已中止接收。`
        );
      }
      if (writtenBytes > remainingQuota) {
        throw new UploadError(
          413,
          'QUOTA_EXCEEDED',
          `超出上传总存储配额（上限 ${formatSizeMb(this.config.uploadMaxTotalBytes)}），已中止接收。`
        );
      }
      hasher.update(chunk);
      if (headLen < HEADER_SNIFF_LIMIT) {
        const slice = chunk.subarray(0, HEADER_SNIFF_LIMIT - headLen);
        headChunks.push(Buffer.from(slice));
        headLen += slice.length;
      }
      await writeChunkWithBackpressure(ws, chunk);
    };

    const reader = input.body.getReader();
    try {
      if (!boundary) {
        if (!resolvedFilename || !classified) {
          throw new UploadError(400, 'BAD_REQUEST', '缺少文件名参数（filename / X-File-Name）。');
        }
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            await appendFileBytes(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          }
        }
      } else {
        // Streaming multipart/form-data single-file extractor (constant memory <= ~128KB)
        const closingMarker = Buffer.from(`\r\n--${boundary}`, 'ascii');
        const headerSep = Buffer.from('\r\n\r\n', 'ascii');
        const tailKeep = closingMarker.length + 4;
        let state: 'headers' | 'body' | 'done' = 'headers';
        let carry: Buffer = Buffer.alloc(0);

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0 || state === 'done') continue;
          const incoming = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          carry = carry.length > 0 ? Buffer.concat([carry, incoming]) : incoming;

          if (state === 'headers') {
            if (carry.length > 64 * 1024) {
              throw new UploadError(400, 'BAD_REQUEST', 'Multipart 头部过大或格式无效。');
            }
            // Scan parts until we find one with filename=
            while (state === 'headers') {
              const sepIdx = carry.indexOf(headerSep);
              if (sepIdx < 0) break;
              const hdrText = carry.subarray(0, sepIdx).toString('utf8');
              const partFilename = parseMultipartFilename(hdrText);
              const afterHdr = carry.subarray(sepIdx + 4);
              if (partFilename) {
                resolvedFilename = sanitizeOriginalFilename(partFilename);
                classified = classifyByExtension(resolvedFilename, policy);
                carry = afterHdr;
                state = 'body';
                break;
              }
              // Non-file form field: advance past its closing boundary
              const nextB = afterHdr.indexOf(closingMarker);
              if (nextB < 0) break;
              carry = afterHdr.subarray(nextB + 2);
            }
          }

          if (state === 'body' && carry.length > 0) {
            const endIdx = carry.indexOf(closingMarker);
            if (endIdx >= 0) {
              if (endIdx > 0) {
                await appendFileBytes(carry.subarray(0, endIdx));
              }
              carry = Buffer.alloc(0);
              state = 'done';
            } else if (carry.length > tailKeep) {
              const flushLen = carry.length - tailKeep;
              await appendFileBytes(carry.subarray(0, flushLen));
              carry = carry.subarray(flushLen);
            }
          }
        }

        if (state === 'body' && carry.length > 0) {
          const endIdx = carry.indexOf(closingMarker);
          if (endIdx >= 0) {
            if (endIdx > 0) await appendFileBytes(carry.subarray(0, endIdx));
          } else {
            await appendFileBytes(carry);
          }
        }
        if (state === 'headers' || !classified) {
          throw new UploadError(400, 'BAD_REQUEST', '未在表单中找到有效文件字段。');
        }
      }

      await finishWriteStream(ws);

      const headBuf = Buffer.concat(headChunks);
      const { mimeType, isAnimated } = verifyMagicAndSniff(
        headBuf,
        classified.ext,
        classified.kind,
        classified.fallbackMime
      );
      if (isDocumentExtension(classified.ext) && classified.ext !== '.pdf') {
        const result = await inspectAttachment(tmpPath, classified.ext, 'check');
        if (result.error) throw new UploadError(415, 'INVALID_ARCHIVE', result.error);
      }

      const sha256 = hasher.digest('hex');
      const today = new Date().toISOString().slice(0, 10);
      const sessionSegment = sanitizeSegment(input.sessionId || 'general');
      const relPath = policy?.buildRelPath
        ? policy.buildRelPath({
            uploadId,
            ext: classified.ext,
            today,
            sessionSegment,
            purpose: input.purpose,
          })
        : `chat/${today}/${sessionSegment}/${uploadId}${classified.ext}`;

      const finalAbs = this.resolveAbsolutePath(relPath);
      fs.mkdirSync(path.dirname(finalAbs), { recursive: true });
      fs.renameSync(tmpPath, finalAbs);

      return this.db.createUpload({
        id: uploadId,
        purpose: input.purpose,
        kind: classified.kind,
        sessionId: input.sessionId ?? null,
        name: resolvedFilename,
        mimeType,
        sizeBytes: writtenBytes,
        relPath,
        sha256,
        isAnimated,
      });
    } catch (err) {
      ws.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup errors
      }
      throw err;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Streams an uploaded file back with private immutable caching, nosniff,
   * forced attachment disposition for regular files, and full HTTP Range/206 support.
   */
  serveUploadResponse(
    id: string,
    rangeHeader: string | undefined,
    forceDownload = false
  ): Response {
    const record = this.db.getUpload(id);
    if (!record) {
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Upload not found' } }),
        { status: 404, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const absPath = this.resolveAbsolutePath(record.path);
    if (!fs.existsSync(absPath)) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: { code: 'NOT_FOUND', message: 'Upload file missing on disk' },
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const stat = fs.statSync(absPath);
    const total = stat.size;
    const disposition = record.kind === 'file' || forceDownload ? 'attachment' : 'inline';
    const baseHeaders = new Headers({
      'Content-Type': record.mime_type,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': encodeContentDisposition(disposition, record.name),
    });

    if (rangeHeader && rangeHeader.trim().toLowerCase().startsWith('bytes=')) {
      const spec = rangeHeader.trim().slice(6).split(',')[0]!.trim();
      const [startStr, endStr] = spec.split('-');
      let start: number;
      let end: number;

      if (startStr === '' && endStr) {
        // Suffix range: bytes=-500
        const suffix = Number(endStr);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          baseHeaders.set('Content-Range', `bytes */${total}`);
          return new Response(null, { status: 416, headers: baseHeaders });
        }
        start = Math.max(0, total - Math.floor(suffix));
        end = total - 1;
      } else {
        start = Number(startStr);
        end = endStr ? Number(endStr) : total - 1;
        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          start >= total ||
          end < start
        ) {
          baseHeaders.set('Content-Range', `bytes */${total}`);
          return new Response(null, { status: 416, headers: baseHeaders });
        }
        start = Math.floor(start);
        end = Math.min(total - 1, Math.floor(end));
      }

      const chunkSize = end - start + 1;
      baseHeaders.set('Content-Range', `bytes ${start}-${end}/${total}`);
      baseHeaders.set('Content-Length', String(chunkSize));
      const nodeStream = fs.createReadStream(absPath, { start, end });
      return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
        status: 206,
        headers: baseHeaders,
      });
    }

    baseHeaders.set('Content-Length', String(total));
    const nodeStream = fs.createReadStream(absPath);
    return new Response(Readable.toWeb(nodeStream) as ReadableStream, {
      status: 200,
      headers: baseHeaders,
    });
  }

  deleteUpload(id: string): boolean {
    const record = this.db.getUpload(id);
    if (!record) return false;
    try {
      const absPath = this.resolveAbsolutePath(record.path);
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    } catch {
      // keep going to clean DB metadata even if file was already removed
    }
    return this.db.deleteUpload(id);
  }

  /**
   * Reclaims orphaned chat uploads older than `maxAgeMs` (default 24h) that have zero
   * references in `messages.attachments`, plus untracked stale files on disk under `uploadsDir`.
   * Never touches `purpose = 'pet_background'` uploads or files under `backgrounds/`.
   */
  cleanupOrphanChatUploads(opts: {
    maxAgeMs?: number;
    limit?: number;
    dryRun?: boolean;
    nowMs?: number;
  } = {}): {
    scanned_db: number;
    deleted_db: number;
    deleted_disk_orphans: number;
    freed_bytes: number;
    errors: number;
    dry_run: boolean;
  } {
    const maxAgeMs = opts.maxAgeMs ?? 24 * 60 * 60 * 1000;
    const limit = Math.max(1, Math.floor(opts.limit ?? 100));
    const dryRun = Boolean(opts.dryRun);
    const nowMs = opts.nowMs ?? Date.now();
    const cutoff = nowMs - maxAgeMs;

    // Collect all attachment IDs referenced by any message across all sessions
    const referencedIds = new Set<string>();
    const msgRows = this.db.sqlite
      .prepare("SELECT attachments FROM messages WHERE attachments IS NOT NULL AND attachments != ''")
      .all() as Array<{ attachments: string }>;
    for (const row of msgRows) {
      try {
        const parsed = JSON.parse(row.attachments) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
              referencedIds.add((item as { id: string }).id);
            }
          }
        }
      } catch {
        // Ignore malformed attachment JSON rows
      }
    }

    const uploadsRoot = path.resolve(this.config.uploadsDir);
    const realUploadsRoot = fs.existsSync(uploadsRoot)
      ? fs.realpathSync(uploadsRoot)
      : uploadsRoot;

    const isInsideUploadsRoot = (targetAbs: string): boolean => {
      const realTarget = fs.realpathSync(targetAbs);
      const normRoot = process.platform === 'win32' ? realUploadsRoot.toLowerCase() : realUploadsRoot;
      const normTarget = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;
      const rel = path.relative(normRoot, normTarget);
      return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    };

    const candidateRows = this.db.sqlite
      .prepare(
        `SELECT id, rel_path, size_bytes, created_at
         FROM uploads
         WHERE purpose = 'chat' AND created_at < ?
         ORDER BY created_at ASC`
      )
      .all(cutoff) as Array<{
      id: string;
      rel_path: string;
      size_bytes: number;
      created_at: number;
    }>;

    let deletedDb = 0;
    let deletedDiskOrphans = 0;
    let freedBytes = 0;
    let errors = 0;

    for (const row of candidateRows) {
      if (deletedDb >= limit) break;
      if (referencedIds.has(row.id)) continue;

      try {
        const absPath = this.resolveAbsolutePath(row.rel_path);
        let diskBytes = row.size_bytes;
        if (fs.existsSync(absPath)) {
          if (!isInsideUploadsRoot(absPath)) {
            console.warn(`[uploads-gc] skipped path outside uploadsDir: ${row.rel_path}`);
            errors += 1;
            continue;
          }
          const stat = fs.statSync(absPath);
          diskBytes = stat.size;
          if (!dryRun) {
            fs.unlinkSync(absPath);
          }
        }
        if (!dryRun) {
          this.db.deleteUpload(row.id);
        }
        deletedDb += 1;
        freedBytes += diskBytes;
      } catch (err) {
        console.warn(
          `[uploads-gc] failed to clean upload ${row.id}:`,
          err instanceof Error ? err.message : String(err)
        );
        errors += 1;
      }
    }

    // Reclaim untracked stale files on disk (> maxAgeMs) not in `uploads` table (never touch backgrounds/)
    if (fs.existsSync(realUploadsRoot)) {
      const knownRelPaths = new Set<string>(
        (
          this.db.sqlite.prepare('SELECT rel_path FROM uploads').all() as Array<{
            rel_path: string;
          }>
        ).map((r) => r.rel_path.replace(/\\/g, '/').replace(/^\/+/, ''))
      );

      const walkDisk = (dir: string): void => {
        if (deletedDiskOrphans >= limit) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (deletedDiskOrphans >= limit) return;
          if (entry.isSymbolicLink()) continue;
          const abs = path.join(dir, entry.name);
          const rel = path.relative(realUploadsRoot, abs).replace(/\\/g, '/');
          if (rel === 'backgrounds' || rel.startsWith('backgrounds/')) {
            continue;
          }
          if (entry.isDirectory()) {
            walkDisk(abs);
            continue;
          }
          if (!entry.isFile()) continue;
          if (knownRelPaths.has(rel)) continue;

          try {
            if (!isInsideUploadsRoot(abs)) {
              console.warn(`[uploads-gc] skipped untracked file outside uploadsDir: ${rel}`);
              errors += 1;
              continue;
            }
            const stat = fs.statSync(abs);
            if (stat.mtimeMs >= cutoff) continue;
            if (!dryRun) {
              fs.unlinkSync(abs);
            }
            deletedDiskOrphans += 1;
            freedBytes += stat.size;
          } catch (err) {
            console.warn(
              `[uploads-gc] failed to remove disk orphan ${rel}:`,
              err instanceof Error ? err.message : String(err)
            );
            errors += 1;
          }
        }
      };

      walkDisk(realUploadsRoot);
    }

    return {
      scanned_db: candidateRows.length,
      deleted_db: deletedDb,
      deleted_disk_orphans: deletedDiskOrphans,
      freed_bytes: freedBytes,
      errors,
      dry_run: dryRun,
    };
  }

  /**
   * Validates and ingests a local file strictly confined inside `config.outboxDir`
   * into persistent chat uploads storage (reusing existing size limits, quota, disk guard,
   * filename sanitization, extension allowlist, magic-byte sniffing, and `/api/uploads/:id` route).
   */
  async ingestOutboxFile(input: {
    filename: string;
    sessionId: string;
  }): Promise<UploadDto> {
    this.checkDiskSpaceGuard();

    const raw = input.filename.trim();
    if (!raw || /[\0\r\n]/.test(raw)) {
      throw new UploadError(400, 'BAD_REQUEST', '文件名无效或包含非法控制字符。');
    }

    fs.mkdirSync(this.config.outboxDir, { recursive: true });
    const outboxRoot = path.resolve(this.config.outboxDir);
    const realOutboxRoot = fs.realpathSync(outboxRoot);

    const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(outboxRoot, raw);
    const rootWithSep = outboxRoot.endsWith(path.sep) ? outboxRoot : `${outboxRoot}${path.sep}`;
    if (!candidate.startsWith(rootWithSep)) {
      throw new UploadError(
        400,
        'OUTBOX_BOUNDARY_VIOLATION',
        `只允许交付 outbox 目录（${outboxRoot}）内的文件，已拒绝越界路径。`
      );
    }

    if (!fs.existsSync(candidate)) {
      throw new UploadError(404, 'OUTBOX_FILE_NOT_FOUND', `outbox 目录中不存在文件：${raw}`);
    }

    const realTarget = fs.realpathSync(candidate);
    const realRootWithSep = realOutboxRoot.endsWith(path.sep)
      ? realOutboxRoot
      : `${realOutboxRoot}${path.sep}`;
    if (!realTarget.startsWith(realRootWithSep)) {
      throw new UploadError(
        400,
        'OUTBOX_BOUNDARY_VIOLATION',
        '检测到越界符号链接，只允许交付 outbox 目录内的实体文件。'
      );
    }

    const stat = fs.statSync(realTarget);
    if (!stat.isFile()) {
      throw new UploadError(400, 'BAD_REQUEST', '交付目标必须是普通文件，不支持目录或特殊文件。');
    }
    if (stat.size === 0) {
      throw new UploadError(400, 'EMPTY_FILE', '不能交付空文件。');
    }

    const sanitizedName = sanitizeOutboxDisplayName(path.basename(realTarget));
    const classified = classifyByExtension(sanitizedName, this.policies.get('chat'));

    if (stat.size > classified.maxBytes) {
      throw new UploadError(
        413,
        'PAYLOAD_TOO_LARGE',
        `文件过大（${formatSizeMb(stat.size)}）：当前类型上限为 ${formatSizeMb(classified.maxBytes)}。`
      );
    }

    const totalUsedBefore = this.db.getTotalUploadBytes();
    const remainingQuota = this.config.uploadMaxTotalBytes - totalUsedBefore;
    if (remainingQuota <= 0 || stat.size > remainingQuota) {
      throw new UploadError(
        413,
        'QUOTA_EXCEEDED',
        `超出上传总存储配额（上限 ${formatSizeMb(this.config.uploadMaxTotalBytes)}）。`
      );
    }

    const uploadId = makeId('upl');
    const tmpDir = path.join(this.config.uploadsDir, '.tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpPath = path.join(tmpDir, `${uploadId}.part`);
    const ws = fs.createWriteStream(tmpPath, { flags: 'wx' });
    const rs = fs.createReadStream(realTarget);
    const hasher = crypto.createHash('sha256');
    const headChunks: Buffer[] = [];
    let headLen = 0;
    let writtenBytes = 0;

    try {
      for await (const rawChunk of rs) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        writtenBytes += chunk.length;
        if (writtenBytes > classified.maxBytes) {
          throw new UploadError(
            413,
            'PAYLOAD_TOO_LARGE',
            `文件体积超过上限（${formatSizeMb(classified.maxBytes)}），已中止交付。`
          );
        }
        if (writtenBytes > remainingQuota) {
          throw new UploadError(
            413,
            'QUOTA_EXCEEDED',
            `超出上传总存储配额（上限 ${formatSizeMb(this.config.uploadMaxTotalBytes)}），已中止交付。`
          );
        }
        hasher.update(chunk);
        if (headLen < HEADER_SNIFF_LIMIT) {
          const slice = chunk.subarray(0, HEADER_SNIFF_LIMIT - headLen);
          headChunks.push(Buffer.from(slice));
          headLen += slice.length;
        }
        await writeChunkWithBackpressure(ws, chunk);
      }

      await finishWriteStream(ws);

      const headBuf = Buffer.concat(headChunks);
      const { mimeType, isAnimated } = verifyMagicAndSniff(
        headBuf,
        classified.ext,
        classified.kind,
        classified.fallbackMime
      );

      const sha256 = hasher.digest('hex');
      const today = new Date().toISOString().slice(0, 10);
      const sessionSegment = sanitizeSegment(input.sessionId || 'general');
      const relPath = `chat/${today}/${sessionSegment}/${uploadId}${classified.ext}`;
      const finalAbs = this.resolveAbsolutePath(relPath);
      fs.mkdirSync(path.dirname(finalAbs), { recursive: true });
      fs.renameSync(tmpPath, finalAbs);

      return this.db.createUpload({
        id: uploadId,
        purpose: 'chat',
        kind: classified.kind,
        sessionId: input.sessionId,
        name: sanitizedName,
        mimeType,
        sizeBytes: writtenBytes,
        relPath,
        sha256,
        isAnimated,
      });
    } catch (err) {
      rs.destroy();
      ws.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup errors
      }
      throw err;
    }
  }

  async readDocumentPreview(id: string): Promise<string | null> {
    const record = this.db.getUpload(id);
    if (!record || record.purpose !== 'chat' || record.kind !== 'file') return null;
    const ext = path.extname(record.path).toLowerCase();
    if (!isDocumentExtension(ext)) return null;
    try {
      const { text } = await inspectAttachment(this.resolveAbsolutePath(record.path), ext, 'read');
      return text?.trim() || '';
    } catch {
      return '';
    }
  }

  /**
   * Reads a stored image into a Buffer for current-turn LLM multimodal input only.
   */
  readImageBufferForModel(id: string): { buffer: Uint8Array; mimeType: string; name: string } | null {
    const record = this.db.getUpload(id);
    if (!record || record.kind !== 'image') return null;
    if (record.size_bytes > UPLOAD_MAX_IMAGE_BYTES) return null;
    const absPath = this.resolveAbsolutePath(record.path);
    if (!fs.existsSync(absPath)) return null;
    return {
      buffer: fs.readFileSync(absPath),
      mimeType: record.mime_type === 'image/apng' ? 'image/png' : record.mime_type,
      name: record.name,
    };
  }
}
