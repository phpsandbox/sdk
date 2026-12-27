import { describe, expect, it, vi } from 'vitest';
import { PHPSandbox } from '../../src/index.js';

describe('Notebook secrets', () => {
  it('normalizes writes and scopes reads and deletes by environment', async () => {
    const requests: Array<{ method: string; url: string; body: unknown }> = [];
    const fetch = vi.fn(async (request: Request) => {
      const text = await request.text();
      requests.push({
        method: request.method,
        url: request.url,
        body: text === '' ? undefined : JSON.parse(text),
      });

      return Response.json({
        data:
          request.method === 'GET' || text.startsWith('{"secrets"')
            ? []
            : {
                uuid: 'secret-1',
                name: 'API_KEY',
                type: 'environment_variable',
                environment: 'production',
                createdAt: null,
                updatedAt: null,
              },
      });
    }) as unknown as typeof globalThis.fetch;
    const notebook = PHPSandbox.rest('token', 'https://api.phpsandbox.io/v1', { fetch }).notebook.open({
      id: 'notebook-1',
      runtimeUrl: 'https://runtime.example.test?ticket=test-ticket',
      gitUrl: 'https://git.example.test/notebook-1.git',
    });

    await notebook.secrets.list({ environment: 'production' });
    await notebook.secrets.set('API_KEY', 'value');
    await notebook.secrets.set('TOKEN', {
      value: 'credential',
      type: 'credential',
      environment: 'development',
    });
    await notebook.secrets.setMany({
      APP_NAME: 'PHPSandbox',
      APP_ENV: { value: 'production', environment: 'production' },
    });
    await notebook.secrets.delete('API/KEY', { environment: 'production' });

    expect(requests).toEqual([
      {
        method: 'GET',
        url: 'https://api.phpsandbox.io/v1/notebook/notebook-1/secrets?environment=production',
        body: undefined,
      },
      {
        method: 'PUT',
        url: 'https://api.phpsandbox.io/v1/notebook/notebook-1/secrets',
        body: { name: 'API_KEY', value: 'value' },
      },
      {
        method: 'PUT',
        url: 'https://api.phpsandbox.io/v1/notebook/notebook-1/secrets',
        body: {
          name: 'TOKEN',
          value: 'credential',
          type: 'credential',
          environment: 'development',
        },
      },
      {
        method: 'PUT',
        url: 'https://api.phpsandbox.io/v1/notebook/notebook-1/secrets',
        body: {
          secrets: [
            { name: 'APP_NAME', value: 'PHPSandbox' },
            { name: 'APP_ENV', value: 'production', environment: 'production' },
          ],
        },
      },
      {
        method: 'DELETE',
        url: 'https://api.phpsandbox.io/v1/notebook/notebook-1/secrets/API%2FKEY?environment=production',
        body: undefined,
      },
    ]);
  });
});

describe('Sandbox environment changes', () => {
  const variable = {
    uuid: 'secret-1',
    name: 'API_KEY',
    type: 'environment_variable',
    environment: 'development',
    createdAt: null,
    updatedAt: null,
  };
  const step = {
    action: 'restart_sandbox',
    target: 'sandbox-1',
    required: true,
    reason: 'Restart to apply the environment.',
  };
  function sandbox(response: Response) {
    const fetch = vi.fn(async () => response);
    const client = PHPSandbox.rest('token', 'https://api.example.test/v1', { fetch });
    const instance = client.notebook.open({
      id: 'sandbox-1',
      runtimeUrl: 'https://runtime.example.test?ticket=fixture',
      gitUrl: 'https://git.example.test/sandbox-1.git',
    });
    return { instance, fetch };
  }

  it('returns only metadata and guidance without automatically executing it', async () => {
    const { instance, fetch } = sandbox(
      Response.json({
        data: { ...variable, value: 'sensitive' },
        nextSteps: [{ ...step, value: 'sensitive' }],
      })
    );

    const result = await instance.env.set('API_KEY', 'sensitive');

    expect(result).toEqual({ data: variable, nextSteps: [step] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('distinguishes confirmed empty follow-up from missing guidance', async () => {
    const { instance } = sandbox(Response.json({ data: [variable], nextSteps: [] }));
    const result = await instance.env.setMany({ API_KEY: 'example' });
    expect(result.nextSteps).toEqual([]);
  });

  it('accepts a legacy empty delete response', async () => {
    const { instance } = sandbox(new Response(null, { status: 204 }));
    expect(await instance.env.delete('API_KEY')).toEqual({ data: null });
  });

  it('passes through new action names without executing them', async () => {
    const nextSteps = [{ ...step, action: 'refresh_runtime', required: false }];
    const { instance, fetch } = sandbox(Response.json({ data: null, nextSteps }));
    const result = await instance.env.delete('API_KEY');
    expect(result.nextSteps).toEqual(nextSteps);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
