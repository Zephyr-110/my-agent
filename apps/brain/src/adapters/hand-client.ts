import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import {
  type BackupEtckeeperData,
  type BackupEtckeeperParams,
  type ShellExecData,
  type ShellExecParams,
  type SysMetricsData,
  type SysServiceLogsData,
  SysServiceLogsDataSchema,
  type SysServiceLogsParams,
  type SysServiceStatusData,
  SysServiceStatusDataSchema,
  type UdsAction,
  type UdsResponse,
  UdsResponseSchema,
} from '@my-agent/shared';
import type { BrainConfig } from '../config.js';
import type { WsHub } from '../gateway/ws-hub.js';
import type { AgentDatabase } from '../memory/db.js';
import { makeId } from '../utils/id.js';

export interface HandCallOptions {
  approvalToken?: string;
  timeoutMs?: number;
  taskId?: string | null;
  approvalId?: string | null;
  stream?: boolean;
  onOutputChunk?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

export interface HandClientLike {
  call(
    action: UdsAction,
    params: Record<string, unknown>,
    opts?: HandCallOptions
  ): Promise<UdsResponse>;
  sysMetrics(): Promise<SysMetricsData>;
  serviceStatus(units?: string[], opts?: HandCallOptions): Promise<SysServiceStatusData>;
  serviceLogs(params: SysServiceLogsParams, opts?: HandCallOptions): Promise<SysServiceLogsData>;
  execShell(params: ShellExecParams, opts?: HandCallOptions): Promise<UdsResponse>;
  etckeeper(params: BackupEtckeeperParams, opts?: HandCallOptions): Promise<UdsResponse>;
}

const CONNECT_TIMEOUT_MS = 3_000;

export class HandClient implements HandClientLike {
  constructor(
    private readonly config: BrainConfig,
    private readonly db: AgentDatabase,
    private readonly wsHub: WsHub
  ) {}

  async call(
    action: UdsAction,
    params: Record<string, unknown>,
    opts: HandCallOptions = {}
  ): Promise<UdsResponse> {
    const id = makeId('req');
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const payload = {
      id,
      action,
      params,
      ...(opts.approvalToken ? { approval_token: opts.approvalToken } : {}),
      timeout_ms: timeoutMs,
      ...(opts.stream ? { stream: true } : {}),
    };

    const rawResponse = await this.sendNdjson(payload, timeoutMs + 5_000, opts.onOutputChunk);
    return UdsResponseSchema.parse(rawResponse);
  }

  async sysMetrics(): Promise<SysMetricsData> {
    try {
      const resp = await this.call('sys.metrics', {}, { timeoutMs: 4_000 });
      if (resp.ok && resp.data) {
        return resp.data as SysMetricsData;
      }
    } catch {
      // Fallback to local Node os metrics when ops-hand daemon is not running in dev
    }

    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    const load = os.loadavg();
    const cpuCores = os.cpus().length;
    let diskUsedPct = 0;
    let diskUsedGb: number | undefined;
    let diskTotalGb: number | undefined;
    try {
      const rootPath = process.platform === 'win32' ? 'C:\\' : '/';
      const st = fs.statfsSync(rootPath);
      const totalBytes = st.blocks * st.bsize;
      const availBytes = st.bavail * st.bsize;
      if (totalBytes > 0) {
        const usedBytes = Math.max(0, totalBytes - availBytes);
        const gbDiv = 1024 ** 3;
        diskUsedPct = Number(((usedBytes / totalBytes) * 100).toFixed(1));
        diskUsedGb = Number((usedBytes / gbDiv).toFixed(1));
        diskTotalGb = Number((totalBytes / gbDiv).toFixed(1));
      }
    } catch {
      // ignore if statfs unsupported
    }
    return {
      cpu_usage_pct: Number(((load[0] / Math.max(1, cpuCores)) * 100).toFixed(1)),
      cpu_cores: cpuCores,
      load_avg: [
        Number(load[0].toFixed(2)),
        Number(load[1].toFixed(2)),
        Number(load[2].toFixed(2)),
      ],
      mem_total_mb: totalMemMb,
      mem_used_mb: Math.max(0, totalMemMb - freeMemMb),
      swap_total_mb: 0,
      swap_used_mb: 0,
      disk_root_used_pct: diskUsedPct,
      ...(diskUsedGb !== undefined ? { disk_root_used_gb: diskUsedGb } : {}),
      ...(diskTotalGb !== undefined ? { disk_root_total_gb: diskTotalGb } : {}),
      uptime_sec: Math.floor(os.uptime()),
    };
  }

  async serviceStatus(
    units?: string[],
    opts: HandCallOptions = {}
  ): Promise<SysServiceStatusData> {
    const params: Record<string, unknown> =
      units && units.length > 0 ? { units } : {};
    const resp = await this.call('sys.service_status', params, {
      timeoutMs: 10_000,
      ...opts,
    });
    if (!resp.ok) {
      const codePrefix = resp.error?.code ? `${resp.error.code}: ` : '';
      throw new Error(`${codePrefix}${resp.error?.message ?? 'sys.service_status failed'}`);
    }
    return SysServiceStatusDataSchema.parse(resp.data);
  }

  async serviceLogs(
    params: SysServiceLogsParams,
    opts: HandCallOptions = {}
  ): Promise<SysServiceLogsData> {
    const payload: Record<string, unknown> = {
      unit: params.unit,
      ...(params.lines !== undefined ? { lines: params.lines } : {}),
      ...(params.since !== undefined ? { since: params.since } : {}),
    };
    const resp = await this.call('sys.service_logs', payload, {
      timeoutMs: 10_000,
      ...opts,
    });
    if (!resp.ok) {
      const codePrefix = resp.error?.code ? `${resp.error.code}: ` : '';
      throw new Error(`${codePrefix}${resp.error?.message ?? 'sys.service_logs failed'}`);
    }
    return SysServiceLogsDataSchema.parse(resp.data);
  }

  async execShell(params: ShellExecParams, opts: HandCallOptions = {}): Promise<UdsResponse> {
    let streamedAny = false;
    const taskId = opts.taskId ?? 'direct';

    const resp = await this.call('shell.exec', params as unknown as Record<string, unknown>, {
      ...opts,
      stream: true,
      onOutputChunk: (chunk, stream) => {
        streamedAny = true;
        opts.onOutputChunk?.(chunk, stream);
        this.wsHub.broadcast({
          type: 'ops.shell_output',
          payload: {
            task_id: taskId,
            command: params.command,
            chunk,
            stream,
          },
        });
      },
    });

    if (resp.ok && resp.data) {
      const data = resp.data as ShellExecData;
      const tail = `${data.stdout}${data.stderr ? `\n[stderr]\n${data.stderr}` : ''}`.slice(-4000);
      this.db.addAuditLog({
        taskId: opts.taskId ?? null,
        approvalId: opts.approvalId ?? null,
        command: params.command,
        exitCode: data.exit_code,
        outputTail: tail,
        durationMs: data.duration_ms,
      });

      if (!streamedAny) {
        if (data.stdout) {
          this.wsHub.broadcast({
            type: 'ops.shell_output',
            payload: { task_id: taskId, command: params.command, chunk: data.stdout, stream: 'stdout' },
          });
        }
        if (data.stderr) {
          this.wsHub.broadcast({
            type: 'ops.shell_output',
            payload: { task_id: taskId, command: params.command, chunk: data.stderr, stream: 'stderr' },
          });
        }
      }
    } else if (!resp.requires_approval) {
      this.db.addAuditLog({
        taskId: opts.taskId ?? null,
        approvalId: opts.approvalId ?? null,
        command: params.command,
        exitCode: -1,
        outputTail: resp.error?.message ?? 'exec error',
        durationMs: 0,
      });
    }

    return resp;
  }

  async etckeeper(
    params: BackupEtckeeperParams,
    opts: HandCallOptions = {}
  ): Promise<UdsResponse> {
    const resp = await this.call(
      'backup.etckeeper',
      params as unknown as Record<string, unknown>,
      opts
    );
    if (params.op !== 'log' && resp.ok && resp.data) {
      const data = resp.data as BackupEtckeeperData;
      this.db.addAuditLog({
        taskId: opts.taskId ?? null,
        approvalId: opts.approvalId ?? null,
        command: `etckeeper ${params.op}${params.commit_hash ? ` ${params.commit_hash}` : ''}`,
        exitCode: data.exit_code,
        outputTail: `${data.stdout}\n${data.stderr}`.trim().slice(-2000),
        durationMs: 0,
      });
    }
    return resp;
  }

  private formatNotRunningMessage(): string {
    const endpoint = this.config.handTcpAddr || this.config.handSocketPath;
    return `ops-hand 未启动（${endpoint}），请运行 pnpm dev:hand 或 cargo run`;
  }

  private shouldPreferWindowsPipe(): boolean {
    return (
      process.platform === 'win32' &&
      this.config.handSocketPath.startsWith('\\\\.\\pipe\\') &&
      (!this.config.handTcpAddr || this.config.handTcpAddr === '127.0.0.1:18791')
    );
  }

  private async sendNdjson(
    payload: Record<string, unknown>,
    timeoutMs: number,
    onOutputChunk?: (chunk: string, stream: 'stdout' | 'stderr') => void
  ): Promise<unknown> {
    if (this.shouldPreferWindowsPipe()) {
      try {
        return await this.sendNdjsonOnce(
          () => net.createConnection(this.config.handSocketPath),
          payload,
          timeoutMs,
          onOutputChunk
        );
      } catch (pipeErr) {
        // Fallback to local TCP loopback if user is running a TCP-only hand mock
        if (this.config.handTcpAddr) {
          return this.sendNdjsonOnce(
            () => this.connectTcpSocket(this.config.handTcpAddr!),
            payload,
            timeoutMs,
            onOutputChunk
          );
        }
        throw pipeErr;
      }
    }

    return this.sendNdjsonOnce(
      () => this.connectSocket(),
      payload,
      timeoutMs,
      onOutputChunk
    );
  }

  private sendNdjsonOnce(
    openSocket: () => net.Socket,
    payload: Record<string, unknown>,
    timeoutMs: number,
    onOutputChunk?: (chunk: string, stream: 'stdout' | 'stderr') => void
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const socket = openSocket();
      let buffer = '';
      let settled = false;
      let connected = false;

      const finish = (err: Error | null, value?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(value);
      };

      const connectTimer = setTimeout(() => {
        if (!connected) {
          finish(new Error(this.formatNotRunningMessage()));
        }
      }, CONNECT_TIMEOUT_MS);

      const timer = setTimeout(() => {
        finish(new Error(`ops-hand 请求超时（${timeoutMs}ms）`));
      }, timeoutMs);

      socket.on('connect', () => {
        connected = true;
        clearTimeout(connectTimer);
        socket.write(`${JSON.stringify(payload)}\n`);
      });

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx >= 0) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (line) {
            try {
              const parsed = JSON.parse(line) as Record<string, unknown>;
              if (parsed.event === 'output' && typeof parsed.chunk === 'string') {
                const stream = parsed.stream === 'stderr' ? 'stderr' : 'stdout';
                onOutputChunk?.(parsed.chunk, stream);
              } else {
                finish(null, parsed);
                return;
              }
            } catch (err) {
              finish(new Error(`Invalid JSON response from ops-hand: ${String(err)}`));
              return;
            }
          }
          nlIdx = buffer.indexOf('\n');
        }
      });

      socket.on('error', (err) => {
        if (!connected) {
          finish(new Error(this.formatNotRunningMessage()));
          return;
        }
        finish(new Error(`ops-hand 连接异常：${err.message}`));
      });

      socket.on('end', () => {
        if (!settled) {
          finish(new Error('ops-hand closed connection before replying'));
        }
      });
    });
  }

  private connectTcpSocket(addr: string): net.Socket {
    const [host, portStr] = addr.split(':');
    return net.createConnection({
      host: host || '127.0.0.1',
      port: Number(portStr || 18791),
    });
  }

  private connectSocket(): net.Socket {
    if (this.config.handTcpAddr) {
      return this.connectTcpSocket(this.config.handTcpAddr);
    }
    return net.createConnection(this.config.handSocketPath);
  }
}
