// End-to-end smoke test against a running Copify server and its Supabase project.
//
//   npm run smoke                         (http://localhost:3000, keys from .env.local)
//   BASE_URL=https://your-site npm run smoke
//
// Creates real transfers, receives them, and checks they are cleaned up. Uses
// a made-up client IP per run so it doesn't eat into your own rate limit.

import { randomBytes, createHash } from 'node:crypto';

const BASE = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const IP = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

let failures = 0;
const ok = (name) => console.log(`  ✓ ${name}`);
const fail = (name, detail) => {
  failures++;
  console.log(`  ✗ ${name}${detail ? `: ${detail}` : ''}`);
};
const check = (cond, name, detail) => (cond ? ok(name) : fail(name, detail));

async function api(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'x-forwarded-for': IP, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {}
  return { status: res.status, body };
}

const create = (body) => api('/api/transfers', { method: 'POST', body: JSON.stringify(body) });
const claim = (code, keyHash) =>
  api(`/api/transfers/${code}/claim`, { method: 'POST', headers: keyHash ? { 'x-key-hash': keyHash } : {} });
const cancel = (code, token) => api(`/api/transfers/${code}`, { method: 'DELETE', headers: { 'x-sender-token': token } });

async function upload(path, token, bytes, type = 'application/octet-stream') {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/upload/sign/transfers/${path}?token=${token}`, {
    method: 'PUT',
    headers: { apikey: ANON_KEY, 'Content-Type': type },
    body: bytes,
  });
  return res.ok;
}

console.log(`Smoke test against ${BASE}\n`);

console.log('Health');
{
  const { status, body } = await api('/api/health');
  check(status === 200 && body?.ok, 'server is configured and migrated', JSON.stringify(body));
}

console.log('Text');
{
  const { status, body } = await create({ kind: 'text', content: 'hello smoke', expires_minutes: 1 });
  check(status === 201 && body?.code, 'creates a 1-minute text transfer', JSON.stringify(body));
  const expiresIn = (new Date(body.expires_at) - Date.now()) / 1000;
  check(expiresIn > 30 && expiresIn <= 61, '1-minute expiry is honoured', `${expiresIn}s`);
  const first = await claim(body.code);
  check(first.body?.content === 'hello smoke', 'receives the text', JSON.stringify(first.body));
  const second = await claim(body.code);
  check(second.status === 410, 'a code works only once', String(second.status));
}

console.log('Validation');
{
  check((await create({ kind: 'text', content: 'x', expires_minutes: 5 })).status === 400, 'rejects other expiry times');
  const tooMany = Array.from({ length: 11 }, (_, i) => ({ file_name: `${i}.pdf`, size_bytes: 10 }));
  check((await create({ kind: 'file', items: tooMany })).status === 400, 'rejects more than 10 items');
  const MB = 1024 * 1024;
  check(
    (await create({ kind: 'file', items: [{ file_name: 'big.bin', size_bytes: 60 * MB }] })).status === 400,
    'rejects a file over 50 MB that is not split into parts'
  );
  check(
    (await create({ kind: 'file', items: [{ file_name: 'big.bin', size_bytes: 60 * MB, part_sizes: [40 * MB, 10 * MB] }] })).status === 400,
    "rejects parts that don't add up"
  );
  check(
    (await create({ kind: 'file', items: [{ file_name: 'big.bin', size_bytes: 60 * MB, part_sizes: [60 * MB] }] })).status === 400,
    'rejects a part over 50 MB'
  );
  const huge = Array.from({ length: 6 }, () => 40 * MB);
  check(
    (await create({ kind: 'file', items: [{ file_name: 'huge.bin', size_bytes: 240 * MB, part_sizes: huge }] })).status === 400,
    'rejects more than 200 MB in total'
  );
}

console.log('Big file in parts');
{
  const partBytes = [randomBytes(3000), randomBytes(3000), randomBytes(1234)];
  const whole = Buffer.concat(partBytes);
  const { status, body } = await create({
    kind: 'file',
    items: [{ file_name: 'movie.mkv', size_bytes: whole.length, part_sizes: partBytes.map((p) => p.length) }],
  });
  check(status === 201 && body?.uploads?.length === 3, 'one upload link per part', JSON.stringify(body));
  const sent = await Promise.all(body.uploads.map((u, i) => upload(u.path, u.token, partBytes[i])));
  check(sent.every(Boolean), 'uploads all three parts');
  const ready = await api(`/api/transfers/${body.code}/ready`, { method: 'POST', headers: { 'x-sender-token': body.sender_token } });
  check(ready.status === 200, 'ready once every part is there', JSON.stringify(ready.body));
  const got = await claim(body.code);
  const urls = got.body?.items?.[0]?.urls ?? [];
  check(urls.length === 3, 'receives the three parts in order', JSON.stringify(got.body));
  const joined = Buffer.concat(await Promise.all(urls.map((u) => fetch(u).then(async (r) => Buffer.from(await r.arrayBuffer())))));
  check(joined.equals(whole), 'joined parts match the original file byte for byte');
  if (got.body?.receipt) await api('/api/receipts', { method: 'POST', headers: { 'x-receipt': got.body.receipt } });
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (SERVICE_KEY) {
    const folder = body.uploads[0].path.split('/')[0];
    const list = await fetch(`${SUPABASE_URL}/storage/v1/object/list/transfers`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: folder }),
    }).then((r) => r.json());
    check(Array.isArray(list) && list.length === 0, 'every part is deleted once the receiver confirms', JSON.stringify(list));
  }
}

console.log('Encrypted text');
{
  const keyHash = createHash('sha256').update(randomBytes(32)).digest('hex');
  const { status, body } = await create({ kind: 'text', content: 'CIPHERTEXT', encrypted: true, key_hash: keyHash });
  check(status === 201, 'creates an encrypted transfer', JSON.stringify(body));
  const noKey = await claim(body.code);
  check(noKey.status === 403 && noKey.body?.error === 'ENCRYPTED', 'the code alone is refused', JSON.stringify(noKey.body));
  const wrongKey = await claim(body.code, 'f'.repeat(64));
  check(wrongKey.status === 403, 'a wrong key is refused');
  const withKey = await claim(body.code, keyHash);
  check(withKey.body?.content === 'CIPHERTEXT' && withKey.body?.encrypted === true, 'the right key receives it (not used up by the failed tries)');
}

console.log('Several files');
if (!SUPABASE_URL || !ANON_KEY) {
  fail('needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY');
} else {
  const files = [randomBytes(2048), randomBytes(4096)];
  const { status, body } = await create({
    kind: 'file',
    items: [
      { file_name: 'setup.exe', size_bytes: files[0].length },
      { file_name: 'Makefile', size_bytes: files[1].length },
    ],
  });
  check(status === 201 && body?.uploads?.length === 2, 'creates a 2-file transfer (any type, even no extension)', JSON.stringify(body));

  const early = await claim(body.code);
  check(early.status === 409, 'not receivable before the upload finishes', String(early.status));

  const uploaded = await Promise.all(body.uploads.map((u, i) => upload(u.path, u.token, files[i])));
  check(uploaded.every(Boolean), 'uploads both files');
  const ready = await api(`/api/transfers/${body.code}/ready`, { method: 'POST', headers: { 'x-sender-token': body.sender_token } });
  check(ready.status === 200, 'marks the transfer ready', JSON.stringify(ready.body));
  const left = (new Date(ready.body?.expires_at).getTime() - Date.now()) / 60000;
  check(left > 9.5 && left <= 10, "the code's 10-minute timer starts when the upload is done", String(left));
  const upfront = (new Date(body.expires_at).getTime() - Date.now()) / 60000;
  check(upfront > 35, 'until then it only has an upload deadline', String(upfront));

  const got = await claim(body.code);
  check(got.body?.items?.length === 2 && got.body?.receipt, 'receives two download links', JSON.stringify(got.body));
  const downloads = await Promise.all(got.body.items.map((i) => fetch(i.urls[0]).then((r) => r.arrayBuffer())));
  check(
    downloads.every((d, i) => Buffer.from(d).equals(files[i])),
    'both files arrive byte for byte'
  );
  check(got.body.items[0].file_name === 'setup.exe' && got.body.items[1].file_name === 'Makefile', 'keeps file names');

  const status2 = await api(`/api/transfers/${body.code}/status`, { headers: { 'x-sender-token': body.sender_token } });
  check(status2.body?.status === 'consumed', "sender's screen sees it was received");

  await api('/api/receipts', { method: 'POST', headers: { 'x-receipt': got.body.receipt } });
  // Ask storage directly: the CDN may keep serving the (secret, short-lived)
  // download link from cache until it expires.
  const folder = body.uploads[0].path.split('/')[0];
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (SERVICE_KEY) {
    const list = await fetch(`${SUPABASE_URL}/storage/v1/object/list/transfers`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: folder }),
    }).then((r) => r.json());
    check(Array.isArray(list) && list.length === 0, 'files are deleted once the receiver confirms', JSON.stringify(list));
  } else {
    console.log('  - skipped the deletion check (needs SUPABASE_SERVICE_ROLE_KEY)');
  }
}

console.log('Video');
{
  const bytes = randomBytes(4096);
  const { status, body } = await create({
    kind: 'image',
    items: [{ mime_type: 'video/mp4', size_bytes: bytes.length, file_name: 'clip.mp4' }],
    expires_minutes: 1,
  });
  check(status === 201 && body?.uploads?.length === 1, 'accepts an MP4 in a media transfer', JSON.stringify(body));
  const up = body?.uploads?.[0];
  check(up && (await upload(up.path, up.token, bytes, 'video/mp4')), 'storage accepts the video upload');
  const ready = await api(`/api/transfers/${body.code}/ready`, { method: 'POST', headers: { 'x-sender-token': body.sender_token } });
  check(ready.status === 200, 'marks the video ready', JSON.stringify(ready.body));
  const got = await claim(body.code);
  const item = got.body?.items?.[0];
  check(item?.mime_type === 'video/mp4' && item?.file_name === 'clip.mp4', 'receives it as video/mp4', JSON.stringify(got.body));
  const down = item ? Buffer.from(await (await fetch(item.urls[0])).arrayBuffer()) : null;
  check(down?.equals(bytes), 'downloaded video matches what was sent');
  if (got.body?.receipt) await api('/api/receipts', { method: 'POST', headers: { 'x-receipt': got.body.receipt } });
  const bad = await create({ kind: 'image', items: [{ mime_type: 'video/x-msvideo', size_bytes: 10 }] });
  check(bad.status === 400, 'refuses unsupported video types');
}

console.log('Cancel');
{
  const { body } = await create({ kind: 'text', content: 'cancel me' });
  await cancel(body.code, body.sender_token);
  check((await claim(body.code)).status === 404, 'a cancelled code stops working');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
