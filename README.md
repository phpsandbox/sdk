# PHPSandbox SDK

TypeScript SDK for working with PHPSandbox notebooks: create environments, edit files, run commands, and stream real-time events.

## Installation

```bash
npm install @phpsandbox/sdk
```

Node.js `>=18` is required. This package is ESM-only; use `import` rather than `require()`.

## Quick Start

Save this as `quickstart.mjs` and run `node quickstart.mjs` after setting `PHPSANDBOX_TOKEN`. Expected output: `Hello from PHPSandbox`. The example creates and deletes a temporary plain PHP notebook.

```ts
import { PHPSandbox } from '@phpsandbox/sdk';

const token = process.env.PHPSANDBOX_TOKEN;
if (!token) throw new Error('Missing PHPSANDBOX_TOKEN');

const client = PHPSandbox.realtime(token);
const notebook = await client.notebook.create('standard');
await notebook.files.write('hello.php', '<?php echo "Hello from PHPSandbox";');
const result = await notebook.exec('php', ['hello.php']);
console.log(result.stdout.trim());
await notebook.destroy();
```

## Code Mode for AI agents

Use the full SDK inside a Cloudflare Code Mode tool. Agent functions can open projects and notebooks, manage Git and services, use terminals, and consume streams through the same JavaScript API as an SDK application. Operations run with the permissions of the credential the host supplies.

Install `@cloudflare/codemode` and `ai` in your Worker. Enable `nodejs_compat`, configure a Worker Loader binding named `LOADER`, and set `PHPSANDBOX_RUNTIME_ORIGIN` to the HTTPS origin of your trusted PHPSandbox runtime gateway. For a deployment with several gateways, list each trusted origin in `runtimeOrigins`. [Worker Loader configuration](https://developers.cloudflare.com/workers/runtime-apis/bindings/worker-loader/)

```ts
import { WorkerEntrypoint } from 'cloudflare:workers';
import { DynamicWorkerExecutor } from '@cloudflare/codemode';
import { createCodeTool } from '@cloudflare/codemode/ai';
import { createPHPSandboxCodeMode, forwardPHPSandboxRequest } from '@phpsandbox/sdk/codemode';

export class PHPSandboxOutbound extends WorkerEntrypoint<Env> {
  fetch(request: Request) {
    return forwardPHPSandboxRequest(request, {
      token: this.env.PHPSANDBOX_TOKEN,
      runtimeOrigins: [this.env.PHPSANDBOX_RUNTIME_ORIGIN],
    });
  }
}

// Inside your Worker's request handler, register this tool with the agent.
const { modules, provider } = createPHPSandboxCodeMode();
const tools = {
  codemode: createCodeTool({
    tools: [provider],
    executor: new DynamicWorkerExecutor({
      loader: env.LOADER,
      modules,
      globalOutbound: ctx.exports.PHPSandboxOutbound,
    }),
  }),
};
```

Run `wrangler types` after exporting `PHPSandboxOutbound` so TypeScript recognizes the binding on `ctx.exports`.

The agent imports the SDK in its function. Handles, callbacks, and streams stay in that function, so it can return a small result to the model. The `client` export uses REST. The `realtime` export supports WebSocket operations such as interactive terminals. Both clients use the host's credential for the platform API and the notebook's ticket for runtime requests.

```js
async () => {
  const { client } = await import('phpsandbox.js');
  const notebook = await client.notebook.get('NOTEBOOK_ID');
  try {
    const ports = await notebook.ports.list();
    const { stdout, exitCode } = await notebook.exec('php', ['-r', 'echo PHP_VERSION;']);
    return { ports, phpVersion: stdout.trim(), exitCode };
  } finally {
    notebook.dispose();
  }
}
```

To discover methods, use `await sdk.describe('PHPSandbox')`, then look up a return type such as `NotebookInstance` or `ProjectsApi`. The package generates these declarations from the SDK at build time. The guest module also exports the root package's named exports. App-server APIs require their own provisioned app identity, and the separate Beacon package requires a browser.

For a custom API endpoint, pass the same API base URL to `createPHPSandboxCodeMode(apiUrl)` and to `forwardPHPSandboxRequest` as `apiUrl`. To grant access to a single notebook, pass `createPHPSandboxProvider(notebook)` as the sole tool provider to a default network-isolated executor. That provider exposes `sandbox.readText(path)`, `sandbox.writeText(path, contents)`, and `sandbox.exec(command, args?)`.

## Authentication

Sign in to PHPSandbox and open **API keys**. Create a named key and copy it when shown; it cannot be revealed again. API-key access currently requires SDK access to be enabled for your account. Creating or forking notebooks requires an active subscription and available notebook capacity.

Keys from this screen grant account-level notebook read and write access. Keep them in a server environment variable or secret store. Never place them in browser code, notebooks, URLs, logs, or source control. To rotate, create a replacement, update your application, verify it, then revoke the old key.

Use an API key:

```ts
import { PHPSandbox } from '@phpsandbox/sdk';

const client = PHPSandbox.realtime(process.env.PHPSANDBOX_TOKEN!);
```

Explicit realtime and REST clients:

```ts
PHPSandbox.realtime('token', 'https://api.phpsandbox.io/v1', {
  debug: false,
});

// Use explicit request/response runtime actions without a websocket.
PHPSandbox.rest('token', 'https://api.phpsandbox.io/v1', {
  runtimeUrlProvider: async (notebookId) => getFreshRuntimeUrl(notebookId),
});
```

## App server integration

Apps hosted on PHPSandbox can use one environment-scoped identity for Customers, Payments, and feedback:

```ts
import { PHPSandbox } from '@phpsandbox/sdk';

const platform = PHPSandbox.app();
const customer = await platform.customers.identify({
  externalId: account.customerExternalId,
  email: account.email,
  billingStatus: account.hasSubscription ? 'paid' : 'free',
});
const checkout = await platform.payments.checkout({
  customerId: customer.id,
  requestId: order.requestId,
  orderId: order.id,
  priceId: order.priceId,
  successPath: '/thanks',
  cancelPath: '/account',
});
await platform.feedback.submit({
  type: 'question',
  message: feedback.message,
  author: { externalId: account.customerExternalId },
}, { idempotencyKey: feedback.id });
```

Persist an opaque UUID on each app account for its external customer identity; separate databases must not reuse sequential IDs. Initialize this client only on the app server. It reads the provisioned app configuration and exposes only connected app runtime capabilities, without notebook or organization administration. Production uses its own identity and never falls back to development. Use `{ mode: 'test' }` only in development. Runtimes without `process.env` can supply server bindings through `{ env }`.

Connect feedback before publishing using your builder client: `await client.feedback.forProject('PROJECT_ID').provision('live')`. Use `test` for development previews. The app credential can submit feedback but cannot read the seller inbox or change feedback status. Save messages in your app first and forward with a stable idempotency key so a temporary delivery failure does not lose the buyer's message or create duplicates.

The SDK is optional: any backend, including PHP, can send the same JSON payload to `POST /v1/platform/feedback/runtime` with the environment's app credential in `Authorization: Bearer APP_TOKEN` and a stable `Idempotency-Key` header. Keep that credential on the server; buyers sign in to your app and do not need a PHPSandbox account.

Applications can configure their own organization conversion stages and one event follow-up. Configuration never activates a journey:

```ts
await app.customers.configure({
  funnel: {
    title: 'Learning outcomes',
    stages: [{ id: 'lesson', label: 'Completed a lesson', measure: 'event', event: 'lesson.completed' }],
  },
  followUp: { label: 'Help learners', triggerEvent: 'lesson.stalled', prerequisiteEvent: null, stopOnPayment: false },
  emailTemplate: '<html><body><h1>{{subject}}</h1><main>{{content}}</main></body></html>',
});
```

Stages support `event`, `first_payment`, and `event_after_payment` measures. Historical imports never count as new conversions or trigger event follow-ups. The existing `credit_limit` journey identifier is retained for compatibility; its trigger, prerequisite and payment rule now come from application configuration, while its delay and reviewed content remain journey settings. Pause the journey before changing its rules, then review and activate it separately. Due follow-ups require a fresh application eligibility resolution through `pendingFollowUps()` and `resolveFollowUp()`.

HTML templates support escaped `subject`, `content`, `name`, `email` and `unsubscribeUrl` placeholders; `content` is required. Plain text remains available, and marketing messages always receive an unsubscribe footer. Set `emailTemplate: null` to use plain text. Queued messages and reviewed campaigns preserve their selected design. Production currently uses a fixed platform From address; display name and Reply-To are configurable. Custom sending domains are not supported.


Verify incoming payment callbacks with `platform.payments.verifyEvent(rawBody, signature)`, passing the `phpsandbox-signature` header. The client verifies the original bytes, timestamp and environment before returning the event; the app must still validate order ownership and apply revisions idempotently.

Application Customers also supports historical identification (`historical`, `joinedAt`, `lastActiveAt`), known unsubscribes and suppressions, organization membership snapshots, and confirmed positive payments from existing billing. Use `customers.organization()` to synchronize relationships and `customers.confirmPayment()` only after backend provider verification. Historical payments never create first-payment conversions.

For approved credit-limit journeys, an application worker pulls `customers.pendingFollowUps()`, rechecks authoritative payment, access and actual credits, then immediately calls `customers.resolveFollowUp()`. Delivery rechecks contact eligibility and requires a fresh application decision. Keep original preference timestamps with `customers.preferences(..., { subscribed, source, occurredAt })`.

## Server invitations

Server administrators can invite someone by email and inspect the shared invitation state:

```typescript
const server = await client.servers.get('SERVER_ID');
const invitation = await server.share({ email: 'person@example.com', requestId: crypto.randomUUID() });
const invitations = await server.invitations();

// The recipient uses their own workspace credential and the proof from their invitation link.
await recipientClient.servers.acceptInvitation(invitation.id, invitationProof);
```

Keep the same `requestId` when retrying creation. Use `client.servers.inspectInvitation()`, `acceptInvitation()` and `declineInvitation()` to respond, and `server.resendInvitation()` or `cancelInvitation()` to manage pending invitations. An `accepting` status means access confirmation is still in progress; retry acceptance with the same recipient workspace.

For an immediate grant to an existing workspace, use `server.share({ organizationId: 'WORKSPACE_ID', requestId })`.

Invitation operations use the same API base URL and credential as all other operations. No additional endpoint configuration is required.

## Projects and sandboxes

Create a project with one or more repositories. The default destination for a project operation is Main. Pass a sandbox explicitly to add a checkout there. Existing sandboxes keep their files.

```ts
const project = await client.projects.create({
  title: 'Shop',
  repositories: ['example/api', { repository: 'example/web', branch: 'main' }],
});
const experiment = await project.main.fork();
const added = await project.repositories.add('example/sdk', { sandbox: experiment });
console.log(added.nextSteps);

const api = experiment.git.inDirectory('api');
console.log(await api.status());
console.log(await experiment.config.diff());
```

For private repositories, pass an existing GitHub integration as `github` in the create request. For an existing project, `project.integrations.attach({ github, repositories: ['example/api'] })` limits credential injection to the listed GitHub paths. Omit the list to use the integration’s existing scope. Creating a new remote requires access to the GitHub repository creation endpoint.

Use `project.repositories.list({ sandbox: experiment })` to see which checkouts are present in that sandbox. A personal API token also preserves project context when you reopen a sandbox with `client.notebook.get(id)`. Choose a directory for Git operations when more than one checkout exists. Use `inDirectory('.')` for the workspace itself.

A fork copies the selected parent and skips bootstrap. `experiment.git.clone('example/tools')` creates a local checkout. Use `{ up: true }` to prepare it or `project.repositories.track('tools', { sandbox: experiment })` to include it in project reviews. Tracking alone never runs setup. Linking an existing remote or exporting to GitHub leaves membership unchanged. Use explicit `api.push()` and `api.pull()` for transfers.

### Repository setup

Use `helfer.yaml` at the repository root. The package includes `helfer.schema.json` for editors. The legacy setup file is read only when YAML is absent.

```yaml
services: [redis]
env:
  API_KEY:
    required: true
up:
  install: composer install
  migrate: php artisan migrate
processes:
  worker: php artisan queue:work
ports:
  - port: 8000
    primary: true
```

Supply secrets through `project.env.set('API_KEY', value, { directory: 'api' })`. Use `project.env.setMany(values, { directory: 'api' })` to import a set of variables in one request. Inspect the returned `nextSteps` before restarting. Use `experiment.up('install', { directory: 'api' })` for a single step and `experiment.config.apply({ directory: 'api' })` to apply reviewed configuration changes. A required sandbox restart needs explicit permission. Assign distinct ports to processes that run together.

### Review before applying

```ts
const review = await experiment.review({ into: project.main });
console.log(review.changes, review.patches, review.conflicts);
// After inspecting the changes, call review.merge() to approve this exact review.

const release = await project.applications.get('api').publish({ from: experiment });
console.log(release.review.source, release.review.blockers);
// After approval, call release.approve() if the review is ready.
```

Merges target the immediate parent by default and preserve commits unless you request `{ squash: true }`. To resolve an outgoing conflict, bring in committed changes with `experiment.merge({ from: project.main })`. Resolve and stage the listed files, then use `experiment.merge.continue()` or `experiment.merge.abort()`.

Publishing defaults to Main. Choose exactly one of `from`, `commit` or `revision` to override it. Snapshot sources include eligible working files. Git providers require a commit on the configured remote branch. Publishing never commits, pushes or changes that branch.

## Notebook Lifecycle

```ts
const client = PHPSandbox.realtime(process.env.PHPSANDBOX_TOKEN!);

const created = await client.notebook.create('laravel');
const fetched = await client.notebook.get('notebook-id');

const forked = await created.fork();
await forked.destroy();

const persistent = await client.notebook.create('laravel', {
  title: 'Persistent Laravel',
  persistent: true,
});

const persistentFork = await created.fork({
  persistent: true,
});

console.log(persistent.data.policy);
console.log(persistentFork.data.policy);
```

Notes:

- Runtime actions wait for the sandbox to become ready before the runtime handles them.
- Call `ready()` explicitly only when you need provisioning results such as the preview URL or opened ports.
- API notebook creates and forks are ephemeral by default. `persistent: true` requires an entitled account.
- Use `NotebookData.runtimeUrl`, `runtimeUrlProvider`, and `PublicationData.eventStreamUrl` for runtime access.

## Services At A Glance

Each `NotebookInstance` exposes service clients:

- `notebook.files` (`Filesystem`)
- `notebook.terminals` (`Terminals`)
- `notebook.runtime` (lifecycle, configuration, logs, metrics, and ports)
- `notebook.config` (`Config`)
- `notebook.env` (environment changes with follow-up actions)
- `notebook.secrets` (runtime secrets)
- `notebook.preview` (preview access and sessions)
- `notebook.composer` (`Composer`)
- `notebook.git` (`Git`)
- `notebook.integrations` (`SandboxIntegrationApi`)
- `notebook.lsp` (`Lsp`)
- `notebook.repl` (`Repl`)
- `notebook.auth` (`Auth`)
- `notebook.services` (`Services`)
- `notebook.mail` (`NotebookMail`)

Notes:

- `terminals.create()` is the TTY-oriented process API; `notebook.exec()` and `notebook.run()` are the native non-TTY process APIs.
- `notebook.repl.eval()` evaluates PHP without exposing the unsupported `repl.start` action.

## Common Operations

### Environment changes

Use `notebook.env.set`, `setMany` and `delete` to see which actions remain after a write. The SDK never executes suggested actions. The existing `notebook.secrets` methods retain their original return types.

```ts
const result = await notebook.env.set('APP_ENV', 'development');
for (const step of result.nextSteps ?? []) {
  console.log(step.action, step.target, step.required, step.reason);
}
```

An empty array means no action is needed. Older servers may omit `nextSteps`. A `restart_sandbox` action identifies the sandbox to restart when you are ready. Secret values are excluded from the result.

### Files

```ts
await notebook.files.write('README.md', '# App');

await notebook.files.write('archive.zip', byteStream);
for await (const chunk of notebook.files.readStream('archive.zip')) {
  consume(chunk);
}

const raw = await notebook.files.read('README.md');
const text = await notebook.files.readText('README.md');
const excerpt = await notebook.files.readLines('storage/logs/laravel.log', {
  start: 100,
  end: 200,
});

const files = await notebook.files.find('*.php', {
  includes: ['app/**'],
  excludes: ['vendor/**'],
});

const [hasMore, matches] = await notebook.files.search(
  { pattern: 'class\\s+User', isRegExp: true },
  { maxResults: 20, includes: ['app/**'], excludes: ['vendor/**'] }
);
```

`files.download()` returns a `ReadableStream<Uint8Array>` containing the notebook ZIP.
Read it incrementally or pipe it to a writable stream:

```ts
const controller = new AbortController();
const archive = notebook.files.download({
  include: ['src/**'],
  exclude: ['vendor/**'],
  signal: controller.signal,
});

for await (const chunk of archive) {
  await consume(chunk);
}
```

Downloads use HTTP for both realtime and REST clients and require the runtime's
`POST /api/v1/notebooks/{notebook}/runtime/files/download` endpoint. Reading starts
the request; cancelling the stream, aborting its signal, or disposing the notebook
stops the transfer. Failures reject stream reads and are not retried after bytes
have started arriving.

**Breaking change in 0.6.0-canary.4:** downloads no longer return a `Blob` or accept
`onChunk`. If you need a Blob, explicitly collect the archive with
`await new Response(notebook.files.download()).blob()`; this buffers the ZIP in memory.

### Terminal

```ts
const task = await notebook.terminals.create({ command: 'composer', args: ['--version'] });

task.output.getReader().read().then(({ value }) => {
  console.log(value);
});

const exitCode = await task.wait();
console.log(exitCode);
```

### Shell

```ts
const result = await notebook.exec('php -v');
if (result.exitCode !== 0) throw new Error(result.stderr || result.output);

const process = notebook.run('php -v', { tty: false });
for await (const chunk of process.output) {
  console.log(chunk.source, new TextDecoder().decode(chunk.data));
}
const processResult = await process.wait();
if (processResult.exitCode !== 0) throw new Error(processResult.stderr || processResult.output);
```

### Services

```ts
import { notebookBuiltinServices } from '@phpsandbox/sdk';

const services = await notebook.services.list();

console.log(notebookBuiltinServices); // ['redis']

await notebook.services.start('redis', { persist: true });
const processes = await notebook.processes.list();

const snapshot = await notebook.services.logs('redis', { tail: 50 });
console.log(snapshot);

const stream = notebook.services.logs('redis', { follow: true, tail: 25 });
const reader = stream.getReader();
const chunk = await reader.read();
console.log(chunk.value);
await reader.cancel();
```

### Desktop

In a sandbox that supports Desktop, start the on-demand Desktop service before starting Chrome.
Request a viewer URL using the origin on which the viewer will load. Treat that URL as a short-lived access credential.

```ts
await notebook.invoke('service.run', { name: 'desktop', persist: false });
await notebook.desktop.start();
const { viewerUrl } = await notebook.desktop.view('https://viewer.example.com');
```

Use `notebook.desktop.status()` while the service is running. Call `notebook.desktop.stop()` to close Chrome, then `notebook.services.stop('desktop')` to stop the service.

### Runtime observability

```ts
const currentPorts = await notebook.runtime.ports.list();
const futurePort = await notebook.runtime.ports.resolve(4848);
const currentMetrics = await notebook.runtime.metrics.current();

for await (const sample of notebook.runtime.metrics.watch({ signal })) {
  console.log(sample.cpu, sample.memory, sample.disk);
}

for await (const ports of notebook.runtime.ports.watch({ signal })) {
  console.log(ports);
}

for await (const entry of notebook.runtime.logs.follow({ signal })) {
  console.log(entry.timestamp, entry.source, entry.message);
}
```

### Composer

```ts
const install = notebook.composer.run('install');
for await (const chunk of install.output) {
  console.log(chunk.source, new TextDecoder().decode(chunk.data));
}
const installResult = await install.wait();
if (installResult.exitCode !== 0) throw new Error(installResult.stderr || installResult.output);

const requireResult = await notebook.composer.run('require', { packages: ['monolog/monolog'] }).wait();
if (requireResult.exitCode !== 0) throw new Error(requireResult.stderr || requireResult.output);

const installed = await notebook.composer.packages();
console.log(installed.map((pkg) => pkg.name));
```

### Git

```ts
await notebook.git.checkpoint('Jane Doe <jane@example.com>', 'Initial checkpoint');

const github = await client.integrations.link({
  provider: 'github',
  authorization: { type: 'token', token: process.env.GITHUB_TOKEN! },
});
await notebook.integrations.attach({ integration: github });

const target = await notebook.git.targets.create({
  provider: 'github',
  repository: 'acme/my-repo',
  author: { name: 'Jane Doe', email: 'jane@example.com' },
  branch: 'main',
});
await target.sync();

const history = await notebook.git.log('main');
console.log(history[0]);

const review = await notebook.git.review();
await notebook.git.stage({ paths: review.files.filter((file) => file.unstaged).map((file) => file.path) });
await notebook.git.unstage({ path: 'README.md' });
await notebook.git.revert({ path: 'README.md' });
await notebook.git.revert({ path: 'staged-file.php', staged: true });

const fork = await notebook.fork();
const preview = await notebook.git.diff({
  notebookId: fork.data.id,
  token: process.env.PHPSANDBOX_TOKEN,
});

if (preview.status === 'ready') {
  const result = await notebook.git.merge({
    notebookId: fork.data.id,
    token: process.env.PHPSANDBOX_TOKEN,
    expectedBaseRef: preview.baseRef,
    author: 'PHPSandbox <hi@phpsandbox.io>',
    message: 'Merge fork into base',
  });

  if (result.status === 'conflict') {
    console.log(result.conflicts);
  }
}
```

Use `notebookId` when diffing or merging from another PHPSandbox notebook. Use `url` for external Git remotes. `notebookId`, `url`, and `target` are mutually exclusive.
Set `patch: false` when only the structured file list, stat, and divergence counts are needed. Patch generation defaults to enabled for backward compatibility.

Fork diff requires the base and fork to share Git history. If they do not, `diff()` returns `status: 'unrelated'`.

### Mail

```ts
const state = await notebook.mail.status();

if (!state.enabled) {
  await notebook.mail.enable();
}

// Capture a development email in the notebook inbox without external delivery.
await notebook.mail.capture({
  requestId: crypto.randomUUID(),
  from: 'hello@example.com',
  fromName: 'Example app',
  to: 'alex@example.com',
  subject: 'Welcome',
  text: 'Hello Alex',
});

const mails = await notebook.mail.list();
const mail = await notebook.mail.get(mails.data[0].hash);

await notebook.mail.delete(mail.hash);
await notebook.mail.disable();
```

### Product features

Projects own the product lifecycle. Address Customers, Payments, feedback, and publishing with an existing project ID; creating a standalone compute sandbox does not create a project.

This replaces `notebook.feedback`, `notebook.payments`, `notebook.publication`, and the `forNotebook` helpers. Use a project ID explicitly; sandbox IDs are not aliases for projects.

```ts
const customers = client.customers.forProject('PROJECT_ID');
const payments = client.payments.forProject('PROJECT_ID');
const publishing = client.publications.forProject('PROJECT_ID');
```

### Feedback

```ts
// Feedback uses the same API token as the rest of the SDK.
// Product features require an existing project ID, not a sandbox ID.
const projectFeedback = client.feedback.forProject('PROJECT_ID');
await projectFeedback.configure({
  widget: {
    targets: ['preview', 'publication'],
    types: ['bug', 'suggestion', 'question'],
  },
});

const feedback = await projectFeedback.submit({
  type: 'bug',
  message: 'Saving the profile failed.',
  author: { externalId: 'customer-42', email: 'ada@example.com' },
  context: { url: 'https://app.example.com/profile', path: '/profile' },
});

await projectFeedback.update(feedback.id, { status: 'resolved' });
```

The server-side SDK uses the same PHPSandbox API token as the rest of the sandbox. Set `widget: null` to remove the optional popout without disabling API ingestion.

### Events

```ts
const disposeConnect = notebook.onDidConnect(() => {
  console.log('connected');
});

const disposeFs = await notebook.files.watch(
  '/app',
  { recursive: true, excludes: ['vendor/**', 'node_modules/**'] },
  (change) => {
    console.log(change.type, change.path);
  }
);

// later
disposeConnect.dispose();
disposeFs.dispose();
```

## Error Handling

A repository can be present even if its setup failed. Use `workspaceFailure` to identify the failed stage and the checkouts that still need setup. Keep the operation ID for support.

```ts
import { workspaceFailure } from '@phpsandbox/sdk';

try {
  await project.repositories.add('example/api');
} catch (error) {
  const failure = workspaceFailure(error);
  if (!failure) {
    throw error;
  }

  console.error(failure.operationId, failure.stage, failure.setupPending, failure.nextSteps);
}
```

```ts
import { RemoteError, TransportError } from '@phpsandbox/sdk';

try {
  await notebook.files.read('/does-not-exist.php');
} catch (error) {
  if (RemoteError.is(error, 'FileNotFound')) {
    console.error('Missing file');
  } else if (RemoteError.isValidation(error)) {
    console.error(error.details.errors);
  } else if (error instanceof RemoteError) {
    console.error(error.source, error.status, error.code, error.message);
  } else if (error instanceof TransportError) {
    console.error(error.code, error.cause);
  } else {
    throw error;
  }
}
```

## Support

- Issues: https://github.com/phpsandbox/sdk/issues
- Product docs: https://phpsandbox.io/docs

## License

MIT

### Publishing apps

Save your app configuration, prepare a proposal for the apps you want to publish, and submit that proposal after explicit confirmation. Use `publisher.secrets.set(name, value)` for production variables and `publisher.integrations.bind(integrationId)` to select an account connection for the project. Neither operation starts a development sandbox.

By default, preparation captures the current project source. To review a saved version, pass its `sourceRevisionId` to `prepare` alongside the current configuration revision. Use `publisher.captureRevision()` to save a version and `publisher.revisions()` to list the latest 100. Restoring source requires fresh approval and retains current production variables and resources. Git-backed destinations require the connected branch to match.

```ts
const publisher = client.publications.forProject('PROJECT_ID');
const configuration = await publisher.updateConfiguration({
  expectedRevision: 0,
  operations: [{ op: 'add-app', app: {
    name: 'Backend', kind: 'http', root: '.',
    build: { mode: 'dockerfile', context: '.', dockerfile: { source: 'project', path: 'Dockerfile' } },
    runtime: { mode: 'container', port: 3333, healthCheck: { path: '/' } },
    destination: { provider: 'ssh-server', serverId: 'OWNED_SERVER_ID' },
    routing: { mode: 'managed' }, resourceIds: [],
  } }],
});
const appIds = [configuration.apps[0].id];
const plan = await publisher.prepare({
  expectedRevision: configuration.revision, appIds,
});
if (!plan.review.ready) {
  console.log(plan.review.blockers);
} else {
  // Show this proposal to the user and wait for their confirmation.
  const result = await publisher.publish({
    reviewId: plan.review.id, proposal: plan.review.proposal, appIds,
  });
  if ('confirmationRequired' in result) {
    // Show the changes and updated proposal; obtain a new confirmation.
    console.log(result.changes, result.plan);
  } else {
    const current = await publisher.application(result.id);
    console.log(current.status); // publishing, healthy, partial, failed, or deleted
  }
}
```

`configuration()` returns saved apps and actual deployment inventory. Configuration edits require `expectedRevision`; omitted apps remain unchanged, and removing an app from configuration does not unpublish it. An existing deployment is adopted explicitly using its exact publication ID.

Preparing or viewing a proposal does not start publishing. Confirmation sends the signed `proposal` unchanged along with its `reviewId` and app selection. Current source is captured when that confirmation is submitted. If material settings changed, `publish()` returns `confirmationRequired` without starting a deployment. Show those changes and obtain confirmation of the updated proposal before trying again. Repeating an already executed confirmation returns its existing operation.

Inspect deployment, runtime and routing outcomes for each selected app; a partial outcome is not full success. `retryApplication(id)` retries failed apps after revalidation. If an outcome is uncertain, inspect status and logs before retrying. `destroyApplication(id)` unpublishes; deleting managed resources additionally requires `deleteResources: true`.

Shared managed-resource creation currently starts with one app. After creation, update the resource definition to `reuse` with the catalog resource ID before attaching other apps. Simultaneous first-time shared-resource creation is unsupported.

#### Custom domains

For a healthy Laravel Cloud publication, choose the DNS setup when creating the domain:

```ts
const publication = await client.publications.get('PUBLICATION_ID');
const domain = await publication.domains.create('app.example.com', {
  cloudflareStrategy: 'dns_proxy',
  allowDowntime: false,
});
console.log(domain.dnsInstructions);
```

Use `none` for another DNS provider, `dns` for Cloudflare DNS only, or `dns_proxy` for Cloudflare's orange-cloud proxy. `allowDowntime: false` prepares verification before traffic moves; `true` allows routing first. Omitted options preserve the existing `none` / uninterrupted defaults. These optional settings require an API version that supports domain DNS and transfer choices. Existing provider domains are inspected rather than reconfigured.

#### Browser publishing streams through your backend

Keep service-account credentials on your server. After authorizing project access and checking the requested publishing attempt, open the original SSE bytes with `publication.stream()`. Return the SDK's standard `Response` directly from your framework:

```ts
import { createPublicationStreamResponse } from '@phpsandbox/sdk/stream';

// Server: `publication` belongs to the authenticated user's project.
// `requestSignal` is aborted when the downstream client disconnects.
const bytes = await publication.stream(requestSignal);
return createPublicationStreamResponse(bytes, {
  signal: requestSignal,
  onDispose: () => notebook.dispose(),
});
```

The helper forwards bytes unchanged and supplies SSE headers. It releases resources on completion, upstream failure, or downstream cancellation. Dispose resources yourself if opening the upstream stream fails. Opening this endpoint can start an already queued release; it is not a purely passive log subscription.

In the browser, use the lightweight `stream` entry point without constructing a client or exposing a PHPSandbox token. For example, if your backend exposes the proxy at `/api/publishing/stream`:

```ts
import { readPublicationStream } from '@phpsandbox/sdk/stream';

const controller = new AbortController();
const response = await fetch('/api/publishing/stream', {
  credentials: 'same-origin',
  headers: { Accept: 'text/event-stream' },
  signal: controller.signal,
});
for await (const event of readPublicationStream(response)) {
  // Discriminated union: phase, log, or result. `done` is normalized to result.
  if (event.type === 'log') console.log(event.content);
}
// Call controller.abort() when the view closes, including while waiting for an event.
```

`readPublicationStream` also accepts a `ReadableStream<Uint8Array>`. By default, it rejects EOF without a final result (including empty streams). Use `{ requireResult: false }` only when deliberately consuming a stream fragment. It validates recognized event payloads, throws for server error events, and ignores unknown event names and heartbeat comments. Ending iteration early cancels the stream; aborting the fetch interrupts a pending read. Disconnecting observation does not cancel the server-side deployment. `PublicationRun.events()` uses this same parser.

### App access

Configure preview access and inherited access for apps published through the managed edge:

```ts
await notebook.preview.configure({ mode: 'password', password: 'a-long-private-password' });
await notebook.preview.configure({
  mode: 'email',
  allowedEmails: ['person@example.com', '*@company.test'],
});
await notebook.preview.configure({ mode: 'external', authorizationUrl: 'https://auth.example.com/access' });
await notebook.preview.configure({ mode: 'public' });
```

Email mode presents email and code forms on the app's domain. Supply between 1 and 100 exact email addresses or domain rules such as `*@company.test`. Domain rules match that exact domain, excluding subdomains. The platform sends and verifies the codes; no custom verification service or callback configuration is required. Protected mode changes rotate the access version, invalidating previous grants and pending codes. `preview.get()` includes the current mode and email rules.

External mode redirects visitors to the configured HTTPS URL with the app URL in `returnTo`. Your service decides whether to grant access, obtains an access URL through the authenticated API, and returns the visitor using that opaque URL. Keep API credentials on your server and validate return targets. `preview.get(url)` returns both a clean `url` and a credentialed `accessUrl`; open `accessUrl` without reconstructing it.

**Breaking change:** Use `configure({ mode: 'password', password })` instead of `setPassword()` and `configure({ mode: 'public' })` instead of `disable()`; the two older methods and `SetNotebookPreviewInput` have been removed. Access responses now require `mode`, with email rules or an authorization URL required for the corresponding mode. Publication password updates also require `password`.
