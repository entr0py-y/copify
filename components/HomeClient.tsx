'use client';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { SendSection, type SharedPayload } from './SendSection';
import { ReceiveSection, type IncomingLink } from './ReceiveSection';
import { BridgeSection, type IncomingBridge } from './BridgeSection';
import { Segmented } from './Segmented';
import { isValidCodeFormat } from '@/lib/code-generator';
import { isValidRoomId } from '@/lib/bridge-protocol';

type Tab = 'send' | 'receive' | 'wifi';

const TABS = [
  { value: 'send', label: 'Send' },
  { value: 'receive', label: 'Receive' },
  { value: 'wifi', label: 'Wi-Fi' },
] as const;

/** Reads files and text that the service worker saved from a share (see public/sw.js). */
async function readSharedFromCache(): Promise<Omit<SharedPayload, 'id'> | null> {
  if (!('caches' in window)) return null;
  const cache = await caches.open('copify-share');
  const meta = await cache.match('/shared/meta');
  if (!meta) return null;
  const { text, count } = (await meta.json()) as { text?: string; count: number };
  const files: File[] = [];
  for (let i = 0; i < count; i++) {
    const res = await cache.match(`/shared/${i}`);
    if (!res) continue;
    const name = decodeURIComponent(res.headers.get('X-Name') ?? `shared-${i + 1}`);
    const blob = await res.blob();
    files.push(new File([blob], name, { type: blob.type }));
  }
  await caches.delete('copify-share');
  return { text: text || undefined, files };
}

export function HomeClient() {
  const [tab, setTab] = useState<Tab>('send');
  const [incoming, setIncoming] = useState<IncomingLink | null>(null);
  const [shared, setShared] = useState<SharedPayload | null>(null);
  const [bridge, setBridge] = useState<IncomingBridge | null>(null);

  const openBridge = useCallback((room: string) => {
    setTab('wifi');
    setBridge({ id: Date.now(), room });
  }, []);

  // Links, QR codes and shares arrive as URL parameters. Act on them once,
  // then clear the address bar so a reload doesn't repeat them.
  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('c')?.toUpperCase() ?? '';
    const secret = new URLSearchParams(url.hash.slice(1)).get('k');
    const sharedText = url.searchParams.get('text');
    const fromShare = url.searchParams.has('share');
    const room = url.searchParams.get('b') ?? '';
    if (!code && !sharedText && !fromShare && !room) return;
    window.history.replaceState(null, '', '/');

    if (room && isValidRoomId(room)) {
      openBridge(room);
    } else if (code && isValidCodeFormat(code)) {
      setTab('receive');
      setIncoming({ id: Date.now(), code, secret });
    } else if (fromShare) {
      readSharedFromCache()
        .then((payload) => payload && setShared({ id: Date.now(), ...payload }))
        .catch(() => {});
    } else if (sharedText) {
      setShared({ id: Date.now(), text: sharedText });
    }
  }, [openBridge]);

  return (
    <section className="card rise" style={{ '--d': '160ms' } as CSSProperties} aria-label="Copify">
      <Segmented options={TABS} value={tab} onChange={setTab} label="Send or receive" />

      {/* Both stay mounted so switching tabs never loses a code or a result. */}
      <div className="pane" hidden={tab !== 'send'}>
        <SendSection shared={shared} />
      </div>
      <div className="pane" hidden={tab !== 'receive'}>
        <ReceiveSection active={tab === 'receive'} incoming={incoming} onBridgeLink={openBridge} />
      </div>
      <div className="pane" hidden={tab !== 'wifi'}>
        <BridgeSection active={tab === 'wifi'} incoming={bridge} />
      </div>
    </section>
  );
}
