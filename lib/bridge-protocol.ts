// Pure helpers for the Wi-Fi bridge (see lib/bridge.ts): room ids, the link a
// QR code carries, and the rule that keeps connections on the local network.

/** A room id: 16 random bytes, base64url. It is the only secret in the QR code. */
const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;

export function isValidRoomId(id: string): boolean {
  return ROOM_ID.test(id);
}

export function createRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bridgeLink(origin: string, roomId: string): string {
  return `${origin}/?b=${roomId}`;
}

/** The room id in a scanned bridge link (…/?b=ROOM) from any copy of the site, or null. */
export function parseBridgeLink(text: string): string | null {
  try {
    const url = new URL(text.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const room = url.searchParams.get('b') ?? '';
    return isValidRoomId(room) ? room : null;
  } catch {
    return null;
  }
}

/**
 * True for addresses that only exist on the local network: mDNS names
 * (browsers hide real IPs behind random `.local` names), private and
 * link-local IPv4, and link-local or unique-local IPv6. Public addresses,
 * including global IPv6, are refused, so two devices on different networks
 * can't connect even when nothing in between would stop them.
 */
export function isLanAddress(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (a.endsWith('.local')) return true;

  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return (
      x === 10 ||
      (x === 172 && y >= 16 && y <= 31) ||
      (x === 192 && y === 168) ||
      (x === 169 && y === 254) ||
      x === 127
    );
  }

  if (a.includes(':')) {
    if (a === '::1') return true;
    return /^fe[89ab][0-9a-f]?:/.test(a) || /^f[cd][0-9a-f]{0,2}:/.test(a);
  }
  return false;
}

/** Removes every ICE candidate from an SDP that isn't a host candidate on the local network. */
export function lanOnlySdp(sdp: string): string {
  return sdp
    .split(/\r?\n/)
    .filter((line) => {
      if (!line.startsWith('a=candidate:')) return true;
      const parts = line.split(' ');
      const address = parts[4] ?? '';
      const type = parts[parts.indexOf('typ') + 1];
      return type === 'host' && isLanAddress(address);
    })
    .join('\r\n');
}

/** Control messages sent as JSON text over the data channel. Binary messages are file bytes. */
export type BridgeMessage =
  | { t: 'file'; id: string; name: string; size: number; type: string } // the next binary messages are this file
  | { t: 'done'; id: string } // all of the file's bytes have been sent
  | { t: 'got'; id: string } // the receiver has the whole file
  | { t: 'bye' };

export function parseBridgeMessage(text: string): BridgeMessage | null {
  try {
    const m = JSON.parse(text) as Record<string, unknown>;
    if (m.t === 'bye') return { t: 'bye' };
    if (typeof m.id !== 'string' || m.id.length > 64) return null;
    if (m.t === 'done' || m.t === 'got') return { t: m.t, id: m.id };
    if (
      m.t === 'file' &&
      typeof m.name === 'string' &&
      typeof m.type === 'string' &&
      typeof m.size === 'number' &&
      Number.isSafeInteger(m.size) &&
      m.size >= 0
    ) {
      return { t: 'file', id: m.id, name: m.name, size: m.size, type: m.type };
    }
  } catch {
    // not JSON
  }
  return null;
}

/** Bytes per data channel message: 64 KB, or less if the other browser can't take that much. */
export function chunkSize(maxMessageSize: number | null | undefined): number {
  const preferred = 64 * 1024;
  if (maxMessageSize === undefined || maxMessageSize === null) return 16 * 1024;
  if (!Number.isFinite(maxMessageSize) || maxMessageSize <= 0) return preferred;
  return Math.min(preferred, maxMessageSize);
}
