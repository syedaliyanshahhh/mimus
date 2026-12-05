import { expect, test } from '@playwright/test';
import {
  addWorkspaceMember,
  seedConnectedAccount,
  seedInboundMessage,
  signInViaMagicLink,
} from './helpers';

test('Sky shows the owner a panel per connected tool, and members a personal Sky', async ({
  browser,
}) => {
  const stamp = Date.now();
  const ownerEmail = `e2e-owner-sky-${stamp}@example.com`;
  const memberEmail = `e2e-owner-sky-member-${stamp}@example.com`;

  const owner = await browser.newPage();
  await signInViaMagicLink(owner, ownerEmail);
  // No tools connected yet: no panels.
  await expect(owner.getByText('Email · last 14 days')).toHaveCount(0);

  const gmail = await seedConnectedAccount(ownerEmail);
  await seedInboundMessage(gmail, {
    subject: `Quarterly numbers ${stamp}`,
    fromEmail: 'cfo@example.com',
    fromName: 'CFO',
  });
  await owner.reload();
  const emailPanel = owner.getByRole('region', { name: 'Email · last 14 days' });
  await expect(emailPanel).toBeVisible();
  await expect(emailPanel.getByText('1', { exact: true })).toBeVisible();
  // Slack isn't connected, so it gets no panel.
  await expect(owner.getByRole('region', { name: 'Slack · last 14 days' })).toHaveCount(0);

  // A member with their own Gmail keeps the personal Sky.
  await addWorkspaceMember(ownerEmail, { email: memberEmail, role: 'member' });
  const memberGmail = await seedConnectedAccount(memberEmail);
  await seedInboundMessage(memberGmail, {
    subject: `Member mail ${stamp}`,
    fromEmail: 'friend@example.com',
    fromName: 'Friend',
  });
  const member = await browser.newPage();
  await signInViaMagicLink(member, memberEmail);
  await member.goto('/sky');
  await expect(member.getByRole('heading', { name: /Good morning/ })).toBeVisible();
  await expect(member.getByRole('region', { name: 'Email · last 14 days' })).toHaveCount(0);
});
