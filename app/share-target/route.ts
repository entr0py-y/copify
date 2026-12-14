import { NextResponse } from 'next/server';

// Fallback for the share target when the service worker isn't running (it
// normally handles shares itself; see public/sw.js). Files can't be passed
// on from here, so only shared text is kept.
export async function POST(request: Request) {
  let text = '';
  try {
    const form = await request.formData();
    text = ['title', 'text', 'url']
      .map((k) => form.get(k))
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join('\n')
      .slice(0, 4000);
  } catch {
    // Not form data: open the page without anything.
  }
  const target = new URL('/', request.url);
  if (text) target.searchParams.set('text', text);
  return NextResponse.redirect(target, 303);
}
