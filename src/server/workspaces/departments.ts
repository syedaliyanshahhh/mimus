import { DEPARTMENTS, type Department } from '@/src/mock';
import type { SupabaseClient } from '@supabase/supabase-js';

// The fixed departments with this workspace's own names applied
// (workspace_department_names, migration 0037). No row keeps the default.
export async function getDepartments(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<Department[]> {
  const { data, error } = await supabase
    .from('workspace_department_names')
    .select('slug, name')
    .eq('workspace_id', workspaceId);
  if (error) throw error;

  const names = new Map((data ?? []).map((row) => [row.slug as string, row.name as string]));
  return DEPARTMENTS.map((d) => ({ ...d, name: names.get(d.slug) ?? d.name }));
}
