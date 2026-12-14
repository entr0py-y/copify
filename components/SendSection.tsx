'use client';
import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { STORAGE_BUCKET } from '@/lib/limits';
import { imageFromDataTransfer, prepareImage } from '@/lib/image-prep';
import { useSecondsLeft, useTransferStatus } from '@/hooks/useTransferStatus';
import { ModeToggle, type TransferMode } from './ModeToggle';

type Phase = 'idle' | 'creating' | 'shown' | 'error';

type Transfer = {
  code: string;
  expires_at: string;
  sender_token: string;
};

type CreateResponse = Transfer & {
  upload?: { path: string; token: string };
  message?: string;
  error?: string;
};

export function SendSection({ minimalMobile = false }: { minimalMobile?: boolean }) {
  const [mode, setMode] = useState<TransferMode>('text');
  const [content, setContent] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  // Pasting an image anywhere on the page selects it. Only the visible copy of
  // this section reacts (desktop and mobile layouts are both mounted).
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

  const chooseImage = (file: File) => {
    setImage(file);
    setMode('image');
    setErrorMsg('');
    if (phase === 'error') setPhase('idle');
  };

  const canSend = mode === 'text' ? content.trim().length > 0 : image !== null;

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
      let prepared: { blob: Blob; type: string } | null = null;

      if (mode === 'text') {
        body = { kind: 'text', content };
      } else {
        prepared = await prepareImage(image!);
        body = { kind: 'image', mime_type: prepared.type, size_bytes: prepared.blob.size };
      }

      const res = await fetch('/api/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: CreateResponse = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to generate code');

      const created = { code: data.code, expires_at: data.expires_at, sender_token: data.sender_token };
      setTransfer(created);
      setPhase('shown');

      // Show the code straight away; the image uploads while the other device
      // gets ready to type it.
      if (prepared && data.upload) {
        uploadImage(created, data.upload, prepared).catch((err: Error) => {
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

  const uploadImage = async (
    created: Transfer,
    upload: { path: string; token: string },
    prepared: { blob: Blob; type: string }
  ) => {
    const { error } = await createClient()
      .storage.from(STORAGE_BUCKET)
      .uploadToSignedUrl(upload.path, upload.token, prepared.blob, { contentType: prepared.type });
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

  const expired = status === 'expired' || secondsLeft === 0;
  const view: 'compose' | 'code' | 'consumed' | 'expired' =
    phase !== 'shown' ? 'compose' : status === 'consumed' ? 'consumed' : expired ? 'expired' : 'code';

  return (
    <div
      ref={rootRef}
      className={minimalMobile ? '' : 'glass-panel'}
      style={
        minimalMobile
          ? { display: 'flex', flexDirection: 'column', gap: '1.5rem', width: '100%' }
          : { padding: '2rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }
      }
    >
      {!minimalMobile && <p className="section-label">Send</p>}

      {view === 'compose' && (
        <>
          <ModeToggle mode={mode} onChange={setMode} disabled={phase === 'creating'} />

          {mode === 'text' ? (
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Paste your text here…"
              aria-label="Text to send"
              disabled={phase === 'creating'}
              rows={8}
              className="field"
              style={{ resize: 'vertical' }}
            />
          ) : (
            <div
              className={`dropzone${isDragging ? ' dropzone--active' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const file = imageFromDataTransfer(e.dataTransfer);
                if (file) chooseImage(file);
              }}
            >
              {previewUrl ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element -- local blob preview */}
                  <img src={previewUrl} alt="Selected image" className="image-preview" />
                  <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
                    <button type="button" className="link-btn" onClick={() => fileInputRef.current?.click()}>
                      Choose another
                    </button>
                    <button type="button" className="link-btn" onClick={() => setImage(null)}>
                      Remove
                    </button>
                  </div>
                </>
              ) : (
                <button type="button" className="dropzone-empty" onClick={() => fileInputRef.current?.click()}>
                  <span style={{ fontSize: '0.9rem' }}>Choose an image</span>
                  <span style={{ fontSize: '0.72rem', color: 'var(--accent-dim)' }}>
                    or drop / paste it here · up to 10 MB
                  </span>
                </button>
              )}
              <input
                ref={fileInputRef}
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

          {errorMsg && (
            <p role="alert" style={{ color: 'var(--error)', fontSize: '0.8rem', letterSpacing: '0.02em' }}>
              {errorMsg}
            </p>
          )}

          <button className="btn-primary" onClick={handleGenerate} disabled={!canSend || phase === 'creating'}>
            {phase === 'creating' ? <span className="spinner" /> : 'Generate Code'}
          </button>
        </>
      )}

      {view === 'code' && transfer && (
        <div className="result-center" style={{ gap: '2rem' }}>
          <p style={{ fontSize: '0.75rem', letterSpacing: '0.1em', color: 'var(--accent-dim)', textTransform: 'uppercase' }}>
            Enter this code on your other device
          </p>

          <div
            className="text-mono"
            aria-live="polite"
            style={{
              fontSize: 'clamp(3rem, 10vw, 5rem)',
              fontWeight: 700,
              letterSpacing: '0.22em',
              color: 'var(--accent)',
              lineHeight: 1,
            }}
          >
            {transfer.code}
          </div>

          <p style={{ fontSize: '0.72rem', color: 'rgba(255,255,255,0.35)', letterSpacing: '0.04em' }}>
            {status === 'uploading' || (mode === 'image' && status === null)
              ? 'Uploading image…'
              : `Expires in ${formatSeconds(secondsLeft)} · used once`}
          </p>

          <button className="btn-secondary" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}

      {view === 'expired' && (
        <div className="result-center" style={{ gap: '1.5rem' }}>
          <div>
            <p style={{ marginBottom: '0.4rem' }}>Code expired</p>
            <p style={{ fontSize: '0.8rem', color: 'var(--accent-dim)' }}>
              It wasn&apos;t used within 10 minutes.
            </p>
          </div>
          <button className="btn-primary" onClick={handleGenerate} disabled={!canSend}>
            Generate New Code
          </button>
          <button className="link-btn" onClick={reset}>
            Start over
          </button>
        </div>
      )}

      {view === 'consumed' && (
        <div className="result-center" style={{ gap: '1.5rem' }}>
          <div className="success-check" aria-hidden>
            ✓
          </div>
          <div>
            <p style={{ marginBottom: '0.4rem' }}>Transfer complete</p>
            <p style={{ fontSize: '0.8rem', color: 'var(--accent-dim)' }}>Received on the other device.</p>
          </div>
          <button className="btn-primary" onClick={reset}>
            Send Something Else
          </button>
        </div>
      )}
    </div>
  );
}

function formatSeconds(total: number | null) {
  if (total === null) return '10:00';
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
