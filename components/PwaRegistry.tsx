'use client';
import { useEffect } from 'react';

export function PwaRegistry() {
  useEffect(() => {
    // The service worker caches built assets, which would get in the way of
    // `next dev` hot reloading.
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;

    const register = () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.error('Service Worker registration failed:', err);
      });
    };

    // The load event has usually already fired by the time this effect runs.
    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
      return () => window.removeEventListener('load', register);
    }
  }, []);

  return null;
}
