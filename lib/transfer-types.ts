// Shapes shared by the API routes and the browser.

import type { ExpiryMinutes } from './limits';

export type TransferKind = 'text' | 'image' | 'file';

/** One image or file inside a transfer, as stored on the server. */
export type StoredItem = {
  path: string;
  mime_type: string;
  file_name: string | null;
  size_bytes: number;
};

/** What the sender declares for each item when creating a transfer. */
export type ItemDeclaration = {
  mime_type: string;
  size_bytes: number;
  file_name?: string;
};

export type CreateRequest =
  | { kind: 'text'; content: string; expires_minutes?: ExpiryMinutes; encrypted?: boolean; key_hash?: string }
  | {
      kind: 'image' | 'file';
      items: ItemDeclaration[];
      expires_minutes?: ExpiryMinutes;
      encrypted?: boolean;
      key_hash?: string;
    };

export type CreateResponse = {
  code: string;
  expires_at: string;
  sender_token: string;
  uploads?: { path: string; token: string }[];
};

/** An item ready to download, with a short-lived signed URL. */
export type ClaimedItem = {
  url: string;
  mime_type: string;
  file_name: string | null;
  size_bytes: number;
};

export type ClaimResponse =
  | { kind: 'text'; content: string; encrypted: boolean }
  | { kind: 'image' | 'file'; items: ClaimedItem[]; encrypted: boolean; receipt: string };

export type ApiError = { error: string; message: string };
