export const UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const UI_UPLOAD_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const UI_UPLOAD_MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const UI_UPLOAD_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const UI_UPLOAD_MAX_BACKGROUND_BYTES = 8 * 1024 * 1024;
export const UI_UPLOAD_MAX_CUSTOM_BACKGROUNDS = 8;

const FORBIDDEN_CLIENT_EXTS = new Set([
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

const IMAGE_CLIENT_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.apng']);
const VIDEO_CLIENT_EXTS = new Set(['.mp4', '.webm', '.mov']);
const FILE_CLIENT_EXTS = new Set([
  '.pdf',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.yaml',
  '.yml',
  '.log',
  '.xml',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
]);

export const CHAT_UPLOAD_ACCEPT = [
  '.jpg,.jpeg,.png,.webp,.gif,.apng',
  '.mp4,.webm,.mov',
  '.pdf,.txt,.md,.csv,.json,.yaml,.yml,.log,.xml,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.tar,.gz,.tgz,.7z',
].join(',');

export const PET_BACKGROUND_UPLOAD_ACCEPT = '.jpg,.jpeg,.png,.webp,.gif,.apng';

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${bytes} B`;
}

export function validateClientChatFile(file: File): { ok: true } | { ok: false; error: string } {
  const dotIdx = file.name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
  if (!ext) {
    return { ok: false, error: `「${file.name}」缺少文件扩展名，无法上传` };
  }
  if (FORBIDDEN_CLIENT_EXTS.has(ext)) {
    return {
      ok: false,
      error: `禁止上传 ${ext} 类型文件（不允许 SVG、HTML、脚本与可执行程序）`,
    };
  }
  if (IMAGE_CLIENT_EXTS.has(ext)) {
    if (file.size > UI_UPLOAD_MAX_IMAGE_BYTES) {
      return { ok: false, error: `图片「${file.name}」超过 10MB 上限` };
    }
    return { ok: true };
  }
  if (VIDEO_CLIENT_EXTS.has(ext)) {
    if (file.size > UI_UPLOAD_MAX_VIDEO_BYTES) {
      return { ok: false, error: `视频「${file.name}」超过 100MB 上限` };
    }
    return { ok: true };
  }
  if (FILE_CLIENT_EXTS.has(ext)) {
    if (file.size > UI_UPLOAD_MAX_FILE_BYTES) {
      return { ok: false, error: `文件「${file.name}」超过 50MB 上限` };
    }
    return { ok: true };
  }
  return {
    ok: false,
    error: `不支持的文件类型 ${ext}（仅支持常见图片、视频及文档/日志/压缩包）`,
  };
}

export function validateClientBackgroundFile(
  file: File
): { ok: true } | { ok: false; error: string } {
  const dotIdx = file.name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
  if (!ext || !IMAGE_CLIENT_EXTS.has(ext)) {
    return {
      ok: false,
      error: '自定义背景仅支持静态图或动图（jpg / png / webp / gif / apng，禁止 svg）',
    };
  }
  if (file.size > UI_UPLOAD_MAX_BACKGROUND_BYTES) {
    return { ok: false, error: `背景图「${file.name}」超过 8MB 上限` };
  }
  return { ok: true };
}
