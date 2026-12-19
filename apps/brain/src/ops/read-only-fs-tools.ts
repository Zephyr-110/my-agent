import fs from 'node:fs/promises';
import path from 'node:path';
import { tool } from 'ai';
import { z } from 'zod';
import { DEFAULT_READ_FILE_ALLOWED_DIRS } from '../config.js';
import type { RegisteredTool } from '../runtime/tool-registry.js';

export const READ_FILE_MAX_BYTES = 64 * 1024;
export const READ_FILE_MAX_LINES = 300;
export const BINARY_PROBE_BYTES = 512;

export const SEARCH_MAX_DEPTH = 8;
export const SEARCH_MAX_FILES = 500;
export const SEARCH_MAX_FILE_BYTES = 256 * 1024;
export const SEARCH_MAX_MATCHES = 50;
export const SEARCH_TIMEOUT_MS = 3_000;
export const SEARCH_SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'target', 'tenants']);

const LINE_SCAN_CHUNK_BYTES = 16 * 1024;

export interface ReadOnlyFsToolsDeps {
  allowedDirs?: string[];
  searchTimeoutMs?: number;
  now?: () => number;
}

export interface SearchFileMatch {
  path: string;
  line: number;
  text: string;
}

function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === '.env' ||
    lower.startsWith('.env.') ||
    lower === 'brain.env' ||
    lower.endsWith('.env') ||
    lower === 'hand.toml' ||
    lower.endsWith('.key') ||
    lower.endsWith('.pem') ||
    lower.endsWith('.p12') ||
    lower.endsWith('.db') ||
    lower.endsWith('.db-wal') ||
    lower.endsWith('.db-shm') ||
    /\.sqlite/.test(lower) ||
    lower.includes('secret') ||
    lower.includes('token')
  );
}

export function isSensitivePath(targetPath: string): boolean {
  const segments = targetPath.split(/[\\/]+/).filter(Boolean);
  if (segments.some((seg) => seg.toLowerCase().includes('tenants'))) {
    return true;
  }
  if (segments.some((seg) => isSensitiveName(seg))) {
    return true;
  }
  const base = path.basename(targetPath);
  return Boolean(base) && isSensitiveName(base);
}

function isWithinDir(targetReal: string, rootReal: string): boolean {
  const normTarget = process.platform === 'win32' ? targetReal.toLowerCase() : targetReal;
  const normRoot = process.platform === 'win32' ? rootReal.toLowerCase() : rootReal;
  const rel = path.relative(normRoot, normTarget);
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

function isWithinAllowedDirs(targetReal: string, canonicalAllowedDirs: readonly string[]): boolean {
  return canonicalAllowedDirs.some((root) => isWithinDir(targetReal, root));
}

async function resolveCanonicalAllowedDirs(allowedDirs: readonly string[]): Promise<string[]> {
  const resolved: string[] = [];
  for (const raw of allowedDirs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const real = await fs.realpath(path.resolve(trimmed));
      if (!resolved.includes(real)) {
        resolved.push(real);
      }
    } catch {
      // Non-existent or inaccessible configured directory cannot contain readable files
    }
  }
  return resolved;
}

function hasNullByte(buf: Buffer, length = buf.length): boolean {
  const probeLen = Math.min(BINARY_PROBE_BYTES, length, buf.length);
  return buf.subarray(0, probeLen).includes(0);
}

function sliceUtf8Safe(buf: Buffer, maxBytes: number): Buffer {
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  if (end > 0) {
    const lead = buf[end]!;
    let expectedLen = 1;
    if ((lead & 0xe0) === 0xc0) expectedLen = 2;
    else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
    else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
    if (end + expectedLen <= maxBytes) {
      end += expectedLen;
    }
  }
  return buf.subarray(0, end);
}

async function resolveSafeTargetPath(
  requestedPath: string,
  canonicalAllowedDirs: readonly string[]
): Promise<string> {
  const trimmed = requestedPath.trim();
  if (!trimmed) {
    throw new Error('Target path must not be empty');
  }
  const absRequested = path.resolve(trimmed);
  if (isSensitivePath(trimmed) || isSensitivePath(absRequested)) {
    throw new Error(`Access denied: "${trimmed}" matches a sensitive path rule`);
  }
  let realPath: string;
  try {
    realPath = await fs.realpath(absRequested);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      throw new Error(`Path not found: "${trimmed}"`);
    }
    throw new Error(`Unable to resolve path "${trimmed}": ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isWithinAllowedDirs(realPath, canonicalAllowedDirs)) {
    throw new Error(`Access denied: "${trimmed}" is outside allowed read-only directories`);
  }
  if (isSensitivePath(realPath)) {
    throw new Error(`Access denied: "${trimmed}" resolves to a sensitive file or directory`);
  }
  return realPath;
}

async function readSafeFileSlice(
  realPath: string,
  startLine: number,
  maxLines: number
): Promise<{
  path: string;
  start_line: number;
  end_line: number;
  line_count: number;
  bytes: number;
  truncated: boolean;
  content: string;
}> {
  const fh = await fs.open(realPath, 'r');
  try {
    const stat = await fh.stat();
    if (!stat.isFile()) {
      throw new Error(`Target path "${realPath}" is not a regular file`);
    }
    if (stat.size === 0) {
      return {
        path: realPath,
        start_line: startLine,
        end_line: startLine - 1,
        line_count: 0,
        bytes: 0,
        truncated: false,
        content: '',
      };
    }

    // Binary probe on the first 512 bytes
    const probeLen = Math.min(BINARY_PROBE_BYTES, stat.size);
    const probeBuf = Buffer.alloc(probeLen);
    const probeRes = await fh.read(probeBuf, 0, probeLen, 0);
    if (hasNullByte(probeBuf, probeRes.bytesRead)) {
      throw new Error(`Access denied: "${realPath}" appears to be a binary file`);
    }

    // Locate byte offset of `startLine`
    let startOffset = 0;
    if (startLine > 1) {
      let currentLine = 1;
      let offset = 0;
      const scanBuf = Buffer.alloc(LINE_SCAN_CHUNK_BYTES);
      let found = false;
      while (offset < stat.size) {
        const { bytesRead } = await fh.read(scanBuf, 0, scanBuf.length, offset);
        if (bytesRead <= 0) break;
        for (let i = 0; i < bytesRead; i += 1) {
          if (scanBuf[i] === 0x0a) {
            currentLine += 1;
            if (currentLine === startLine) {
              startOffset = offset + i + 1;
              found = true;
              break;
            }
          }
        }
        if (found) break;
        offset += bytesRead;
      }
      if (!found || startOffset >= stat.size) {
        return {
          path: realPath,
          start_line: startLine,
          end_line: startLine - 1,
          line_count: 0,
          bytes: 0,
          truncated: false,
          content: '',
        };
      }
    }

    // Read at most READ_FILE_MAX_BYTES + 1 bytes starting from startOffset
    const targetReadLen = READ_FILE_MAX_BYTES + 1;
    const readBuf = Buffer.alloc(targetReadLen);
    let totalRead = 0;
    while (totalRead < targetReadLen) {
      const { bytesRead } = await fh.read(
        readBuf,
        totalRead,
        targetReadLen - totalRead,
        startOffset + totalRead
      );
      if (bytesRead <= 0) break;
      totalRead += bytesRead;
    }

    const hasMoreBytes = totalRead > READ_FILE_MAX_BYTES || startOffset + totalRead < stat.size;
    const sliceBuf =
      totalRead > READ_FILE_MAX_BYTES
        ? sliceUtf8Safe(readBuf.subarray(0, totalRead), READ_FILE_MAX_BYTES)
        : readBuf.subarray(0, totalRead);

    const text = sliceBuf.toString('utf8');
    if (text.length === 0) {
      return {
        path: realPath,
        start_line: startLine,
        end_line: startLine - 1,
        line_count: 0,
        bytes: 0,
        truncated: hasMoreBytes,
        content: '',
      };
    }

    let lines = text.split(/\r?\n/);
    if (!hasMoreBytes && text.endsWith('\n')) {
      lines.pop();
    }

    let truncated = hasMoreBytes;
    if (lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      truncated = true;
    }

    const content = lines.join('\n');
    return {
      path: realPath,
      start_line: startLine,
      end_line: startLine + lines.length - 1,
      line_count: lines.length,
      bytes: Buffer.byteLength(content, 'utf8'),
      truncated,
      content,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Ops-only read-only filesystem tools (`read_file`, `search_files`, `list_dir`).
 * Enforces directory allowlist, realpath symlink escape checks, sensitive path blacklist,
 * binary file rejection, and strict byte/line/file/depth/time caps.
 */
export function createReadOnlyFsTools(deps: ReadOnlyFsToolsDeps = {}): RegisteredTool[] {
  const configuredDirs = deps.allowedDirs ?? DEFAULT_READ_FILE_ALLOWED_DIRS;
  const timeoutMs = deps.searchTimeoutMs ?? SEARCH_TIMEOUT_MS;
  const now = deps.now ?? Date.now;

  return [
    {
      name: 'read_file',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Read a UTF-8 text file from allowed read-only directories (max 64KB / 300 lines per call; supports start_line and max_lines pagination). Rejects symlinks escaping allowed dirs, sensitive files, and binary files.',
          inputSchema: z.object({
            path: z.string().min(1).describe('File path within allowed read-only directories'),
            start_line: z
              .number()
              .int()
              .min(1)
              .optional()
              .describe('1-based starting line number (default 1)'),
            max_lines: z
              .number()
              .int()
              .min(1)
              .max(READ_FILE_MAX_LINES)
              .optional()
              .describe(`Maximum lines to return (1-${READ_FILE_MAX_LINES}, default ${READ_FILE_MAX_LINES})`),
          }),
        }),
      execute: async (input) => {
        const canonicalAllowedDirs = await resolveCanonicalAllowedDirs(configuredDirs);
        const realPath = await resolveSafeTargetPath(String(input.path ?? ''), canonicalAllowedDirs);
        const rawStart = input.start_line !== undefined ? Number(input.start_line) : 1;
        const rawMax = input.max_lines !== undefined ? Number(input.max_lines) : READ_FILE_MAX_LINES;
        const startLine = Number.isFinite(rawStart) ? Math.max(1, Math.trunc(rawStart)) : 1;
        const maxLines = Number.isFinite(rawMax)
          ? Math.min(READ_FILE_MAX_LINES, Math.max(1, Math.trunc(rawMax)))
          : READ_FILE_MAX_LINES;
        return readSafeFileSlice(realPath, startLine, maxLines);
      },
    },
    {
      name: 'search_files',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Search text files under allowed read-only directories using a case-insensitive literal substring match (no regex). Skips .git, node_modules, dist, target, tenants, sensitive files, binary files, and files >256KB.',
          inputSchema: z.object({
            query: z
              .string()
              .min(1)
              .max(200)
              .describe('Literal case-insensitive substring to search for (not a regex)'),
            dir: z
              .string()
              .optional()
              .describe('Optional directory inside allowed directories to restrict the search'),
            max_results: z
              .number()
              .int()
              .min(1)
              .max(SEARCH_MAX_MATCHES)
              .optional()
              .describe(`Maximum matches to return (1-${SEARCH_MAX_MATCHES}, default ${SEARCH_MAX_MATCHES})`),
          }),
        }),
      execute: async (input) => {
        const query = String(input.query ?? '');
        if (!query) {
          throw new Error('Search query must not be empty');
        }
        const needleLower = query.toLowerCase();
        const rawMaxResults =
          input.max_results !== undefined ? Number(input.max_results) : SEARCH_MAX_MATCHES;
        const maxResults = Number.isFinite(rawMaxResults)
          ? Math.min(SEARCH_MAX_MATCHES, Math.max(1, Math.trunc(rawMaxResults)))
          : SEARCH_MAX_MATCHES;

        const canonicalAllowedDirs = await resolveCanonicalAllowedDirs(configuredDirs);
        let searchRoots: string[];
        if (typeof input.dir === 'string' && input.dir.trim().length > 0) {
          const safeDir = await resolveSafeTargetPath(input.dir, canonicalAllowedDirs);
          searchRoots = [safeDir];
        } else {
          searchRoots = canonicalAllowedDirs.filter((d) => !isSensitivePath(d));
        }

        const deadline = now() + timeoutMs;
        const matches: SearchFileMatch[] = [];
        const visitedDirs = new Set<string>();
        let filesScanned = 0;
        let truncated = false;
        let stopped = false;

        const checkDeadline = (): boolean => {
          if (now() >= deadline) {
            truncated = true;
            stopped = true;
            return true;
          }
          return false;
        };

        const scanFile = async (realFilePath: string): Promise<void> => {
          if (stopped || checkDeadline()) return;
          if (filesScanned >= SEARCH_MAX_FILES) {
            truncated = true;
            stopped = true;
            return;
          }
          if (isSensitivePath(realFilePath)) return;

          let stat;
          try {
            stat = await fs.stat(realFilePath);
          } catch {
            return;
          }
          if (!stat.isFile() || stat.size > SEARCH_MAX_FILE_BYTES) return;

          filesScanned += 1;
          let buf: Buffer;
          try {
            buf = await fs.readFile(realFilePath);
          } catch {
            return;
          }
          if (hasNullByte(buf)) return;

          const lines = buf.toString('utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            if (checkDeadline()) return;
            const line = lines[i]!;
            if (line.toLowerCase().includes(needleLower)) {
              matches.push({
                path: realFilePath,
                line: i + 1,
                text: line.slice(0, 300),
              });
              if (matches.length >= maxResults) {
                truncated = true;
                stopped = true;
                return;
              }
            }
          }
        };

        const walkDir = async (dirReal: string, depth: number): Promise<void> => {
          if (stopped || checkDeadline()) return;
          const dirKey = process.platform === 'win32' ? dirReal.toLowerCase() : dirReal;
          if (visitedDirs.has(dirKey)) return;
          visitedDirs.add(dirKey);

          let entries;
          try {
            entries = await fs.readdir(dirReal, { withFileTypes: true });
          } catch {
            return;
          }
          entries.sort((a, b) => a.name.localeCompare(b.name));

          for (const entry of entries) {
            if (stopped || checkDeadline()) return;
            const entryNameLower = entry.name.toLowerCase();
            if (SEARCH_SKIP_DIRS.has(entryNameLower) || entryNameLower.includes('tenants')) {
              continue;
            }
            const fullPath = path.join(dirReal, entry.name);
            if (isSensitivePath(fullPath)) continue;

            if (entry.isSymbolicLink()) {
              let targetReal: string;
              try {
                targetReal = await fs.realpath(fullPath);
              } catch {
                continue;
              }
              if (
                !isWithinAllowedDirs(targetReal, canonicalAllowedDirs) ||
                isSensitivePath(targetReal)
              ) {
                continue;
              }
              let targetStat;
              try {
                targetStat = await fs.stat(targetReal);
              } catch {
                continue;
              }
              if (targetStat.isDirectory()) {
                if (depth >= SEARCH_MAX_DEPTH) {
                  truncated = true;
                  continue;
                }
                await walkDir(targetReal, depth + 1);
              } else if (targetStat.isFile()) {
                await scanFile(targetReal);
              }
              continue;
            }

            if (entry.isDirectory()) {
              if (depth >= SEARCH_MAX_DEPTH) {
                truncated = true;
                continue;
              }
              await walkDir(fullPath, depth + 1);
            } else if (entry.isFile()) {
              await scanFile(fullPath);
            }
          }
        };

        for (const root of searchRoots) {
          if (stopped || checkDeadline()) break;
          let stat;
          try {
            stat = await fs.stat(root);
          } catch {
            continue;
          }
          if (stat.isDirectory()) {
            await walkDir(root, 0);
          } else if (stat.isFile()) {
            await scanFile(root);
          }
        }

        return {
          query,
          matches,
          count: matches.length,
          files_scanned: filesScanned,
          truncated,
        };
      },
    },
    {
      name: 'list_dir',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            `List up to ${SEARCH_MAX_FILES} immediate entries in an allowed directory with name, type and size in bytes. Omits sensitive paths and symlinks.`,
          inputSchema: z.object({
            path: z.string().min(1).describe('Directory path within allowed read-only directories'),
          }),
        }),
      execute: async (input) => {
        const allowedDirs = await resolveCanonicalAllowedDirs(configuredDirs);
        const realPath = await resolveSafeTargetPath(String(input.path ?? ''), allowedDirs);
        const entries: Array<{ name: string; type: 'file' | 'directory'; size: number }> = [];
        let truncated = false;
        for await (const entry of await fs.opendir(realPath)) {
          const fullPath = path.join(realPath, entry.name);
          if (entry.isSymbolicLink() || isSensitivePath(fullPath)) continue;
          const stat = await fs.lstat(fullPath).catch(() => null);
          if (!stat || (!stat.isFile() && !stat.isDirectory())) continue;
          if (entries.length >= SEARCH_MAX_FILES) {
            truncated = true;
            break;
          }
          entries.push({
            name: entry.name,
            type: stat.isDirectory() ? 'directory' : 'file',
            size: stat.size,
          });
        }
        entries.sort((left, right) => left.name.localeCompare(right.name));
        return { path: realPath, entries, count: entries.length, truncated };
      },
    },
  ];
}
