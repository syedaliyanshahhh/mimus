'use server';

import { assertWorkspaceWritable } from '@/src/server/billing/killSwitch';
import { completeStripeKeyConnection, getConnector } from '@/src/server/connectors/bootstrap';
import type { Provider } from '@/src/server/connectors/types';
import { getCurrentWorkspaceContext } from '@/src/server/workspaces/getCurrentWorkspaceContext';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';

async function requireContext() {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    throw new Error('Not signed in');
  }
  return context;
}

export async function updateConnectionVisibility(
  connectedAccountId: string,
  visibility: 'private' | 'team' | 'company',
) {
  const { supabase, workspaceId } = await requireContext();
  // Narrowing back to Private is a privacy control the policy promises
  // always works, so only widening is blocked while billing is lapsed.
  if (visibility !== 'private') {
    await assertWorkspaceWritable(workspaceId);
  }
  const { data, error } = await supabase
    .from('connected_accounts')
    .update({ visibility })
    .eq('id', connectedAccountId)
    .select('id');
  if (error) {
    throw new Error(
      error.code === '42501'
        ? 'Only Owners and Managers can share an account beyond Private.'
        : error.message,
    );
  }
  if (!data?.length) {
    throw new Error('You can’t change this account’s visibility.');
  }
  revalidatePath('/settings/connections');
}

// No assertWorkspaceWritable: disconnecting is how a user withdraws
// Mimus's access, which the Privacy Policy promises works even while
// billing is past due or canceled.
export async function disconnectAccount(connectedAccountId: string) {
  const { supabase } = await requireContext();

  // This update, through the signed-in user's own RLS-scoped client, is
  // the authorization check -- it only succeeds under
  // update_connected_accounts' policy (owner or workspace Owner). The
  // connector's disconnect() then does the work RLS structurally can't
  // authorize (revoking the provider token, purging content rows), via
  // the service role.
  const { data, error } = await supabase
    .from('connected_accounts')
    .update({ status: 'disconnected', disconnected_at: new Date().toISOString() })
    .eq('id', connectedAccountId)
    .select('provider')
    .single();
  if (error) throw error;

  await getConnector(data.provider as Provider).disconnect(connectedAccountId);
  revalidatePath('/settings/connections');
}

export type StripeKeyState = { error: string | null; connected: boolean };

// Connects the user's own Stripe account from a key they paste, for
// deployments without the Stripe App set up. The import runs after the
// response, like the OAuth callbacks' first import.
export async function connectStripeWithKey(
  _previous: StripeKeyState,
  formData: FormData,
): Promise<StripeKeyState> {
  const { workspaceId, userId } = await requireContext();
  // A lapsed workspace can't add accounts (each one starts an import).
  await assertWorkspaceWritable(workspaceId);

  let rows;
  try {
    rows = await completeStripeKeyConnection({
      workspaceId,
      userId,
      apiKey: String(formData.get('apiKey') ?? ''),
    });
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'Could not connect Stripe.',
      connected: false,
    };
  }
  for (const row of rows) {
    after(() =>
      getConnector('stripe')
        .backfill(row.id)
        .catch((err) => console.error(`Stripe import failed for account ${row.id}`, err)),
    );
  }
  revalidatePath('/settings/connections');
  return { error: null, connected: true };
}
