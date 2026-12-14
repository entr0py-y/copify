import { describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { parseCopifyLink } from '@/lib/qr-link';

describe('parseCopifyLink', () => {
  it('reads the code and key from a Copify link on any host', () => {
    expect(parseCopifyLink('https://copify.example/?c=aaa#k=abc_DEF-123')).toEqual({ code: 'AAA', secret: 'abc_DEF-123' });
    expect(parseCopifyLink('http://localhost:3000/?c=XNX7A')).toEqual({ code: 'XNX7A', secret: null });
  });

  it('accepts a bare code', () => {
    expect(parseCopifyLink(' 7t7 ')).toEqual({ code: '7T7', secret: null });
  });

  it.each(['https://example.com/', 'https://x/?c=ABCD', 'javascript:alert(1)', 'hello world', ''])('rejects %j', (text) => {
    expect(parseCopifyLink(text)).toBeNull();
  });
});

describe('QR round trip', () => {
  it('the scanner decoder reads the QR codes the sender shows', async () => {
    const link = 'https://copify.example/?c=PPP#k=' + 'x'.repeat(43);
    const png = PNG.sync.read(await QRCode.toBuffer(link, { margin: 2, scale: 4 }));
    const found = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    expect(found?.data).toBe(link);
    expect(parseCopifyLink(found!.data)?.code).toBe('PPP');
  });
});
