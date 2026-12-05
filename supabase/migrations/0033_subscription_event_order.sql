-- Stripe doesn't deliver webhook events in order. Remember the creation time
-- of the last event applied to each workspace's row so an older one (e.g. an
-- "active" update arriving after the cancellation) can't overwrite it.
alter table public.workspace_subscriptions add column stripe_event_at timestamptz;
