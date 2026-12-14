import { describe, expect, it } from 'vitest';
import { createKey, decryptBlob, decryptBytes, decryptText, encryptBlob, encryptBytes, encryptText, keyFromSecret } from '@/lib/e2e';

describe('end-to-end encryption', () => {
  it('round-trips text, including emoji and long input', async () => {
    const { key } = await createKey();
    const text = 'héllo 👋 '.repeat(5000);
    expect(await decryptText(key, await encryptText(key, text))).toBe(text);
  });

  it('round-trips files and restores their type', async () => {
    const { key } = await createKey();
    const original = new Blob([new Uint8Array([1, 2, 3, 250, 0, 7])], { type: 'image/png' });
    const sealed = await encryptBlob(key, original);
    expect(sealed.size).toBe(original.size + 28);
    const opened = await decryptBlob(key, sealed, 'image/png');
    expect(opened.type).toBe('image/png');
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(new Uint8Array(await original.arrayBuffer()));
  });

  it('rebuilds the same key, and the same hash, from the link secret', async () => {
    const sender = await createKey();
    const receiver = await keyFromSecret(sender.secret);
    expect(receiver.hash).toBe(sender.hash);
    expect(sender.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await decryptText(receiver.key, await encryptText(sender.key, 'secret'))).toBe('secret');
  });

  it('refuses the wrong key and tampered data', async () => {
    const a = await createKey();
    const b = await createKey();
    const sealed = await encryptBytes(a.key, new TextEncoder().encode('data'));
    await expect(decryptBytes(b.key, sealed)).rejects.toThrow(/decrypt/);
    sealed[sealed.length - 1] ^= 1;
    await expect(decryptBytes(a.key, sealed)).rejects.toThrow(/decrypt/);
  });

  it('rejects a damaged link secret', async () => {
    await expect(keyFromSecret('tooShort')).rejects.toThrow(/damaged/);
  });
});
