import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as nativeSdk from '@phpsandbox/sdk';
import { createPHPSandboxCodeMode, forwardPHPSandboxRequest } from '@phpsandbox/sdk/codemode';

const options = {
  token: 'host-credential',
  apiUrl: 'https://api.example.test/v1/',
  runtimeOrigins: ['https://runtime.example.test'],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('full SDK Code Mode', () => {
  it('loads the root SDK exports and both clients from the supplied guest modules', async () => {
    const { modules } = createPHPSandboxCodeMode();
    const directory = await mkdtemp(join(tmpdir(), 'phpsandbox-codemode-'));
    try {
      await writeFile(join(directory, 'package.json'), '{"type":"module"}');
      for (const [file, source] of Object.entries(modules)) {
        await writeFile(join(directory, file), source);
      }
      const guest = await import(pathToFileURL(join(directory, 'phpsandbox.js')).href);
      expect(Object.keys(guest).sort()).toEqual([...Object.keys(nativeSdk), 'client', 'realtime'].sort());
      expect(guest.client).toBeInstanceOf(guest.PHPSandbox);
      expect(guest.client.runtimeTransport).toBe('rest');
      expect(guest.realtime.runtimeTransport).toBe('realtime');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('describes SDK services and returned handles from the packaged declarations', async () => {
    const { provider } = createPHPSandboxCodeMode();
    const { describe } = provider.tools;
    expect(await describe.execute('PHPSandbox')).toContain('projects: ProjectsApi');
    expect(await describe.execute('NotebookInstance')).toContain('terminals: Terminals');
    expect(await describe.execute('Filesystem')).toContain('readStream(');
    expect(await describe.execute('Identity')).toContain('permissions: string[]');
    expect(await describe.execute('PHPSandbox')).not.toContain('private readonly client');
    await expect(describe.execute('unknown type')).rejects.toThrow('Unknown SDK type');
  });

  it('adds the host credential only to requests for the configured API and preserves the upstream response', async () => {
    const upstream = new Response('upstream failure', { status: 409 });
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(upstream);
    const request = new Request('https://api.example.test/v1/notebook', {
      method: 'POST',
      headers: { Authorization: 'Bearer codemode', 'Content-Type': 'application/json', 'Idempotency-Key': 'request-1' },
      body: '{}',
    });

    expect(await forwardPHPSandboxRequest(request, options)).toBe(upstream);
    const [, init] = send.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer host-credential');
    expect(headers.get('Idempotency-Key')).toBe('request-1');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: request.body });
  });

  it('uses the runtime ticket for a runtime request', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    const request = new Request('https://runtime.example.test/api/v1/notebooks/1/runtime', {
      headers: { Authorization: 'Bearer runtime-ticket', Cookie: 'unrelated=value' },
    });
    await forwardPHPSandboxRequest(request, options);
    const [, init] = send.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer runtime-ticket');
    expect(headers.has('Cookie')).toBe(false);
  });

  it.each(['https://elsewhere.example.test/v1/notebook', 'https://api.example.test/v10/notebook'])(
    'declines an unconfigured destination before forwarding %s',
    async (url) => {
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
      const response = await forwardPHPSandboxRequest(new Request(url), options);
      expect(response.status).toBe(403);
      expect(send).not.toHaveBeenCalled();
    }
  );
});
