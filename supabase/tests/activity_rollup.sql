begin;
select plan(9);

select has_function('public', 'activity_daily', array['uuid[]', 'timestamp with time zone'], 'activity_daily exists');
select has_function('public', 'recent_messages', array['uuid[]', 'integer'], 'recent_messages exists');

-- Owner O; Member B owns a private Gmail and a company-visible Slack account.
insert into auth.users (id, email) values
  ('a7000000-0000-0000-0000-00000000000f', 'owner-act@example.com'),
  ('a7000000-0000-0000-0000-00000000000b', 'member-act@example.com'),
  ('a7000000-0000-0000-0000-00000000000e', 'outsider-act@example.com');
insert into companies (id, name) values ('a7100000-0000-0000-0000-000000000001', 'Co Act');
insert into workspaces (id, company_id, name)
  values ('a7200000-0000-0000-0000-000000000001', 'a7100000-0000-0000-0000-000000000001', 'WS Act');
insert into workspace_members (workspace_id, user_id, role) values
  ('a7200000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-00000000000f', 'owner'),
  ('a7200000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-00000000000b', 'member');
insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility) values
  ('a7300000-0000-0000-0000-000000000001', 'a7200000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-00000000000b', 'google', 'email', 'private'),
  ('a7300000-0000-0000-0000-000000000002', 'a7200000-0000-0000-0000-000000000001', 'a7000000-0000-0000-0000-00000000000b', 'slack', 'slack', 'company');
insert into messages (workspace_id, connected_account_id, provider_message_id, subject, direction, sent_at) values
  ('a7200000-0000-0000-0000-000000000001', 'a7300000-0000-0000-0000-000000000001', 'g1', 'Private lease', 'inbound', now() - interval '1 hour'),
  ('a7200000-0000-0000-0000-000000000001', 'a7300000-0000-0000-0000-000000000002', 's1', null, 'inbound', now() - interval '2 hours'),
  ('a7200000-0000-0000-0000-000000000001', 'a7300000-0000-0000-0000-000000000002', 's2', null, 'inbound', now() - interval '3 hours'),
  ('a7200000-0000-0000-0000-000000000001', 'a7300000-0000-0000-0000-000000000002', 's3', null, 'inbound', now() - interval '20 days');

-- The owner sees the company Slack account, not B's private Gmail.
set local role authenticated;
set local request.jwt.claims to '{"sub":"a7000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is(
  (select sum(messages)::int from activity_daily(array['a7200000-0000-0000-0000-000000000001']::uuid[], now() - interval '7 days')),
  2, 'owner: counts only messages from accounts they can see, inside the window');
select is(
  (select array_agg(distinct provider) from activity_daily(array['a7200000-0000-0000-0000-000000000001']::uuid[], now() - interval '7 days')),
  array['slack'], 'owner: the private Gmail account is not counted');
select is(
  (select count(*)::int from recent_messages(array['a7200000-0000-0000-0000-000000000001']::uuid[], 2)),
  2, 'owner: at most the requested number of latest messages per workspace');
reset role;

-- The connector sees both.
set local role authenticated;
set local request.jwt.claims to '{"sub":"a7000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is(
  (select sum(messages)::int from activity_daily(array['a7200000-0000-0000-0000-000000000001']::uuid[], now() - interval '7 days')),
  3, 'connector: counts their private mail too');
select is(
  (select subject from recent_messages(array['a7200000-0000-0000-0000-000000000001']::uuid[], 1)),
  'Private lease', 'connector: newest message first');
reset role;

-- Someone outside the workspace gets nothing, even naming its id.
set local role authenticated;
set local request.jwt.claims to '{"sub":"a7000000-0000-0000-0000-00000000000e","role":"authenticated"}';
select is(
  (select count(*)::int from activity_daily(array['a7200000-0000-0000-0000-000000000001']::uuid[], now() - interval '30 days')),
  0, 'outsider: no activity rows');
select is(
  (select count(*)::int from recent_messages(array['a7200000-0000-0000-0000-000000000001']::uuid[], 3)),
  0, 'outsider: no messages');
reset role;

select * from finish();
rollback;
