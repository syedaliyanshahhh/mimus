import { createServiceClient } from '@/src/db/service';
import { postSignInPath } from '@/src/server/auth/postSignInPath';
import { recordTermsAcceptance } from '@/src/server/legal/termsAcceptance';
import { createCompanyWithOwner } from '@/src/server/workspaces/createCompanyWithOwner';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

describe('postSignInPath', () => {
  const supabase = createServiceClient();
  const userIds: string[] = [];

  afterAll(async () => {
    for (const id of userIds) await supabase.auth.admin.deleteUser(id);
  });

  async function newUser() {
    const id = randomUUID();
    const { error } = await supabase.auth.admin.createUser({
      id,
      email: `post-sign-in-path-${id}@example.com`,
      email_confirm: true,
    });
    if (error) throw error;
    userIds.push(id);
    return id;
  }

  it('stops a user who has not accepted the current Terms at the clickwrap first', async () => {
    const userId = await newUser();

    await expect(postSignInPath(supabase, userId, '/sky')).resolves.toBe(
      '/accept-terms?next=%2Fonboarding',
    );
  });

  it('sends a member who already accepted straight on', async () => {
    const userId = await newUser();
    await createCompanyWithOwner({ userId, companyName: 'Path co', workspaceName: 'General' });
    await recordTermsAcceptance(supabase, userId);

    await expect(postSignInPath(supabase, userId, '/members')).resolves.toBe('/members');
  });

  it('never lets an off-site next through', async () => {
    const userId = await newUser();
    await createCompanyWithOwner({ userId, companyName: 'Safe co', workspaceName: 'General' });
    await recordTermsAcceptance(supabase, userId);

    await expect(postSignInPath(supabase, userId, '//evil.example/x')).resolves.toBe('/');
  });
});
