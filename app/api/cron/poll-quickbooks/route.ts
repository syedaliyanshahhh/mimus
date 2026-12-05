import { pollDueAccounts } from '@/src/server/connectors/pollDueAccounts';
import { cronAuthError } from '@/src/server/http/cronAuth';
import { type NextRequest } from 'next/server';

// The Vercel Hobby limit. Accounts a run doesn't reach are first in line next run.
export const maxDuration = 300;

// The daily QuickBooks catch-up: changes webhooks missed, fresh reports and
// today's cash for the Sky sparkline. Needs `Authorization: Bearer $CRON_SECRET`.
async function run(request: NextRequest) {
  const denied = cronAuthError(request);
  if (denied) return denied;
  return Response.json(await pollDueAccounts('quickbooks'));
}

export const GET = run;
export const POST = run;
