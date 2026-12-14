'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { createClient } from '@/lib/supabase/client';
import {
  EXPIRY_MINUTES,
  FILE_ACCEPT,
  FILE_STORAGE_TYPE,
  MAX_FILE_BYTES,
  MAX_UPLOAD_LABEL,
  STORAGE_BUCKET,
  formatBytes,
  isAllowedFileName,
} from '@/lib/limits';
import { imageFromDataTransfer, prepareImage } from '@/lib/image-prep';
import { useSecondsLeft, useTransferStatus } from '@/hooks/useTransferStatus';
import { Segmented } from './Segmented';

type TransferMode = 'text' | 'image' | 'file';

const MODES = [
  { value: 'text', label: 'Text' },
  { value: 'image', label: 'Image' },
  { value: 'file', label: 'File' },
] as const;

type Phase = 'idle' | 'creating' | 'shown' | 'error';

type Transfer = {
  code: string;
  expires_at: string;
  sender_token: string;
  kind: TransferMode;
};

type CreateResponse = Omit<Transfer, 'kind'> & {
  upload?: { path: string; token: string };
  message?: string;
  error?: string;
};

type Prepared = { blob: Blob; type: string };

export function SendSection() {
  const [mode, setMode] = useState<TransferMode>('text');
  const [content, setContent] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [doc, setDoc] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);

  const status = useTransferStatus(transfer?.code ?? null, transfer?.sender_token ?? null);
  const secondsLeft = useSecondsLeft(transfer?.expires_at ?? null);

  // Preview URL for the chosen image.
  useEffect(() => {
    if (!image) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(image);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  // Pasting an image anywhere on the page selects it, while this panel is visible.
  useEffect(() => {
    if (phase !== 'idle' && phase !== 'error') return;
    const onPaste = (e: ClipboardEvent) => {
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      const file = imageFromDataTransfer(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      chooseImage(file);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [phase]);

  const clearError = () => {
    setErrorMsg('');
    if (phase === 'error') setPhase('idle');
  };

  const chooseImage = (file: File) => {
    setImage(file);
    setMode('image');
    clearError();
  };

  const chooseDoc = (file: File) => {
    // An image dropped on the File tab is better sent as an image.
    if (file.type.startsWith('image/') && !isAllowedFileName(file.name)) return chooseImage(file);
    setDoc(file);
    setMode('file');
    clearError();
    if (!isAllowedFileName(file.name)) {
      setErrorMsg('This file type is not supported. Try PDF, STL, OBJ, 3MF, STEP, Office documents, text or ZIP.');
    } else if (file.size > MAX_FILE_BYTES) {
      setErrorMsg(`This file is larger than ${MAX_UPLOAD_LABEL}.`);
    }
  };

  const docProblem = doc !== null && (!isAllowedFileName(doc.name) || doc.size > MAX_FILE_BYTES);
  const canSend =
    mode === 'text' ? content.trim().length > 0 : mode === 'image' ? image !== null : doc !== null && !docProblem;

  const fail = (message: string) => {
    setErrorMsg(message);
    setTransfer(null);
    setPhase('error');
  };

  const handleGenerate = async () => {
    if (!canSend) return;
    setPhase('creating');
    setErrorMsg('');

    try {
      let body: Record<string, unknown>;
      let prepared: Prepared | null = null;

      if (mode === 'text') {
        body = { kind: 'text', content };
      } else if (mode === 'image') {
        prepared = await prepareImage(image!);
        body = { kind: 'image', mime_type: prepared.type, size_bytes: prepared.blob.size };
      } else {
        prepared = { blob: doc!, type: FILE_STORAGE_TYPE };
        body = { kind: 'file', file_name: doc!.name, size_bytes: doc!.size };
      }

      const res = await fetch('/api/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: CreateResponse = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to generate code');

      const created: Transfer = {
        code: data.code,
        expires_at: data.expires_at,
        sender_token: data.sender_token,
        kind: mode,
      };
      setTransfer(created);
      setPhase('shown');

      // Show the code straight away; the upload runs while the other device
      // gets ready to type it.
      if (prepared && data.upload) {
        upload(created, data.upload, prepared).catch((err: Error) => {
          // Withdraw the code so the receiver doesn't wait on an upload that will never finish.
          fetch(`/api/transfers/${created.code}`, {
            method: 'DELETE',
            headers: { 'x-sender-token': created.sender_token },
          }).catch(() => {});
          fail(err.message);
        });
      }
    } catch (err) {
      fail(err instanceof Error ? err.message : 'Something went wrong');
    }
  };

  const upload = async (created: Transfer, target: { path: string; token: string }, prepared: Prepared) => {
    const { error } = await createClient()
      .storage.from(STORAGE_BUCKET)
      .uploadToSignedUrl(target.path, target.token, prepared.blob, { contentType: prepared.type });
    if (error) throw new Error('Upload failed. Check your connection and try again.');

    const res = await fetch(`/api/transfers/${created.code}/ready`, {
      method: 'POST',
      headers: { 'x-sender-token': created.sender_token },
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.message || 'Upload could not be confirmed');
    }
  };

  const reset = () => {
    setPhase('idle');
    setContent('');
    setImage(null);
    setDoc(null);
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

  const dropHandlers = (onFile: (file: File) => void, pick: (data: DataTransfer) => File | null) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(true);
    },
    onDragLeave: () => setIsDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = pick(e.dataTransfer);
      if (file) onFile(file);
    },
  });

  const sentKind = transfer?.kind ?? mode;
  const expired = status === 'expired' || secondsLeft === 0;
  const uploading = status === 'uploading' || (sentKind !== 'text' && status === null);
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
            size="sm"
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
              disabled={phase === 'creating'}
            />
          )}

          {mode === 'image' && (
            <div
              key="image"
              className={`dropzone enter${isDragging ? ' dropzone--active' : ''}`}
              {...dropHandlers(chooseImage, imageFromDataTransfer)}
            >
              {previewUrl ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview */}
                  <img src={previewUrl} alt="Selected image" className="preview" key={previewUrl} />
                  <div className="dropzone-actions">
                    <button type="button" className="link" onClick={() => imageInputRef.current?.click()}>
                      Choose another
                    </button>
                    <button type="button" className="link" onClick={() => setImage(null)}>
                      Remove
                    </button>
                  </div>
                </>
              ) : (
                <EmptyDrop
                  title="Choose an image"
                  sub={`or drop or paste it here · up to ${MAX_UPLOAD_LABEL}`}
                  onClick={() => imageInputRef.current?.click()}
                />
              )}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) chooseImage(file);
                  e.target.value = '';
                }}
              />
            </div>
          )}

          {mode === 'file' && (
            <div
              key="file"
              className={`dropzone enter${isDragging ? ' dropzone--active' : ''}`}
              {...dropHandlers(chooseDoc, (data) => data.files[0] ?? null)}
            >
              {doc ? (
                <>
                  <FileTile name={doc.name} size={doc.size} />
                  <div className="dropzone-actions">
                    <button type="button" className="link" onClick={() => docInputRef.current?.click()}>
                      Choose another
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setDoc(null);
                        clearError();
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </>
              ) : (
                <EmptyDrop
                  title="Choose a file"
                  sub={`PDF, STL, 3MF, STEP, Office, ZIP… · up to ${MAX_UPLOAD_LABEL}`}
                  onClick={() => docInputRef.current?.click()}
                />
              )}
              <input
                ref={docInputRef}
                type="file"
                accept={FILE_ACCEPT}
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) chooseDoc(file);
                  e.target.value = '';
                }}
              />
            </div>
          )}

          {errorMsg && (
            <p role="alert" className="error">
              {errorMsg}
            </p>
          )}

          <button className="btn btn-primary" onClick={handleGenerate} disabled={!canSend || phase === 'creating'}>
            {phase === 'creating' ? <span className="spinner" aria-label="Creating code" /> : 'Get code'}
          </button>
        </div>
      )}

      {view === 'code' && transfer && (
        <div className="stack center enter" key="code" style={{ gap: 20, paddingTop: 8 }}>
          <p className="eyebrow">Your code</p>

          <div className="code" aria-live="polite" aria-label={`Code ${transfer.code.split('').join(' ')}`}>
            {transfer.code.split('').map((char, i) => (
              <span key={`${transfer.code}-${i}`} className="code-char" style={{ '--i': i } as CSSProperties} aria-hidden>
                {char}
              </span>
            ))}
          </div>

          <p className="hint">Type it on your other device.</p>

          <div className={`timer${uploading ? ' timer--busy' : ''}`} aria-hidden>
            <div
              className="timer-bar"
              style={uploading ? undefined : { transform: `scaleX(${(secondsLeft ?? 0) / (EXPIRY_MINUTES * 60)})` }}
            />
          </div>
          <p className="hint" style={{ marginTop: -8 }}>
            {uploading ? `Uploading ${sentKind}…` : `${formatSeconds(secondsLeft)} left · works once`}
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
              It wasn&apos;t used within {EXPIRY_MINUTES} minutes.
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
              Your {sentKind} arrived on the other device.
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
    <div className="file-tile enter">
      <span className="file-badge">{ext.slice(0, 4)}</span>
      <span className="file-meta">
        <span className="file-name">{name}</span>
        {size !== null && <span className="hint">{formatBytes(size)}</span>}
      </span>
    </div>
  );
}

function formatSeconds(total: number | null) {
  if (total === null) return `${EXPIRY_MINUTES}:00`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
