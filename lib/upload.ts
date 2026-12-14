'use client';

import { STORAGE_BUCKET } from './limits';

/**
 * Uploads one file (or part) to a Supabase signed upload URL, reporting
 * progress as bytes go out. fetch() can't report upload progress, so this
 * uses XMLHttpRequest. Returns a promise and a way to abort it.
 */
export function uploadToSignedUrl(
  path: string,
  token: string,
  body: Blob,
  contentType: string,
  onProgress: (sentBytes: number) => void
): { done: Promise<void>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const url = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/upload/sign/${STORAGE_BUCKET}/${path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}?token=${encodeURIComponent(token)}`;

  const done = new Promise<void>((resolve, reject) => {
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(body.size);
        resolve();
      } else {
        reject(new Error('Upload failed. Check your connection and try again.'));
      }
    };
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    xhr.onabort = () => reject(new Error('Cancelled'));
  });

  xhr.open('PUT', url);
  xhr.setRequestHeader('apikey', process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '');
  xhr.setRequestHeader('Content-Type', contentType);
  xhr.setRequestHeader('x-upsert', 'false');
  xhr.send(body);

  return { done, abort: () => xhr.abort() };
}
