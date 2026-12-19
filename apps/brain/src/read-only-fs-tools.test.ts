import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandClient } from './adapters/hand-client.js';
import { DEFAULT_READ_FILE_ALLOWED_DIRS, loadConfig } from './config.js';
import { createOpsTools } from './ops/ops-tools.js';
import {
  createReadOnlyFsTools,
  READ_FILE_MAX_BYTES,
  READ_FILE_MAX_LINES,
  SEARCH_MAX_MATCHES,
} from './ops/read-only-fs-tools.js';
import {
  ToolRegistry,
  type ToolExecutionContext,
} from './runtime/tool-registry.js';

const cleanupDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

const dummyCtx = {
  task: { id: 'tsk_test', session_id: 'sess_main' },
  isPetMode: false,
  toolCallId: 'tc_test',
  spawnSubagentTask: () => ({ sessionId: 'sess_sub', taskId: 'tsk_sub' }),
} as unknown as ToolExecutionContext;

function getTools(opts: Parameters<typeof createReadOnlyFsTools>[0]) {
  const tools = createReadOnlyFsTools(opts);
  const readFile = tools.find((t) => t.name === 'read_file')!;
  const searchFiles = tools.find((t) => t.name === 'search_files')!;
  return { readFile, searchFiles };
}

describe('read-only ops filesystem & metrics tools', () => {
  it('lists only safe immediate directory entries for ops and rejects escapes', async () => {
    const allowedDir = makeTempDir('ro-list-');
    const outsideDir = makeTempDir('ro-outside-');
    const escape = path.join(allowedDir, 'escape');
    fs.symlinkSync(outsideDir, escape, process.platform === 'win32' ? 'junction' : 'dir');
    fs.mkdirSync(path.join(allowedDir, 'docs'));
    fs.writeFileSync(path.join(allowedDir, 'docs', 'nested.txt'), 'nested');
    fs.writeFileSync(path.join(allowedDir, 'note.txt'), 'hello');
    fs.writeFileSync(path.join(allowedDir, '.env'), 'private');

    const registry = new ToolRegistry();
    registry.registerMany(createReadOnlyFsTools({ allowedDirs: [allowedDir] }));
    const { executors } = registry.buildForTask(dummyCtx, dummyCtx.spawnSubagentTask);
    const pet = registry.buildForTask({ ...dummyCtx, isPetMode: true }, dummyCtx.spawnSubagentTask);
    expect(pet.tools).not.toHaveProperty('list_dir');
    const list = (dir: string) => executors.list_dir!({ path: dir }, 'tc_list');
    await expect(list(allowedDir)).resolves.toMatchObject({
      count: 2,
      truncated: false,
      entries: [
        { name: 'docs', type: 'directory', size: expect.any(Number) },
        { name: 'note.txt', type: 'file', size: 5 },
      ],
    });
    await expect(list(outsideDir)).rejects.toThrow(/outside allowed/i);
    await expect(list(escape)).rejects.toThrow(/outside allowed/i);
  });

  it('uses safe default allowed dirs and supports READ_FILE_ALLOWED_DIRS env override', () => {
    expect(DEFAULT_READ_FILE_ALLOWED_DIRS).toEqual([
      '/opt/my-agent',
      '/etc/caddy',
      '/etc/systemd/system',
    ]);
    expect(DEFAULT_READ_FILE_ALLOWED_DIRS).not.toContain('/var/log');
    expect(DEFAULT_READ_FILE_ALLOWED_DIRS).not.toContain('/var/lib/my-agent');

    vi.stubEnv('READ_FILE_ALLOWED_DIRS', ' /srv/custom , /etc/nginx ');
    const cfg = loadConfig({ dataDir: makeTempDir('cfg-ro-') });
    expect(cfg.readFileAllowedDirs).toEqual(['/srv/custom', '/etc/nginx']);
  });

  it('registers get_sys_metrics as ops-only tool calling hand.sysMetrics()', async () => {
    const metricsPayload = {
      cpu_usage_pct: 12.5,
      mem_used_mb: 512,
      mem_total_mb: 4096,
      disk_used_pct: 33.2,
      load_avg_1m: 0.25,
      uptime_secs: 3600,
    };
    const sysMetrics = vi.fn(async () => metricsPayload);
    const serviceStatus = vi.fn(async () => ({ units: [] }));
    const serviceLogs = vi.fn(async () => ({
      unit: 'agent-brain.service',
      lines_requested: 50,
      line_count: 0,
      truncated: false,
      redacted: false,
      logs: '',
    }));
    const opsTools = createOpsTools({
      hand: {
        call: vi.fn(),
        execShell: vi.fn(),
        etckeeper: vi.fn(),
        sysMetrics,
        serviceStatus,
        serviceLogs,
      },
      approvals: {} as never,
    });
    const metricsTool = opsTools.find((t) => t.name === 'get_sys_metrics');
    expect(metricsTool).toBeDefined();
    expect(metricsTool!.scope).toBe('ops');
    const res = await metricsTool!.execute({}, dummyCtx);
    expect(sysMetrics).toHaveBeenCalledTimes(1);
    expect(res).toEqual(metricsPayload);
  });

  it('registers get_service_status as ops-only tool forwarding empty and specific units, and validates HandClient response', async () => {
    const sample = {
      units: [
        {
          unit: 'agent-brain.service',
          load_state: 'loaded',
          active_state: 'active',
          sub_state: 'running',
          main_pid: 4210,
          memory_current_bytes: 134_217_728,
          active_enter_monotonic_us: 987_654,
        },
      ],
    };
    const serviceStatus = vi.fn(async () => sample);
    const serviceLogs = vi.fn(async () => ({
      unit: 'agent-brain.service',
      lines_requested: 50,
      line_count: 0,
      truncated: false,
      redacted: false,
      logs: '',
    }));
    const opsTools = createOpsTools({
      hand: {
        call: vi.fn(),
        execShell: vi.fn(),
        etckeeper: vi.fn(),
        sysMetrics: vi.fn(),
        serviceStatus,
        serviceLogs,
      },
      approvals: {} as never,
    });
    const tool = opsTools.find((t) => t.name === 'get_service_status');
    expect(tool).toBeDefined();
    expect(tool!.scope).toBe('ops');

    // Empty / omitted units -> forwards undefined
    await expect(tool!.execute({}, dummyCtx)).resolves.toEqual(sample);
    expect(serviceStatus).toHaveBeenLastCalledWith(undefined, { taskId: 'tsk_test' });

    await expect(tool!.execute({ units: [] }, dummyCtx)).resolves.toEqual(sample);
    expect(serviceStatus).toHaveBeenLastCalledWith(undefined, { taskId: 'tsk_test' });

    // Specific units -> forwards array
    await expect(
      tool!.execute({ units: ['agent-brain.service', 'caddy.service'] }, dummyCtx)
    ).resolves.toEqual(sample);
    expect(serviceStatus).toHaveBeenLastCalledWith(
      ['agent-brain.service', 'caddy.service'],
      { taskId: 'tsk_test' }
    );

    // HandClient.serviceStatus validates response via SysServiceStatusDataSchema
    const client = new HandClient({} as never, {} as never, {} as never);
    const callSpy = vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req_1',
      ok: true,
      requires_approval: false,
      data: sample,
      error: null,
    });
    const parsed = await client.serviceStatus(['agent-brain.service']);
    expect(callSpy).toHaveBeenCalledWith(
      'sys.service_status',
      { units: ['agent-brain.service'] },
      expect.objectContaining({ timeoutMs: 10_000 })
    );
    expect(parsed).toEqual(sample);
  });

  it('registers get_service_logs as ops-only (hidden in pet mode), parses HandClient response, and forwards errors', async () => {
    const sample = {
      unit: 'agent-brain.service',
      lines_requested: 20,
      line_count: 2,
      truncated: false,
      redacted: true,
      logs: '2026-12-12T20:00:00+0800 vps agent-brain[1]: GET /api/ops/tasks 200\n2026-12-12T20:00:01+0800 vps agent-brain[1]: Authorization: [REDACTED]\n',
    };
    const serviceLogs = vi.fn(async () => sample);
    const opsTools = createOpsTools({
      hand: {
        call: vi.fn(),
        execShell: vi.fn(),
        etckeeper: vi.fn(),
        sysMetrics: vi.fn(),
        serviceStatus: vi.fn(),
        serviceLogs,
      },
      approvals: {} as never,
    });

    const logsTool = opsTools.find((t) => t.name === 'get_service_logs');
    expect(logsTool).toBeDefined();
    expect(logsTool!.scope).toBe('ops');

    // Physically omitted from pet mode via ToolRegistry
    const registry = new ToolRegistry();
    registry.registerMany(opsTools);
    const opsBuild = registry.buildForTask(
      { task: dummyCtx.task, isPetMode: false },
      dummyCtx.spawnSubagentTask
    );
    const petBuild = registry.buildForTask(
      { task: dummyCtx.task, isPetMode: true },
      dummyCtx.spawnSubagentTask
    );
    expect(Object.keys(opsBuild.tools)).toContain('get_service_logs');
    expect(Object.keys(petBuild.tools)).not.toContain('get_service_logs');

    // Forwards params cleanly to hand.serviceLogs
    await expect(
      logsTool!.execute(
        { unit: 'agent-brain.service', lines: 20, since: '15 minutes ago' },
        dummyCtx
      )
    ).resolves.toEqual(sample);
    expect(serviceLogs).toHaveBeenLastCalledWith(
      { unit: 'agent-brain.service', lines: 20, since: '15 minutes ago' },
      { taskId: 'tsk_test' }
    );

    // HandClient.serviceLogs parses valid response via SysServiceLogsDataSchema (10_000ms timeout)
    const client = new HandClient({} as never, {} as never, {} as never);
    const callSpy = vi.spyOn(client, 'call').mockResolvedValueOnce({
      id: 'req_logs_ok',
      ok: true,
      requires_approval: false,
      data: sample,
      error: null,
    });
    const parsed = await client.serviceLogs({
      unit: 'agent-brain.service',
      lines: 20,
      since: '15 minutes ago',
    });
    expect(callSpy).toHaveBeenCalledWith(
      'sys.service_logs',
      { unit: 'agent-brain.service', lines: 20, since: '15 minutes ago' },
      expect.objectContaining({ timeoutMs: 10_000 })
    );
    expect(parsed).toEqual(sample);

    // HandClient.serviceLogs propagates FORBIDDEN / INVALID_PARAMS error codes cleanly
    callSpy.mockResolvedValueOnce({
      id: 'req_logs_deny',
      ok: false,
      requires_approval: false,
      data: null,
      error: {
        code: 'FORBIDDEN',
        message: "Systemd unit 'sshd.service' is not in allowed_systemd_units allowlist",
      },
    });
    await expect(client.serviceLogs({ unit: 'sshd.service' })).rejects.toThrow(
      /FORBIDDEN:.*sshd\.service/
    );
  });

  it('allows reading & literal case-insensitive searching inside allowed dirs and rejects outside paths', async () => {
    const allowedDir = makeTempDir('ro-allowed-');
    const outsideDir = makeTempDir('ro-outside-');
    const configPath = path.join(allowedDir, 'Caddyfile');
    const outsidePath = path.join(outsideDir, 'outside.txt');
    fs.writeFileSync(
      configPath,
      'example.com {\n  reverse_proxy 127.0.0.1:8787\n  # Special regex chars: (foo)+.*[0]\n}\n',
      'utf8'
    );
    fs.writeFileSync(outsidePath, 'outside secret-free text\n', 'utf8');

    const { readFile, searchFiles } = getTools({ allowedDirs: [allowedDir] });
    expect(readFile.scope).toBe('ops');
    expect(searchFiles.scope).toBe('ops');

    // Allowed read
    const readRes = (await readFile.execute({ path: configPath }, dummyCtx)) as {
      content: string;
      line_count: number;
      truncated: boolean;
    };
    expect(readRes.content).toContain('reverse_proxy 127.0.0.1:8787');
    expect(readRes.line_count).toBe(4);
    expect(readRes.truncated).toBe(false);

    // Outside allowed dir rejected for read_file and search_files
    await expect(readFile.execute({ path: outsidePath }, dummyCtx)).rejects.toThrow(/outside allowed/i);
    await expect(
      searchFiles.execute({ query: 'outside', dir: outsideDir }, dummyCtx)
    ).rejects.toThrow(/outside allowed/i);

    // Case-insensitive literal search (regex metacharacters treated literally)
    const searchRes = (await searchFiles.execute(
      { query: 'REVERSE_PROXY', dir: allowedDir },
      dummyCtx
    )) as { count: number; matches: Array<{ path: string; line: number; text: string }>; truncated: boolean };
    expect(searchRes.count).toBe(1);
    expect(searchRes.matches[0]?.line).toBe(2);
    expect(searchRes.truncated).toBe(false);

    const literalRegexRes = (await searchFiles.execute(
      { query: '(foo)+.*[0]', dir: allowedDir },
      dummyCtx
    )) as { count: number; matches: Array<{ line: number }> };
    expect(literalRegexRes.count).toBe(1);
    expect(literalRegexRes.matches[0]?.line).toBe(3);
  });

  it('rejects symlink escape outside allowed dirs and symlinks pointing to sensitive files', async () => {
    const allowedDir = makeTempDir('ro-sym-allowed-');
    const outsideDir = makeTempDir('ro-sym-outside-');
    const outsideFile = path.join(outsideDir, 'host.conf');
    const sensitiveTarget = path.join(allowedDir, 'brain.env');
    fs.writeFileSync(outsideFile, 'ESCAPED_CONTENT\n', 'utf8');
    fs.writeFileSync(sensitiveTarget, 'MASTER_TOKEN=supersecret\n', 'utf8');

    const escapeLink = path.join(allowedDir, 'escape.txt');
    const sensitiveLink = path.join(allowedDir, 'innocent.txt');

    let usedRealSymlinks = false;
    try {
      fs.symlinkSync(outsideFile, escapeLink);
      fs.symlinkSync(sensitiveTarget, sensitiveLink);
      usedRealSymlinks = true;
    } catch {
      // Windows without Developer Mode / admin privilege cannot create symlinks;
      // simulate realpath resolution to exercise the exact same guardrails.
      fs.writeFileSync(escapeLink, 'placeholder\n', 'utf8');
      fs.writeFileSync(sensitiveLink, 'placeholder\n', 'utf8');
      const origRealpath = fsPromises.realpath.bind(fsPromises);
      const escapeAbs = path.resolve(escapeLink);
      const sensitiveAbs = path.resolve(sensitiveLink);
      const outsideReal = fs.realpathSync(outsideFile);
      const sensitiveReal = fs.realpathSync(sensitiveTarget);
      vi.spyOn(fsPromises, 'realpath').mockImplementation((async (p: fs.PathLike) => {
        const resolved = path.resolve(String(p));
        if (resolved === escapeAbs) return outsideReal;
        if (resolved === sensitiveAbs) return sensitiveReal;
        return origRealpath(p);
      }) as typeof fsPromises.realpath);
    }

    const { readFile, searchFiles } = getTools({ allowedDirs: [allowedDir] });

    await expect(readFile.execute({ path: escapeLink }, dummyCtx)).rejects.toThrow(/outside allowed/i);
    await expect(readFile.execute({ path: sensitiveLink }, dummyCtx)).rejects.toThrow(/sensitive/i);

    if (usedRealSymlinks) {
      const searchRes = (await searchFiles.execute(
        { query: 'ESCAPED_CONTENT', dir: allowedDir },
        dummyCtx
      )) as { count: number };
      expect(searchRes.count).toBe(0);
    }
  });

  it('rejects sensitive blacklist files and tenants paths in both read_file and search_files', async () => {
    const allowedDir = makeTempDir('ro-blacklist-');
    const sensitiveFiles = [
      '.env',
      '.env.production',
      'brain.env',
      'hand.toml',
      'server.key',
      'cert.pem',
      'keystore.p12',
      'agent.db',
      'agent.db-wal',
      'agent.db-shm',
      'cache.sqlite3',
      'api_secret.txt',
      'auth-token.json',
      path.join('tenants', 'u1', 'note.md'),
      path.join('nested', 'my-tenants', 'info.txt'),
    ];
    for (const rel of sensitiveFiles) {
      const full = path.join(allowedDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'NEEDLE_SENSITIVE_MARKER\n', 'utf8');
    }
    const safeFile = path.join(allowedDir, 'readme.txt');
    fs.writeFileSync(safeFile, 'NEEDLE_SAFE_MARKER\n', 'utf8');

    const { readFile, searchFiles } = getTools({ allowedDirs: [allowedDir] });

    for (const rel of sensitiveFiles) {
      await expect(
        readFile.execute({ path: path.join(allowedDir, rel) }, dummyCtx),
        rel
      ).rejects.toThrow(/sensitive/i);
    }

    const searchSensitive = (await searchFiles.execute(
      { query: 'NEEDLE_SENSITIVE_MARKER', dir: allowedDir },
      dummyCtx
    )) as { count: number };
    expect(searchSensitive.count).toBe(0);

    const searchSafe = (await searchFiles.execute(
      { query: 'NEEDLE_SAFE_MARKER', dir: allowedDir },
      dummyCtx
    )) as { count: number };
    expect(searchSafe.count).toBe(1);
  });

  it('rejects binary files in read_file and skips binary / skip-dirs / oversized files in search_files', async () => {
    const allowedDir = makeTempDir('ro-bin-');
    const binPath = path.join(allowedDir, 'image.dat');
    fs.writeFileSync(binPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, ...Buffer.from('NEEDLE_BIN')]));

    for (const skipDir of ['.git', 'node_modules', 'dist', 'target', 'tenants']) {
      const dir = path.join(allowedDir, skipDir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ignored.txt'), 'NEEDLE_SKIP_TEST\n', 'utf8');
    }

    const bigFile = path.join(allowedDir, 'oversized.log');
    fs.writeFileSync(bigFile, 'NEEDLE_SKIP_TEST\n' + 'x'.repeat(260 * 1024), 'utf8');

    const okFile = path.join(allowedDir, 'ok.txt');
    fs.writeFileSync(okFile, 'NEEDLE_SKIP_TEST\n', 'utf8');

    const { readFile, searchFiles } = getTools({ allowedDirs: [allowedDir] });
    await expect(readFile.execute({ path: binPath }, dummyCtx)).rejects.toThrow(/binary/i);

    const res = (await searchFiles.execute({ query: 'NEEDLE_SKIP_TEST', dir: allowedDir }, dummyCtx)) as {
      count: number;
      matches: Array<{ path: string }>;
    };
    expect(res.count).toBe(1);
    expect(path.basename(res.matches[0]!.path)).toBe('ok.txt');
  });

  it('enforces line pagination, 64KB byte cap, match cap, and wall-clock timeout truncation', async () => {
    const allowedDir = makeTempDir('ro-limits-');

    // 400 lines -> truncated at 300 lines, then paginated with start_line/max_lines
    const manyLinesFile = path.join(allowedDir, 'many-lines.txt');
    const lines = Array.from({ length: 400 }, (_, i) => `line-${i + 1}`);
    fs.writeFileSync(manyLinesFile, `${lines.join('\n')}\n`, 'utf8');

    // 100KB file with 200 lines -> truncated by 64KB byte cap
    const largeBytesFile = path.join(allowedDir, 'large-bytes.txt');
    const bigLines = Array.from({ length: 200 }, (_, i) => `row-${i + 1}-${'a'.repeat(500)}`);
    fs.writeFileSync(largeBytesFile, `${bigLines.join('\n')}\n`, 'utf8');

    // File with 80 matches -> truncated at 50 matches
    const manyMatchesFile = path.join(allowedDir, 'matches.txt');
    fs.writeFileSync(
      manyMatchesFile,
      Array.from({ length: 80 }, (_, i) => `hit-token-${i + 1}`).join('\n'),
      'utf8'
    );

    const { readFile, searchFiles } = getTools({ allowedDirs: [allowedDir] });

    const page1 = (await readFile.execute({ path: manyLinesFile }, dummyCtx)) as {
      start_line: number;
      end_line: number;
      line_count: number;
      truncated: boolean;
      content: string;
    };
    expect(page1.start_line).toBe(1);
    expect(page1.line_count).toBe(READ_FILE_MAX_LINES);
    expect(page1.end_line).toBe(READ_FILE_MAX_LINES);
    expect(page1.truncated).toBe(true);

    const page2 = (await readFile.execute(
      { path: manyLinesFile, start_line: 301, max_lines: 150 },
      dummyCtx
    )) as {
      start_line: number;
      end_line: number;
      line_count: number;
      truncated: boolean;
      content: string;
    };
    expect(page2.start_line).toBe(301);
    expect(page2.line_count).toBe(100);
    expect(page2.end_line).toBe(400);
    expect(page2.truncated).toBe(false);
    expect(page2.content.startsWith('line-301')).toBe(true);
    expect(page2.content.endsWith('line-400')).toBe(true);

    const byteCapped = (await readFile.execute({ path: largeBytesFile }, dummyCtx)) as {
      bytes: number;
      truncated: boolean;
    };
    expect(byteCapped.truncated).toBe(true);
    expect(byteCapped.bytes).toBeLessThanOrEqual(READ_FILE_MAX_BYTES);

    const matchCapped = (await searchFiles.execute(
      { query: 'hit-token-', dir: allowedDir },
      dummyCtx
    )) as { count: number; truncated: boolean };
    expect(matchCapped.count).toBe(SEARCH_MAX_MATCHES);
    expect(matchCapped.truncated).toBe(true);

    // Timeout truncation via deterministic injected clock
    let tick = 1_000;
    const { searchFiles: timedSearch } = getTools({
      allowedDirs: [allowedDir],
      searchTimeoutMs: 50,
      now: () => {
        tick += 30;
        return tick;
      },
    });
    const timedOut = (await timedSearch.execute(
      { query: 'line-', dir: allowedDir },
      dummyCtx
    )) as { truncated: boolean };
    expect(timedOut.truncated).toBe(true);
  });
});
