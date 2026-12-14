begin;
select plan(4);

insert into auth.users (id, email) values
  ('5e000000-0000-0000-0000-00000000000f', 'owner-stripe@example.com'),
  ('5e000000-0000-0000-0000-00000000000b', 'member-stripe@example.com');
insert into companies (id, name) values ('5e100000-0000-0000-0000-000000000001', 'Co Stripe');
insert into workspaces (id, company_id, name)
  values ('5e200000-0000-0000-0000-000000000001', '5e100000-0000-0000-0000-000000000001', 'WS Stripe');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('5e300000-0000-0000-0000-00000000000f', '5e200000-0000-0000-0000-000000000001', '5e000000-0000-0000-0000-00000000000f', 'owner', null);
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('5e300000-0000-0000-0000-00000000000b', '5e200000-0000-0000-0000-000000000001', '5e000000-0000-0000-0000-00000000000b', 'member', '5e300000-0000-0000-0000-00000000000f');

-- Member connects their Stripe account (acct_ id in provider_team_id).
select lives_ok(
  $$ insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility, external_account_id, provider_team_id)
     values ('5e400000-0000-0000-0000-000000000001', '5e200000-0000-0000-0000-000000000001',
             '5e000000-0000-0000-0000-00000000000b', 'stripe', 'payments', 'private', 'acct_1', 'acct_1') $$,
  'connected_accounts accepts provider stripe / account_type payments'
);

insert into accounting_records (workspace_id, connected_account_id, entity, provider_id, total) values
  ('5e200000-0000-0000-0000-000000000001', '5e400000-0000-0000-0000-000000000001', 'StripeCharge', 'ch_1', 120);

set local role authenticated;
set local request.jwt.claims to '{"sub":"5e000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 1, 'private: the connector sees their Stripe payments');
select throws_ok(
  $$ insert into accounting_records (workspace_id, connected_account_id, entity, provider_id)
     values ('5e200000-0000-0000-0000-000000000001', '5e400000-0000-0000-0000-000000000001', 'StripeCharge', 'ch_2') $$,
  '42501', null, 'users cannot write Stripe data; only the sync does'
);
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"5e000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 0, 'private: even the workspace owner sees nothing');
reset role;

select * from finish();
rollback;
