import { isRevokedAuthError } from '@/src/server/connectors/authErrors';
import { describe, expect, it } from 'vitest';

describe('isRevokedAuthError', () => {
  it("recognises each provider's revoked-grant error shape", () => {
    // googleapis (gaxios): the token endpoint's JSON body
    expect(isRevokedAuthError({ response: { data: { error: 'invalid_grant' } } })).toBe(true);
    // MSAL: InteractionRequiredAuthError / ServerError
    expect(isRevokedAuthError({ errorCode: 'invalid_grant' })).toBe(true);
    expect(isRevokedAuthError({ errorCode: 'interaction_required' })).toBe(true);
    // @slack/web-api platform errors
    expect(isRevokedAuthError({ data: { error: 'token_revoked' } })).toBe(true);
    expect(isRevokedAuthError({ data: { error: 'invalid_auth' } })).toBe(true);
    expect(isRevokedAuthError({ data: { error: 'account_inactive' } })).toBe(true);
  });

  it('leaves transient and unknown errors alone', () => {
    expect(isRevokedAuthError(new Error('socket hang up'))).toBe(false);
    expect(isRevokedAuthError({ response: { status: 429, data: { error: 'rate_limited' } } })).toBe(
      false,
    );
    expect(isRevokedAuthError(undefined)).toBe(false);
  });
});
