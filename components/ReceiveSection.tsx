'use client';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { toPngBlob } from '@/lib/image-prep';
import { MEDIA_EXTENSIONS, PARALLEL_PARTS, formatBytes, isAllowedMediaType, isVideoType } from '@/lib/limits';
import { CODE_LENGTHS } from '@/lib/code-generator';
import { decryptBlob, decryptText, keyFromSecret, type E2EKey } from '@/lib/e2e';
import type { ClaimResponse } from '@/lib/transfer-types';
import { FileTile } from './SendSection';
import { useKeyboardDock } from '@/hooks/useKeyboardDock';
import { downloadBlob } from '@/lib/download';
import { parseCopifyLink } from '@/lib/qr-link';
import { parseBridgeLink } from '@/lib/bridge-protocol';
import { QrScanner } from './QrScanner';

/** A code (and maybe an encryption key) that arrived through a link or QR code. */
export type IncomingLink = { id: number; code: string; secret: string | null };

type ReceivedFile = { blob: Blob; url: string; name: string };

type Result =
  | { kind: 'text'; text: string; encrypted: boolean }
  | { kind: 'image' | 'file'; files: ReceivedFile[]; encrypted: boolean };

const isCompleteLength = (code: string) => (CODE_LENGTHS as readonly number[]).includes(code.length);

export function ReceiveSection({
  active = true,
  incoming,
  onBridgeLink,
}: {
  active?: boolean;
  incoming?: IncomingLink | null;
  /** A Wi-Fi bridge QR code was scanned here: hand it to the Wi-Fi tab. */
  onBridgeLink?: (room: string) => void;
}) {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  // Bytes received so far, out of all the bytes this transfer sends (encrypted sizes included).
  const [progress, setProgress] = useState<{ received: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const [scanning, setScanning] = useState(false);
  const [canScan, setCanScan] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The code as currently typed, so answers for an older, shorter code can be ignored.
  const typedRef = useRef('');
  const onBridgeLinkRef = useRef(onBridgeLink);
  onBridgeLinkRef.current = onBridgeLink;

  // On phones, keep the code field just above the on-screen keyboard.
  useKeyboardDock(dockRef, active && status !== 'success' && !scanning);

  useEffect(() => setCanScan(Boolean(navigator.mediaDevices?.getUserMedia)), []);

  // Leaving the tab turns the camera off.
  useEffect(() => {
    if (!active) setScanning(false);
  }, [active]);

  // Put the cursor in the code field when this tab is opened.
  useEffect(() => {
    if (active && status !== 'success' && !incoming && !scanning) inputRef.current?.focus({ preventScroll: true });
  }, [active, status, incoming, scanning]);

  // Free object URLs when the result is replaced or the section unmounts.
  useEffect(() => {
    if (!result || result.kind === 'text') return;
    return () => result.files.forEach((f) => URL.revokeObjectURL(f.url));
  }, [result]);

  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  // A link or QR code opened this page: receive straight away.
  useEffect(() => {
    if (!incoming) return;
    setCode(incoming.code);
    typedRef.current = incoming.code;
    retrieve(incoming.code, incoming.secret);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming?.id]);

  const flash = (message: string) => {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2000);
  };

  const retrieve = async (code: string, secret: string | null = null) => {
    if (!isCompleteLength(code)) return;
    setStatus('loading');
    setErrorMsg('');
    setNotice('');
    setProgress(null);

    try {
      const key: E2EKey | null = secret ? await keyFromSecret(secret) : null;
      const res = await fetch(`/api/transfers/${code}/claim`, {
        method: 'POST',
        cache: 'no-store',
        headers: key ? { 'x-key-hash': key.hash } : undefined,
      });
      const data = (await res.json()) as ClaimResponse & { message?: string; error?: string };
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to retrieve');
      if (data.encrypted && !key) throw new Error('This transfer is encrypted and needs the link from the sender.');

      if (data.kind === 'text') {
        const text = key && data.encrypted ? await decryptText(key.key, data.content) : data.content;
        setResult({ kind: 'text', text, encrypted: data.encrypted });
        setStatus('success');
        return;
      }

      // Download every item straight from storage, then confirm so it's deleted.
      // Big files come in parts: several download at once, each is decrypted
      // as soon as it arrives, and they're joined in order.
      const totalBytes = data.items.reduce((sum, item) => sum + item.size_bytes, 0);
      setProgress({ received: 0, total: totalBytes });
      const types = data.items.map((item) => (data.kind === 'image' ? item.mime_type : 'application/octet-stream'));
      const pieces: Blob[][] = data.items.map((item) => new Array<Blob>(item.urls.length));
      const jobs = data.items.flatMap((item, i) => item.urls.map((url, p) => ({ url, i, p })));
      const loaded = new Array<number>(jobs.length).fill(0);
      let frame = 0;
      let next = 0;
      const worker = async () => {
        while (next < jobs.length) {
          const j = next++;
          const { url, i, p } = jobs[j];
          const piece = await downloadBlob(url, (bytes) => {
            loaded[j] = bytes;
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() =>
              setProgress({ received: loaded.reduce((a, b) => a + b, 0), total: totalBytes })
            );
          });
          pieces[i][p] = key && data.encrypted ? await decryptBlob(key.key, piece, types[i]) : piece;
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, jobs.length) }, worker));
      } catch (err) {
        next = jobs.length; // stop starting parts nobody will use
        throw err;
      } finally {
        cancelAnimationFrame(frame);
      }
      const files: ReceivedFile[] = data.items.map((item, i) => {
        const blob = new Blob(pieces[i], { type: types[i] });
        return { blob, url: URL.createObjectURL(blob), name: nameFor(item.file_name, types[i], code, i) };
      });
      fetch('/api/receipts', { method: 'POST', headers: { 'x-receipt': data.receipt } }).catch(() => {});

      setResult({ kind: data.kind, files, encrypted: data.encrypted });
      setStatus('success');
    } catch (err) {
      // The person kept typing (a 5-character code starts with 3 characters):
      // this answer is about a code they no longer mean.
      if (typedRef.current !== code) return;
      setErrorMsg(err instanceof Error ? err.message : 'Failed to retrieve');
      setStatus('error');
    } finally {
      setProgress(null);
    }
  };

  // Kept stable so the scanner doesn't restart the camera on every render.
  const retrieveRef = useRef(retrieve);
  retrieveRef.current = retrieve;
  const handleScan = useCallback((text: string) => {
    setScanning(false);
    const parsed = parseCopifyLink(text);
    const room = parsed ? null : parseBridgeLink(text);
    if (room && onBridgeLinkRef.current) return onBridgeLinkRef.current(room);
    if (!parsed) {
      setErrorMsg("That QR code isn't a Copify code.");
      setStatus('error');
      return;
    }
    setCode(parsed.code);
    typedRef.current = parsed.code;
    retrieveRef.current(parsed.code, parsed.secret);
  }, []);
  const closeScanner = useCallback(() => setScanning(false), []);

  const handleRetrieve = (e: React.FormEvent) => {
    e.preventDefault();
    retrieve(code);
  };

  // Submits by itself once 3 or 5 characters are in. Active codes are kept
  // prefix-free by the server, so a 3-character match is never the start of
  // someone else's 5-character code.
  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (val.length > 5) return;
    setCode(val);
    typedRef.current = val;
    setErrorMsg('');
    if (status === 'error' || status === 'loading') setStatus('idle');
    if (isCompleteLength(val) && val !== code) retrieve(val);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      flash('Copied');
    } catch {
      flash('Copy failed: select the text and copy it manually');
    }
  };

  const copyImage = async (blob: Blob) => {
    try {
      // Pass a promise so Safari keeps the user gesture while the PNG is made.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPngBlob(blob) })]);
      flash('Copied');
    } catch {
      flash('Copying images is not supported here: use Download or Share');
    }
  };

  const share = async (files: ReceivedFile[]) => {
    try {
      await navigator.share({ files: files.map((f) => new File([f.blob], f.name, { type: f.blob.type })) });
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') flash('Sharing failed: use Download instead');
    }
  };

  const canShare = (files: ReceivedFile[]) =>
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: files.map((f) => new File([f.blob], f.name, { type: f.blob.type })) });

  const downloadAll = async (files: ReceivedFile[]) => {
    for (const f of files) {
      const a = document.createElement('a');
      a.href = f.url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Browsers drop downloads that start too close together.
      await new Promise((r) => setTimeout(r, 300));
    }
  };

  const reset = () => {
    setStatus('idle');
    setCode('');
    typedRef.current = '';
    setResult(null);
    setErrorMsg('');
    setNotice('');
  };

  if (status === 'success' && result) {
    const files = result.kind === 'text' ? [] : result.files;
    return (
      <div className="stack enter" key="result">
        <div className="row-between">
          <span className="eyebrow">{result.encrypted ? 'Received · encrypted' : 'Received'}</span>
          <button onClick={reset} className="link">
            Enter another code
          </button>
        </div>

        {result.kind === 'text' && (
          <>
            <div className="result-text">{result.text}</div>
            <button className="btn btn-primary" onClick={() => copyText(result.text)}>
              <span key={notice || 'copy'} className="enter">
                {notice || 'Copy text'}
              </span>
            </button>
          </>
        )}

        {result.kind === 'image' && files.length === 1 && (
          <>
            {isVideoType(files[0].blob.type) ? (
              <video src={files[0].url} controls playsInline className="result-image enter" aria-label="Received video" />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- local blob URL
              <img src={files[0].url} alt="Received image" className="result-image enter" />
            )}
            <div className="btn-row">
              <a className="btn btn-primary" href={files[0].url} download={files[0].name}>
                Download
              </a>
              {!isVideoType(files[0].blob.type) && (
                <button className="btn btn-ghost" onClick={() => copyImage(files[0].blob)}>
                  Copy
                </button>
              )}
              {canShare(files) && (
                <button className="btn btn-ghost" onClick={() => share(files)}>
                  Share
                </button>
              )}
            </div>
          </>
        )}

        {result.kind === 'image' && files.length > 1 && (
          <div className="thumbs thumbs--result">
            {files.map((f, i) => (
              <a
                key={f.url}
                className="thumb enter"
                href={f.url}
                download={f.name}
                style={{ '--i': i } as CSSProperties}
                aria-label={`Download ${f.name}`}
              >
                {isVideoType(f.blob.type) ? (
                  <>
                    <video src={`${f.url}#t=0.1`} muted playsInline preload="metadata" aria-hidden />
                    <span className="thumb-play" aria-hidden />
                  </>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element -- local blob URL
                  <img src={f.url} alt={f.name} />
                )}
              </a>
            ))}
          </div>
        )}

        {result.kind === 'file' && (
          <div className="file-list file-list--result">
            {files.map((f) => (
              <div className="file-row" key={f.url}>
                <FileTile name={f.name} size={f.blob.size} />
                <a className="link" href={f.url} download={f.name}>
                  Download
                </a>
              </div>
            ))}
          </div>
        )}

        {(files.length > 1 || result.kind === 'file') && (
          <div className="btn-row">
            <button className="btn btn-primary" onClick={() => downloadAll(files)}>
              {files.length > 1 ? `Download all ${files.length}` : 'Download'}
            </button>
            {canShare(files) && (
              <button className="btn btn-ghost" onClick={() => share(files)}>
                Share
              </button>
            )}
          </div>
        )}

        {notice && result.kind !== 'text' && (
          <p role="status" className="hint enter" style={{ textAlign: 'center' }}>
            {notice}
          </p>
        )}
      </div>
    );
  }

  if (scanning) return <QrScanner onResult={handleScan} onClose={closeScanner} />;

  return (
    <form className="stack enter" key="form" onSubmit={handleRetrieve} style={{ gap: 20 }}>
      <div ref={dockRef} className="stack center" style={{ gap: 12, paddingTop: 8 }}>
        <label htmlFor="code-input" className="eyebrow">
          Enter code
        </label>
        <input
          id="code-input"
          ref={inputRef}
          type="text"
          value={code}
          onChange={handleCodeChange}
          placeholder="···"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={5}
          className="code-input"
        />
        {progress ? (
          <div className="upload-progress enter">
            <div
              className="upload-track"
              role="progressbar"
              aria-label="Download progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor((progress.received / Math.max(1, progress.total)) * 100)}
            >
              <div
                className="upload-bar"
                style={{ transform: `scaleX(${Math.min(1, progress.received / Math.max(1, progress.total))})` }}
              />
            </div>
            <p className="hint">
              Downloading… {Math.floor((progress.received / Math.max(1, progress.total)) * 100)}% ·{' '}
              {formatBytes(Math.min(progress.received, progress.total))} of {formatBytes(progress.total)}
            </p>
          </div>
        ) : (
          <p className="hint">From your other device</p>
        )}
      </div>

      {errorMsg && (
        <p role="alert" className="error" style={{ textAlign: 'center' }}>
          {errorMsg}
        </p>
      )}

      <button type="submit" className="btn btn-primary" disabled={!isCompleteLength(code) || status === 'loading'}>
        {status === 'loading' ? <span className="spinner" aria-label="Receiving" /> : 'Receive'}
      </button>

      {canScan && (
        <button
          type="button"
          className="btn btn-ghost"
          style={{ marginTop: -8 }}
          onClick={() => {
            setErrorMsg('');
            setStatus('idle');
            setScanning(true);
          }}
          disabled={status === 'loading'}
        >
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
    </form>
  );
}

function nameFor(fileName: string | null, type: string, code: string, index: number): string {
  if (fileName) return fileName;
  const ext = isAllowedMediaType(type) ? MEDIA_EXTENSIONS[type] : 'bin';
  return `copify-${code}-${index + 1}.${ext}`;
}
