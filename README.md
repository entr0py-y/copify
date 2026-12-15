# Copify

Move text, photos, videos and any kind of file between devices with a short code. No accounts.

- The sender pastes text, or picks up to 10 photos, videos or files (200 MB in total), and gets a code,
  a QR code and a link.
- The receiver types the code, scans the QR code or opens the link on another device.
  A full code is received as soon as it's typed.
- The sender chooses how long the code lasts: 1 minute, 10 minutes or 1 hour. A code works once.
- **End-to-end encryption** (optional): content is encrypted in the sender's browser and the key
  travels only in the link's `#fragment`, which never reaches the server. The server keeps a hash
  of the key and refuses to hand the transfer to anyone without it, so the code alone can neither
  open it nor use it up. File names are not encrypted.
- Codes get longer with traffic: an easy repeated code like `AAA` or `777` while fewer than 26
  transfers are active, a random 3-character code up to 999, and a random 5-character code above
  that or while someone seems to be guessing codes. Active codes are kept prefix-free, so a
  3-character code is never the start of a 5-character one.
- Installed as an app on Android, Copify appears in the share menu of other apps. (iOS does not
  support this for web apps.)
- Files are deleted from storage as soon as the receiver has them; expired transfers are cleaned up.

Built with Next.js (App Router) and Supabase (Postgres and Storage).

## How it works

| Step | What happens |
| --- | --- |
| Send text | `POST /api/transfers` stores the text (or its ciphertext) and returns a code and a secret sender token. |
| Send media or files | Files over 8 MB are split into parts in the browser and joined again on the receiving device; each part is encrypted separately. Four parts go up or down at a time, which is faster than one big upload (and Supabase's free plan stores at most 50 MB per file anyway). The same call returns one signed upload link per part. The browser uploads straight to Supabase Storage, then calls `POST /api/transfers/<code>/ready`, which checks every file arrived. Only then does the sender see the code, and its timer starts (until then the transfer has 30 minutes to finish uploading). |
| Receive | `POST /api/transfers/<code>/claim` claims the transfer in one database step (`claim_transfer`), so it succeeds once. Text comes back as JSON; media and files come back as short-lived download links (15 minutes). For encrypted transfers the request must carry the key's hash (`x-key-hash`). |
| Receipt | After downloading, the receiver calls `POST /api/receipts` and the files are deleted from storage at once. Without a receipt they are deleted once the links expire. Supabase's CDN may keep serving a download link it has already cached until that link expires (15 minutes at most); the link carries a secret token only the receiver has. |
| Sender status | The sender's screen polls `GET /api/transfers/<code>/status` with its sender token. |
| Cancel | `DELETE /api/transfers/<code>` with the sender token removes the transfer and its files. |
| Health | `GET /api/health` says whether the server's settings are present and the database is reachable and migrated (never the values). |

The browser never reads the database directly. All access goes through these routes, which use
the server-only service role key. Creations and claims are rate limited per IP, and a site-wide
guard switches to 5-character codes when many wrong codes are tried. Both counts are kept in the
database (`rate_counters`), so they survive restarts.

## Setup

1. **Database.** In the Supabase SQL Editor, run these in order:
   1. [`migration.sql`](./supabase/migration.sql)
   2. [`migration-002-secure-and-images.sql`](./supabase/migration-002-secure-and-images.sql): locks the table down, creates the private `transfers` bucket
   3. [`migration-003-files.sql`](./supabase/migration-003-files.sql): file transfers (any type of file)
   4. [`migration-004-50mb.sql`](./supabase/migration-004-50mb.sql): 50 MB per stored file, the free plan's maximum (`MAX_PART_BYTES`)
   5. [`migration-005-items-e2e-limits.sql`](./supabase/migration-005-items-e2e-limits.sql): several items per code, encryption, receipts, database-backed rate limits
   6. [`migration-006-videos.sql`](./supabase/migration-006-videos.sql): lets the bucket take MP4, MOV, WebM and 3GP videos (`ALLOWED_VIDEO_TYPES`)
2. **Environment.** Copy `.env.example` to `.env.local` and fill in the values from
   Supabase → Project Settings → API. `SUPABASE_SERVICE_ROLE_KEY` is secret: server only.
   Optionally set `ALERT_WEBHOOK_URL` to a Slack or Discord incoming webhook to be told about
   server errors (at most once every 5 minutes per kind of error).
3. **Run.**

   ```bash
   npm install
   npm run dev
   ```

## Tests

```bash
npm test                                  # unit tests (Vitest)
npm run smoke                             # real transfers against http://localhost:3000
BASE_URL=https://your-site npm run smoke  # ...or against a deployed site
```

The smoke test reads the Supabase keys from `.env.local`, creates and receives real transfers
(text, encrypted text, several files) and checks they are cleaned up.

## Deploy on Render

Deploy as a Render **Web Service** (not a Static Site): the API runs in Next.js route handlers.
[`render.yaml`](./render.yaml) builds with `npm run build` and starts with `npm start`. Set these
environment variables on the service:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ALERT_WEBHOOK_URL` (optional)

After deploying, open `/api/health` on the site: it should say `"ok": true`.
