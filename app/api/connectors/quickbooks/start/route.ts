import { getConnector } from '@/src/server/connectors/bootstrap';
import { QUICKBOOKS_OAUTH_NONCE_COOKIE } from '@/src/server/connectors/cookies';
import { isWorkspaceReadOnly } from '@/src/server/billing/killSwitch';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { randomUUID } from 'node:crypto';

// Kept thin and untested by vitest -- see Google's start route's comment.
export async function GET() {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    redirect('/sign-in');
  }
  // A lapsed workspace can't add accounts (each one starts a paid import).
  if (await isWorkspaceReadOnly(context.workspaceId)) {
    redirect('/settings/connections?error=read_only');
  }

  const nonce = randomUUID();
  const state = Buffer.from(
    JSON.stringify({ workspaceId: context.workspaceId, userId: context.userId, nonce }),
  ).toString('base64url');

  (await cookies()).set(QUICKBOOKS_OAUTH_NONCE_COOKIE, nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 600,
    path: '/',
  });

  let authUrl: string;
  try {
    authUrl = await getConnector('quickbooks').getAuthUrl(state);
  } catch (err) {
    if (err instanceof Error && err.message.includes('QuickBooks OAuth is not configured')) {
      redirect('/settings/connections?error=quickbooks_not_configured');
    }
    throw err;
  }
  redirect(authUrl);
}
