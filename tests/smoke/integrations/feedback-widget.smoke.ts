import { chromium, errors, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { readFeedbackReviewerSmokeEnvironment, type FeedbackReviewerSmokeEnvironment } from '../support/environment.js';
import type { ProjectFixture } from '../support/resources.js';
import { createProjectFixture, operation } from '../support/resources.js';
import { readReviewerLoginLink } from '../support/reviewer-inbox.js';

describe.sequential('production feedback widget browser contract', () => {
  let fixture: ProjectFixture | undefined;
  let browser: Browser | undefined;
  let page: Page | undefined;
  let previewUrl: string | undefined;
  let reviewer: FeedbackReviewerSmokeEnvironment;

  beforeAll(async () => {
    reviewer = readFeedbackReviewerSmokeEnvironment();
    fixture = await createProjectFixture();
    previewUrl = runtimePreviewUrl(fixture);
    await operation('write feedback widget preview fixture', () =>
      fixture!.sandbox.files.write(
        'index.php',
        '<!doctype html><html><head><title>Feedback widget smoke</title></head><body><main>Feedback widget smoke</main></body></html>'
      )
    );
    await operation('configure feedback widget', () =>
      fixture!.client.feedback.forProject(fixture!.projectId).configure({
        widget: {
          label: 'Report smoke feedback',
          targets: ['preview'],
          types: ['bug', 'suggestion'],
        },
      })
    );

    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { height: 720, width: 1_024 } });
  }, 360_000);

  afterAll(async () => {
    await fixture?.client.feedback
      .forProject(fixture.projectId)
      .configure({ widget: null })
      .catch(() => undefined);
    await page?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await fixture?.resources.cleanup();
  }, 300_000);

  test('submits authenticated feedback through the preview widget', async () => {
    const message = `Widget smoke ${fixture!.environment.runId} for ${fixture!.sandbox.data.id}`;

    await expect
      .poll(
        async () => {
          await page!.goto(previewUrl!, { waitUntil: 'domcontentloaded' });
          return page!.locator('[data-ps-feedback-button]').count();
        },
        { timeout: 60_000 }
      )
      .toBe(1);

    await expect(page!.locator('[data-ps-feedback-button]').innerText()).resolves.toBe('Report smoke feedback');
    await page!.locator('[data-ps-feedback-button]').click();
    await page!.locator('.ps-signin').waitFor({ state: 'visible' });

    const popupPromise = page!.context().waitForEvent('page');
    await page!.locator('.ps-signin').click();
    const popup = await popupPromise;
    await expect(popup.evaluate(() => window.opener === null)).resolves.toBe(true);
    await authenticateReviewer(popup, reviewer);
    const form = page!.locator('[data-ps-feedback-dialog] form');
    await form.waitFor({ state: 'visible' });
    await form.locator('select[name="type"]').selectOption('suggestion');
    await form.locator('textarea[name="message"]').fill(message);

    const [submission] = await Promise.all([
      page!.waitForResponse(
        (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/_phpsandbox/feedback',
        { timeout: 30_000 }
      ),
      form.getByRole('button', { name: 'Submit' }).click(),
    ]);
    expect(submission.status()).toBe(201);
    await form.getByText('Sent. Thank you!', { exact: true }).waitFor({ state: 'visible', timeout: 5_000 });

    let feedbackId = '';
    await vi.waitFor(
      async () => {
        const feedback = await fixture!.client.feedback.forProject(fixture!.projectId).list({ source: 'widget', status: 'open' });
        const submitted = feedback.data.find((candidate) => candidate.message === message);
        expect(submitted).toMatchObject({
          author: { source: 'external' },
          source: 'widget',
          status: 'open',
          type: 'suggestion',
        });
        feedbackId = submitted?.id ?? '';
      },
      { timeout: 30_000, interval: 500 }
    );

    await expect(
      operation('resolve widget feedback', () =>
        fixture!.client.feedback.forProject(fixture!.projectId).update(feedbackId, {
          status: 'resolved',
        })
      )
    ).resolves.toMatchObject({ id: feedbackId, status: 'resolved' });

    await operation('disable feedback widget', () =>
      fixture!.client.feedback.forProject(fixture!.projectId).configure({ widget: null })
    );
    await expect
      .poll(
        async () => {
          await page!.reload({ waitUntil: 'domcontentloaded' });
          return page!.locator('[data-ps-feedback-button]').count();
        },
        { timeout: 60_000 }
      )
      .toBe(0);
  }, 300_000);
});

async function authenticateReviewer(popup: Page, reviewer: FeedbackReviewerSmokeEnvironment): Promise<void> {
  await popup.waitForURL(/^https:\/\/(phpsandbox\.io|helfer\.dev)\/login(?:\?|$)/, { timeout: 15_000 });
  await popup.waitForFunction(
    () => {
      const app = document.getElementById('app');
      return app !== null && '__vue_app__' in app;
    },
    undefined,
    { timeout: 15_000 }
  );
  const login = new URL(popup.url());
  await declineOptionalAnalytics(popup);
  await popup.getByLabel('Email address').fill(reviewer.email);
  const requestedAt = new Date();
  await popup.getByRole('button', { name: 'Send sign-in link' }).click();
  await popup.getByText('Login link sent to email.', { exact: true }).first().waitFor({ timeout: 15_000 });
  const link = await readReviewerLoginLink(reviewer, requestedAt, login.origin);
  try {
    await popup.goto(link.href, { waitUntil: 'domcontentloaded' });
  } catch {
    throw new Error('Could not open the reviewer sign-in link.');
  }

  const authorize = popup.getByRole('button', { name: 'Authorize', exact: true });
  await authorize.waitFor({ state: 'visible', timeout: 15_000 });
  await Promise.all([popup.waitForEvent('close', { timeout: 30_000 }), authorize.click()]);
}

async function declineOptionalAnalytics(page: Page): Promise<void> {
  const choices = page.getByRole('region', { name: 'Analytics choices' });
  try {
    await choices.waitFor({ state: 'visible', timeout: 5_000 });
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      return;
    }
    throw error;
  }
  await choices.getByRole('button', { name: 'Reject analytics' }).click();
  await choices.waitFor({ state: 'hidden' });
}

function runtimePreviewUrl(fixture: ProjectFixture): string {
  const initialized = fixture.sandbox.initialized;
  if (initialized === false || initialized.type !== 'success') {
    throw new Error('Sandbox runtime is not initialized.');
  }

  return initialized.data.previewUrl;
}
