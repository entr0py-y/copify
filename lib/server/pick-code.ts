import 'server-only';
import { randomInt } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ALPHABET, generateCode } from '@/lib/code-generator';
import { guessingSuspected } from './guess-guard';

// Code length follows traffic (transfers that are active right now):
//   fewer than 26 active -> an easy repeated code such as AAA or 777
//   up to 999 active     -> a random 3-character code
//   above that           -> a random 5-character code
// Repeated codes are easy to type but there are only 30 of them, so they are
// also easy to guess. While someone appears to be guessing codes, only
// 5-character codes are handed out.
const REPEATED_CODES = ALPHABET.split('').map((c) => c.repeat(3));
const REPEATED_MAX_ACTIVE = 25;
const SHORT_MAX_ACTIVE = 999;

/** Codes to try, in order. The caller inserts them until one is free. */
export async function candidateCodes(supabase: SupabaseClient): Promise<string[]> {
  const fiveCharOnly = Array.from({ length: 5 }, () => generateCode(5));
  if (await guessingSuspected()) return fiveCharOnly;

  const now = new Date().toISOString();
  const { count, error } = await supabase
    .from('transfers')
    .select('id', { count: 'exact', head: true })
    .is('consumed_at', null)
    .gt('expires_at', now);
  if (error) throw error;
  const active = count ?? 0;

  const candidates: string[] = [];

  if (active <= REPEATED_MAX_ACTIVE) {
    const { data, error: takenError } = await supabase
      .from('transfers')
      .select('code')
      .in('code', REPEATED_CODES)
      .is('consumed_at', null)
      .gt('expires_at', now);
    if (takenError) throw takenError;
    const taken = new Set((data ?? []).map((r) => r.code));
    const free = REPEATED_CODES.filter((c) => !taken.has(c));
    for (let i = 0; i < 3 && free.length > 0; i++) {
      candidates.push(free.splice(randomInt(free.length), 1)[0]);
    }
  }
  if (active <= SHORT_MAX_ACTIVE) {
    for (let i = 0; i < 3; i++) candidates.push(generateCode(3));
  }
  return [...candidates, ...fiveCharOnly];
}

/**
 * Short codes are reused, but used or expired transfers keep their row for a
 * while (so the sender's screen can still show its final state). Rename those
 * rows' codes so the code is free again. Renamed codes contain "-", which
 * never passes code validation, so nobody can claim them.
 */
export async function releaseStaleCode(supabase: SupabaseClient, code: string) {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('transfers')
    .select('id')
    .eq('code', code)
    .or(`consumed_at.not.is.null,expires_at.lte."${now}"`);
  if (error) throw error;

  for (const row of data ?? []) {
    const { error: renameError } = await supabase
      .from('transfers')
      .update({ code: `${code}-${String(row.id).slice(0, 8)}` })
      .eq('id', row.id);
    if (renameError) throw renameError;
  }
}

/**
 * Keeps active codes prefix-free, so the receive screen can submit as soon as
 * 3 characters are typed: a new 5-character code must not start with an
 * active 3-character code, and a new 3-character code must not be the start
 * of an active 5-character code.
 */
export async function clashesWithPrefix(supabase: SupabaseClient, code: string): Promise<boolean> {
  const now = new Date().toISOString();
  let query = supabase
    .from('transfers')
    .select('id', { count: 'exact', head: true })
    .is('consumed_at', null)
    .gt('expires_at', now);
  // Code characters are letters and digits only, so they are safe in a LIKE pattern.
  query = code.length === 5 ? query.eq('code', code.slice(0, 3)) : query.like('code', `${code}__`);
  const { count, error } = await query;
  if (error) throw error;
  return (count ?? 0) > 0;
}
