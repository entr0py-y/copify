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
//
// Everything needed to choose is read in one go, with the reads running side
// by side: each trip to the database costs a noticeable fraction of a second.
const REPEATED_CODES = ALPHABET.split('').map((c) => c.repeat(3));
const REPEATED_MAX_ACTIVE = 25;
const SHORT_MAX_ACTIVE = 999;
const REPEATED_TRIES = 3;
const SHORT_TRIES = 3;
const LONG_TRIES = 5;

/** A transfer row whose code matters to the codes being considered. */
export type CodeRow = { id: string; code: string; consumed_at: string | null; expires_at: string };

export type CodePlan = {
  guessing: boolean;
  active: number;
  short: string[]; // random 3-character codes to consider
  long: string[]; // random 5-character codes to consider
  rows: CodeRow[]; // every row whose code equals or extends a code being considered
};

/** A code that can be inserted, and the ids of used or expired rows still holding it. */
export type Candidate = { code: string; stale: string[] };

/** Reads what choosing a code needs: one round of parallel queries. */
export async function loadCodePlan(supabase: SupabaseClient): Promise<CodePlan> {
  const short = Array.from({ length: SHORT_TRIES }, () => generateCode(3));
  const long = Array.from({ length: LONG_TRIES }, () => generateCode(5));
  const threes = [...REPEATED_CODES, ...short];
  // Code characters are letters and digits only, so they are safe in a filter.
  const filter = [
    `code.in.(${[...threes, ...long].join(',')})`,
    ...threes.map((c) => `code.like.${c}__`), // active 5-character codes starting with it
  ].join(',');

  const now = new Date().toISOString();
  const [guessing, counted, related] = await Promise.all([
    guessingSuspected(),
    supabase.from('transfers').select('id', { count: 'exact', head: true }).is('consumed_at', null).gt('expires_at', now),
    supabase.from('transfers').select('id, code, consumed_at, expires_at').or(filter),
  ]);
  if (counted.error) throw counted.error;
  if (related.error) throw related.error;
  return { guessing, active: counted.count ?? 0, short, long, rows: (related.data ?? []) as CodeRow[] };
}

/**
 * Codes to try, in order; the caller inserts them until one is free. Active
 * codes are kept prefix-free, so the receive screen can submit as soon as 3
 * characters are typed: a 3-character code must not be the start of an active
 * 5-character code, and a 5-character code must not start with an active
 * 3-character code.
 */
export function chooseCodes(plan: CodePlan, now = Date.now(), pick = randomInt): Candidate[] {
  const active = plan.rows.filter((r) => r.consumed_at === null && new Date(r.expires_at).getTime() > now);
  const activeCodes = new Set(active.map((r) => r.code));
  const usable = (code: string) =>
    code.length === 5
      ? !activeCodes.has(code) && !activeCodes.has(code.slice(0, 3))
      : !activeCodes.has(code) && !active.some((r) => r.code.length === 5 && r.code.startsWith(code));
  // Used or expired rows keep their code for a while; short codes are reused,
  // so those rows are renamed first (see releaseStaleCodes).
  const candidate = (code: string): Candidate => ({
    code,
    stale: code.length < 5 ? plan.rows.filter((r) => r.code === code && !activeCodes.has(r.code)).map((r) => r.id) : [],
  });

  const long = plan.long.filter(usable).map(candidate);
  if (plan.guessing) return long;

  const out: Candidate[] = [];
  if (plan.active <= REPEATED_MAX_ACTIVE) {
    const free = REPEATED_CODES.filter(usable);
    for (let i = 0; i < REPEATED_TRIES && free.length > 0; i++) {
      out.push(candidate(free.splice(pick(free.length), 1)[0]));
    }
  }
  if (plan.active <= SHORT_MAX_ACTIVE) {
    for (const code of plan.short) if (usable(code) && !out.some((c) => c.code === code)) out.push(candidate(code));
  }
  return [...out, ...long];
}

/**
 * Renames used or expired rows that still hold a short code, so the code is
 * free again. Renamed codes contain "-", which never passes code validation,
 * so nobody can claim them.
 */
export async function releaseStaleCodes(supabase: SupabaseClient, { code, stale }: Candidate) {
  const results = await Promise.all(
    stale.map((id) => supabase.from('transfers').update({ code: `${code}-${id.slice(0, 8)}` }).eq('id', id))
  );
  const failed = results.find((r) => r.error);
  if (failed) throw failed.error;
}
