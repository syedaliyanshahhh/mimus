import { getConnector } from '@/src/server/connectors/bootstrap';
import { type NextRequest } from 'next/server';

// Room to fetch one meeting's transcript inline after verifying.
export const maxDuration = 60;

// Kept thin: signature checks and the import live in
// src/server/connectors/fireflies/webhook.ts and are covered there.
export async function POST(request: NextRequest) {
  try {
    return await getConnector('fireflies').handleWebhook(request);
  } catch (err) {
    console.error('Fireflies webhook handling failed', err);
    return new Response(null, { status: 500 });
  }
}
