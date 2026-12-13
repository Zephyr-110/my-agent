import crypto from 'node:crypto';
import type { AgentDatabase } from '../memory/db.js';

interface PendingChallenge {
  challenge: string;
  kind: 'register' | 'login';
  rpId: string;
  origin: string;
  expiresAt: number;
}

const CHALLENGE_TTL_MS = 2 * 60 * 1000;
export const MAX_PENDING_CHALLENGES = 256;

export class PasskeyOriginError extends Error {
  constructor(message = 'Origin not allowed') {
    super(message);
    this.name = 'PasskeyOriginError';
  }
}

/**
 * Zero-dependency WebAuthn / Passkey verification service using Node built-in `node:crypto`.
 * Supports standard ES256 (ECDSA P-256) and RS256 SPKI public keys from `response.getPublicKey()`.
 */
export class PasskeyService {
  private readonly challenges = new Map<string, PendingChallenge>();
  private readonly maxChallenges: number;
  private readonly allowedOrigins: ReadonlySet<string> | null;

  constructor(
    private readonly db: AgentDatabase,
    opts: { maxChallenges?: number; allowedOrigins?: ReadonlySet<string> } = {}
  ) {
    this.maxChallenges = Math.max(1, opts.maxChallenges ?? MAX_PENDING_CHALLENGES);
    this.allowedOrigins = opts.allowedOrigins ?? null;
  }

  pendingChallengeCount(): number {
    return this.challenges.size;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [key, item] of this.challenges.entries()) {
      if (item.expiresAt <= now) this.challenges.delete(key);
    }
  }

  private storeChallenge(entry: PendingChallenge): void {
    this.pruneExpired();
    while (this.challenges.size >= this.maxChallenges) {
      const oldestKey = this.challenges.keys().next().value;
      if (oldestKey === undefined) break;
      this.challenges.delete(oldestKey);
    }
    this.challenges.set(entry.challenge, entry);
  }

  private resolveRp(requestOrigin: string): { rpId: string; origin: string } {
    const trimmed = requestOrigin.trim();
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new PasskeyOriginError('Invalid Origin');
    }
    if (parsed.origin === 'null' || parsed.origin !== trimmed) {
      throw new PasskeyOriginError('Origin not allowed');
    }
    if (this.allowedOrigins && !this.allowedOrigins.has(parsed.origin)) {
      throw new PasskeyOriginError('Origin not allowed');
    }
    return { rpId: parsed.hostname, origin: parsed.origin };
  }

  createRegistrationOptions(requestOrigin: string) {
    const { rpId, origin } = this.resolveRp(requestOrigin);
    const challenge = crypto.randomBytes(32).toString('base64url');
    this.storeChallenge({
      challenge,
      kind: 'register',
      rpId,
      origin,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });

    const existing = this.db.listPasskeys();
    return {
      challenge,
      rp: { name: 'My Agent Console', id: rpId },
      user: {
        id: Buffer.from('my-agent-owner', 'utf8').toString('base64url'),
        name: 'owner',
        displayName: 'Personal Agent Owner',
      },
      pubKeyCredParams: [
        { type: 'public-key' as const, alg: -7 }, // ES256 (P-256)
        { type: 'public-key' as const, alg: -257 }, // RS256
      ],
      timeout: 120_000,
      attestation: 'none' as const,
      authenticatorSelection: {
        residentKey: 'preferred' as const,
        userVerification: 'preferred' as const,
      },
      excludeCredentials: existing.map((c) => ({
        id: c.credential_id,
        type: 'public-key' as const,
      })),
    };
  }

  verifyRegistration(input: {
    credentialId: string;
    label?: string;
    clientDataJSON: string; // base64url
    publicKeySpki: string; // base64url SPKI DER from response.getPublicKey()
    transports?: string[];
  }): { credential_id: string; label: string } {
    this.pruneExpired();
    const clientData = this.parseAndConsumeChallenge(input.clientDataJSON, 'webauthn.create', 'register');

    // Validate SPKI public key is genuinely parseable by Node crypto
    const spkiBuf = Buffer.from(input.publicKeySpki, 'base64url');
    const keyObj = crypto.createPublicKey({ key: spkiBuf, format: 'der', type: 'spki' });
    if (keyObj.asymmetricKeyType !== 'ec' && keyObj.asymmetricKeyType !== 'rsa') {
      throw new Error(`Unsupported Passkey algorithm: ${keyObj.asymmetricKeyType}`);
    }

    const label = (input.label || `Passkey (${clientData.rpId})`).trim().slice(0, 64);
    this.db.addPasskey({
      credentialId: input.credentialId,
      label,
      publicKeySpkiB64: input.publicKeySpki,
      transports: input.transports,
    });

    return { credential_id: input.credentialId, label };
  }

  createLoginOptions(requestOrigin: string) {
    const { rpId, origin } = this.resolveRp(requestOrigin);
    const creds = this.db.listPasskeys();
    if (creds.length === 0) {
      throw new Error('NO_PASSKEYS_ENROLLED');
    }

    const challenge = crypto.randomBytes(32).toString('base64url');
    this.storeChallenge({
      challenge,
      kind: 'login',
      rpId,
      origin,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });

    return {
      challenge,
      rpId,
      timeout: 120_000,
      userVerification: 'preferred' as const,
      allowCredentials: creds.map((c) => ({
        id: c.credential_id,
        type: 'public-key' as const,
        ...(c.transports.length > 0 ? { transports: c.transports } : {}),
      })),
    };
  }

  verifyLogin(input: {
    credentialId: string;
    clientDataJSON: string; // base64url
    authenticatorData: string; // base64url
    signature: string; // base64url
  }): { credential_id: string; label: string } {
    this.pruneExpired();
    const pending = this.parseAndConsumeChallenge(input.clientDataJSON, 'webauthn.get', 'login');

    const stored = this.db.getPasskey(input.credentialId);
    if (!stored) {
      throw new Error('Unknown Passkey credential');
    }

    const authDataBuf = Buffer.from(input.authenticatorData, 'base64url');
    if (authDataBuf.length < 37) {
      throw new Error('Malformed authenticatorData');
    }

    // Check rpIdHash (bytes 0..32)
    const rpIdHash = authDataBuf.subarray(0, 32);
    const expectedRpHash = crypto.createHash('sha256').update(pending.rpId, 'utf8').digest();
    if (!crypto.timingSafeEqual(rpIdHash, expectedRpHash)) {
      throw new Error('WebAuthn rpIdHash mismatch');
    }

    // Check UP (User Present) flag bit 0x01 at byte 32
    const flags = authDataBuf[32]!;
    if ((flags & 0x01) === 0) {
      throw new Error('WebAuthn User Present (UP) flag not set');
    }

    // Check signCount monotonicity (bytes 33..37 big-endian uint32)
    const signCount = authDataBuf.readUInt32BE(33);
    if (signCount > 0 && signCount <= stored.sign_count) {
      throw new Error('WebAuthn signCount rollback detected (possible cloned authenticator)');
    }

    // Verify signature over authenticatorData || sha256(clientDataJSON)
    const clientDataBuf = Buffer.from(input.clientDataJSON, 'base64url');
    const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest();
    const signedPayload = Buffer.concat([authDataBuf, clientDataHash]);

    const pubKey = crypto.createPublicKey({
      key: Buffer.from(stored.public_key_spki_b64, 'base64url'),
      format: 'der',
      type: 'spki',
    });

    const sigBuf = Buffer.from(input.signature, 'base64url');
    const valid = crypto.verify('sha256', signedPayload, pubKey, sigBuf);
    if (!valid) {
      throw new Error('WebAuthn signature verification failed');
    }

    this.db.touchPasskeySignCount(stored.credential_id, signCount);
    return { credential_id: stored.credential_id, label: stored.label };
  }

  private parseAndConsumeChallenge(
    clientDataB64: string,
    expectedType: 'webauthn.create' | 'webauthn.get',
    expectedKind: 'register' | 'login'
  ): PendingChallenge {
    const raw = Buffer.from(clientDataB64, 'base64url').toString('utf8');
    let parsed: { type?: string; challenge?: string; origin?: string };
    try {
      parsed = JSON.parse(raw) as { type?: string; challenge?: string; origin?: string };
    } catch {
      throw new Error('Invalid clientDataJSON');
    }

    if (parsed.type !== expectedType) {
      throw new Error(`Unexpected WebAuthn type: ${parsed.type}`);
    }
    if (!parsed.challenge) {
      throw new Error('Missing WebAuthn challenge');
    }

    const pending = this.challenges.get(parsed.challenge);
    this.challenges.delete(parsed.challenge); // strict one-time use!

    if (!pending || pending.kind !== expectedKind || pending.expiresAt <= Date.now()) {
      throw new Error('Invalid or expired WebAuthn challenge');
    }
    if (parsed.origin !== pending.origin) {
      throw new Error(`WebAuthn origin mismatch: expected ${pending.origin}, got ${parsed.origin}`);
    }
    return pending;
  }
}
