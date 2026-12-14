import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

// Quick check that the server is configured and can reach the database.
// Says which part is missing, never the values themselves.
export async function GET() {
  const env = {
    supabaseUrl: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL),
    anonKey: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    serviceRoleKey: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    alertWebhook: Boolean(process.env.ALERT_WEBHOOK_URL),
  };

  let database: 'ok' | 'unreachable' | 'not configured' = 'not configured';
  let migration005: boolean | null = null;
  if (env.supabaseUrl && env.serviceRoleKey) {
    const supabase = createAdminClient();
    const { error } = await supabase.from('transfers').select('id', { head: true, count: 'exact' }).limit(1);
    database = error ? 'unreachable' : 'ok';
    if (!error) {
      const { error: itemsError } = await supabase.from('transfers').select('items').limit(1);
      migration005 = !itemsError;
    }
  }

  const ok = env.supabaseUrl && env.anonKey && env.serviceRoleKey && database === 'ok' && migration005 === true;
  return NextResponse.json(
    { ok, env, database, migration005 },
    { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}
