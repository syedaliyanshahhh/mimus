import { createServiceClient } from '@/src/db/service';

// Thin wrappers around the SQL functions that are the actual source of
// truth -- every decision here is one RPC call, so the TS and SQL layers
// can never diverge. Call them through the service client. The helpers stay
// executable by anon/authenticated because RLS policies call them as the
// querying role; each one only answers about the ids it is given.

export async function getWorkspaceRole(
  userId: string,
  workspaceId: string,
): Promise<'owner' | 'manager' | 'member' | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('get_workspace_role', {
    p_workspace_id: workspaceId,
    p_user_id: userId,
  });
  if (error) throw error;
  return data;
}

export type WorkspaceRole = 'owner' | 'manager' | 'member';

// Owner can invite Managers and Members. Manager can only invite Members --
// the same scope they're allowed to manage once invited (see
// canManageMember). Nobody can invite a new Owner: the Members page never
// offers it, and an invite link must not be a way to hand out ownership.
export async function canInviteWithRole(
  actingUserId: string,
  workspaceId: string,
  role: WorkspaceRole,
): Promise<boolean> {
  if (role === 'owner') return false;
  const actingRole = await getWorkspaceRole(actingUserId, workspaceId);
  if (actingRole === 'owner') return true;
  if (actingRole === 'manager') return role === 'member';
  return false;
}

export async function canManageMember(
  actingUserId: string,
  targetMembershipId: string,
): Promise<boolean> {
  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('can_manage_member', {
    p_actor_user_id: actingUserId,
    p_target_membership_id: targetMembershipId,
  });
  if (error) throw error;
  return data;
}
