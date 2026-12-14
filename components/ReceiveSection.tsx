'use client';
import { useEffect, useRef, useState } from 'react';
import { toPngBlob } from '@/lib/image-prep';
import { IMAGE_EXTENSIONS, isAllowedImageType } from '@/lib/limits';
import { CODE_LENGTHS } from '@/lib/code-generator';

const isCompleteLength = (code: string) => (CODE_LENGTHS as readonly number[]).includes(code.length);

type Result =
  | { kind: 'text'; text: string }
  | { kind: 'image'; blob: Blob; url: string; fileName: string };

export function ReceiveSection({ minimalMobile = false }: { minimalMobile?: boolean }) {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [result, setResult] = useState<Result | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Free the image's object URL when it is replaced or the section unmounts.
  useEffect(() => {
    if (result?.kind !== 'image') return;
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const flash = (message: string) => {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2000);
  };

  const handleRetrieve = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!isCompleteLength(code)) return;
    setStatus('loading');
    setErrorMsg('');
    setNotice('');

    try {
      const res = await fetch(`/api/transfers/${code}/claim`, { method: 'POST', cache: 'no-store' });

      if (res.ok && res.headers.get('X-Transfer-Kind') === 'image') {
        const blob = await res.blob();
        const type = blob.type || res.headers.get('Content-Type') || 'image/png';
        const ext = isAllowedImageType(type) ? IMAGE_EXTENSIONS[type] : 'png';
        setResult({ kind: 'image', blob, url: URL.createObjectURL(blob), fileName: `copify-${code}.${ext}` });
        setStatus('success');
        return;
      }

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to retrieve');
      setResult({ kind: 'text', text: data.content });
      setStatus('success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to retrieve');
      setStatus('error');
    }
  };

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (val.length <= 5) {
      setCode(val);
      if (status === 'error') setStatus('idle');
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      flash('Copied ✓');
    } catch {
      flash('Copy failed: select the text and copy it manually');
    }
  };

  const copyImage = async (blob: Blob) => {
    try {
      // Pass a promise so Safari keeps the user gesture while the PNG is made.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toPngBlob(blob) })]);
      flash('Copied ✓');
    } catch {
      flash('Copy is not supported here: use Download or Share');
    }
  };

  const shareImage = async (blob: Blob, fileName: string) => {
    const file = new File([blob], fileName, { type: blob.type });
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') flash('Sharing failed: use Download instead');
    }
  };

  const canShareFiles = (blob: Blob, fileName: string) =>
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [new File([blob], fileName, { type: blob.type })] });

  const reset = () => {
    setStatus('idle');
    setCode('');
    setResult(null);
    setErrorMsg('');
    setNotice('');
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  return (
    <div
      className={minimalMobile ? '' : 'glass-panel'}
      style={
        minimalMobile
          ? { display: 'flex', flexDirection: 'column', gap: '1.5rem', width: '100%' }
          : { padding: '2rem', display: 'flex', flexDirection: 'column', gap: '1.5rem' }
      }
    >
      {!minimalMobile && <p className="section-label">Receive</p>}

      {status !== 'success' || !result ? (
        <form onSubmit={handleRetrieve} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', flex: 1 }}>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '2rem',
              flex: 1,
              padding: '1.5rem 0',
            }}
          >
            <label
              htmlFor={minimalMobile ? 'code-input-mobile' : 'code-input'}
              style={{ fontSize: '0.72rem', letterSpacing: '0.06em', color: 'var(--accent-dim)', textAlign: 'center' }}
            >
              Enter the code from your other device
            </label>

            <input
              id={minimalMobile ? 'code-input-mobile' : 'code-input'}
              ref={inputRef}
              type="text"
              value={code}
              onChange={handleCodeChange}
              placeholder="· · ·"
              disabled={status === 'loading'}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={5}
              className="text-mono code-input"
            />
          </div>

          {errorMsg && (
            <p role="alert" style={{ color: 'var(--error)', fontSize: '0.8rem', textAlign: 'center', letterSpacing: '0.02em' }}>
              {errorMsg}
            </p>
          )}

          <button type="submit" className="btn-secondary" disabled={!isCompleteLength(code) || status === 'loading'}>
            {status === 'loading' ? <span className="spinner" /> : 'Retrieve'}
          </button>
        </form>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', flex: 1 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span
              style={{ fontSize: '0.7rem', letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--success)' }}
            >
              Retrieved
            </span>
            <button onClick={reset} className="link-btn">
              New code
            </button>
          </div>

          {result.kind === 'text' ? (
            <>
              <div className="field" style={{ overflowY: 'auto', minHeight: '180px', maxHeight: '260px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {result.text}
              </div>
              <button className="btn-primary" onClick={() => copyText(result.text)}>
                {notice || 'Copy Text'}
              </button>
            </>
          ) : (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- local blob URL */}
              <img src={result.url} alt="Received image" className="image-preview image-preview--result" />
              <div className="button-row">
                <a className="btn-primary" href={result.url} download={result.fileName}>
                  Download
                </a>
                <button className="btn-secondary" onClick={() => copyImage(result.blob)}>
                  Copy
                </button>
                {canShareFiles(result.blob, result.fileName) && (
                  <button className="btn-secondary" onClick={() => shareImage(result.blob, result.fileName)}>
                    Share
                  </button>
                )}
              </div>
              {notice && (
                <p role="status" style={{ fontSize: '0.75rem', color: 'var(--accent-dim)', textAlign: 'center' }}>
                  {notice}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
