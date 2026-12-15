'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { uploadToSignedUrl } from '@/lib/upload';
import {
  E2E_OVERHEAD_BYTES,
  EXPIRY_MINUTES,
  FILE_STORAGE_TYPE,
  IMAGE_EXTENSIONS,
  MAX_CONTENT_LENGTH,
  MAX_ITEMS,
  MAX_TOTAL_BYTES,
  MAX_UPLOAD_LABEL,
  PARALLEL_PARTS,
  partSizes,
  fileExtension,
  formatBytes,
  isAllowedImageType,
  type ExpiryMinutes,
} from '@/lib/limits';
import { detectType, isMediaFile, mediaFromDataTransfer, prepareImage } from '@/lib/image-prep';
import { createKey, e2eAvailable, encryptBlob, encryptText, type E2EKey } from '@/lib/e2e';
import type { CreateRequest, CreateResponse } from '@/lib/transfer-types';
import { useSecondsLeft, useTransferStatus } from '@/hooks/useTransferStatus';
import { Segmented } from './Segmented';
import { Switch } from './Switch';
import { QrCode } from './QrCode';

type TransferMode = 'text' | 'image' | 'file';

const MODES = [
  { value: 'text', label: 'Text' },
  { value: 'image', label: 'Media' },
  { value: 'file', label: 'File' },
] as const;

const EXPIRY = [
  { value: '1', label: '1 min' },
  { value: '10', label: '10 min' },
  { value: '60', label: '1 hour' },
] as const;

const RECIPIENTS = [
  { value: 'one', label: '1 person' },
  { value: 'many', label: 'Many' },
] as const;
type Recipients = (typeof RECIPIENTS)[number]['value'];

/** Content shared into Copify from another app (see the share target). */
export type SharedPayload = { id: number; text?: string; files?: File[] };

type Phase = 'idle' | 'creating' | 'shown' | 'error';

type Transfer = {
  code: string;
  expires_at: string;
  sender_token: string;
  kind: TransferMode;
  multi: boolean; // anyone with the code can receive it until it expires
  count: number;
  parts: number; // uploads in all; more than count when big files are split
  totalSeconds: number;
  secret: string | null; // encryption key for the link, if encrypted
  noun: string; // what was sent, for messages: "text", "2 videos"…
};

type Prepared = { blob: Blob; type: string; name: string };
/** One upload: a whole file, or a part of a big one (encrypted just before it's sent). */
type Part = { blob: Blob; type: string };

export function SendSection({ shared }: { shared?: SharedPayload | null }) {
  const [mode, setMode] = useState<TransferMode>('text');
  const [content, setContent] = useState('');
  const [images, setImages] = useState<File[]>([]);
  const [docs, setDocs] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [expiry, setExpiry] = useState<ExpiryMinutes>(EXPIRY_MINUTES);
  const [recipients, setRecipients] = useState<Recipients>('one');
  const [encrypt, setEncrypt] = useState(false);
  const [canEncrypt, setCanEncrypt] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [uploaded, setUploaded] = useState(0);
  // Set while files upload, before the code is shown.
  const [uploadInfo, setUploadInfo] = useState<{ parts: number; count: number; bytes: number } | null>(null);
  const [sentBytes, setSentBytes] = useState(0);
  const abortersRef = useRef(new Set<() => void>());
  const pendingRef = useRef<{ code: string; token: string } | null>(null);
  const cancelledRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);

  const status = useTransferStatus(transfer?.code ?? null, transfer?.sender_token ?? null);
  const secondsLeft = useSecondsLeft(transfer?.expires_at ?? null);

  // Web Crypto needs a secure page (https or localhost).
  useEffect(() => setCanEncrypt(e2eAvailable()), []);

  // Preview URLs for the chosen images.
  useEffect(() => {
    const urls = images.map((f) => URL.createObjectURL(f));
    setPreviews(urls);
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [images]);

  // Pasting images anywhere on the page adds them, while this panel is visible.
  useEffect(() => {
    if (phase !== 'idle' && phase !== 'error') return;
    const onPaste = (e: ClipboardEvent) => {
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      const files = mediaFromDataTransfer(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      addImages(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, images]);

  // Content shared in from another app.
  useEffect(() => {
    if (!shared) return;
    if (shared.files?.length) {
      const allMedia = shared.files.every(isMediaFile);
      if (allMedia) addImages(shared.files, true);
      else addDocs(shared.files, true);
    } else if (shared.text) {
      setMode('text');
      setContent(shared.text.slice(0, MAX_CONTENT_LENGTH));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared?.id]);

  const clearError = () => {
    setErrorMsg('');
    if (phase === 'error') setPhase('idle');
  };

  const addImages = (files: File[], replace = false) => {
    const next = [...(replace ? [] : images), ...files];
    setImages(next.slice(0, MAX_ITEMS));
    setMode('image');
    clearError();
    if (next.length > MAX_ITEMS) setErrorMsg(`Up to ${MAX_ITEMS} photos or videos at a time: the rest were left out.`);
  };

  const addDocs = (files: File[], replace = false) => {
    const next = [...(replace ? [] : docs), ...files];
    setDocs(next.slice(0, MAX_ITEMS));
    setMode('file');
    clearError();
    if (next.length > MAX_ITEMS) setErrorMsg(`Up to ${MAX_ITEMS} files at a time: the rest were left out.`);
  };

  const docTotal = docs.reduce((sum, f) => sum + f.size, 0);
  const emptyDoc = docs.find((d) => d.size === 0);
  const docProblem = emptyDoc
    ? `${emptyDoc.name} is empty.`
    : docTotal > MAX_TOTAL_BYTES
      ? `Together these files are larger than ${MAX_UPLOAD_LABEL}.`
      : '';

  const canSend =
    mode === 'text' ? content.trim().length > 0 : mode === 'image' ? images.length > 0 : docs.length > 0 && !docProblem;

  const fail = (message: string) => {
    setErrorMsg(message);
    setTransfer(null);
    setPhase('error');
  };

  const handleGenerate = async () => {
    if (!canSend) return;
    setPhase('creating');
    setErrorMsg('');
    setUploaded(0);

    try {
      const key: E2EKey | null = encrypt && canEncrypt ? await createKey() : null;
      const base = {
        expires_minutes: expiry,
        multi: recipients === 'many',
        ...(key ? { encrypted: true, key_hash: key.hash } : {}),
      };
      let body: CreateRequest;
      let parts: Part[] = [];
      let prepared: Prepared[] = [];

      if (mode === 'text') {
        body = { kind: 'text', content: key ? await encryptText(key.key, content) : content, ...base };
      } else {
        prepared =
          mode === 'image'
            ? await Promise.all(
                images.map(async (f) => {
                  const p = await prepareImage(f);
                  return { ...p, name: renameFor(f.name, p.type) };
                })
              )
            : docs.map((f) => ({ blob: f, type: FILE_STORAGE_TYPE, name: f.name }));
        const total = prepared.reduce((sum, p) => sum + p.blob.size, 0);
        if (total > MAX_TOTAL_BYTES) throw new Error(`Together these are larger than ${MAX_UPLOAD_LABEL}.`);
        // Big files go up in parts (storage takes at most 50 MB per file).
        // Encryption adds the same few bytes to each part, so sizes are known now.
        const overhead = key ? E2E_OVERHEAD_BYTES : 0;
        const items = prepared.map((p) => {
          const sizes = partSizes(p.blob.size);
          let offset = 0;
          for (const size of sizes) {
            parts.push({ blob: p.blob.slice(offset, offset + size), type: key ? 'application/octet-stream' : p.type });
            offset += size;
          }
          const sent = sizes.map((size) => size + overhead);
          return {
            mime_type: p.type,
            size_bytes: sent.reduce((a, b) => a + b, 0),
            file_name: p.name,
            ...(sizes.length > 1 ? { part_sizes: sent } : {}),
          };
        });
        body = { kind: mode, items, ...base };
      }

      const res = await fetch('/api/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: CreateResponse & { message?: string; error?: string } = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to generate code');

      const created: Transfer = {
        code: data.code,
        expires_at: data.expires_at,
        sender_token: data.sender_token,
        kind: mode,
        multi: recipients === 'many',
        count: mode === 'text' ? 1 : prepared.length,
        parts: parts.length,
        totalSeconds: Math.max(1, Math.round((new Date(data.expires_at).getTime() - Date.now()) / 1000)),
        secret: key?.secret ?? null,
        noun: nounFor(mode, prepared.map((p) => p.type)),
      };
      // Files: upload everything first. The code is only shown once the
      // server has every file, and its timer starts then.
      if (data.uploads) {
        pendingRef.current = { code: data.code, token: data.sender_token };
        cancelledRef.current = false;
        setSentBytes(0);
        setUploadInfo({
          parts: parts.length,
          count: prepared.length,
          bytes: parts.reduce((sum, p) => sum + p.blob.size + (key ? E2E_OVERHEAD_BYTES : 0), 0),
        });
        try {
          created.expires_at = await uploadAll(created, data.uploads, parts, key);
        } catch (err) {
          if (cancelledRef.current) return;
          withdraw(created.code, created.sender_token);
          throw err;
        } finally {
          pendingRef.current = null;
          setUploadInfo(null);
        }
        if (cancelledRef.current) return;
        created.totalSeconds = Math.max(1, Math.round((new Date(created.expires_at).getTime() - Date.now()) / 1000));
      }

      setTransfer(created);
      setPhase('shown');
    } catch (err) {
      if (cancelledRef.current) return;
      fail(err instanceof Error ? err.message : 'Something went wrong');
    }
  };

  /** Deletes a transfer that won't be finished, so its code and files go. */
  const withdraw = (code: string, token: string) => {
    fetch(`/api/transfers/${code}`, { method: 'DELETE', headers: { 'x-sender-token': token } }).catch(() => {});
  };

  /** Stops an upload in progress. The chosen files stay, ready to try again. */
  const cancelUpload = () => {
    cancelledRef.current = true;
    abortersRef.current.forEach((abort) => abort());
    abortersRef.current.clear();
    if (pendingRef.current) withdraw(pendingRef.current.code, pendingRef.current.token);
    pendingRef.current = null;
    setUploadInfo(null);
    setPhase('idle');
  };

  const uploadAll = async (
    created: Transfer,
    targets: { path: string; token: string }[],
    parts: Part[],
    key: E2EKey | null
  ): Promise<string> => {
    // Bytes sent so far, per part, for the progress bar.
    const sent = new Array<number>(targets.length).fill(0);
    let frame = 0;
    const report = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setSentBytes(sent.reduce((a, b) => a + b, 0)));
    };
    let next = 0;
    const worker = async () => {
      while (next < targets.length) {
        if (cancelledRef.current) throw new Error('Cancelled');
        const i = next++;
        const body = key ? await encryptBlob(key.key, parts[i].blob) : parts[i].blob;
        if (cancelledRef.current) throw new Error('Cancelled');
        const upload = uploadToSignedUrl(targets[i].path, targets[i].token, body, parts[i].type, (bytes) => {
          sent[i] = bytes;
          report();
        });
        abortersRef.current.add(upload.abort);
        try {
          await upload.done;
        } finally {
          abortersRef.current.delete(upload.abort);
        }
        setUploaded((n) => n + 1);
      }
    };
    // Parts are small (see PART_BYTES), so even encrypted ones can go up several at a time.
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, targets.length) }, worker));
    } catch (err) {
      // One part failed: stop the others instead of sending parts nobody will use.
      next = targets.length;
      abortersRef.current.forEach((abort) => abort());
      abortersRef.current.clear();
      throw err;
    }

    const res = await fetch(`/api/transfers/${created.code}/ready`, {
      method: 'POST',
      headers: { 'x-sender-token': created.sender_token },
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.message || 'Upload could not be confirmed');
    }
    const confirmed: { expires_at?: string } = await res.json();
    return confirmed.expires_at ?? created.expires_at;
  };

  const reset = () => {
    setPhase('idle');
    setContent('');
    setImages([]);
    setDocs([]);
    setTransfer(null);
    setErrorMsg('');
  };

  const cancel = () => {
    if (transfer && status !== 'consumed') {
      fetch(`/api/transfers/${transfer.code}`, {
        method: 'DELETE',
        headers: { 'x-sender-token': transfer.sender_token },
      }).catch(() => {});
    }
    reset();
  };

  const dropHandlers = (onFiles: (files: File[]) => void, pick: (data: DataTransfer) => File[]) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(true);
    },
    onDragLeave: () => setIsDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const files = pick(e.dataTransfer);
      if (files.length) onFiles(files);
    },
  });

  const link = transfer
    ? `${typeof window === 'undefined' ? '' : window.location.origin}/?c=${transfer.code}${
        transfer.secret ? `#k=${transfer.secret}` : ''
      }`
    : '';

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const sentKind = transfer?.kind ?? mode;
  const noun = transfer?.noun ?? 'text';
  const expired = status === 'expired' || secondsLeft === 0;
  const uploading = status === 'uploading';
  const view: 'compose' | 'code' | 'consumed' | 'expired' =
    phase !== 'shown' ? 'compose' : status === 'consumed' ? 'consumed' : expired ? 'expired' : 'code';

  return (
    <div ref={rootRef}>
      {view === 'compose' && (
        <div className="stack enter" key="compose">
          <Segmented
            options={MODES}
            value={mode}
            onChange={(m) => {
              setMode(m);
              clearError();
            }}
            label="What to send"
            variant="tabs"
            disabled={phase === 'creating'}
          />

          {mode === 'text' && (
            <textarea
              className="field enter"
              key="text"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleGenerate();
              }}
              placeholder="Paste or type something…"
              aria-label="Text to send"
              maxLength={MAX_CONTENT_LENGTH}
              disabled={phase === 'creating'}
            />
          )}

          {mode === 'image' && (
            <div
              key="image"
              className={`dropzone enter${images.length ? ' dropzone--filled' : ''}${isDragging ? ' dropzone--active' : ''}`}
              {...dropHandlers(addImages, mediaFromDataTransfer)}
            >
              {images.length > 0 ? (
                <>
                  <div className={`thumbs${images.length === 1 ? ' thumbs--one' : ''}`}>
                    {previews.map((url, i) => (
                      <div className="thumb enter" key={url} style={{ '--i': i } as CSSProperties}>
                        {images[i] && isVideo(images[i]) ? (
                          <>
                            {/* #t nudges iOS Safari into drawing the first frame */}
                            <video src={`${url}#t=0.1`} muted playsInline preload="metadata" aria-label={images[i].name} />
                            <span className="thumb-play" aria-hidden />
                          </>
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                          <img src={url} alt={images[i]?.name ?? 'Selected image'} />
                        )}
                        <button
                          type="button"
                          className="thumb-remove"
                          aria-label={`Remove ${images[i]?.name ?? 'item'}`}
                          onClick={() => setImages(images.filter((_, j) => j !== i))}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="dropzone-actions">
                    {images.length < MAX_ITEMS && (
                      <button type="button" className="link" onClick={() => imageInputRef.current?.click()}>
                        Add more
                      </button>
                    )}
                    <button type="button" className="link" onClick={() => setImages([])}>
                      Clear
                    </button>
                  </div>
                </>
              ) : (
                <EmptyDrop
                  title="Choose photos or videos"
                  sub={`or drop or paste them here · up to ${MAX_ITEMS}, ${MAX_UPLOAD_LABEL} total`}
                  onClick={() => imageInputRef.current?.click()}
                />
              )}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length) addImages(files);
                  e.target.value = '';
                }}
              />
            </div>
          )}

          {mode === 'file' && (
            <div
              key="file"
              className={`dropzone enter${docs.length ? ' dropzone--filled' : ''}${isDragging ? ' dropzone--active' : ''}`}
              {...dropHandlers(addDocs, (data) => Array.from(data.files))}
            >
              {docs.length > 0 ? (
                <>
                  <div className="file-list">
                    {docs.map((doc, i) => (
                      <div className="file-row" key={`${doc.name}-${i}`}>
                        <FileTile name={doc.name} size={doc.size} />
                        <button
                          type="button"
                          className="thumb-remove thumb-remove--inline"
                          aria-label={`Remove ${doc.name}`}
                          onClick={() => setDocs(docs.filter((_, j) => j !== i))}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="dropzone-actions">
                    {docs.length < MAX_ITEMS && (
                      <button type="button" className="link" onClick={() => docInputRef.current?.click()}>
                        Add more
                      </button>
                    )}
                    <button type="button" className="link" onClick={() => setDocs([])}>
                      Clear
                    </button>
                  </div>
                </>
              ) : (
                <EmptyDrop
                  title="Choose files"
                  sub={`Any type · up to ${MAX_ITEMS}, ${MAX_UPLOAD_LABEL} total`}
                  onClick={() => docInputRef.current?.click()}
                />
              )}
              <input
                ref={docInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length) addDocs(files);
                  e.target.value = '';
                }}
              />
            </div>
          )}

          <div className="options">
            <div className="option">
              <span className="option-label">For</span>
              <Segmented
                options={RECIPIENTS}
                value={recipients}
                onChange={setRecipients}
                label="How many people can receive it"
                size="sm"
                disabled={phase === 'creating'}
              />
            </div>
            <div className="option">
              <span className="option-label">Expires</span>
              <Segmented
                options={EXPIRY}
                value={String(expiry) as (typeof EXPIRY)[number]['value']}
                onChange={(v) => setExpiry(Number(v) as ExpiryMinutes)}
                label="Code expires after"
                size="sm"
                disabled={phase === 'creating'}
              />
            </div>
            {canEncrypt && (
              <Switch
                checked={encrypt}
                onChange={setEncrypt}
                label="Encrypt"
                disabled={phase === 'creating'}
              />
            )}
          </div>
          {encrypt && (
            <p className="hint enter" style={{ marginTop: -6 }}>
              End-to-end encrypted. The receiver needs the link or QR code: the code alone won&apos;t open it.
            </p>
          )}

          {(errorMsg || (mode === 'file' && docProblem)) && (
            <p role="alert" className="error">
              {errorMsg || docProblem}
            </p>
          )}

          <button className="btn btn-primary" onClick={handleGenerate} disabled={!canSend || phase === 'creating'}>
            {uploadInfo ? (
              <span className="enter" key="uploading">
                {sentBytes >= uploadInfo.bytes
                  ? 'Finishing…'
                  : `Uploading… ${Math.floor((sentBytes / uploadInfo.bytes) * 100)}%`}
              </span>
            ) : phase === 'creating' ? (
              <span className="spinner" aria-label="Creating code" />
            ) : (
              'Get code'
            )}
          </button>
          {uploadInfo && (
            <div className="upload-progress enter">
              <div
                className="upload-track"
                role="progressbar"
                aria-label="Upload progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.floor((sentBytes / uploadInfo.bytes) * 100)}
              >
                <div className="upload-bar" style={{ transform: `scaleX(${Math.min(1, sentBytes / uploadInfo.bytes)})` }} />
              </div>
              <p className="hint">
                {formatBytes(Math.min(sentBytes, uploadInfo.bytes))} of {formatBytes(uploadInfo.bytes)} ·{' '}
                <button type="button" className="link" onClick={cancelUpload}>
                  Cancel
                </button>
              </p>
            </div>
          )}
        </div>
      )}

      {view === 'code' && transfer && (
        <div className="stack center enter code-view" key="code">
          <p className="eyebrow">{transfer.secret ? 'Encrypted · scan or open the link' : 'Your code'}</p>

          <div className="code" aria-live="polite" aria-label={`Code ${transfer.code.split('').join(' ')}`}>
            {transfer.code.split('').map((char, i) => (
              <span key={`${transfer.code}-${i}`} className="code-char" style={{ '--i': i } as CSSProperties} aria-hidden>
                {char}
              </span>
            ))}
          </div>

          <div className="qr-block enter">
            <QrCode value={link} />
            <button className="link" onClick={copyLink}>
              {copied ? 'Link copied' : 'Copy link'}
            </button>
          </div>

          <p className="hint code-how">
            {transfer.secret
              ? 'Scan the QR code or open the link on your other device.'
              : 'Type the code, scan the QR code, or open the link on your other device.'}
          </p>

          <div className={`timer${uploading ? ' timer--busy' : ''}`} aria-hidden>
            <div
              className="timer-bar"
              style={uploading ? undefined : { transform: `scaleX(${(secondsLeft ?? 0) / transfer.totalSeconds})` }}
            />
          </div>
          <p className="hint" style={{ marginTop: -8 }}>
            {uploading
              ? transfer.parts > transfer.count
                ? `Uploading ${noun}… ${Math.floor((uploaded / transfer.parts) * 100)}%`
                : transfer.count > 1
                  ? `Uploading ${Math.min(uploaded + 1, transfer.count)} of ${transfer.count}…`
                  : `Uploading ${noun}…`
              : `${formatSeconds(secondsLeft, transfer.totalSeconds)} left · ${transfer.multi ? 'works for anyone with the code' : 'works once'}`}
          </p>

          <button className="link" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}

      {view === 'expired' && (
        <div className="stack center enter" key="expired" style={{ paddingTop: 8 }}>
          <div>
            <p className="title">Code expired</p>
            <p className="hint" style={{ marginTop: 6 }}>
              It wasn&apos;t used in time.
            </p>
          </div>
          <button className="btn btn-primary" onClick={handleGenerate} disabled={!canSend}>
            Get a new code
          </button>
          <button className="link" onClick={reset}>
            Start over
          </button>
        </div>
      )}

      {view === 'consumed' && (
        <div className="stack center enter" key="consumed" style={{ paddingTop: 8 }}>
          <svg className="check" viewBox="0 0 56 56" fill="none" aria-hidden>
            <circle cx="28" cy="28" r="27" strokeWidth="1" />
            <path d="M20 28.5l5.5 5.5L37 22.5" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            <p className="title">Received</p>
            <p className="hint" style={{ marginTop: 6 }}>
              Your {noun} arrived on the other device.
            </p>
          </div>
          <button className="btn btn-primary" onClick={reset}>
            Send something else
          </button>
        </div>
      )}
    </div>
  );
}

function isVideo(file: File): boolean {
  return detectType(file).startsWith('video/');
}

/** Gives a resized or converted image the extension that matches its new type. */
function renameFor(name: string, type: string): string {
  if (!isAllowedImageType(type)) return name;
  const ext = IMAGE_EXTENSIONS[type];
  const current = fileExtension(name);
  if (current === ext || (ext === 'jpg' && current === 'jpeg')) return name;
  const base = current ? name.slice(0, -(current.length + 1)) : name;
  return `${base || 'image'}.${ext}`;
}

/** "text", "image", "3 videos", "2 items"… from the kind and the item types sent. */
function nounFor(kind: TransferMode, types: string[]): string {
  if (kind === 'text') return 'text';
  let word: string = kind;
  if (kind === 'image') {
    const videos = types.filter((t) => t.startsWith('video/')).length;
    word = videos === 0 ? 'image' : videos === types.length ? 'video' : 'item';
  }
  return types.length > 1 ? `${types.length} ${word}s` : word;
}

function EmptyDrop({ title, sub, onClick }: { title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" className="dropzone-empty" onClick={onClick}>
      <span className="dropzone-icon" aria-hidden>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
          <path
            d="M8 12V3M4 7l4-4 4 4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="dropzone-title">{title}</span>
      <span className="dropzone-sub">{sub}</span>
    </button>
  );
}

export function FileTile({ name, size }: { name: string; size: number | null }) {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toUpperCase() : 'FILE';
  return (
    <div className="file-tile">
      <span className="file-badge">{ext.slice(0, 4)}</span>
      <span className="file-meta">
        <span className="file-name">{name}</span>
        {size !== null && size > 0 && <span className="hint">{formatBytes(size)}</span>}
      </span>
    </div>
  );
}

function formatSeconds(total: number | null, fallback: number) {
  const t = total ?? fallback;
  if (t >= 3600) return '60:00';
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
