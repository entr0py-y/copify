// Shapes shared by the API routes and the browser.

import type { ExpiryMinutes } from './limits';

export type TransferKind = 'text' | 'image' | 'file';

/** One image or file inside a transfer, as stored on the server. */
export type StoredItem = {
  path: string;
  mime_type: string;
  file_name: string | null;
  size_bytes: number;
  /** Storage paths of the parts, in order, when the file was split. */
  parts?: string[];
};

/** Where an item's bytes are in storage: one object, or its parts in order. */
export function itemPaths(item: Pick<StoredItem, 'path' | 'parts'>): string[] {
  return item.parts?.length ? item.parts : [item.path];
}

/** What the sender declares for each item when creating a transfer. */
export type ItemDeclaration = {
  mime_type: string;
  size_bytes: number;
  file_name?: string;
  /** Sizes of the parts as uploaded, when the file is split. They add up to size_bytes. */
  part_sizes?: number[];
};

export type CreateRequest =
  | {
      kind: 'text';
      content: string;
      expires_minutes?: ExpiryMinutes;
      encrypted?: boolean;
      key_hash?: string;
      /** True: anyone with the code can receive it until it expires. Default: one receiver. */
      multi?: boolean;
    }
  | {
      kind: 'image' | 'file';
      items: ItemDeclaration[];
      expires_minutes?: ExpiryMinutes;
      encrypted?: boolean;
      key_hash?: string;
      multi?: boolean;
    };

export type CreateResponse = {
  code: string;
  expires_at: string;
  sender_token: string;
  /** One signed upload per part, items in order and each item's parts in order. */
  uploads?: { path: string; token: string }[];
};

/** An item ready to download: short-lived signed URLs for its parts, in order. */
export type ClaimedItem = {
  urls: string[];
  mime_type: string;
  file_name: string | null;
  size_bytes: number;
};

export type ClaimResponse =
  | { kind: 'text'; content: string; encrypted: boolean }
  | { kind: 'image' | 'file'; items: ClaimedItem[]; encrypted: boolean; receipt: string };

export type ApiError = { error: string; message: string };
