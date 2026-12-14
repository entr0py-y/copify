import 'server-only';

// Reports server errors. Always logs; when ALERT_WEBHOOK_URL is set (a Slack
// or Discord incoming webhook), also posts a short message there. Each place
// alerts at most once every 5 minutes so a burst of failures doesn't spam.

const THROTTLE_MS = 5 * 60 * 1000;
const lastSent = new Map<string, number>();

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function reportError(where: string, error: unknown) {
  console.error(`[copify] ${where}:`, error);

  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  const now = Date.now();
  if (now - (lastSent.get(where) ?? 0) < THROTTLE_MS) return;
  lastSent.set(where, now);

  const text = `Copify error in ${where}: ${describe(error).slice(0, 500)}`;
  // `text` is read by Slack, `content` by Discord; each ignores the other.
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, content: text }),
  }).catch((e) => console.error('[copify] alert webhook failed:', e));
}
