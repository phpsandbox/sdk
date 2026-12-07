import { z } from 'zod';
import { vi } from 'vitest';
import type { FeedbackReviewerSmokeEnvironment } from './environment.js';

const loginMessage = z.object({ path: z.string().regex(/^\/auth\/verify\/[a-f0-9]{64}$/) });
const signInOrigins = new Set(['https://phpsandbox.io', 'https://helfer.dev']);

export async function readReviewerLoginLink(
  reviewer: FeedbackReviewerSmokeEnvironment,
  requestedAt: Date,
  popupOrigin: string
): Promise<URL> {
  if (!signInOrigins.has(popupOrigin)) {
    throw new Error('Reviewer sign-in opened on an unexpected origin.');
  }

  const inbox = new URL('/login-link', reviewer.inboxUrl);
  inbox.searchParams.set('after', requestedAt.getTime().toString());
  const path = await vi.waitFor(
    async () => {
      const response = await fetch(inbox, {
        method: 'POST',
        headers: { Authorization: `Bearer ${reviewer.inboxToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 204) {
        throw new Error('The reviewer inbox did not receive a new sign-in email.');
      }
      if (!response.ok) {
        throw new Error(`Reviewer inbox returned HTTP ${response.status}.`);
      }
      return loginMessage.parse(await response.json()).path;
    },
    { interval: 2_000, timeout: 60_000 }
  );

  // Preserve the popup's original host and its intended-redirect session cookie.
  return new URL(path, popupOrigin);
}
