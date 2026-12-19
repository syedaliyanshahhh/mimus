import { createServiceClient } from '@/src/db/service';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';

export function stubVaultEnv() {
  vi.stubEnv('TOKEN_ENCRYPTION_KEY', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
}

// One provider host is stubbed; everything else (local Supabase) is real.
export function mockHost(
  hostname: string,
  handler: (url: URL, init?: RequestInit) => Response | undefined | Promise<Response | undefined>,
) {
  const realFetch = globalThis.fetch;
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === hostname) {
      const response = await handler(url, init);
      if (!response) throw new Error(`unexpected call: ${init?.method ?? 'GET'} ${url}`);
      return response;
    }
    return realFetch(input, init);
  });
}

export function makeFixtureFactory() {
  const supabase = createServiceClient();
  const createdUserIds: string[] = [];

  async function makeWorkspaceUser() {
    const { data: company } = await supabase
      .from('companies')
      .insert({ name: 'Meeting notes test co' })
      .select('id')
      .single()
      .throwOnError();
    const { data: workspace } = await supabase
      .from('workspaces')
      .insert({ company_id: company!.id, name: 'Meeting notes test ws' })
      .select('id')
      .single()
      .throwOnError();
    const userId = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id: userId,
      email: `notes-${userId}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    createdUserIds.push(userId);
    return { workspaceId: workspace!.id as string, userId };
  }

  async function messagesOf(connectedAccountId: string) {
    const { data } = await supabase
      .from('messages')
      .select(
        'id, provider_message_id, subject, snippet, body_text, sent_at, raw, from_person:people!messages_from_person_id_fkey(email, display_name), message_participants(role, people(email, display_name))',
      )
      .eq('connected_account_id', connectedAccountId)
      .order('sent_at')
      .throwOnError();
    return data ?? [];
  }

  async function account(id: string) {
    const { data } = await supabase
      .from('connected_accounts')
      .select('*')
      .eq('id', id)
      .single()
      .throwOnError();
    return data!;
  }

  async function cleanup() {
    await Promise.all(createdUserIds.map((id) => supabase.auth.admin.deleteUser(id)));
    createdUserIds.length = 0;
  }

  return { supabase, makeWorkspaceUser, messagesOf, account, cleanup };
}
