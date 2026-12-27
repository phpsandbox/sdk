import { expect, it, vi } from 'vitest';
import { PHPSandbox, RemoteError, workspaceFailure } from '../../src/index.js';

const projectId = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
const project = { id: projectId, title: 'Shop', sandboxId: 'original' };
const path = '/v1/platform/projects/' + projectId;
const requestId = '32ad0c20-18e4-4a56-b119-37161769f098';
const variable = { id: requestId, name: 'API_KEY', environments: ['development'], repositoryId: 1 };
const step = {
  action: 'restart_sandbox',
  target: 'original',
  sandboxId: 'original',
  required: true,
  reason: 'Restart to apply.',
};

it('retains the project metadata and forks the exact selected parent twice', async () => {
  const sources: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.pathname === path && request.method === 'GET') {
      return Response.json({ data: project });
    }
    if (url.pathname === path + '/forks' && request.method === 'POST') {
      const body = await request.json();
      expect(body.requestId).toMatch(/^[a-f0-9-]{36}$/);
      sources.push(body.sourceSandboxId);
      return Response.json({ data: { kind: 'fork', sandboxId: 'fork-' + sources.length } });
    }
    if (url.pathname.startsWith('/v1/notebook/fork-') && request.method === 'GET') {
      return Response.json({
        data: { id: url.pathname.split('/').pop(), runtimeUrl: 'https://runtime.example.test?ticket=example' },
      });
    }
    throw new Error('Unexpected request');
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });

  const shop = await client.projects.get(projectId);
  expect(JSON.parse(JSON.stringify(shop))).toEqual(project);
  const feature = await shop.main.fork({ requestId });
  const experiment = await feature.fork();

  expect(experiment.data.id).toBe('fork-2');
  expect(sources).toEqual(['original', 'fork-1']);
  expect(fetch).toHaveBeenCalledTimes(5);
  feature.dispose();
  experiment.dispose();
});

it('sets a scoped project variable without returning its value and retains server guidance', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.pathname === path && request.method === 'GET') {
      return Response.json({ data: project });
    }
    expect(request.method).toBe('PUT');
    expect(url.pathname).toBe(path + '/variables');
    expect(await request.json()).toEqual({ name: 'API_KEY', value: '', directory: 'api', environments: ['development'] });
    return Response.json({ data: { ...variable, value: 'hidden' }, nextSteps: [step] });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const shop = await client.projects.get(projectId);

  const result = await shop.env.set('API_KEY', '', { directory: 'api' });

  expect(result).toEqual({ data: variable, nextSteps: [step] });
});

it('waits for mixed repository creation and returns guidance from the completed add operation', async () => {
  const operationId = requestId;
  const repository = { id: 1, repository: 'example/sdk', directory: 'sdk', branch: 'main', isSyncEnabled: false };
  const calls: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const req = new Request(input);
    const url = new URL(req.url);
    calls.push(url.pathname);
    if (url.pathname === '/v1/platform/projects') {
      expect(await req.json()).toEqual({
        projectId,
        title: 'Shop',
        repositories: ['example/api', { repository: 'example/web', directory: 'frontend' }],
      });
      return Response.json({ data: { operationId } }, { status: 202 });
    }
    if (url.pathname === path + '/repositories/add') {
      expect(await req.json()).toEqual({ sandboxId: 'experiment', repositories: ['example/sdk'], up: false });
      return Response.json({ data: { operationId } }, { status: 202 });
    }
    if (url.pathname === path + '/operations/' + operationId) {
      return Response.json(calls.length === 2 ? { data: project, nextSteps: [] } : { data: [repository], nextSteps: [step] });
    }
    throw new Error('Unexpected request');
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });

  const shop = await client.projects.create({
    projectId,
    title: 'Shop',
    repositories: ['example/api', { repository: 'example/web', directory: 'frontend' }],
  });
  expect(shop.nextSteps).toEqual([]);

  const result = await shop.repositories.add('example/sdk', { sandbox: 'experiment', up: false });
  expect(result).toEqual({ data: repository, nextSteps: [step] });
  expect(calls).toHaveLength(4);
});

it('reports pending checkouts without accessing absent directories and adopts them only on apply', async () => {
  const repo = { id: 1, repository: 'example/sdk', directory: 'sdk', branch: 'main', isSyncEnabled: false, present: false };
  const calls: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const req = new Request(input);
    const url = new URL(req.url);
    if (url.pathname === '/v1/notebook/original') {
      return Response.json({ data: { id: 'original', runtimeUrl: 'https://runtime.example.test?ticket=example' } });
    }
    calls.push(url.pathname + url.search);
    if (url.pathname === path + '/repositories') {
      return Response.json({ data: [repo] });
    }
    if (url.pathname === path + '/repositories/add') {
      expect(await req.json()).toEqual({
        sandboxId: 'original',
        repositories: [{ repository: 'example/sdk', directory: 'sdk', branch: 'main' }],
        up: true,
      });
      return Response.json({ data: [repo], nextSteps: [step] });
    }
    throw new Error('Unexpected request');
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const sandbox = await client.notebook.get('original', { projectId });
  const plan = await sandbox.config.diff({ directory: 'sdk' });
  expect(plan.changes).toEqual([{ directory: 'sdk', action: 'clone_checkout', target: 'example/sdk' }]);
  expect(calls).toEqual([path + '/repositories?sandboxId=original']);
  const result = await sandbox.config.apply({ directory: 'sdk' });
  expect(result.nextSteps).toEqual([step]);
  expect(calls).toHaveLength(3);
  sandbox.dispose();
});

it('binds account integration IDs to the project without granting publication access', async () => {
  const binding = {
    id: requestId,
    integration: { id: 'github-account', provider: 'github', label: null, createdAt: null },
    effects: ['network'],
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const req = new Request(input);
    const url = new URL(req.url);
    if (url.pathname === path) {
      return Response.json({ data: project });
    }
    if (url.pathname === '/v1/projects/' + projectId + '/integrations' && req.method === 'POST') {
      expect(await req.json()).toEqual({ integration: 'github-account', provider: 'github', effects: ['network'] });
      return Response.json({ data: binding });
    }
    if (url.pathname === '/v1/projects/' + projectId + '/integrations/' + requestId && req.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected request');
  });
  const client = PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch });
  const shop = await client.projects.get(projectId);
  const result = await shop.integrations.attach({ github: 'github-account' });
  expect(result).toEqual(binding);
  await shop.integrations.detach(result.id);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('requires approval of the selected application and exact sandbox source', async () => {
  const calls: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.pathname === path) {
      return Response.json({ data: project });
    }
    if (url.pathname.endsWith('/configuration')) {
      return Response.json({
        data: {
          revision: 7,
          apps: [
            { id: 'one', name: 'Api' },
            { id: 'two', name: 'Web' },
          ],
        },
      });
    }
    calls.push(await request.json());
    if (url.pathname.endsWith('/plan')) {
      return Response.json({
        data: { review: { id: 'review', ready: true, proposal: 'signed', source: { sandboxId: 'fork' } } },
      });
    }
    if (url.pathname.endsWith('/publication')) {
      return Response.json({ data: { id: 'app', apps: [] } });
    }
    throw new Error('Unexpected request');
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const shop = await client.projects.get(projectId);
  const review = await shop.applications.get('api').publish({ from: 'fork' });
  expect(calls).toEqual([{ appIds: ['one'], expectedRevision: 7, sourceSandboxId: 'fork' }]);
  expect(review.review.source.sandboxId).toBe('fork');

  await review.approve();
  expect(calls[1]).toEqual({ appIds: ['one'], reviewId: 'review', proposal: 'signed' });
});

it('binds an outgoing approval to its review and resumes incoming conflicts without changing selection', async () => {
  const requests: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.pathname === '/v1/notebook/experiment') {
      return Response.json({ data: { id: 'experiment', runtimeUrl: 'https://runtime.example.test?ticket=example' } });
    }
    expect(url.pathname).toBe(path + '/forks/experiment/review');
    const body = await request.json();
    requests.push(body);
    return Response.json({
      data: { id: requestId, state: 'review', changes: [], sourceId: 'experiment', destinationId: 'original' },
    });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const experiment = await client.notebook.get('experiment', { projectId });
  const review = await experiment.review({ into: 'original', squash: true });
  await review.merge();
  await experiment.merge({ from: 'parent' });
  await experiment.merge.continue();
  await experiment.merge.abort();
  expect(requests).toEqual([
    { into: 'original', squash: true },
    { reviewId: requestId },
    { from: 'parent' },
    { reviewId: requestId },
    { action: 'continue' },
    { action: 'abort' },
  ]);
  experiment.dispose();
});

it('reopens the selected workspace with its project, checks inventory and forks from that sandbox', async ({
  onTestFinished,
}) => {
  const calls: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const req = new Request(input);
    const url = new URL(req.url);
    calls.push(url.pathname + url.search);
    if (url.pathname === path) {
      return Response.json({ data: project });
    }
    if (url.pathname === path + '/repositories') {
      return Response.json({
        data: [
          {
            id: 1,
            repository: 'example/api',
            directory: 'api',
            branch: 'main',
            present: true,
            isSyncEnabled: false,
            setup: false,
          },
        ],
      });
    }
    if (url.pathname === path + '/forks') {
      expect(await req.json()).toEqual({ sourceSandboxId: 'experiment', requestId });
      return Response.json({ data: { kind: 'fork', sandboxId: 'child', review: 'project', parentSandboxId: 'experiment' } });
    }
    if (url.pathname === '/v1/notebook/experiment' || url.pathname === '/v1/notebook/child') {
      return Response.json({
        data: { id: url.pathname.split('/').pop(), projectId, runtimeUrl: 'https://runtime.example.test?ticket=example' },
      });
    }
    throw new Error('Unexpected request');
  });
  const client = PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch });
  const shop = await client.projects.get(projectId);
  const experiment = await client.notebook.get('experiment');
  onTestFinished(() => experiment.dispose());
  const invoke = vi.spyOn(experiment, 'invoke').mockResolvedValue([]);
  await shop.repositories.list({ sandbox: experiment });
  await experiment.env.missing();
  expect(invoke).toHaveBeenCalledWith('env.missing', { include: ['api'] });
  expect(calls.slice(2)).toEqual([path + '/repositories?sandboxId=experiment', path + '/repositories?sandboxId=experiment']);

  const child = await experiment.fork({ requestId });
  onTestFinished(() => child.dispose());
  expect(child.data.id).toBe('child');
});

it('requires a target before a managed checkout mutation can change the wrong repository', async ({ onTestFinished }) => {
  const sandbox = PHPSandbox.rest('example').notebook.open({
    id: 'experiment',
    projectId,
    gitUrl: 'https://git.example.test',
    runtimeUrl: 'https://runtime.example.test?ticket=example',
  });
  onTestFinished(() => sandbox.dispose());
  const invoke = vi.spyOn(sandbox, 'invoke').mockResolvedValue({ repositories: [{ directory: '.' }, { directory: 'api' }] });
  await expect(sandbox.git.checkout('feature')).rejects.toThrow('Choose a directory');
  expect(invoke).toHaveBeenCalledTimes(1);
  await sandbox.git.inDirectory('.').checkout('feature');
  expect(invoke).toHaveBeenLastCalledWith('git.checkout', { directory: '.', branch: 'feature', create: true });
});

it('binds a GitHub integration before cloning and imports scoped variables without returning values', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    const url = new URL(request.url);
    if (url.pathname === '/v1/platform/projects') {
      expect(await request.json()).toEqual({ projectId, title: 'Shop', github: requestId, repositories: ['example/api'] });
      return Response.json({ data: project });
    }
    expect(url.pathname).toBe(path + '/variables/bulk');
    expect(await request.json()).toEqual({
      directory: 'api',
      environments: ['development'],
      variables: [{ name: 'API_KEY', value: '' }],
    });
    return Response.json({ data: [variable], nextSteps: [step] });
  });
  const client = PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch });
  const shop = await client.projects.create({ projectId, title: 'Shop', github: requestId, repositories: ['example/api'] });
  const result = await shop.env.setMany({ API_KEY: '' }, { directory: 'api' });
  expect(result).toEqual({ data: [variable], nextSteps: [step] });
});

it('reports pending checkouts when a queued service update fails without replaying the add', async () => {
  const details = {
    operationId: requestId,
    sandboxId: 'original',
    stage: 'services',
    directories: ['api'],
    setupPending: ['api'],
    nextSteps: [{ action: 'apply_config', target: 'api', sandboxId: 'original', required: true, reason: 'Retry setup.' }],
  };
  const error = { status: 502, code: 'ServiceUnavailable', message: 'Service update timed out.', details };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: project }))
    .mockResolvedValueOnce(Response.json({ data: { operationId: requestId } }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ error }, { status: 502 }));
  const client = PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch });
  const handle = await client.projects.get(projectId);

  const result = handle.repositories.add('example/api');
  await expect(result).rejects.toMatchObject({ ...error, source: 'platform' });
  await expect(result.catch(workspaceFailure)).resolves.toEqual(details);
  expect(fetch.mock.calls.map(([input]) => new URL(new Request(input).url).pathname)).toEqual([
    path,
    path + '/repositories/add',
    path + '/operations/' + requestId,
  ]);
});

it('ignores malformed checkout recovery targets', () => {
  const error = new RemoteError('Failed', {
    source: 'platform',
    code: 'SetupFailed',
    status: 422,
    details: { operationId: requestId, sandboxId: 'original', stage: 'up', directories: ['api'], setupPending: ['../other'] },
  });

  expect(workspaceFailure(error)).toBeUndefined();
});
