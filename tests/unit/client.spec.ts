import { describe, expect, it, vi } from 'vitest';
import { PHPSandbox } from '../../src/index.js';

function createJsonFetch() {
  const urls: string[] = [];
  const fetch = vi.fn(async (request: Request) => {
    urls.push(request.url);

    return new Response(
      JSON.stringify({
        data: {
          id: 'abc',
          runtimeUrl: 'https://runtime.example.test',
          gitUrl: 'https://git.example.test',
        },
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      }
    );
  }) as unknown as typeof globalThis.fetch;

  return { fetch, urls };
}

describe('PHPSandbox', () => {
  it('calls fetch as a standalone function for Worker compatibility', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: [] }));
    const client = PHPSandbox.rest('token', undefined, { fetch });

    await client.notebook.list();
    expect(fetch.mock.contexts).toEqual([undefined]);
  });

  it('resolves a product workspace to its compute sandbox through the platform API', async () => {
    const project = { id: '4d463d96-3d50-41c6-8b4c-4dc565ccb201', title: 'Course', sandboxId: 'sandbox-1' };
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe(`https://api.example.test/v1/platform/projects/${project.id}`);
      expect(request.method).toBe('GET');
      expect(request.headers.get('authorization')).toBe('Bearer hfp_example');
      return Response.json({ data: project });
    });
    const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });

    await expect(client.projects.get(project.id)).resolves.toEqual(project);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('lists project workspaces without connecting to a runtime', async () => {
    const id = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
    const data = [
      { kind: 'main', sandboxId: 'one' },
      { kind: 'fork', sandboxId: 'two' },
    ];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe(`https://api.example.test/v1/platform/projects/${id}/workspaces`);
      expect(request.method).toBe('GET');
      return Response.json({ data });
    });
    const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });

    await expect(client.projects.workspaces(id)).resolves.toEqual(data);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('creates a workspace with the caller’s stable project ID', async () => {
    const input = { projectId: '4d463d96-3d50-41c6-8b4c-4dc565ccb201', title: 'Course' };
    const project = { id: input.projectId, title: input.title, sandboxId: 'sandbox-1' };
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe('https://api.example.test/v1/platform/projects');
      expect(request.method).toBe('POST');
      expect(await request.json()).toEqual({ projectId: project.id, title: project.title });
      return Response.json({ data: project }, { status: 201 });
    });
    const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });

    await expect(client.projects.create(input)).resolves.toEqual(project);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('handles redirects manually for authenticated requests', async () => {
    const requests: Request[] = [];
    const fetch = vi.fn(async (request: Request) => {
      requests.push(request);
      return Response.json({
        data: {
          id: 'abc',
          runtimeUrl: 'https://runtime.example.test',
          gitUrl: 'https://git.example.test',
        },
      });
    }) as unknown as typeof globalThis.fetch;
    const client = PHPSandbox.realtime('private-api-key', undefined, { fetch });

    await client.notebook.get('abc');
    expect(requests[0].redirect).toBe('manual');
    expect(requests[0].headers.get('authorization')).toBe('Bearer private-api-key');
  });

  it.each([
    ['https://api.phpsandbox.io', 'https://api.phpsandbox.io/v1/notebook/abc'],
    ['https://api.phpsandbox.io/', 'https://api.phpsandbox.io/v1/notebook/abc'],
    ['https://api.phpsandbox.io/v1', 'https://api.phpsandbox.io/v1/notebook/abc'],
    ['https://api.phpsandbox.io/v1/', 'https://api.phpsandbox.io/v1/notebook/abc'],
  ])('normalizes API base URL %s', async (baseUrl, expectedUrl) => {
    const { fetch, urls } = createJsonFetch();
    const client = PHPSandbox.realtime('token', baseUrl, { fetch });

    await client.notebook.get('abc');

    expect(urls).toEqual([expectedUrl]);
  });

  it.each([
    ['HTML', '<html>Bad Gateway</html>'],
    ['empty', ''],
    ['non-canonical JSON', JSON.stringify({ message: 'Too many requests.' })],
    ['unsupported code', JSON.stringify({ error: { status: 502, code: 'Unexpected', message: 'Failure.' } })],
  ])('preserves HTTP diagnostics for %s errors', async (_label, body) => {
    const response = new Response(body, { status: 502, statusText: 'Bad Gateway' });
    const fetch = vi.fn(async () => response) as unknown as typeof globalThis.fetch;
    const client = PHPSandbox.realtime('private-api-key', undefined, { fetch });
    const notebook = client.notebook.open({ id: 'abc', runtimeUrl: 'https://runtime.example.test' });

    await expect(notebook.preview.configure({ mode: 'public' })).rejects.toMatchObject({
      name: 'TransportError',
      code: 'InvalidResponse',
      message: 'PHPSandbox API returned an invalid error response (HTTP 502).',
      cause: response,
      response: { status: 502, statusText: 'Bad Gateway', body },
    });
  });

  it('preserves the full malformed response body', async () => {
    const fetch = vi.fn(async () => new Response('x'.repeat(5000), { status: 503 })) as unknown as typeof globalThis.fetch;
    const client = PHPSandbox.realtime('token', undefined, { fetch });

    await expect(client.notebook.get('abc')).rejects.toMatchObject({
      response: { status: 503, body: 'x'.repeat(5000) },
    });
  });

  it('preserves canonical API errors', async () => {
    const fetch = vi.fn(async () =>
      Response.json(
        {
          error: { status: 429, code: 'RateLimited', message: 'Too many requests.', details: { retryAfter: 60 } },
        },
        { status: 429 }
      )
    ) as unknown as typeof globalThis.fetch;
    const client = PHPSandbox.realtime('token', undefined, { fetch });

    await expect(client.notebook.get('abc')).rejects.toMatchObject({
      name: 'RemoteError',
      source: 'core',
      status: 429,
      code: 'RateLimited',
      message: 'Too many requests.',
      details: { retryAfter: 60 },
    });
  });
});

describe('sandbox Git identity', () => {
  it('passes identity on create and fork, and updates or resets it through the API', async () => {
    const requests: Array<{ method: string; path: string; body: unknown }> = [];
    const author = { name: 'Jane', email: 'jane@example.com' };
    const bot = { name: 'helfer-dev[bot]', email: '220600418+helfer-dev[bot]@users.noreply.github.com' };
    const fetch = vi.fn(async (request: Request) => {
      const body = (await request.json()) as { git: { author: typeof author | null } };
      requests.push({ method: request.method, path: new URL(request.url).pathname, body });
      return Response.json({
        data: {
          id: 'abc',
          runtimeUrl: 'https://runtime.example.test?ticket=test-ticket',
          git: { author: body.git.author ?? bot },
        },
      });
    }) as unknown as typeof globalThis.fetch;
    const client = PHPSandbox.rest('token', undefined, { fetch });
    const sandbox = await client.notebook.create('laravel', { git: { author } });
    expect(sandbox.data.git?.author).toEqual(author);
    await sandbox.fork({ git: { author } });
    const updated = await sandbox.update({ git: { author: null } });
    expect(updated).toBe(sandbox.data);
    expect(sandbox.data.git?.author).toEqual(bot);
    expect(requests).toEqual([
      { method: 'POST', path: '/v1/notebook', body: { template: 'laravel', git: { author } } },
      { method: 'POST', path: '/v1/notebook/abc/fork', body: { git: { author } } },
      { method: 'PUT', path: '/v1/notebook/abc', body: { git: { author: null } } },
    ]);
  });
});

it('creates and removes a project fork with explicit project and sandbox IDs', async () => {
  const projectId = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
  const requestId = '32ad0c20-18e4-4a56-b119-37161769f098';
  const calls: string[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    calls.push(request.method + ' ' + new URL(request.url).pathname);
    if (request.method === 'POST') {
      expect(await request.json()).toEqual({ requestId });
      return Response.json({ data: { kind: 'fork', sandboxId: 'fork-one' } });
    }
    return new Response(null, { status: 204 });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const fork = await client.projects.fork(projectId, requestId);
  expect(fork).toEqual({ kind: 'fork', sandboxId: 'fork-one' });
  await client.projects.removeFork(projectId, fork.sandboxId);
  expect(calls).toEqual([
    `POST /v1/platform/projects/${projectId}/forks`,
    `DELETE /v1/platform/projects/${projectId}/forks/fork-one`,
  ]);
});

it('lists project repository IDs without needing a running sandbox', async () => {
  const projectId = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
  const repository = { id: 8, repository: 'example/api', directory: 'api', isSyncEnabled: false };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    expect(request.method).toBe('GET');
    expect(new URL(request.url).pathname).toBe(`/v1/platform/projects/${projectId}/repositories`);
    return Response.json({ data: [{ ...repository, branch: 'old', ref: 'a'.repeat(40) }] });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  expect(await client.projects.repositories(projectId)).toEqual([repository]);
});

it('attaches both checkout paths in one project request', async () => {
  const projectId = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
  const repositories = [
    { repository: 'example/api', directory: 'api' },
    { repository: 'example/web', directory: 'web', branch: 'stable', setup: true, sync: true },
  ];
  const records = repositories.map(({ sync, repository, directory, setup }, index) => ({
    id: index + 1,
    repository,
    directory,
    setup,
    isSyncEnabled: sync === true,
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    expect(request.method).toBe('POST');
    expect(new URL(request.url).pathname).toBe(`/v1/platform/projects/${projectId}/repositories`);
    expect(await request.json()).toEqual({ repositories });
    return Response.json({ data: records });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  expect(await client.projects.attachRepositories(projectId, repositories)).toEqual(records);
});

it('explicitly identifies the existing checkout when moving a project root', async () => {
  const repositories = [
    { repository: 'example/api', directory: 'api', moveRootId: 25, setup: true },
    { repository: 'example/web', directory: 'web' },
  ];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    expect(await request.json()).toEqual({ repositories });
    return Response.json({
      data: [
        { id: 25, repository: 'example/api', directory: 'api', isSyncEnabled: true, setup: true },
        { id: 26, repository: 'example/web', directory: 'web', isSyncEnabled: false },
      ],
    });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });

  const moved = await client.projects.attachRepositories('project', repositories);

  expect(moved[0]).toMatchObject({ id: 25, directory: 'api', isSyncEnabled: true });
});

it('approves exactly the reviewed project fork', async () => {
  const id = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
  const projectId = '32ad0c20-18e4-4a56-b119-37161769f098';
  const calls: unknown[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const request = new Request(input);
    expect(new URL(request.url).pathname).toBe(`/v1/platform/projects/${projectId}/forks/test/review`);
    calls.push(await request.json());
    return Response.json({ data: { id, state: calls.length === 1 ? 'review' : 'merged', changes: [] } });
  });
  const client = PHPSandbox.rest('hfp_example', 'https://api.example.test/v1', { fetch });
  const review = await client.projects.reviewFork(projectId, 'test');
  const result = await client.projects.mergeFork(projectId, 'test', review.id);
  expect(result.state).toBe('merged');
  expect(calls).toEqual([{}, { reviewId: id }]);
});

it('waits for a queued checkout without resubmitting the repositories', async () => {
  const operationId = '4d463d96-3d50-41c6-8b4c-4dc565ccb201';
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: { operationId } }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  const client = PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch });

  const result = await client.projects.attachRepositories('project', [
    { directory: 'api', repository: 'example/api' },
    { directory: 'web', repository: 'example/web' },
  ]);

  expect(result).toEqual([]);
  expect(
    fetch.mock.calls.map(([input, init]) => {
      const request = new Request(input, init);
      return [request.method, new URL(request.url).pathname];
    })
  ).toEqual([
    ['POST', '/v1/platform/projects/project/repositories'],
    ['GET', '/v1/platform/projects/project/operations/' + operationId],
  ]);
});

it('selects multiple setups and returns only variable metadata', async () => {
  const variable = {
    id: '4d463d96-3d50-41c6-8b4c-4dc565ccb201',
    name: 'APP_URL',
    repositoryId: 7,
    environments: ['development'],
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: [] }))
    .mockResolvedValueOnce(Response.json({ data: { ...variable, value: 'redacted' } }))
    .mockResolvedValueOnce(Response.json({ data: [variable] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const { projects } = PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch });
  await projects.setup('test', [7, 9]);
  const created = await projects.addVariable('test', {
    repositoryId: 7,
    name: 'APP_URL',
    environments: ['development'],
    value: 'https://example.test',
  });
  expect(created).toEqual(variable);
  expect(await projects.variables('test')).toEqual([variable]);
  await projects.removeVariable('test', created.id);
  const requests = fetch.mock.calls.map(([input, init]) => new Request(input, init));
  expect(await requests[0].json()).toEqual({ repositoryIds: [7, 9] });
  expect(requests.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
    ['POST', '/v1/platform/projects/test/setup'],
    ['POST', '/v1/platform/projects/test/variables'],
    ['GET', '/v1/platform/projects/test/variables'],
    ['DELETE', '/v1/platform/projects/test/variables/' + variable.id],
  ]);
});
