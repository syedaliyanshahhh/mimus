begin;
select plan(22);

select has_table('public', 'accounting_records', 'accounting_records table exists');
select has_table('public', 'accounting_report_snapshots', 'accounting_report_snapshots table exists');
select has_table('public', 'accounting_cash_daily', 'accounting_cash_daily table exists');

-- Owner (O) -> Manager A (MA) -> Member B (MB); Owner -> Member C (MC).
insert into auth.users (id, email) values
  ('ac000000-0000-0000-0000-00000000000f', 'owner-acct@example.com'),
  ('ac000000-0000-0000-0000-00000000000a', 'manager-acct@example.com'),
  ('ac000000-0000-0000-0000-00000000000b', 'member-b-acct@example.com'),
  ('ac000000-0000-0000-0000-00000000000c', 'member-c-acct@example.com');
insert into companies (id, name) values ('ac100000-0000-0000-0000-000000000001', 'Co Acct');
insert into workspaces (id, company_id, name)
  values ('ac200000-0000-0000-0000-000000000001', 'ac100000-0000-0000-0000-000000000001', 'WS Acct');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('ac300000-0000-0000-0000-00000000000f', 'ac200000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-00000000000f', 'owner', null);
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('ac300000-0000-0000-0000-00000000000a', 'ac200000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-00000000000a', 'manager', 'ac300000-0000-0000-0000-00000000000f');
insert into workspace_members (id, workspace_id, user_id, role, manager_id) values
  ('ac300000-0000-0000-0000-00000000000b', 'ac200000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-00000000000b', 'member', 'ac300000-0000-0000-0000-00000000000a'),
  ('ac300000-0000-0000-0000-00000000000c', 'ac200000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-00000000000c', 'member', 'ac300000-0000-0000-0000-00000000000f');

-- Member B connects a QuickBooks company (realmId in provider_team_id).
select lives_ok(
  $$ insert into connected_accounts (id, workspace_id, owner_user_id, provider, account_type, visibility, provider_team_id)
     values ('ac400000-0000-0000-0000-000000000001', 'ac200000-0000-0000-0000-000000000001',
             'ac000000-0000-0000-0000-00000000000b', 'quickbooks', 'accounting', 'private', '9130350000000000') $$,
  'connected_accounts accepts provider quickbooks / account_type accounting'
);

insert into accounting_records (workspace_id, connected_account_id, entity, provider_id, number, total, balance, due_date) values
  ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'Invoice', '130', '1042', 500, 500, current_date - 14);
-- Deleted in QuickBooks (CDC): kept for the sync, hidden from everyone.
insert into accounting_records (workspace_id, connected_account_id, entity, provider_id, number, deleted_at) values
  ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'Invoice', '131', '1043', now());
insert into accounting_report_snapshots (workspace_id, connected_account_id, report_name, period_start, period_end, payload) values
  ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'ProfitAndLoss', date_trunc('month', current_date), current_date, '{}');
insert into accounting_cash_daily (workspace_id, connected_account_id, day, cash) values
  ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', current_date, 412800);

-- Private: only the connector.
set local role authenticated;
set local request.jwt.claims to '{"sub":"ac000000-0000-0000-0000-00000000000b","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 1, 'private: connector sees their records');
select is((select count(*) from accounting_records where number = '1043')::int, 0, 'a record deleted in QuickBooks is hidden, even from the connector');
select is((select count(*) from accounting_report_snapshots)::int, 1, 'private: connector sees their snapshots');
select is((select count(*) from accounting_cash_daily)::int, 1, 'private: connector sees their cash history');
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"ac000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 0, 'private: even the workspace owner sees nothing');
reset role;

update connected_accounts set visibility = 'team' where id = 'ac400000-0000-0000-0000-000000000001';

set local role authenticated;
set local request.jwt.claims to '{"sub":"ac000000-0000-0000-0000-00000000000f","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 1, 'team: owner sees records');
select is((select count(*) from accounting_report_snapshots)::int, 1, 'team: owner sees snapshots');
select is((select count(*) from accounting_cash_daily)::int, 1, 'team: owner sees cash history');
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"ac000000-0000-0000-0000-00000000000a","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 1, 'team: manager sees records');
reset role;

set local role authenticated;
set local request.jwt.claims to '{"sub":"ac000000-0000-0000-0000-00000000000c","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 0, 'team: unrelated member sees no records');
select is((select count(*) from accounting_report_snapshots)::int, 0, 'team: unrelated member sees no snapshots');
select is((select count(*) from accounting_cash_daily)::int, 0, 'team: unrelated member sees no cash history');
reset role;

update connected_accounts set visibility = 'company' where id = 'ac400000-0000-0000-0000-000000000001';
insert into connected_account_shares (connected_account_id, shared_with_user_id)
  values ('ac400000-0000-0000-0000-000000000001', 'ac000000-0000-0000-0000-00000000000c');

set local role authenticated;
set local request.jwt.claims to '{"sub":"ac000000-0000-0000-0000-00000000000c","role":"authenticated"}';
select is((select count(*) from accounting_records)::int, 1, 'company (shared): shared member sees records');

-- Only the service role writes (the sync).
select throws_ok(
  $$ insert into accounting_records (workspace_id, connected_account_id, entity, provider_id)
     values ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'Invoice', 'x') $$,
  '42501', null, 'authenticated cannot insert accounting_records'
);
select throws_ok(
  $$ insert into accounting_report_snapshots (workspace_id, connected_account_id, report_name, period_start, period_end, payload)
     values ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'X', current_date, current_date, '{}') $$,
  '42501', null, 'authenticated cannot insert accounting_report_snapshots'
);
select throws_ok(
  $$ insert into accounting_cash_daily (workspace_id, connected_account_id, day, cash)
     values ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', current_date - 1, 1) $$,
  '42501', null, 'authenticated cannot insert accounting_cash_daily'
);
reset role;

-- Idempotency: one row per (account, entity, provider id), so sync can re-run.
select throws_ok(
  $$ insert into accounting_records (workspace_id, connected_account_id, entity, provider_id)
     values ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'Invoice', '130') $$,
  '23505', null, 'a duplicate (account, entity, provider_id) is rejected'
);
select lives_ok(
  $$ insert into accounting_records (workspace_id, connected_account_id, entity, provider_id)
     values ('ac200000-0000-0000-0000-000000000001', 'ac400000-0000-0000-0000-000000000001', 'Customer', '130') $$,
  'the same provider id under another entity is a different record'
);

select * from finish();
rollback;
