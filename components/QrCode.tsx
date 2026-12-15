'use client';
import { useEffect, useState, type CSSProperties } from 'react';
import QRCode from 'qrcode';

/** A QR code for `value`, drawn as SVG in the page's ink colour. */
export function QrCode({
  value,
  size = 148,
  label = 'QR code for the receive link',
}: {
  value: string;
  size?: number;
  label?: string;
}) {
  const [svg, setSvg] = useState('');

  useEffect(() => {
    let cancelled = false;
    QRCode.toString(value, {
      type: 'svg',
      margin: 0,
      errorCorrectionLevel: 'M',
      color: { dark: '#161514', light: '#ffffff' },
    })
      .then((s) => !cancelled && setSvg(s))
      .catch(() => !cancelled && setSvg(''));
    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <div
      className="qr"
      role="img"
      aria-label={label}
      style={{ '--qr': `${size}px` } as CSSProperties}
      // The SVG is generated locally from our own link, not from user HTML.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
