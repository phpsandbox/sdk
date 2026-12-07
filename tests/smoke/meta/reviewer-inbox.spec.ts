import { afterEach, expect, test, vi } from 'vitest';
import { readReviewerLoginLink } from '../support/reviewer-inbox.js';

const reviewer = {
  email: 'reviewer@example.test',
  inboxUrl: new URL('https://inbox.example.test'),
  inboxToken: 'fixture-key',
};
const requestedAt = new Date('2026-01-01T12:00:00Z');
const verifyPath = `/auth/verify/${'a'.repeat(64)}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

test('retrieves a fresh link through the authenticated inbox and keeps the sign-in popup origin', async () => {
  const inbox = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ path: verifyPath }));
  inbox.mockRejectedValue(new Error('Unexpected inbox request.'));
  vi.stubGlobal('fetch', inbox);

  const link = await readReviewerLoginLink(reviewer, requestedAt, 'https://phpsandbox.io');

  expect(link.href).toBe(`https://phpsandbox.io${verifyPath}`);
  expect(inbox).toHaveBeenCalledExactlyOnceWith(
    new URL(`https://inbox.example.test/login-link?after=${requestedAt.getTime()}`),
    expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer fixture-key' },
      redirect: 'error',
    })
  );
});

test('rejects a popup on an unrelated origin before contacting the inbox', async () => {
  const inbox = vi.fn<typeof fetch>().mockRejectedValue(new Error('Unexpected inbox request.'));
  vi.stubGlobal('fetch', inbox);

  await expect(readReviewerLoginLink(reviewer, requestedAt, 'https://example.test')).rejects.toThrow(
    'Reviewer sign-in opened on an unexpected origin.'
  );
  expect(inbox).not.toHaveBeenCalled();
});
