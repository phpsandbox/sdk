import { sdkSource, sdkTypes } from './assets.js';

const defaultApiUrl = 'https://api.phpsandbox.io/v1';

/** Install the native SDK module in a Code Mode executor and advertise type discovery to the agent. */
export function createPHPSandboxCodeMode(apiUrl = defaultApiUrl) {
  const api = new URL(apiUrl);
  const endpoint = JSON.stringify(api.origin + api.pathname);
  const entry = `export * from './phpsandbox-sdk.js';
import { PHPSandbox } from './phpsandbox-sdk.js';
export const client = PHPSandbox.rest('codemode', ${endpoint});
export const realtime = PHPSandbox.realtime('codemode', ${endpoint});`;

  return {
    modules: { 'phpsandbox-sdk.js': sdkSource, 'phpsandbox.js': entry },
    provider: {
      name: 'sdk',
      types: `// Use const { client, realtime } = await import('phpsandbox.js') inside your async function.
// Both clients have the public PHPSandbox API. Use realtime for WebSocket events and interactive terminals.
// Start with sdk.describe("PHPSandbox"), then look up a returned type such as "NotebookInstance" or "ProjectsApi".
declare const sdk: { describe(typeName?: string): Promise<string> };`,
      tools: {
        describe: {
          async execute(name?: unknown): Promise<string> {
            if (name === undefined) {
              return Object.keys(sdkTypes).sort().join(', ');
            }
            if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(sdkTypes, name)) {
              throw new Error('Unknown SDK type. Call sdk.describe() to list type names.');
            }
            return sdkTypes[name];
          },
        },
      },
    },
  };
}

export interface PHPSandboxOutboundOptions {
  token: string;
  apiUrl?: string;
  /** HTTPS origins of this deployment's runtime gateways. */
  runtimeOrigins: readonly string[];
}

/** Forward a dynamic Worker's outbound request using credentials owned by its trusted host. */
export async function forwardPHPSandboxRequest(request: Request, options: PHPSandboxOutboundOptions): Promise<Response> {
  const url = new URL(request.url);
  const api = new URL(options.apiUrl ?? defaultApiUrl);
  const prefix = api.pathname.replace(/\/+$/, '') || '/v1';
  const apiRequest = url.origin === api.origin && (url.pathname === prefix || url.pathname.startsWith(prefix + '/'));
  const runtimeRequest = options.runtimeOrigins.includes(url.origin);
  if (url.username || url.password || (!apiRequest && !runtimeRequest)) {
    return new Response('Destination outside configured PHPSandbox endpoints.', { status: 403 });
  }

  const headers = new Headers();
  const forwardedHeaders = ['accept', 'content-type', 'idempotency-key'];
  if (apiRequest) {
    headers.set('Authorization', 'Bearer ' + options.token);
  } else {
    forwardedHeaders.push('authorization', 'upgrade', 'sec-websocket-protocol');
  }
  for (const name of forwardedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  const init = {
    method: request.method,
    headers,
    body: request.body,
    redirect: 'manual',
    duplex: 'half',
    signal: request.signal,
  } as const;
  return fetch(url, init);
}
