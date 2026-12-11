import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const parserPath = fileURLToPath(new URL('./inspect_attachment.py', import.meta.url));

export function isDocumentExtension(ext: string): boolean {
  return ['.docx', '.xlsx', '.pdf', '.zip'].includes(ext);
}

export function officePython(): string {
  return process.env.OFFICE_PYTHON?.trim() || (process.platform === 'win32' ? 'python' : 'python3');
}

export async function inspectAttachment(file: string, ext: string, mode: 'check' | 'read'): Promise<{
  text?: string;
  error?: string;
}> {
  const { stdout } = await execFileAsync(officePython(), ['-I', parserPath, mode, ext, file], {
    timeout: 5000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
    env: { PATH: process.env.PATH ?? process.env.Path, SystemRoot: process.env.SystemRoot },
  });
  return JSON.parse(stdout);
}
