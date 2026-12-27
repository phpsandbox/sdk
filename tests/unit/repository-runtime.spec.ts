import { expect, it, vi } from 'vitest';
import { PHPSandbox } from '../../src/index.js';

it('routes named steps, lifecycle actions and scoped config over REST', async () => {
  const requests: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.hostname === 'api.example.test') {
      return Response.json({
        data: { id: 'test', runtimeUrl: 'https://runtime.example.test/api/v1/notebooks/test?ticket=example' },
      });
    }
    if (url.pathname.endsWith('/runtime')) {
      return Response.json({ data: {} });
    }
    requests.push([request.method, url.pathname.split('/runtime/')[1] + url.search, request.body ? await request.json() : null]);
    return Response.json({ data: { data: [], nextSteps: [] } });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const sandbox = await client.notebook.get('test');
  await sandbox.config.get({ directory: 'api' });
  await sandbox.config.apply({ directory: 'api' });
  await sandbox.up('migrate', { directory: 'api' });
  await sandbox.env.missing();
  await sandbox.services.start('redis', { persist: true });
  await sandbox.processes.restart('api/queue');
  await sandbox.ports.expose(9000);
  sandbox.dispose();
  expect(requests).toEqual([
    ['GET', 'config?directory=api', null],
    ['POST', 'config/apply', { directory: 'api' }],
    ['POST', 'config/up', { name: 'migrate', directory: 'api' }],
    ['POST', 'env/missing', {}],
    ['POST', 'services/manage', { name: 'redis', operation: 'start', persist: true }],
    ['POST', 'services/manage', { name: 'api/queue', operation: 'restart', process: true }],
    ['POST', 'ports/expose', { port: 9000 }],
  ]);
});
