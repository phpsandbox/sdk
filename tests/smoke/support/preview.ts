export function fetchPreview(url: string | URL, headers: HeadersInit = {}): Promise<Response> {
  return fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
}

export async function consumePreviewCredential(accessUrl: string): Promise<Response> {
  const bootstrap = await fetchPreview(accessUrl);
  const location = bootstrap.headers.get('location');
  const cookies = bootstrap.headers.getSetCookie().map((cookie) => cookie.split(';', 1)[0]);
  if (bootstrap.status !== 303 || location === null || cookies.length === 0) {
    throw new Error(`Session bootstrap returned HTTP ${bootstrap.status} without a redirect and session cookies.`);
  }

  const target = new URL(location, accessUrl);
  if (target.origin !== new URL(accessUrl).origin) {
    throw new Error('Session bootstrap redirected to a different origin.');
  }

  return fetchPreview(target, { Cookie: cookies.join('; ') });
}
