import { readApiKey } from '@/src/server/connectors/apiKeyConnection';
import { markNeedsReauthIfRevoked } from '@/src/server/connectors/authErrors';

const ENDPOINT = 'https://api.fireflies.ai/graphql';

export class FirefliesError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

// Read-only by construction: Mimus only sends queries, never mutations.
export async function firefliesQuery<T>(
  apiKey: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await response.json().catch(() => ({}))) as {
    data?: T;
    errors?: { message?: string; extensions?: { code?: string } }[];
  };
  if (!response.ok || json.errors?.length || !json.data) {
    const code =
      json.errors?.[0]?.extensions?.code ?? (response.status === 401 ? 'auth_failed' : undefined);
    // Never log the body: it can hold meeting content.
    throw new FirefliesError(
      `Fireflies API failed: ${response.status} (${code ?? 'no code'})`,
      code,
    );
  }
  return json.data;
}

export async function firefliesQueryForAccount<T>(
  connectedAccountId: string,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  try {
    return await firefliesQuery<T>(await readApiKey(connectedAccountId), query, variables);
  } catch (err) {
    await markNeedsReauthIfRevoked(err, connectedAccountId);
    throw err;
  }
}
