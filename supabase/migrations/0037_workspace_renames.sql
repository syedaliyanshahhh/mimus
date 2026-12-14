-- Lets a workspace Owner rename the workspace and its departments.

-- Workspace name: Owner only, and only the name column -- an Owner who
-- could write company_id could move the workspace under another company.
create policy update_workspaces_owner on public.workspaces
  for update
  using (get_workspace_role(id, auth.uid()) = 'owner')
  with check (get_workspace_role(id, auth.uid()) = 'owner');

revoke update on public.workspaces from anon, authenticated;
grant update (name) on public.workspaces to authenticated;

-- not valid: enforced on every new write without failing the migration on
-- any existing row.
alter table public.workspaces
  add constraint workspaces_name_length check (length(btrim(name)) between 1 and 100) not valid;

-- Department display names. The five departments themselves are fixed
-- (their slugs are the /canopy URLs); a row here only overrides the default
-- name for one workspace. No row means the default.
create table public.workspace_department_names (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  slug text not null check (slug in ('sales', 'finance', 'operations', 'marketing', 'people')),
  name text not null check (length(btrim(name)) between 1 and 40),
  primary key (workspace_id, slug)
);

alter table public.workspace_department_names enable row level security;

create policy select_workspace_department_names on public.workspace_department_names
  for select using (get_workspace_role(workspace_id, auth.uid()) is not null);
create policy manage_workspace_department_names on public.workspace_department_names
  for all
  using (get_workspace_role(workspace_id, auth.uid()) = 'owner')
  with check (get_workspace_role(workspace_id, auth.uid()) = 'owner');
