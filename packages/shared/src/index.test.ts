import { describe, expect, it } from 'vitest';
import {
  MessageDtoSchema,
  MessageSourceSchema,
  OpsScheduledTaskCreateSchema,
  OpsScheduledTaskUpdateSchema,
  PetScheduledTaskCreateSchema,
  PetScheduledTaskUpdateSchema,
  ScheduledTaskLastStatusSchema,
  SysServiceLogsDataSchema,
  SysServiceLogsParamsSchema,
  SysServiceStatusDataSchema,
  SysServiceStatusParamsSchema,
  TaskDtoSchema,
  UdsRequestSchema,
  WsServerEventSchema,
  canonicalJson,
} from './index.js';

describe('@my-agent/shared contracts', () => {
  it('canonicalJson produces deterministic key-sorted JSON', () => {
    const a = canonicalJson({ z: 1, a: { d: 4, c: 3 }, b: [2, { y: 9, x: 8 }] });
    const b = canonicalJson({ b: [2, { x: 8, y: 9 }], a: { c: 3, d: 4 }, z: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":3,"d":4},"b":[2,{"x":8,"y":9}],"z":1}');
  });

  it('validates UDS request schema', () => {
    const parsed = UdsRequestSchema.parse({
      id: 'req_01',
      action: 'shell.exec',
      params: { command: 'uptime' },
      timeout_ms: 10000,
    });
    expect(parsed.action).toBe('shell.exec');
  });

  it('validates WS server discriminated union', () => {
    const ev = WsServerEventSchema.parse({
      type: 'approval.created',
      payload: {
        approval_id: 'apr_1',
        risk_level: 'L3',
        category: 'ops_shell',
        title: 'Modify sshd_config',
        preview: 'sed -i ... /etc/ssh/sshd_config',
      },
    });
    expect(ev.type).toBe('approval.created');
  });

  it('validates scheduled task create/update schemas and skipped status', () => {
    expect(ScheduledTaskLastStatusSchema.parse('skipped')).toBe('skipped');

    const petCreate = PetScheduledTaskCreateSchema.parse({
      title: '晚安提醒',
      prompt: '道一声晚安',
      schedule_kind: 'daily_at',
      hour: 22,
      minute: 30,
    });
    expect(petCreate.title).toBe('晚安提醒');

    // Pet schema rejects persona and unknown fields (e.g. ntfy)
    expect(
      PetScheduledTaskCreateSchema.safeParse({
        title: '非法任务',
        prompt: '测试',
        schedule_kind: 'once',
        delay_minutes: 5,
        persona: 'ops',
      }).success
    ).toBe(false);
    expect(
      PetScheduledTaskCreateSchema.safeParse({
        title: '非法字段',
        prompt: '测试',
        schedule_kind: 'once',
        delay_minutes: 5,
        ntfy: true,
      }).success
    ).toBe(false);

    // Ops schema extends Pet schema with optional persona and stays strict
    const opsCreate = OpsScheduledTaskCreateSchema.parse({
      title: '巡检',
      prompt: '检查磁盘',
      schedule_kind: 'every_n_hours',
      hours: 6,
      persona: 'ops',
    });
    expect(opsCreate.persona).toBe('ops');
    expect(
      OpsScheduledTaskCreateSchema.safeParse({
        title: '巡检',
        prompt: '检查磁盘',
        schedule_kind: 'every_n_hours',
        hours: 6,
        ntfy: false,
      }).success
    ).toBe(false);

    // Partial update schemas accept partial payloads and reject unknown keys
    expect(PetScheduledTaskUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(PetScheduledTaskUpdateSchema.safeParse({ persona: 'ops' }).success).toBe(false);
    expect(OpsScheduledTaskUpdateSchema.parse({ persona: 'pet', title: '改名' })).toEqual({
      persona: 'pet',
      title: '改名',
    });
    expect(OpsScheduledTaskUpdateSchema.safeParse({ ntfy: true }).success).toBe(false);
  });

  it('validates sys.service_status UDS action, params, and structured response', () => {
    const req = UdsRequestSchema.parse({
      id: 'req_svc_01',
      action: 'sys.service_status',
      params: SysServiceStatusParamsSchema.parse({ units: ['agent-brain.service', 'caddy.service'] }),
    });
    expect(req.action).toBe('sys.service_status');

    const data = SysServiceStatusDataSchema.parse({
      units: [
        {
          unit: 'agent-brain.service',
          load_state: 'loaded',
          active_state: 'active',
          sub_state: 'running',
          main_pid: 1234,
          memory_current_bytes: 67108864,
          active_enter_monotonic_us: 987654,
        },
        {
          unit: 'caddy.service',
          load_state: 'loaded',
          active_state: 'inactive',
          sub_state: 'dead',
          main_pid: 0,
          memory_current_bytes: null,
          active_enter_monotonic_us: 0,
        },
      ],
    });
    expect(data.units).toHaveLength(2);
    expect(data.units[1]?.memory_current_bytes).toBeNull();
  });

  it('validates TaskDtoSchema with optional/nullable usage and duration fields', () => {
    const base = {
      id: 'tsk_1',
      session_id: 'ses_1',
      parent_task_id: null,
      mode: 'ops' as const,
      goal: 'check disk',
      status: 'COMPLETED' as const,
      step_count: 2,
      max_steps: 30,
      last_error_sig: null,
      same_error_count: 0,
      result_summary: 'done',
      created_at: 1000,
      updated_at: 2000,
    };

    // Legacy payloads without the 3 new fields still parse
    expect(TaskDtoSchema.parse(base).prompt_tokens).toBeUndefined();

    // Old SQLite rows with explicit null values parse
    const withNulls = TaskDtoSchema.parse({
      ...base,
      prompt_tokens: null,
      completion_tokens: null,
      duration_ms: null,
    });
    expect(withNulls.prompt_tokens).toBeNull();
    expect(withNulls.completion_tokens).toBeNull();
    expect(withNulls.duration_ms).toBeNull();

    // New populated rows parse
    const withMetrics = TaskDtoSchema.parse({
      ...base,
      prompt_tokens: 320,
      completion_tokens: 85,
      duration_ms: 1420,
    });
    expect(withMetrics.prompt_tokens).toBe(320);
    expect(withMetrics.completion_tokens).toBe(85);
    expect(withMetrics.duration_ms).toBe(1420);
  });

  it('validates sys.service_logs UDS action, params, and structured response', () => {
    const req = UdsRequestSchema.parse({
      id: 'req_logs_01',
      action: 'sys.service_logs',
      params: SysServiceLogsParamsSchema.parse({
        unit: 'agent-brain.service',
        lines: 20,
        since: '15 minutes ago',
      }),
    });
    expect(req.action).toBe('sys.service_logs');

    expect(
      SysServiceLogsParamsSchema.safeParse({ unit: 'agent-brain.service', lines: 0 }).success
    ).toBe(false);
    expect(
      SysServiceLogsParamsSchema.safeParse({ unit: 'agent-brain.service', lines: 101 }).success
    ).toBe(false);
    expect(
      SysServiceLogsParamsSchema.safeParse({ unit: 'agent-brain.service', since: '-5m' }).success
    ).toBe(false);
    expect(
      SysServiceLogsParamsSchema.safeParse({ unit: 'agent-brain.service', grep: 'err' }).success
    ).toBe(false);

    const data = SysServiceLogsDataSchema.parse({
      unit: 'agent-brain.service',
      lines_requested: 20,
      line_count: 2,
      truncated: false,
      redacted: true,
      logs: '2026-12-12T20:00:00+0800 vps agent-brain[1]: Authorization: [REDACTED]\n',
    });
    expect(data.redacted).toBe(true);
    expect(data.line_count).toBe(2);
  });

  it('validates MessageDtoSchema with optional wake-up source markers', () => {
    const base = {
      id: 'msg_1',
      session_id: 'sess_main',
      role: 'user' as const,
      content: '检查状态',
      tool_calls: null,
      attachments: [],
      is_compacted: false,
      created_at: 1_700_000_000_000,
    };

    expect(MessageDtoSchema.parse(base).source).toBeUndefined();
    expect(MessageDtoSchema.parse({ ...base, source: 'user' }).source).toBe('user');
    expect(MessageDtoSchema.parse({ ...base, source: 'scheduled_task' }).source).toBe(
      'scheduled_task'
    );
    expect(MessageDtoSchema.parse({ ...base, source: 'heartbeat' }).source).toBe('heartbeat');
    expect(MessageSourceSchema.safeParse('unknown').success).toBe(false);
  });
});
