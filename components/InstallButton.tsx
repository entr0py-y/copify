'use client';
import { useEffect, useState } from 'react';

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

/**
 * "Install app": adds Copify to the home screen or app list. Chrome, Edge and
 * Android browsers offer a one-tap install; iPhone and iPad have no prompt, so
 * the button shows the Add to Home Screen steps instead.
 */
export function InstallButton() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [tip, setTip] = useState(false);
  const [installed, setInstalled] = useState(true); // hidden until we know it isn't installed yet

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true;
    if (standalone) return;
    setInstalled(false);

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setInstalled(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);

    // iPhone and iPad: Safari's Share sheet is the only way in. Other iOS browsers can't install the app.
    const ua = navigator.userAgent;
    setIos(/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed || (!deferred && !ios)) return null;

  const install = async () => {
    if (!deferred) return setTip((t) => !t);
    await deferred.prompt();
    const { outcome } = await deferred.userChoice;
    setDeferred(null);
    if (outcome === 'accepted') setInstalled(true);
  };

  const inBrowserNote = /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);

  return (
    <span className="install">
      <button type="button" className="star-link install-btn" onClick={install} aria-expanded={deferred ? undefined : tip} aria-label="Install Copify app">
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden>
          <path d="M8 2.5v7.5m0 0L5 7m3 3 3-3M3 12.5h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="install-text">Install app</span>
      </button>
      {tip && !deferred && (
        <span className="install-tip" role="status">
          {inBrowserNote ? (
            <>Open this page in Safari, then tap Share and “Add to Home Screen”.</>
          ) : (
            <>
              Tap <strong>Share</strong> <span aria-hidden>⬆︎</span>, then <strong>Add to Home Screen</strong>. Copify
              will sit in your apps like any other.
            </>
          )}
        </span>
      )}
    </span>
  );
}
