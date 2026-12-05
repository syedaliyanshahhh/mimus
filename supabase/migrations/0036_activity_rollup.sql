-- Read helpers for Universe and Sky. SECURITY INVOKER: they run as the
-- signed-in user, so RLS on messages decides what is counted and private
-- accounts stay hidden. Safe to grant to authenticated.

-- Messages per workspace, provider and UTC day since p_since.
-- shortcut: days are UTC, switch to the workspace time zone if owners notice.
create function public.activity_daily(p_workspace_ids uuid[], p_since timestamptz)
returns table (workspace_id uuid, provider text, day date, messages int, last_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select m.workspace_id, ca.provider, (m.sent_at at time zone 'utc')::date, count(*)::int, max(m.sent_at)
  from messages m
  join connected_accounts ca on ca.id = m.connected_account_id
  where m.workspace_id = any(p_workspace_ids) and m.sent_at >= p_since
  group by 1, 2, 3
$$;

-- The latest p_limit messages per workspace, newest first.
create function public.recent_messages(p_workspace_ids uuid[], p_limit int)
returns table (workspace_id uuid, id uuid, subject text, snippet text, sent_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select r.workspace_id, r.id, r.subject, r.snippet, r.sent_at
  from unnest(p_workspace_ids) as w(id)
  cross join lateral (
    select m.workspace_id, m.id, m.subject, m.snippet, m.sent_at
    from messages m
    where m.workspace_id = w.id and m.sent_at is not null
    order by m.sent_at desc
    limit p_limit
  ) r
  order by r.workspace_id, r.sent_at desc
$$;

create index if not exists messages_workspace_sent_at_idx on public.messages (workspace_id, sent_at desc);

revoke all on function public.activity_daily(uuid[], timestamptz) from public, anon;
revoke all on function public.recent_messages(uuid[], int) from public, anon;
grant execute on function public.activity_daily(uuid[], timestamptz) to authenticated, service_role;
grant execute on function public.recent_messages(uuid[], int) to authenticated, service_role;
