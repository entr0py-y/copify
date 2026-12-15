'use client';

import { useEffect, useState } from 'react';

export type TransferStatus = 'uploading' | 'waiting' | 'consumed' | 'expired';

const POLL_MS = 1000; // how soon the sender sees it was received

/**
 * Polls the sender-only status endpoint until the transfer is received or
 * expires. Returns null until the first answer arrives.
 */
export function useTransferStatus(code: string | null, senderToken: string | null) {
  const [status, setStatus] = useState<TransferStatus | null>(null);

  useEffect(() => {
    setStatus(null);
    if (!code || !senderToken) return;

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const res = await fetch(`/api/transfers/${code}/status`, {
          headers: { 'x-sender-token': senderToken },
          cache: 'no-store',
        });
        if (res.ok) {
          const data: { status: TransferStatus } = await res.json();
          if (stopped) return;
          setStatus(data.status);
          if (data.status === 'consumed' || data.status === 'expired') return;
        }
      } catch {
        // Network hiccup: try again on the next tick.
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };

    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [code, senderToken]);

  return status;
}

/** Seconds remaining until an ISO timestamp, updated every second. */
export function useSecondsLeft(expiresAt: string | null) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  if (!expiresAt) return null;
  return Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000));
}
