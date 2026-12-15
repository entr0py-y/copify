'use client';
import { useEffect, useRef, useState } from 'react';

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };

/**
 * Camera view that reads QR codes. Uses the browser's built-in BarcodeDetector
 * where there is one (Android Chrome); elsewhere (Safari, iOS) loads the small
 * jsQR decoder on demand.
 */
export function QrScanner({
  onResult,
  onClose,
  closeLabel = 'Type the code instead',
}: {
  onResult: (text: string) => void;
  onClose: () => void;
  closeLabel?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(true);
  const doneRef = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const finish = (text: string) => {
      if (doneRef.current) return;
      doneRef.current = true;
      if (navigator.vibrate) navigator.vibrate(30);
      onResult(text);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser cannot use the camera here. Use your camera app instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch (e) {
        const name = (e as DOMException)?.name;
        setError(
          name === 'NotAllowedError'
            ? 'Camera access was blocked. Allow it in your browser settings, or use your camera app.'
            : 'Could not start the camera.'
        );
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());

      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play().catch(() => {});
      setStarting(false);

      const BarcodeDetectorCtor = (window as unknown as { BarcodeDetector?: new (o: object) => Detector }).BarcodeDetector;
      const detector = BarcodeDetectorCtor ? new BarcodeDetectorCtor({ formats: ['qr_code'] }) : null;
      const jsQR = detector ? null : (await import('jsqr')).default;

      let busy = false;
      const tick = async () => {
        if (stopped || doneRef.current) return;
        frame = requestAnimationFrame(tick);
        if (busy || video.readyState < 2 || !ctx) return;
        busy = true;
        try {
          if (detector) {
            const found = await detector.detect(video);
            if (found[0]?.rawValue) finish(found[0].rawValue);
          } else if (jsQR) {
            // Decode a scaled-down frame: fast enough on old phones.
            const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.round(video.videoWidth * scale);
            canvas.height = Math.round(video.videoHeight * scale);
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const found = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            if (found?.data) finish(found.data);
          }
        } catch {
          // A bad frame: try the next one.
        } finally {
          busy = false;
        }
      };
      frame = requestAnimationFrame(tick);
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);

  return (
    <div className="stack center enter" style={{ gap: 14, paddingTop: 8 }}>
      <p className="eyebrow">Scan QR code</p>
      <div className="scanner">
        <video ref={videoRef} playsInline muted aria-label="Camera view" />
        {!error && <span className="scanner-frame" aria-hidden />}
        {starting && !error && <span className="spinner scanner-spinner" aria-label="Starting camera" />}
      </div>
      {error ? (
        <p role="alert" className="error" style={{ textAlign: 'center' }}>
          {error}
        </p>
      ) : (
        <p className="hint">Point at the QR code on the other device.</p>
      )}
      <button type="button" className="link" onClick={onClose}>
        {closeLabel}
      </button>
    </div>
  );
}
