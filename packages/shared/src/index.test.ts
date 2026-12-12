import { describe, expect, it } from 'vitest';
import {
  OpsScheduledTaskCreateSchema,
  OpsScheduledTaskUpdateSchema,
  PetScheduledTaskCreateSchema,
  PetScheduledTaskUpdateSchema,
  ScheduledTaskLastStatusSchema,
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
});
