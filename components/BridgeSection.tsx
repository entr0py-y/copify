'use client';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Bridge, type BridgeStatus, type BridgeTransfer } from '@/lib/bridge';
import { bridgeLink, createRoomId, parseBridgeLink } from '@/lib/bridge-protocol';
import { formatBytes } from '@/lib/limits';
import { toPngBlob } from '@/lib/image-prep';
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
  const [previewId, setPreviewId] = useState<string | null>(null);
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
    const blob = t.blob && withMediaType(t.blob, t.name);
    const newUrl = blob ? URL.createObjectURL(blob) : undefined;
    setRows((prev) => {
      const i = prev.findIndex((r) => r.id === t.id && r.direction === t.direction);
      const old = i >= 0 ? prev[i] : undefined;
      const url = old?.url ?? newUrl;
      const row: Row = { ...t, blob: blob ?? old?.blob, url };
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

  const previewRow = rows.find((r) => r.direction === 'in' && r.id === previewId && r.url && r.blob);
  const preview = previewRow && <MediaPreview row={previewRow} onClose={() => setPreviewId(null)} />;

  const list = rows.length > 0 && (
    <div className="file-list file-list--result bridge-list">
      {rows.map((r) => (
        <TransferRow key={`${r.direction}-${r.id}`} row={r} onPreview={() => setPreviewId(r.id)} />
      ))}
      {preview}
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

function TransferRow({ row, onPreview }: { row: Row; onPreview: () => void }) {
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
        {row.status === 'received' && row.url && row.blob && mediaKind(row.blob.type) ? (
          <button type="button" className="file-tile file-tile--button" onClick={onPreview} aria-label={`Preview ${row.name}`}>
            <MediaThumb kind={mediaKind(row.blob.type)!} url={row.url} />
            <span className="file-meta">
              <span className="file-name">{row.name}</span>
              <span className="hint">{formatBytes(row.size)} · tap to preview</span>
            </span>
          </button>
        ) : (
          <FileTile name={row.name} size={row.size} />
        )}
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

// ── Previews of received photos, videos and audio ─────────

type MediaKind = 'image' | 'video' | 'audio';

/** Types for files the sender's browser didn't label, by extension. */
const MEDIA_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', weba: 'audio/webm',
};

function mediaKind(type: string): MediaKind | null {
  const kind = type.split('/')[0];
  return kind === 'image' || kind === 'video' || kind === 'audio' ? kind : null;
}

/** Gives an unlabelled photo, video or song its type, so it previews and plays everywhere. */
function withMediaType(blob: Blob, name: string): Blob {
  if (mediaKind(blob.type)) return blob;
  const type = MEDIA_TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()];
  return type ? new Blob([blob], { type }) : blob;
}

function MediaThumb({ kind, url }: { kind: MediaKind; url: string }) {
  return (
    <span className="file-badge media-thumb" aria-hidden>
      {kind === 'image' && (
        // eslint-disable-next-line @next/next/no-img-element -- local blob URL
        <img src={url} alt="" />
      )}
      {kind === 'video' && (
        <>
          <video src={`${url}#t=0.1`} muted playsInline preload="metadata" />
          <span className="thumb-play" />
        </>
      )}
      {kind === 'audio' && (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
          <path d="M9 18V5l11-2v13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="6" cy="18" r="3" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="17" cy="16" r="3" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      )}
    </span>
  );
}

function MediaPreview({ row, onClose }: { row: Row; onClose: () => void }) {
  const blob = row.blob!;
  const url = row.url!;
  const kind = mediaKind(blob.type)!;
  const [notice, setNotice] = useState('');
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 1800);
    return () => clearTimeout(t);
  }, [notice]);

  // Browsers put images on the clipboard as PNG; most can't hold videos or audio at all.
  const canCopy =
    typeof ClipboardItem !== 'undefined' &&
    (kind === 'image' || (typeof ClipboardItem.supports === 'function' && ClipboardItem.supports(blob.type)));
  const file = new File([blob], row.name, { type: blob.type });
  const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });

  const copy = async () => {
    try {
      // Pass a promise so Safari keeps the tap while the PNG is made.
      const item = kind === 'image' ? { 'image/png': toPngBlob(blob) } : { [blob.type]: blob };
      await navigator.clipboard.write([new ClipboardItem(item)]);
      setNotice('Copied');
    } catch {
      setNotice(canShare ? 'Copy failed: try Share' : 'Copy failed: use Save');
    }
  };

  const share = async () => {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') setNotice('Sharing failed: use Save');
    }
  };

  return createPortal(
    <div className="media-preview" role="dialog" aria-modal="true" aria-label={row.name} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="media-preview-card enter">
        <div className="row-between media-preview-head">
          <span className="file-name">{row.name}</span>
          <button ref={closeRef} className="link" onClick={onClose}>
            Close
          </button>
        </div>
        {kind === 'image' && (
          // eslint-disable-next-line @next/next/no-img-element -- local blob URL
          <img className="media-preview-img" src={url} alt={row.name} />
        )}
        {kind === 'video' && <video className="media-preview-img" src={url} controls autoPlay playsInline />}
        {kind === 'audio' && <audio className="media-preview-audio" src={url} controls autoPlay />}
        <div className="btn-row">
          {canCopy && (
            <button className="btn btn-primary" onClick={copy}>
              <span key={notice || 'copy'} className="enter">
                {notice || 'Copy'}
              </span>
            </button>
          )}
          <a className={`btn ${canCopy ? 'btn-ghost' : 'btn-primary'}`} href={url} download={row.name}>
            Save
          </a>
          {canShare && (
            <button className="btn btn-ghost" onClick={share}>
              Share
            </button>
          )}
        </div>
        {!canCopy && (
          <p className="hint media-preview-note" role="status">
            {notice ||
              `Browsers can't copy ${kind === 'video' ? 'videos' : 'audio'} to the clipboard. ${
                canShare ? 'Use Share, then Copy.' : 'Save it instead.'
              }`}
          </p>
        )}
      </div>
    </div>,
    document.body
  );
}
