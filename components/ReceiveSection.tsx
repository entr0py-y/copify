'use client';
import { useEffect, useRef, useState } from 'react';
import { toPngBlob } from '@/lib/image-prep';
import { IMAGE_EXTENSIONS, isAllowedImageType } from '@/lib/limits';
import { CODE_LENGTHS } from '@/lib/code-generator';
import { FileTile } from './SendSection';
import { useKeyboardDock } from '@/hooks/useKeyboardDock';

type Result =
  | { kind: 'text'; text: string }
  | { kind: 'image'; blob: Blob; url: string; fileName: string }
  | { kind: 'file'; blob: Blob; url: string; fileName: string };

const isCompleteLength = (code: string) => (CODE_LENGTHS as readonly number[]).includes(code.length);

export function ReceiveSection({ active = true }: { active?: boolean }) {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [result, setResult] = useState<Result | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // On phones, keep the code field just above the on-screen keyboard.
  useKeyboardDock(dockRef, active && status !== 'success');

  // Put the cursor in the code field when this tab is opened.
  useEffect(() => {
    if (active && status !== 'success') inputRef.current?.focus({ preventScroll: true });
  }, [active, status]);

  // Free the object URL when the result is replaced or the section unmounts.
  useEffect(() => {
    if (!result || result.kind === 'text') return;
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const flash = (message: string) => {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2000);
  };

  // The code as currently typed, so answers for an older, shorter code can be ignored.
  const typedRef = useRef('');

  const retrieve = async (code: string) => {
    if (!isCompleteLength(code)) return;
    setStatus('loading');
    setErrorMsg('');
    setNotice('');

    try {
      const res = await fetch(`/api/transfers/${code}/claim`, { method: 'POST', cache: 'no-store' });
      const kind = res.headers.get('X-Transfer-Kind');

      if (res.ok && kind === 'image') {
        const blob = await res.blob();
        const type = blob.type || res.headers.get('Content-Type') || 'image/png';
        const ext = isAllowedImageType(type) ? IMAGE_EXTENSIONS[type] : 'png';
        setResult({ kind: 'image', blob, url: URL.createObjectURL(blob), fileName: `copify-${code}.${ext}` });
        setStatus('success');
        return;
      }

      if (res.ok && kind === 'file') {
        const blob = await res.blob();
        const encoded = res.headers.get('X-File-Name');
        const fileName = encoded ? decodeURIComponent(encoded) : `copify-${code}`;
        setResult({ kind: 'file', blob, url: URL.createObjectURL(blob), fileName });
        setStatus('success');
        return;
      }

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'Failed to retrieve');
      setResult({ kind: 'text', text: data.content });
      setStatus('success');
    } catch (err) {
      // The person kept typing (a 5-character code starts with 3 characters):
      // this answer is about a code they no longer mean.
      if (typedRef.current !== code) return;
      setErrorMsg(err instanceof Error ? err.message : 'Failed to retrieve');
      setStatus('error');
    }
  };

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

  const share = async (blob: Blob, fileName: string) => {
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
  };

  if (status === 'success' && result) {
    return (
      <div className="stack enter" key="result">
        <div className="row-between">
          <span className="eyebrow">Received</span>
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

        {result.kind === 'image' && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- local blob URL */}
            <img src={result.url} alt="Received image" className="result-image enter" />
            <div className="btn-row">
              <a className="btn btn-primary" href={result.url} download={result.fileName}>
                Download
              </a>
              <button className="btn btn-ghost" onClick={() => copyImage(result.blob)}>
                Copy
              </button>
              {canShareFiles(result.blob, result.fileName) && (
                <button className="btn btn-ghost" onClick={() => share(result.blob, result.fileName)}>
                  Share
                </button>
              )}
            </div>
          </>
        )}

        {result.kind === 'file' && (
          <>
            <div className="dropzone" style={{ minHeight: 120 }}>
              <FileTile name={result.fileName} size={result.blob.size} />
            </div>
            <div className="btn-row">
              <a className="btn btn-primary" href={result.url} download={result.fileName}>
                Download
              </a>
              {canShareFiles(result.blob, result.fileName) && (
                <button className="btn btn-ghost" onClick={() => share(result.blob, result.fileName)}>
                  Share
                </button>
              )}
            </div>
          </>
        )}

        {notice && result.kind !== 'text' && (
          <p role="status" className="hint enter" style={{ textAlign: 'center' }}>
            {notice}
          </p>
        )}
      </div>
    );
  }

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
        <p className="hint">From your other device · 3 or 5 characters</p>
      </div>

      {errorMsg && (
        <p role="alert" className="error" style={{ textAlign: 'center' }}>
          {errorMsg}
        </p>
      )}

      <button type="submit" className="btn btn-primary" disabled={!isCompleteLength(code) || status === 'loading'}>
        {status === 'loading' ? <span className="spinner" aria-label="Receiving" /> : 'Receive'}
      </button>
    </form>
  );
}
