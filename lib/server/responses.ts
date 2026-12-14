import 'server-only';
import { NextResponse } from 'next/server';

export function errorResponse(status: number, error: string, message: string, headers?: HeadersInit) {
  return NextResponse.json(
    { error, message },
    { status, headers: { 'Cache-Control': 'no-store', ...headers } }
  );
}

export function tooManyRequests(retryAfterSeconds: number) {
  return errorResponse(429, 'RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.', {
    'Retry-After': String(retryAfterSeconds),
  });
}
