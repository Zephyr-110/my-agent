import crypto from 'node:crypto';
import {
  type HmacTokenPayload,
  HmacTokenPayloadSchema,
  type UdsAction,
  canonicalJson,
} from '@my-agent/shared';

export function computeParamsSha256(params: Record<string, unknown>): string {
  const canonical = canonicalJson(params);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function hmacSecretFingerprint(secret: string): string {
  return crypto.createHash('sha256').update(secret.trim(), 'utf8').digest('hex').slice(0, 8);
}

export function signApprovalToken(input: {
  secret: string;
  reqId: string;
  action: UdsAction;
  params: Record<string, unknown>;
  ttlSec?: number;
  exp?: number;
  nonce?: string;
}): { token: string; payload: HmacTokenPayload } {
  const ttlSec = input.ttlSec ?? 60;
  const payload: HmacTokenPayload = {
    req_id: input.reqId,
    action: input.action,
    params_sha256: computeParamsSha256(input.params),
    exp: input.exp ?? Math.floor(Date.now() / 1000) + ttlSec,
    nonce: input.nonce ?? crypto.randomBytes(12).toString('hex'),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', input.secret)
    .update(payloadB64, 'utf8')
    .digest('base64url');

  return {
    token: `${payloadB64}.${sigB64}`,
    payload,
  };
}

export function verifyApprovalToken(input: {
  secret: string;
  token: string;
  expectedAction: UdsAction;
  params: Record<string, unknown>;
}): { ok: true; payload: HmacTokenPayload } | { ok: false; error: string } {
  const parts = input.token.split('.');
  if (parts.length !== 2) {
    return { ok: false, error: 'Malformed token format' };
  }
  const [payloadB64, sigB64] = parts as [string, string];

  const expectedSig = crypto
    .createHmac('sha256', input.secret)
    .update(payloadB64, 'utf8')
    .digest();
  const actualSig = Buffer.from(sigB64, 'base64url');

  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    return { ok: false, error: 'Invalid HMAC signature' };
  }

  let parsedPayload: HmacTokenPayload;
  try {
    const raw = Buffer.from(payloadB64, 'base64url').toString('utf8');
    parsedPayload = HmacTokenPayloadSchema.parse(JSON.parse(raw));
  } catch {
    return { ok: false, error: 'Invalid token payload' };
  }

  if (parsedPayload.exp <= Math.floor(Date.now() / 1000)) {
    return { ok: false, error: 'Token expired' };
  }
  if (parsedPayload.action !== input.expectedAction) {
    return { ok: false, error: 'Action mismatch' };
  }
  if (parsedPayload.params_sha256 !== computeParamsSha256(input.params)) {
    return { ok: false, error: 'params_sha256 mismatch' };
  }

  return { ok: true, payload: parsedPayload };
}
