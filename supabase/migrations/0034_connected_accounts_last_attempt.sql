-- When a cron last tried this account's import or poll, successful or not.
-- The queues order by it (never-tried first) so an account that keeps
-- failing moves to the back instead of blocking every newer one.
alter table public.connected_accounts add column last_attempt_at timestamptz;
