'use client';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Bridge, type BridgeStatus, type BridgeTransfer } from '@/lib/bridge';
import { bridgeLink, createRoomId, parseBridgeLink } from '@/lib/bridge-protocol';
import { formatBytes } from '@/lib/limits';
import { QrCode } from './QrCode';
import { QrScanner } from './QrScanner';
import { FileTile } from './SendSection';

/** A bridge QR code that arrived as a link (…/?b=ROOM) opened this page. */
export type IncomingBridge = { id: number; room: string };

type Phase = 'idle' | 'hosting' | 'scanning' | 'connecting' | 'connected' | 'ended';
type Row = BridgeTransfer & { url?: string };

export function BridgeSection({ active, incoming }: { active: boolean; incoming?: IncomingBridge | null }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [room, setRoom] = useState('');
  const [message, setMessage] = useState('');
  const [detail, setDetail] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [canScan, setCanScan] = useState(false);
  const [dragging, setDragging] = useState(false);
  const bridgeRef = useRef<Bridge | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;

  useEffect(() => setCanScan(Boolean(navigator.mediaDevices?.getUserMedia)), []);

  // Fetch the code that connects the devices as soon as this tab is opened,
  // so "Show QR code" and scanning don't wait for it.
  useEffect(() => {
    if (active) void import('@supabase/supabase-js').catch(() => {});
  }, [active]);

  // Leaving the tab turns the camera off; a connection stays up.
  useEffect(() => {
    if (!active && phase === 'scanning') setPhase('idle');
  }, [active, phase]);

  // Close the connection and free received files when the page goes away.
  useEffect(() => {
    const end = () => bridgeRef.current?.close();
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('pagehide', end);
      end();
      rowsRef.current.forEach((r) => r.url && URL.revokeObjectURL(r.url));
    };
  }, []);

  // Keep the screen on while connecting or connected: a locked phone drops the connection.
  useEffect(() => {
    if (phase !== 'hosting' && phase !== 'connecting' && phase !== 'connected') return;
    type WakeLock = { release: () => Promise<void> };
    const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<WakeLock> } }).wakeLock;
    if (!wl) return;
    let lock: WakeLock | null = null;
    let stopped = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      wl.request('screen')
        .then((l) => {
          if (stopped) void l.release().catch(() => {});
          else lock = l;
        })
        .catch(() => {});
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', acquire);
      lock?.release().catch(() => {});
    };
  }, [phase]);

  const onTransfer = useCallback((t: BridgeTransfer) => {
    // Made here, not in the updater, which React may run twice.
    const newUrl = t.blob ? URL.createObjectURL(t.blob) : undefined;
    setRows((prev) => {
      const i = prev.findIndex((r) => r.id === t.id && r.direction === t.direction);
      const old = i >= 0 ? prev[i] : undefined;
      const url = old?.url ?? newUrl;
      const row: Row = { ...t, blob: t.blob ?? old?.blob, url };
      if (i < 0) return [row, ...prev];
      const next = prev.slice();
      next[i] = row;
      return next;
    });
  }, []);

  const onStatus = useCallback((status: BridgeStatus, msg?: string, info?: string) => {
    if (status === 'connecting') setPhase('connecting');
    else if (status === 'connected') {
      setPhase('connected');
      if (navigator.vibrate) navigator.vibrate(30);
    } else if (status === 'closed' || status === 'failed') {
      bridgeRef.current = null;
      setMessage(msg ?? '');
      setDetail(info ?? '');
      setPhase(msg || rowsRef.current.length ? 'ended' : 'idle');
    }
  }, []);

  const clearRows = () => {
    rowsRef.current.forEach((r) => r.url && URL.revokeObjectURL(r.url));
    setRows([]);
  };

  const host = () => {
    bridgeRef.current?.close();
    clearRows();
    setMessage('');
    setDetail('');
    const id = createRoomId();
    setRoom(id);
    setPhase('hosting');
    bridgeRef.current = Bridge.host(id, { onStatus, onTransfer });
  };

  const join = useCallback(
    (id: string) => {
      bridgeRef.current?.close();
      rowsRef.current.forEach((r) => r.url && URL.revokeObjectURL(r.url));
      setRows([]);
      setMessage('');
      setDetail('');
      setPhase('connecting');
      bridgeRef.current = Bridge.join(id, { onStatus, onTransfer });
    },
    [onStatus, onTransfer]
  );

  // A bridge link or QR code opened this page: connect straight away.
  useEffect(() => {
    if (incoming) join(incoming.room);
  }, [incoming, join]);

  const handleScan = useCallback(
    (text: string) => {
      const id = parseBridgeLink(text);
      if (id) return join(id);
      setMessage("That QR code isn't a Copify Wi-Fi code. Show one with “Show QR code” on the other device.");
      setPhase('ended');
    },
    [join]
  );
  const closeScanner = useCallback(() => setPhase('idle'), []);

  const disconnect = () => {
    bridgeRef.current?.close();
    bridgeRef.current = null;
    setMessage('');
    setDetail('');
    setPhase(rowsRef.current.length ? 'ended' : 'idle');
  };

  const startOver = () => {
    clearRows();
    setMessage('');
    setDetail('');
    setPhase('idle');
  };

  const sendFiles = (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (files.length && bridgeRef.current?.isOpen) bridgeRef.current.sendFiles(files);
  };

  const received = rows.filter((r) => r.direction === 'in' && r.status === 'received' && r.url);

  const saveAll = async () => {
    for (const r of received) {
      const a = document.createElement('a');
      a.href = r.url!;
      a.download = r.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise((res) => setTimeout(res, 350)); // browsers drop rapid back-to-back downloads
    }
  };

  if (phase === 'scanning') return <QrScanner onResult={handleScan} onClose={closeScanner} closeLabel="Cancel" />;

  if (phase === 'hosting') {
    return (
      <div className="stack center enter" key="hosting" style={{ gap: 14, paddingTop: 4 }}>
        <p className="eyebrow">Scan on your other device</p>
        <div className="qr-block">
          <QrCode value={bridgeLink(window.location.origin, room)} size={176} label="QR code to connect over Wi-Fi" />
        </div>
        <p className="hint code-how">
          Open Copify there, go to Wi-Fi and tap Scan, or use the camera app. Both devices need to be on the same Wi-Fi.
        </p>
        <p className="hint bridge-wait">
          <span className="bridge-pulse" aria-hidden /> Waiting for the other device…
        </p>
        <button className="link" onClick={disconnect}>
          Cancel
        </button>
      </div>
    );
  }

  if (phase === 'connecting') {
    return (
      <div className="stack center enter" key="connecting" style={{ gap: 16, paddingTop: 24 }}>
        <span className="spinner" aria-hidden />
        <div>
          <p className="title">Connecting over Wi-Fi…</p>
          <p className="hint" style={{ marginTop: 6 }}>
            Keep both screens on.
          </p>
        </div>
        <button className="link" onClick={disconnect}>
          Cancel
        </button>
      </div>
    );
  }

  const list = rows.length > 0 && (
    <div className="file-list file-list--result bridge-list">
      {rows.map((r) => (
        <TransferRow key={`${r.direction}-${r.id}`} row={r} />
      ))}
    </div>
  );

  if (phase === 'connected') {
    return (
      <div
        className={`stack enter${dragging ? ' bridge-drop--active' : ''}`}
        key="connected"
        style={{ gap: 14 }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          sendFiles(e.dataTransfer.files);
        }}
      >
        <div className="row-between">
          <p className="eyebrow bridge-live">
            <span className="bridge-dot" aria-hidden /> Connected over Wi-Fi
          </p>
          <button className="link" onClick={disconnect}>
            Disconnect
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            sendFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {rows.length === 0 ? (
          <div className="dropzone">
            <button type="button" className="dropzone-empty" onClick={() => fileInputRef.current?.click()}>
              <span className="dropzone-icon" aria-hidden>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M8 12V3M4 7l4-4 4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span className="dropzone-title">Send files</span>
              <span className="dropzone-sub">Any type, any size · files from the other device show up here</span>
            </button>
          </div>
        ) : (
          <>
            {list}
            <div className="btn-row">
              <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                Send files
              </button>
              {received.length > 1 && (
                <button className="btn btn-ghost" onClick={saveAll}>
                  Save all {received.length}
                </button>
              )}
            </div>
          </>
        )}
        <p className="hint" style={{ textAlign: 'center' }}>
          Files go straight between your devices, never through the internet.
        </p>
      </div>
    );
  }

  if (phase === 'ended') {
    return (
      <div className="stack center enter" key="ended" style={{ gap: 14, paddingTop: 8 }}>
        <div>
          <p className="title">{message ? (rows.length ? 'Disconnected' : "Couldn't connect") : 'Disconnected'}</p>
          {message && (
            <p role="alert" className="hint" style={{ marginTop: 6 }}>
              {message}
            </p>
          )}
          {detail && <p className="bridge-detail">{detail}</p>}
        </div>
        {list}
        {received.length > 1 && (
          <button className="btn btn-ghost" onClick={saveAll}>
            Save all {received.length}
          </button>
        )}
        <button className="btn btn-primary" onClick={startOver}>
          Connect again
        </button>
      </div>
    );
  }

  // idle
  return (
    <div className="stack center enter" key="idle" style={{ gap: 14, paddingTop: 8 }}>
      <span className="bridge-icon" aria-hidden>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
          <path
            d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 15.9a5 5 0 0 1 6.8 0"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle cx="12" cy="19.2" r="1.3" fill="currentColor" />
        </svg>
      </span>
      <div>
        <p className="title">Connect two devices on one Wi-Fi</p>
        <p className="hint" style={{ marginTop: 6 }}>
          Send files both ways, straight between them. Nothing is uploaded and there&apos;s no size limit.
        </p>
      </div>
      <button className="btn btn-primary" onClick={host}>
        Show QR code
      </button>
      {canScan && (
        <button className="btn btn-ghost" style={{ marginTop: -4 }} onClick={() => setPhase('scanning')}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path
              d="M1.5 5V3a1.5 1.5 0 0 1 1.5-1.5h2M11 1.5h2A1.5 1.5 0 0 1 14.5 3v2M14.5 11v2a1.5 1.5 0 0 1-1.5 1.5h-2M5 14.5H3A1.5 1.5 0 0 1 1.5 13v-2M4.5 8h7"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
          Scan QR code
        </button>
      )}
      <p className="hint">Show the QR code on one device, scan it on the other.</p>
    </div>
  );
}

function TransferRow({ row }: { row: Row }) {
  const pct = Math.floor((row.done / Math.max(1, row.size)) * 100);
  const moving = row.status === 'sending' || row.status === 'receiving';
  let status: React.ReactNode;
  if (row.status === 'received' && row.url) {
    status = (
      <a className="link" href={row.url} download={row.name}>
        Save
      </a>
    );
  } else {
    status = (
      <span className={`hint bridge-status${row.status === 'failed' ? ' bridge-status--failed' : ''}`}>
        {
          {
            queued: 'Waiting',
            sending: `↑ ${pct}%`,
            sent: '↑ Sent',
            delivered: '↑ Delivered',
            receiving: `↓ ${pct}%`,
            received: '↓ Received',
            failed: 'Failed',
          }[row.status]
        }
      </span>
    );
  }

  return (
    <div className="bridge-row">
      <div className="file-row">
        <FileTile name={row.name} size={row.size} />
        {status}
      </div>
      {moving && (
        <div
          className="upload-track"
          role="progressbar"
          aria-label={`${row.direction === 'out' ? 'Sending' : 'Receiving'} ${row.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          title={`${formatBytes(row.done)} of ${formatBytes(row.size)}`}
        >
          <div className="upload-bar" style={{ transform: `scaleX(${Math.min(1, row.done / Math.max(1, row.size))})` } as CSSProperties} />
        </div>
      )}
    </div>
  );
}
