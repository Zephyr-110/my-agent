import { z } from 'zod';
import {
  WsApprovalCreatedEventSchema,
  WsChatDeltaEventSchema,
  WsChatSystemNoticeEventSchema,
  WsChatToolCallEventSchema,
  WsPongEventSchema,
  WsTaskStatusEventSchema,
} from './core/ws.js';
import {
  WsOpsMetricsEventSchema,
  WsOpsShellOutputEventSchema,
} from './ops/ws.js';
import { WsPetDraftSubmittedEventSchema } from './pet/ws.js';

export * from './core/ws.js';
export * from './ops/ws.js';
export * from './pet/ws.js';

export const WsServerEventSchema = z.discriminatedUnion('type', [
  WsChatDeltaEventSchema,
  WsChatSystemNoticeEventSchema,
  WsChatToolCallEventSchema,
  WsTaskStatusEventSchema,
  WsApprovalCreatedEventSchema,
  WsOpsShellOutputEventSchema,
  WsOpsMetricsEventSchema,
  WsPetDraftSubmittedEventSchema,
  WsPongEventSchema,
]);
export type WsServerEvent = z.infer<typeof WsServerEventSchema>;

export const WsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('subscribe_ops'), enabled: z.boolean() }),
]);
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
