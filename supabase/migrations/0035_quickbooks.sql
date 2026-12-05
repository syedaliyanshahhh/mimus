-- QuickBooks Online (quickbookplan.md). One connected_accounts row per QBO
-- company; its realmId lives in provider_team_id and its name in
-- provider_team_name. Intuit meters every read, so pages never call QBO:
-- the sync writes here and pages read from here, under the same
-- can_see_connected_account visibility as every other content table.
alter table public.connected_accounts drop constraint connected_accounts_provider_check;
alter table public.connected_accounts add constraint connected_accounts_provider_check
  check (provider in ('google', 'microsoft', 'slack', 'calendly', 'quickbooks'));
alter table public.connected_accounts drop constraint connected_accounts_account_type_check;
alter table public.connected_accounts add constraint connected_accounts_account_type_check
  check (account_type in ('email', 'calendar', 'slack', 'scheduling', 'accounting'));

-- Every QBO entity Mimus reads (Account, Customer, Vendor, Invoice, Bill,
-- Payment, ...) in one table: they share these few typed columns, and the
-- rest stays in raw. One table means one RLS policy and one upsert path.
create table public.accounting_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connected_account_id uuid not null references public.connected_accounts (id) on delete cascade,
  entity text not null,              -- QBO entity name, e.g. 'Invoice'
  provider_id text not null,         -- QBO Id, unique per entity
  name text,                         -- Account/Customer/Vendor display name
  number text,                       -- DocNumber
  account_type text,                 -- Account.AccountType, e.g. 'Bank'
  counterparty_id text,              -- CustomerRef/VendorRef value
  txn_date date,
  due_date date,
  total numeric,
  balance numeric,                   -- open balance, or Account.CurrentBalance
  currency text,
  raw jsonb not null default '{}'::jsonb,
  deleted_at timestamptz,            -- CDC "Deleted": kept out of reads, not purged
  updated_at timestamptz not null default now(),
  unique (connected_account_id, entity, provider_id)
);
create index on public.accounting_records (workspace_id, entity);
create index on public.accounting_records (connected_account_id);

-- Report responses (ProfitAndLoss, BalanceSheet, AgedReceivables, ...),
-- latest per report and period.
create table public.accounting_report_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connected_account_id uuid not null references public.connected_accounts (id) on delete cascade,
  report_name text not null,
  period_start date not null,
  period_end date not null,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  unique (connected_account_id, report_name, period_start, period_end)
);
create index on public.accounting_report_snapshots (workspace_id);

-- One cash total per day, appended by the daily sync. QBO has no cash
-- history endpoint, and the Sky sparkline needs one.
create table public.accounting_cash_daily (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  connected_account_id uuid not null references public.connected_accounts (id) on delete cascade,
  day date not null,
  cash numeric not null,
  primary key (connected_account_id, day)
);
create index on public.accounting_cash_daily (workspace_id);

alter table public.accounting_records enable row level security;
alter table public.accounting_report_snapshots enable row level security;
alter table public.accounting_cash_daily enable row level security;

create policy select_accounting_records on public.accounting_records
  for select using (deleted_at is null and can_see_connected_account(connected_account_id, auth.uid()));
create policy select_accounting_report_snapshots on public.accounting_report_snapshots
  for select using (can_see_connected_account(connected_account_id, auth.uid()));
create policy select_accounting_cash_daily on public.accounting_cash_daily
  for select using (can_see_connected_account(connected_account_id, auth.uid()));

-- Select-only for users; the sync writes as the service role.
revoke insert, update, delete on public.accounting_records, public.accounting_report_snapshots,
  public.accounting_cash_daily from anon, authenticated;
