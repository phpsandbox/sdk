import { describe, expect, it, vi } from 'vitest';
import { PHPSandbox } from '../../src/index.js';

const notebookData = {
  id: 'sandbox-1',
  runtimeUrl: 'wss://runtime.example.test/api/v1/notebooks/sandbox-1?ticket=runtime-ticket',
};

const running = { control: 'owner', revision: 'running-revision' };
const stopped = { control: 'stopped', revision: 'stopped-revision' };

describe('Desktop runtime API', () => {
  it('uses the authenticated notebook runtime for the Desktop lifecycle', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    fetch
      .mockResolvedValueOnce(Response.json({ data: notebookData }))
      .mockResolvedValueOnce(Response.json({ data: {} }))
      .mockResolvedValueOnce(Response.json({ data: stopped }))
      .mockResolvedValueOnce(Response.json({ data: running }))
      .mockResolvedValueOnce(Response.json({ data: { ...running, viewerUrl: 'https://viewer.example.test/desktop.html' } }))
      .mockResolvedValueOnce(Response.json({ data: stopped }));
    const client = PHPSandbox.rest('example-token', 'https://api.example.test/v1', { fetch });
    const notebook = await client.notebook.get(notebookData.id);

    await expect(notebook.desktop.status()).resolves.toEqual(stopped);
    await expect(notebook.desktop.start()).resolves.toEqual(running);
    await expect(notebook.desktop.view('https://viewer.example.test')).resolves.toEqual({
      ...running,
      viewerUrl: 'https://viewer.example.test/desktop.html',
    });
    await expect(notebook.desktop.stop()).resolves.toEqual(stopped);

    const operations = fetch.mock.calls.slice(2).map(([input, init]) => new Request(input, init));
    expect(operations).toHaveLength(4);
    for (const request of operations) {
      expect(request.url).toBe('https://runtime.example.test/api/v1/notebooks/sandbox-1/runtime/desktop');
      expect(request.method).toBe('POST');
      expect(request.headers.get('authorization')).toBe('Bearer runtime-ticket');
    }
    await expect(Promise.all(operations.map((request) => request.json()))).resolves.toEqual([
      {},
      { control: { control: 'start-direct' } },
      { control: { control: 'view', viewerOrigin: 'https://viewer.example.test', keepViewer: true } },
      { control: { control: 'stop' } },
    ]);
  });

  it('preserves transient authorization errors for callers', async () => {
    const error = { status: 503, code: 'AuthorizationUnavailable', message: 'Access could not be verified.' };
    const fetch = vi.fn<typeof globalThis.fetch>();
    fetch
      .mockResolvedValueOnce(Response.json({ data: notebookData }))
      .mockResolvedValueOnce(Response.json({ data: {} }))
      .mockResolvedValueOnce(Response.json({ error }, { status: 503 }));
    const client = PHPSandbox.rest('example-token', 'https://api.example.test/v1', { fetch });
    const notebook = await client.notebook.get(notebookData.id);

    await expect(notebook.desktop.start()).rejects.toMatchObject({ ...error, source: 'runtime' });
  });
});
