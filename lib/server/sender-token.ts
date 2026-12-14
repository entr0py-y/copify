import 'server-only';
import { createHash, randomBytes } from 'node:crypto';

// The sender gets a secret token when creating a transfer. Only its hash is
// stored. It lets the sender (and nobody else) check the transfer's status
// and mark an image upload as finished.

export function generateSenderToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSenderToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
