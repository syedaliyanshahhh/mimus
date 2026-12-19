begin;
select plan(9);

insert into auth.users (id, email) values
  ('6e000000-0000-0000-0000-00000000000f', 'owner-notes@example.com'),
  ('6e000000-0000-0000-0000-00000000000a', 'manager-notes@example.com'),
  ('6e000000-0000-0000-0000-00000000000b', 'member-notes@example.com');
insert into companies (id, name) values ('6e100000-0000-0000-0000-000000000001', 'Co Notes');
insert into workspaces (id, company_id, name)
  values ('6e200000-0000-0000-0000-000000000001', '6e100000-0000-0000-0000-000000000001', 'WS Notes');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('6e300000-0000-0000-0000-00000000000f', '6e200000-0000-0000-0000-000000000001', '6e000000-0000-0000-0000-00000000000f', 'owner', null);
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('6e300000-0000-0000-0000-00000000000a', '6e200000-0000-0000-0000-000000000001', '6e000000-0000-0000-0000-00000000000a', 'manager', '6e300000-0000-0000-0000-00000000000f');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('6e300000-0000-0000-0000-00000000000b', '6e200000-0000-0000-0000-000000000001', '6e000000-0000-0000-0000-00000000000b', 'member', '6e300000-0000-0000-0000-00000000000a');

select lives_ok(
  $$ insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility, external_account_id)
     values ('6e400000-0000-0000-0000-000000000001', '6e200000-0000-0000-0000-000000000001',
             '6e000000-0000-0000-0000-00000000000b', 'fireflies', 'meetings', 'private', 'ff-user-1') $$,
  'connected_accounts accepts provider fireflies / account_type meetings'
);
select lives_ok(
  $$ insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility, external_account_id)
     values ('6e400000-0000-0000-0000-000000000002', '6e200000-0000-0000-0000-000000000001',
             '6e000000-0000-0000-0000-00000000000b', 'granola', 'meetings', 'private', 'member-notes@example.com') $$,
  'connected_accounts accepts provider granola'
);
select throws_ok(
  $$ insert into connected_accounts (workspace_id, owner_user_id, provider, account_type)
     values ('6e200000-0000-0000-0000-000000000001', '6e000000-0000-0000-0000-00000000000b', 'otter', 'meetings') $$,
  '23514', null, 'an unknown provider is still refused'
);
select lives_ok(
  $$ update connected_account_secrets set encrypted_webhook_secret = '\x01'::bytea where false $$,
  'connected_account_secrets has an encrypted_webhook_secret column'
);

insert into messages (workspace_id, connected_account_id, provider_message_id, subject, direction) values
  ('6e200000-0000-0000-0000-000000000001', '6e400000-0000-0000-0000-000000000001', 'ff-meeting-1', 'Acme sync', 'inbound');

set local role authenticated;
set local request.jwt.claims to '{"sub":"6e000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*) from messages)::int, 1, 'private: the connector sees their meeting notes');
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"6e000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select is((select count(*) from messages)::int, 0, 'private: their manager sees nothing');
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"6e000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is((select count(*) from messages)::int, 0, 'private: even the workspace owner sees nothing');
reset role;

update connected_accounts set visibility = 'company' where id = '6e400000-0000-0000-0000-000000000001';

set local role authenticated;
set local request.jwt.claims to '{"sub":"6e000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is((select count(*) from messages)::int, 1, 'company: the owner sees the meeting notes');
reset role;

update connected_accounts set visibility = 'team' where id = '6e400000-0000-0000-0000-000000000001';

set local role authenticated;
set local request.jwt.claims to '{"sub":"6e000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select is((select count(*) from messages)::int, 1, 'team: the connector''s manager sees the meeting notes');
reset role;

select * from finish();
rollback;
