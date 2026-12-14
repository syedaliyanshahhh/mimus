-- Stripe as a read-only data source (a Stripe App with read permissions),
-- not Mimus's own billing. One connected_accounts row per Stripe account;
-- its acct_ id lives in external_account_id and provider_team_id. Stripe
-- objects reuse accounting_records (entities prefixed "Stripe", so they
-- never add into QuickBooks totals) and the balance reuses
-- accounting_report_snapshots, under the same RLS as QuickBooks data.
alter table public.connected_accounts drop constraint connected_accounts_provider_check;
alter table public.connected_accounts add constraint connected_accounts_provider_check
  check (provider in ('google', 'microsoft', 'slack', 'calendly', 'quickbooks', 'stripe'));
alter table public.connected_accounts drop constraint connected_accounts_account_type_check;
alter table public.connected_accounts add constraint connected_accounts_account_type_check
  check (account_type in ('email', 'calendar', 'slack', 'scheduling', 'accounting', 'payments'));

-- Revenue totals per workspace and currency, summed in Postgres: a busy
-- merchant has far more charges than one PostgREST page returns.
-- SECURITY INVOKER, so accounting_records' RLS decides whose payments count
-- exactly as it does for a direct select.
create function public.stripe_totals(
  p_workspace_ids uuid[],
  p_month_start date,
  p_failed_since date
)
returns table (
  workspace_id uuid,
  currency text,
  mrr numeric,
  active_subscriptions int,
  revenue_month_to_date numeric,
  failed_payments int,
  charges int
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    r.workspace_id,
    r.currency,
    -- MRR counts paying subscriptions: trials pay nothing yet.
    coalesce(sum(r.total) filter (
      where r.entity = 'StripeSubscription' and r.raw ->> 'status' in ('active', 'past_due')
    ), 0),
    (count(*) filter (
      where r.entity = 'StripeSubscription' and r.raw ->> 'status' in ('active', 'trialing')
    ))::int,
    coalesce(sum(r.total) filter (
      where r.entity = 'StripeCharge' and r.raw ->> 'status' = 'succeeded'
        and r.txn_date >= p_month_start
    ), 0),
    (count(*) filter (
      where r.entity = 'StripeCharge' and r.raw ->> 'status' = 'failed'
        and r.txn_date >= p_failed_since
    ))::int,
    (count(*) filter (where r.entity = 'StripeCharge'))::int
  from accounting_records r
  where r.workspace_id = any (p_workspace_ids)
    and r.entity in ('StripeSubscription', 'StripeCharge')
    and r.deleted_at is null
  group by r.workspace_id, r.currency
$$;

revoke execute on function public.stripe_totals(uuid[], date, date) from public, anon;
grant execute on function public.stripe_totals(uuid[], date, date) to authenticated;
