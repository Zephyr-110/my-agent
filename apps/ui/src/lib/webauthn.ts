import { platform } from '../platform/index.ts';
import { api } from './api';

export function isPasskeySupported(): boolean {
  return (
    platform.allowsPasskeys &&
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator.credentials?.create === 'function'
  );
}

function base64UrlToBuffer(b64url: string): ArrayBuffer {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function registerPasskey(label: string): Promise<{ credential_id: string; label: string }> {
  if (!isPasskeySupported()) {
    throw new Error('当前浏览器或上下文不支持 WebAuthn Passkey（需要 HTTPS 或 localhost）');
  }
  const opts = await api.passkeyRegisterOptions();
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: base64UrlToBuffer(opts.challenge),
      rp: opts.rp,
      user: {
        id: base64UrlToBuffer(opts.user.id),
        name: opts.user.name,
        displayName: opts.user.displayName,
      },
      pubKeyCredParams: opts.pubKeyCredParams,
      timeout: opts.timeout,
      attestation: opts.attestation,
      authenticatorSelection: opts.authenticatorSelection,
      excludeCredentials: opts.excludeCredentials.map((c) => ({
        id: base64UrlToBuffer(c.id),
        type: 'public-key',
      })),
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('已取消 Passkey 注册');
  }

  const response = credential.response as AuthenticatorAttestationResponse;
  const spki = response.getPublicKey?.();
  if (!spki) {
    throw new Error('浏览器未返回 SPKI 公钥（请使用现代 Chromium / Safari / Firefox）');
  }

  return api.passkeyRegisterVerify({
    credentialId: bufferToBase64Url(credential.rawId),
    label: label.trim() || 'My Passkey',
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    publicKeySpki: bufferToBase64Url(spki),
    transports: response.getTransports?.() ?? [],
  });
}

export async function loginWithPasskey(): Promise<{ session_token: string; credential_id: string }> {
  if (!isPasskeySupported()) {
    throw new Error('当前浏览器不支持 WebAuthn Passkey');
  }
  const opts = await api.passkeyLoginOptions();
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToBuffer(opts.challenge),
      rpId: opts.rpId,
      timeout: opts.timeout,
      userVerification: opts.userVerification,
      allowCredentials: opts.allowCredentials.map((c) => ({
        id: base64UrlToBuffer(c.id),
        type: 'public-key',
      })),
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('已取消 Passkey 验证');
  }

  const response = credential.response as AuthenticatorAssertionResponse;
  return api.passkeyLoginVerify({
    credentialId: bufferToBase64Url(credential.rawId),
    clientDataJSON: bufferToBase64Url(response.clientDataJSON),
    authenticatorData: bufferToBase64Url(response.authenticatorData),
    signature: bufferToBase64Url(response.signature),
  });
}
