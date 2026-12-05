-- log_agent_request is SECURITY DEFINER and trusts its p_user_id/p_cost_usd
-- arguments, so a signed-in user calling it directly could write forged audit
-- entries blamed on anyone. Only the service role logs (src/server/agent/logAgentRequest.ts).
revoke all on function log_agent_request(uuid, uuid, text, text, text, text, int, int, numeric, jsonb, text)
  from public, anon, authenticated;
