// End-to-end encryption for transfers, using the browser's Web Crypto API.
//
// The sender makes a random 256-bit AES-GCM key and encrypts everything before
// it leaves the device. The key travels only in the link's #fragment, which
// browsers never send to a server. The server stores the SHA-256 of the key
// so it can refuse to hand over (and use up) a transfer to someone without it.
//
// Format of an encrypted payload: 12-byte nonce, then the ciphertext with its
// 16-byte authentication tag.

const NONCE_BYTES = 12;

type Bytes = Uint8Array<ArrayBuffer>;

export type E2EKey = { key: CryptoKey; secret: string; hash: string };

export function e2eAvailable(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined';
}

function toBase64Url(bytes: Bytes): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Bytes {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sha256Hex(bytes: Bytes): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function importRaw(raw: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** A fresh key, its shareable secret (for the link) and its hash (for the server). */
export async function createKey(): Promise<E2EKey> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return { key: await importRaw(raw), secret: toBase64Url(raw), hash: await sha256Hex(raw) };
}

/** Rebuilds the key from the secret in a link. Throws if the secret is malformed. */
export async function keyFromSecret(secret: string): Promise<E2EKey> {
  const raw = fromBase64Url(secret);
  if (raw.length !== 32) throw new Error('This link is incomplete: the key is damaged.');
  return { key: await importRaw(raw), secret, hash: await sha256Hex(raw) };
}

export async function encryptBytes(key: CryptoKey, data: ArrayBuffer | Bytes): Promise<Bytes> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, data));
  const out = new Uint8Array(NONCE_BYTES + sealed.length);
  out.set(nonce);
  out.set(sealed, NONCE_BYTES);
  return out;
}

export async function decryptBytes(key: CryptoKey, payload: ArrayBuffer | Bytes): Promise<ArrayBuffer> {
  const bytes: Bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  if (bytes.length < NONCE_BYTES + 16) throw new Error('Encrypted data is damaged.');
  try {
    return await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(0, NONCE_BYTES) },
      key,
      bytes.subarray(NONCE_BYTES)
    );
  } catch {
    throw new Error('Could not decrypt: the link or key does not match this transfer.');
  }
}

export async function encryptText(key: CryptoKey, text: string): Promise<string> {
  return toBase64Url(await encryptBytes(key, new TextEncoder().encode(text)));
}

export async function decryptText(key: CryptoKey, payload: string): Promise<string> {
  return new TextDecoder().decode(await decryptBytes(key, fromBase64Url(payload)));
}

export async function encryptBlob(key: CryptoKey, blob: Blob): Promise<Blob> {
  const sealed = await encryptBytes(key, await blob.arrayBuffer());
  return new Blob([sealed], { type: 'application/octet-stream' });
}

export async function decryptBlob(key: CryptoKey, blob: Blob, type: string): Promise<Blob> {
  return new Blob([await decryptBytes(key, await blob.arrayBuffer())], { type });
}
