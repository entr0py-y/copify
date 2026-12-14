'use client';

import { MAX_IMAGE_BYTES, MAX_UPLOAD_LABEL, isAllowedImageType, isAllowedMediaType, isVideoType } from './limits';

const EXTENSION_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  '3gp': 'video/3gpp',
};

const MAX_DIMENSION = 4096;

export type PreparedImage = { blob: Blob; type: string };

/** Some browsers leave File.type empty (often for HEIC); fall back to the extension. */
export function detectType(file: File): string {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (file.type === 'video/x-m4v') return 'video/mp4';
  if (file.type) return file.type;
  return EXTENSION_TYPES[ext] ?? '';
}

/** True for anything the Media tab takes: images and videos. */
export function isMediaFile(file: File): boolean {
  const type = detectType(file);
  return type.startsWith('image/') || type.startsWith('video/');
}

/**
 * Returns the image or video ready to upload. Supported images and videos
 * under the size limit are sent untouched. Other images (too large, or a
 * format such as BMP or AVIF) are re-encoded as JPEG in the browser,
 * shrinking them until they fit. Videos can't be shrunk here.
 */
export async function prepareImage(file: File): Promise<PreparedImage> {
  const type = detectType(file);
  if (isVideoType(type)) {
    if (!isAllowedMediaType(type)) throw new Error(`${file.name}: try an MP4, MOV or WebM video.`);
    if (file.size > MAX_IMAGE_BYTES) throw new Error(`${file.name} is larger than ${MAX_UPLOAD_LABEL}.`);
    return { blob: file, type };
  }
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

/** Returns the images and videos in a paste or drop. */
export function mediaFromDataTransfer(data: DataTransfer | null): File[] {
  if (!data) return [];
  return Array.from(data.files).filter(isMediaFile);
}
