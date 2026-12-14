'use client';

import { MAX_IMAGE_BYTES, MAX_UPLOAD_LABEL, isAllowedImageType } from './limits';

const EXTENSION_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
};

const MAX_DIMENSION = 4096;

export type PreparedImage = { blob: Blob; type: string };

/** Some browsers leave File.type empty (often for HEIC); fall back to the extension. */
function detectType(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_TYPES[ext] ?? '';
}

/**
 * Returns the image ready to upload. Supported images under the size limit
 * are sent untouched. Anything else (too large, or a format such as BMP or
 * AVIF) is re-encoded as JPEG in the browser, shrinking it until it fits.
 */
export async function prepareImage(file: File): Promise<PreparedImage> {
  const type = detectType(file);
  if (isAllowedImageType(type) && file.size <= MAX_IMAGE_BYTES) {
    return { blob: file, type };
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(
      file.size > MAX_IMAGE_BYTES
        ? `This image is larger than ${MAX_UPLOAD_LABEL} and could not be resized in this browser.`
        : 'This image format is not supported. Try PNG, JPEG, WebP, GIF or HEIC.'
    );
  }

  try {
    let scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt++) {
      const blob = await encodeJpeg(bitmap, scale, attempt === 0 ? 0.9 : 0.82);
      if (blob.size <= MAX_IMAGE_BYTES) return { blob, type: 'image/jpeg' };
      scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
  throw new Error('This image is too large to send, even after resizing.');
}

function encodeJpeg(bitmap: ImageBitmap, scale: number, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('Canvas is not available'));
  // JPEG has no transparency: paint a white background first.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/jpeg', quality)
  );
}

/** Converts any image blob to PNG, the only image type browsers reliably allow on the clipboard. */
export async function toPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/png')
    );
  } finally {
    bitmap.close();
  }
}

/** Returns the first image file in a paste or drop, if any. */
export function imageFromDataTransfer(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const file of Array.from(data.files)) {
    if (file.type.startsWith('image/') || detectType(file).startsWith('image/')) return file;
  }
  return null;
}
