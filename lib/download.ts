'use client';

/**
 * Downloads a file, reporting progress as bytes arrive. fetch() can't report
 * progress for a whole download, so this uses XMLHttpRequest.
 */
export function downloadBlob(url: string, onProgress: (loadedBytes: number) => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'blob';
    xhr.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof Blob) {
        onProgress(xhr.response.size);
        resolve(xhr.response);
      } else {
        reject(new Error('Download failed. Check your connection.'));
      }
    };
    xhr.onerror = () => reject(new Error('Download failed. Check your connection.'));
    xhr.send();
  });
}
