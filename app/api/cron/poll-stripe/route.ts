import { pollDueAccounts } from '@/src/server/connectors/pollDueAccounts';
import { cronAuthError } from '@/src/server/http/cronAuth';
import { type NextRequest } from 'next/server';

// The Vercel Hobby limit. Accounts a run doesn't reach are first in line next run.
export const maxDuration = 300;

// The daily Stripe catch-up: every change from Stripe's event log since the
// last sync, plus today's balance. Needs `Authorization: Bearer $CRON_SECRET`.
async function run(request: NextRequest) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  return Response.json(await pollDueAccounts('stripe'));
}

export const GET = run;
export const POST = run;
