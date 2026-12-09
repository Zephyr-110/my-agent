import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import ini from 'highlight.js/lib/languages/ini';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

// Curated lightweight grammar registry (deliberately excludes `diff` per UI7-5 scope)
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('plaintext', plaintext);

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  typescript: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  javascript: 'javascript',
  sh: 'bash',
  zsh: 'bash',
  bash: 'bash',
  shell: 'bash',
  console: 'bash',
  terminal: 'bash',
  ps1: 'bash',
  powershell: 'bash',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  python: 'python',
  rs: 'rust',
  rust: 'rust',
  sql: 'sql',
  sqlite: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  css: 'css',
  scss: 'css',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  ini: 'ini',
  env: 'ini',
  conf: 'ini',
  toml: 'ini',
  service: 'ini',
  systemd: 'ini',
  text: 'plaintext',
  txt: 'plaintext',
  plain: 'plaintext',
  plaintext: 'plaintext',
};

const MAX_HIGHLIGHT_CHARS = 50_000;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function resolveHighlightLanguage(rawLanguage: string): string | null {
  const normalized = rawLanguage.trim().toLowerCase();
  if (!normalized) return null;
  // Explicitly do not highlight diff/patch blocks per UI7-5 scope
  if (normalized === 'diff' || normalized === 'patch') return null;
  return LANGUAGE_ALIASES[normalized] ?? null;
}

export interface HighlightResult {
  html: string;
  resolvedLanguage: string | null;
}

export function highlightCodeToHtml(code: string, rawLanguage: string): HighlightResult {
  const resolved = resolveHighlightLanguage(rawLanguage);
  if (!resolved || resolved === 'plaintext' || code.length > MAX_HIGHLIGHT_CHARS) {
    return {
      html: escapeHtml(code),
      resolvedLanguage: resolved,
    };
  }
  try {
    const out = hljs.highlight(code, { language: resolved, ignoreIllegals: true });
    return {
      html: out.value,
      resolvedLanguage: resolved,
    };
  } catch {
    return {
      html: escapeHtml(code),
      resolvedLanguage: null,
    };
  }
}
