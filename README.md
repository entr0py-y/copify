# Copify

Move text, images and small files (PDF, STL, …) between devices with a short code. No accounts.

- The sender pastes text, or picks an image or a small file, and gets a code.
- The receiver types the code on another device and gets the text, image or file.
- Codes get longer with traffic: an easy repeated code like `AAA` or `777`
  while fewer than 26 transfers are active, a random 3-character code up to
  999, and a random 5-character code above that.
- A code works once and expires after 10 minutes. Images and files are deleted from
  storage as soon as they are received, and expired transfers are cleaned up.

Built with Next.js (App Router) and Supabase (Postgres and Storage).

## How it works

| Step | What happens |
| --- | --- |
| Send text | `POST /api/transfers` stores the text and returns a code and a secret sender token. |
| Send image or file | The same call returns a one-time signed upload link. The browser uploads straight to Supabase Storage, then calls `POST /api/transfers/<code>/ready`, which checks that the file arrived. |
| Receive | `POST /api/transfers/<code>/claim` claims the transfer in one database step (the `claim_transfer` function), so it can only succeed once. Text comes back as JSON; an image or file comes back as the file itself and is then deleted. Files are always sent as downloads (`Content-Disposition: attachment`), never shown in the page. |
| Sender status | The sender's screen polls `GET /api/transfers/<code>/status` with its sender token to show "Transfer complete" or "Code expired". |
| Cancel | `DELETE /api/transfers/<code>` with the sender token removes the transfer and its image or file. |

The browser never reads the database directly. All access goes through these
routes, which use the server-only service role key. Claims and creations are
rate limited per IP (in memory, per server instance).

## Setup

1. **Database.** In the Supabase SQL Editor, run
   [`supabase/migration.sql`](./supabase/migration.sql) and then
   [`supabase/migration-002-secure-and-images.sql`](./supabase/migration-002-secure-and-images.sql).
   The second one locks the table down, adds image support and creates the
   private `transfers` storage bucket (10 MB limit, image types only).
   Then run [`supabase/migration-003-files.sql`](./supabase/migration-003-files.sql),
   which adds small-file transfers. Allowed types are listed in
   [`lib/limits.ts`](./lib/limits.ts) (`FILE_EXTENSIONS`).
   Finally run [`supabase/migration-004-50mb.sql`](./supabase/migration-004-50mb.sql),
   which raises the upload limit to 50 MB (`MAX_UPLOAD_MB` in `lib/limits.ts`).
2. **Environment.** Copy `.env.example` to `.env.local` and fill in the values
   from Supabase → Project Settings → API. `SUPABASE_SERVICE_ROLE_KEY` is
   secret: it must only ever be set on the server.
3. **Run.**

   ```bash
   npm install
   npm run dev
   ```

   Open http://localhost:3000.

## Deploy on Render

Deploy as a Render **Web Service** (not a Static Site): the API runs in
Next.js route handlers. [`render.yaml`](./render.yaml) builds with
`npm run build` and starts with `npm start`. Set these environment variables
on the service:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

The rate limiter keeps its counts in memory, which is fine for one instance.
If you scale to several instances, move it to a shared store such as Redis.
