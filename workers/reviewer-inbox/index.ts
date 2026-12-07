import { DurableObject } from 'cloudflare:workers';
import { parseAuthenticationResults } from '@lacspace/mail-auth';
import PostalMime from 'postal-mime';

const retentionMs = 180_000;
const maxMessageBytes = 128 * 1024;
const headers = { 'Cache-Control': 'no-store' };

export class ReviewerInbox extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS login_link (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        path TEXT NOT NULL,
        received_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `);
  }

  async store(path: string, receivedAt: number): Promise<void> {
    const expiresAt = receivedAt + retentionMs;
    this.ctx.storage.sql.exec(
      `INSERT INTO login_link VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         path = excluded.path, received_at = excluded.received_at, expires_at = excluded.expires_at
       WHERE excluded.received_at >= login_link.received_at`,
      path,
      receivedAt,
      expiresAt
    );
    const current = this.ctx.storage.sql.exec<{ expires_at: number }>('SELECT expires_at FROM login_link').one();
    await this.ctx.storage.setAlarm(current.expires_at);
  }

  take(receivedAfter: number): string | null {
    const [link] = this.ctx.storage.sql
      .exec<{ path: string }>(
        'DELETE FROM login_link WHERE received_at >= ? AND expires_at > ? RETURNING path',
        receivedAfter,
        Date.now()
      )
      .toArray();
    return link?.path ?? null;
  }

  async alarm(): Promise<void> {
    this.ctx.storage.sql.exec('DELETE FROM login_link WHERE expires_at <= ?', Date.now());
    const [pending] = this.ctx.storage.sql.exec<{ expires_at: number }>('SELECT expires_at FROM login_link').toArray();
    if (pending) {
      await this.ctx.storage.setAlarm(pending.expires_at);
    }
  }
}

export default {
  async email(message, env): Promise<void> {
    const receivedAt = Date.now();
    if (message.to.toLowerCase() !== env.REVIEWER_EMAIL.toLowerCase() || message.rawSize > maxMessageBytes) {
      message.setReject('This inbox accepts only reviewer sign-in messages.');
      return;
    }

    const email = await PostalMime.parse(message.raw, { maxPartCount: 20, maxNestingDepth: 10 });
    const firstAuthentication = email.headers.find(({ key }) => key === 'authentication-results');
    const authentication = parseAuthenticationResults(firstAuthentication?.value ?? '');
    const cloudflareAuthenticated =
      authentication.authservId === 'mx.cloudflare.net' &&
      authentication.dkimDomains.some(({ domain, result }) => domain === 'phpsandbox.io' && result === 'pass');
    const expectedSender = email.from?.address?.toLowerCase() === 'hello@phpsandbox.io';
    const expectedSubject = email.subject === 'Your Login Link';
    if (!cloudflareAuthenticated || !expectedSender || !expectedSubject) {
      console.warn('Reviewer sign-in sender rejected', {
        cloudflareAuthenticated,
        expectedSender,
        expectedSubject,
      });
      return;
    }

    const match = email.text?.match(/^https:\/\/(?:phpsandbox\.io|helfer\.dev)(\/auth\/verify\/[a-f0-9]{64})\s*$/m);
    const path = match?.[1];
    if (path === undefined) {
      console.warn('Reviewer sign-in email contained no supported link');
      return;
    }
    await env.INBOX.getByName(env.REVIEWER_EMAIL).store(path, receivedAt);
  },

  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/login-link') {
      return new Response(null, { status: 404, headers });
    }
    if (!env.INBOX_TOKEN || !(await tokenMatches(request.headers.get('Authorization'), env.INBOX_TOKEN))) {
      return new Response(null, { status: 401, headers });
    }

    const receivedAfter = Number(url.searchParams.get('after'));
    if (!Number.isSafeInteger(receivedAfter) || receivedAfter <= 0) {
      return new Response(null, { status: 400, headers });
    }
    const path = await env.INBOX.getByName(env.REVIEWER_EMAIL).take(receivedAfter);
    if (path === null) {
      return new Response(null, { status: 204, headers });
    }
    return Response.json({ path }, { headers });
  },
} satisfies ExportedHandler<Env>;

async function tokenMatches(header: string | null, token: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [presented, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(header ?? '')),
    crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${token}`)),
  ]);
  return crypto.subtle.timingSafeEqual(presented, expected);
}
