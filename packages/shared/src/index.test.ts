import { describe, expect, it } from 'vitest';
import {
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
});
