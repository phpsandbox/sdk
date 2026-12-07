import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, test, vi } from 'vitest';
import type { CleanupHandle, ProjectFixture } from '../support/resources.js';
import { createProjectFixture, operation, processResultDiagnostics } from '../support/resources.js';
import {
  createPublicationResourceLease,
  cleanupProjectPublication,
  PublicationResourceLeaseRegistry,
  type StoredPublicationResourceLease,
} from '../support/resource-leases.js';
import { readPublicationSmokeEnvironment, type PublicationSmokeEnvironment } from '../support/environment.js';
import { consumePreviewCredential, fetchPreview } from '../support/preview.js';
import type {
  PublicationInstance,
  PublicationAppDraft,
  PublicationProviderInput,
  PublishStreamEvent,
  PublishStreamResult,
  ServerInstance,
  Integration,
} from '@phpsandbox/sdk';

const executeFile = promisify(execFile);
const fixtureMarker = 'phpsandbox-sdk-publication-fixture-v1';
const fixtureApplicationKey = 'base64:cGhwc2FuZGJveC1zZGstcHVibGljYXRpb24ta2V5ISE=';
const publicationTimeoutMs = 15 * 60 * 1_000;
const rookInstallerUrl = 'https://install.phpsandbox.io/rook';

describe.sequential('production publication provider contract', () => {
  let environment: PublicationSmokeEnvironment | undefined;
  let fixture: ProjectFixture | undefined;
  let publication: PublicationInstance | undefined;
  let publicationCleanup: CleanupHandle | undefined;
  let publicationEvents: PublishStreamEvent[] | undefined;
  let publishResult: PublishStreamResult | undefined;
  let publicationPassword: string | undefined;
  let server: ServerInstance | undefined;
  let serverCleanup: CleanupHandle | undefined;
  let rookCleanup: CleanupHandle | undefined;
  let installerPath: string | undefined;
  let resourceLease: StoredPublicationResourceLease | undefined;
  let resourceLeaseRegistry: PublicationResourceLeaseRegistry | undefined;

  afterAll(async () => {
    await fixture?.resources.cleanup();
    if (resourceLease !== undefined) {
      await resourceLeaseRegistry?.delete(resourceLease);
      resourceLease = undefined;
    }
  }, 300_000);

  test(
    'provisions the provider smoke fixture',
    async () => {
      environment = readPublicationSmokeEnvironment();
      if (environment.provider === 'laravel-cloud') {
        await verifyLaravelCloudCredential(environment);
      }
      fixture = await createProjectFixture();
      const serverName = environment.provider === 'ssh-server' ? `SDK Rook ${fixture.environment.runId}` : undefined;
      resourceLeaseRegistry = new PublicationResourceLeaseRegistry(environment.github, environment.resourceRegistry);
      resourceLease = await operation('reserve publication smoke resources', () =>
        resourceLeaseRegistry!.create(
          createPublicationResourceLease({
            notebookId: fixture!.sandbox.data.id,
            projectId: fixture!.projectId,
            provider: environment!.provider,
            runAttempt: fixture!.environment.workflowAttempt,
            runId: fixture!.environment.workflowRunId,
            ...(serverName === undefined ? {} : { serverName }),
          })
        )
      );
      await operation('store publication application key', () =>
        fixture!.sandbox.secrets.set('APP_KEY', {
          environment: 'production',
          type: 'environment_variable',
          value: fixtureApplicationKey,
        })
      );

      if (environment.provider === 'laravel-cloud') {
        const source = await refreshLaravelCloudSourceCredentials(fixture, environment);
        await updateLaravelCloudFixtureLock(fixture);
        await diagnoseLaravelCloudSourceSync(fixture, environment, source);
        const existingIntegration = (
          await operation('list Laravel Cloud integrations', () => fixture!.client.integrations.list())
        ).find(({ provider }) => provider === 'laravel-cloud');
        const integration = existingIntegration
          ? await operation('update Laravel Cloud integration', () =>
              existingIntegration.update({
                authorization: { type: 'token', token: environment!.laravelCloudApiKey! },
              })
            )
          : await operation('link Laravel Cloud integration', () =>
              fixture!.client.integrations.link({
                provider: 'laravel-cloud',
                authorization: { type: 'token', token: environment!.laravelCloudApiKey! },
              })
            );
        await operation('attach Laravel Cloud integration to sandbox', () => attachSmokeIntegration(fixture!, integration));
      }

      if (environment.provider === 'cloudflare-containers') {
        const existingIntegration = (
          await operation('list Cloudflare integrations', () => fixture!.client.integrations.list())
        ).find(({ provider }) => provider === 'cloudflare');
        const integration = existingIntegration
          ? await operation('update Cloudflare integration', () =>
              existingIntegration.update({
                authorization: { type: 'token', token: environment!.cloudflareApiToken! },
              })
            )
          : await operation('link Cloudflare integration', () =>
              fixture!.client.integrations.link({
                provider: 'cloudflare',
                authorization: { type: 'token', token: environment!.cloudflareApiToken! },
              })
            );
        await operation('attach Cloudflare integration to sandbox', () => attachSmokeIntegration(fixture!, integration));
      }

      if (environment.provider === 'ssh-server') {
        server = await operation('create Rook server registration', () =>
          fixture!.client.servers.create({
            host: 'github-actions.local',
            name: serverName!,
            ssh: { port: 22, user: 'runner' },
          })
        );
        resourceLease = await operation('record Rook server registration', () =>
          resourceLeaseRegistry!.update(resourceLease!, {
            ...resourceLease!.lease,
            server: { id: server!.data.id, name: serverName! },
          })
        );
        serverCleanup = fixture.resources.register(`server ${server.data.id}`, () => server!.delete());
        installerPath = await downloadRookInstaller();
        rookCleanup = fixture.resources.register('local Rook installation', () => uninstallRook(installerPath!));

        if (server.data.installCommand === undefined) {
          throw new Error('Created server registration without an install command.');
        }
        await operation(
          'install Rook from generated command',
          () => executeFile('/bin/bash', ['-lc', server!.data.installCommand!], { timeout: 180_000 }).then(() => undefined),
          200_000
        );
        server = await operation(
          'wait for Rook connection',
          () =>
            server!.waitReady({
              interval: 1_000,
              timeout: 120_000,
            }),
          140_000
        );
      }
    },
    publicationTimeoutMs
  );

  test(
    'publishes and reaches a healthy state',
    async () => {
      const activeEnvironment = requireStageValue(environment, 'provider smoke environment');
      const activeFixture = requireStageValue(fixture, 'sandbox fixture');
      const provider = publicationProvider(activeEnvironment, server);
      const slug = publicationSlug(activeFixture, activeEnvironment);
      publicationPassword = `sdk-publication-${activeFixture.environment.runId}`;
      const { name } = provider;
      const base = {
        name: 'Smoke app',
        kind: 'http' as const,
        root: '.',
        slug,
        routing: { mode: 'managed' as const },
        resourceIds: [],
      };
      const container = {
        ...base,
        build: { mode: 'dockerfile' as const, dockerfile: { source: 'project' as const, path: 'Dockerfile' } },
        runtime: { mode: 'container' as const, port: 8080, healthCheck: { path: '/' } },
      };
      const app: PublicationAppDraft =
        name === 'laravel-cloud'
          ? {
              ...base,
              destination: { provider: name, region: 'eu-central-1', setup: { repositoryAccessConfirmed: true } },
              build: { mode: 'provider-native' },
              runtime: { mode: 'provider-native' },
            }
          : name === 'ssh-server'
            ? { ...container, destination: { provider: name, serverId: server!.data.id } }
            : {
                ...container,
                destination: {
                  provider: name,
                  accountId: activeEnvironment.cloudflareAccountId!,
                  size: 'nano',
                  sleepAfter: '10m',
                },
              };
      const publisher = activeFixture.client.publications.forProject(activeFixture.projectId);
      const before = await operation('inspect smoke app configuration', () => publisher.configuration());
      if (
        before.apps.some((entry) => entry.routing.managedAddress.slug === slug) ||
        before.deployments.some((entry) => entry.publication.slug === slug)
      ) {
        throw new Error('This smoke run identity already has publishing resources. Use a new run identity.');
      }

      resourceLease = await operation('reserve smoke app identity before configuration', () =>
        resourceLeaseRegistry!.update(resourceLease!, {
          ...resourceLease!.lease,
          appSlug: slug,
        })
      );
      publicationCleanup = activeFixture.resources.register('leased smoke app and publication', () =>
        cleanupProjectPublication(activeFixture.client, requireStageValue(resourceLease, 'smoke resource lease').lease)
      );
      const configuration = await operation('save smoke app', () =>
        publisher.updateConfiguration({ expectedRevision: before.revision, operations: [{ op: 'add-app', app }] })
      );
      const savedApp = requireStageValue(
        configuration.apps.find((entry) => entry.routing.managedAddress.slug === slug),
        'saved smoke app'
      );
      resourceLease = await operation('record smoke app identity', () =>
        resourceLeaseRegistry!.update(resourceLease!, {
          ...resourceLease!.lease,
          appId: savedApp.id,
        })
      );
      const review = await operation('review saved smoke app', () =>
        activeFixture.client.publications
          .forProject(fixture!.projectId)
          .prepare({ expectedRevision: configuration.revision, appIds: [savedApp.id] })
      );
      if (!review.review.ready) {
        throw new Error(review.review.blockers.map((blocker) => blocker.message).join('; '));
      }
      resourceLease = await operation('record smoke publication intent', () =>
        resourceLeaseRegistry!.update(resourceLease!, {
          ...resourceLease!.lease,
          publicationRequested: true,
        })
      );
      const application = await operation('confirm publication review', () =>
        activeFixture.client.publications
          .forProject(fixture!.projectId)
          .publish({ reviewId: review.review.id, proposal: review.review.proposal })
      );
      if ('confirmationRequired' in application) {
        resourceLease = await operation('clear unpublished smoke intent', () =>
          resourceLeaseRegistry!.update(resourceLease!, {
            ...resourceLease!.lease,
            publicationRequested: false,
          })
        );
        throw new Error('Publishing setup changed; a new confirmation is required.');
      }
      const appPublication = requireStageValue(
        application.apps.find((entry) => entry.appId === savedApp.id),
        'confirmed app publication'
      );
      resourceLease = await operation('record smoke publication identity', () =>
        resourceLeaseRegistry!.update(resourceLease!, {
          ...resourceLease!.lease,
          publicationId: appPublication.publication.id,
        })
      );
      publication = await operation('read smoke app publication', () =>
        activeFixture.client.publications.get(appPublication.publication.id)
      );
      const run = publication.follow();
      const eventsPromise = collectEvents(run.events());
      void eventsPromise.catch(() => undefined);

      publishResult = await operation('wait for publication result', () => run.result(), publicationTimeoutMs);
      publicationEvents = await operation('collect publication stream', () => eventsPromise, publicationTimeoutMs);
      publication = await operation('read completed publication', () => run.publication());

      expect(publishResult).toMatchObject({ status: 'healthy', success: true });
      expect(publishResult.url).toBe(publication.data.url);
      expect(publication.data).toMatchObject({
        id: publishResult.publicationId,
        provider: { name: activeEnvironment.provider },
        status: 'healthy',
      });
      expect(publicationEvents.some((event) => event.type === 'phase' && event.name === 'build.started')).toBe(true);
      expect(publicationEvents.some((event) => event.type === 'phase' && event.name === 'deploy.completed')).toBe(true);
      expect(publicationEvents.some((event) => event.type === 'log' && event.content.trim() !== '')).toBe(true);
      expect(publicationEvents.some((event) => event.type === 'result' && event.url === publication!.data.url)).toBe(true);
    },
    publicationTimeoutMs
  );

  test('exposes the publication through every lookup surface', async () => {
    const activeEnvironment = requireStageValue(environment, 'provider smoke environment');
    const activeFixture = requireStageValue(fixture, 'sandbox fixture');
    const activePublication = requireStageValue(publication, 'healthy publication');
    const current = await operation('read current notebook publication', () =>
      activeFixture.client.publications.forProject(fixture!.projectId).current()
    );
    expect(current?.data.id).toBe(activePublication.data.id);
    const fetched = await operation('get publication by id', () =>
      activeFixture.client.publications.get(activePublication.data.id)
    );
    expect(fetched.data.status).toBe('healthy');

    await expectPublishedMarker(activePublication.data.url);
    if (activeEnvironment.provider === 'laravel-cloud') {
      await expectLaravelCloudApplicationCount(activeEnvironment, activePublication.data.slug, 1);
    }
  });

  test('streams historical events and logs', async () => {
    const activePublication = requireStageValue(publication, 'healthy publication');
    const historicEvents = await operation('stream publication events', async () =>
      collectStream(await activePublication.events())
    );
    const buildLogs = await operation('stream publication build logs', async () =>
      collectStream(await activePublication.buildLogs())
    );
    const runtimeLogs = await operation('stream publication runtime logs', async () =>
      collectStream(await activePublication.logs())
    );
    expect(historicEvents.length).toBeGreaterThan(0);
    expect(buildLogs.length).toBeGreaterThan(0);
    expect(runtimeLogs).toBeInstanceOf(Array);
  });

  test.skipIf(process.env.PHPSANDBOX_SMOKE_PUBLICATION_PROVIDER === 'laravel-cloud')(
    'enforces and removes password protection',
    async () => {
      const activePublication = requireStageValue(publication, 'healthy publication');
      const password = requireStageValue(publicationPassword, 'publication password');
      expect(activePublication.data.protection.supported).toBe(true);

      const protectedPublication = await operation('enable publication protection', () =>
        activePublication.setProtection({
          mode: 'password',
          password,
        })
      );
      const blocked = await operation('request protected publication without a session', () =>
        fetchPreview(markerUrl(protectedPublication.data.url))
      );
      expect(blocked.status).toBeGreaterThanOrEqual(300);

      const protection = await operation('read publication protection', () => protectedPublication.protection());
      expect(protection).toMatchObject({ enabled: true, mode: 'password' });
      expect(JSON.stringify(protection)).not.toContain(password);
      const session = await operation('create publication protection session', () =>
        protectedPublication.createProtectionSession()
      );
      const response = await operation('request protected publication with a session', () =>
        consumePreviewCredential(markerUrl(session.accessUrl))
      );
      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toContain(fixtureMarker);

      const unprotected = await operation('disable publication protection', () => protectedPublication.disableProtection());
      expect(unprotected.data.protection.enabled).toBe(false);
      await expectPublishedMarker(unprotected.data.url);
    },
    300_000
  );

  test.runIf(process.env.PHPSANDBOX_SMOKE_PUBLICATION_PROVIDER === 'laravel-cloud')(
    'reports that password protection is unsupported',
    async () => {
      const activePublication = requireStageValue(publication, 'publication');
      const password = requireStageValue(publicationPassword, 'publication password');
      expect(activePublication.data.protection).toMatchObject({ enabled: false, supported: false });

      await expect(activePublication.setProtection({ mode: 'password', password })).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining('Password protection is unavailable for this provider'),
      });
    }
  );

  test('tears down owned provider resources', async () => {
    const activeEnvironment = requireStageValue(environment, 'provider smoke environment');
    await cleanupProjectPublication(
      requireStageValue(fixture, 'project fixture').client,
      requireStageValue(resourceLease, 'smoke resource lease').lease
    );
    publicationCleanup?.complete();

    if (activeEnvironment.provider === 'ssh-server') {
      const activeInstallerPath = requireStageValue(installerPath, 'Rook installer');
      const activeServer = requireStageValue(server, 'Rook server');
      await operation('purge local Rook installation', () => uninstallRook(activeInstallerPath), 180_000);
      rookCleanup?.complete();
      await operation('delete Rook server registration', () => activeServer.delete());
      serverCleanup?.complete();
    }
  }, 360_000);

  test('confirms owned resources were removed', async () => {
    const activeEnvironment = requireStageValue(environment, 'provider smoke environment');
    const activeFixture = requireStageValue(fixture, 'sandbox fixture');
    const activePublication = requireStageValue(publication, 'destroyed publication');
    const publisher = activeFixture.client.publications.forProject(activeFixture.projectId);
    const configuration = await operation('inspect remaining smoke app configuration', () => publisher.configuration());
    expect(configuration.apps.map((app) => app.routing.managedAddress.slug)).not.toContain(activePublication.data.slug);
    await expect(operation('read deleted publication by ID', () => activePublication.refresh())).resolves.toMatchObject({
      data: { id: activePublication.data.id, status: 'deleted' },
    });
    await expectPublicationRouteRemoved(activePublication.data.url);
    if (activeEnvironment.provider === 'laravel-cloud') {
      await expectLaravelCloudApplicationCount(activeEnvironment, activePublication.data.slug, 0);
    }

    if (activeEnvironment.provider === 'ssh-server') {
      const activeServer = requireStageValue(server, 'deleted Rook server');
      await expect(commandSucceeds('sudo', ['systemctl', 'is-active', 'rook'])).resolves.toBe(false);
      await expect(commandSucceeds('id', ['rook'])).resolves.toBe(false);
      await expect(
        operation('read deleted Rook server', () => activeFixture.client.servers.get(activeServer.data.id))
      ).rejects.toThrow();
    }

    const activeResourceLease = requireStageValue(resourceLease, 'resource lease');
    await operation('release publication smoke resources', () => resourceLeaseRegistry!.delete(activeResourceLease));
    resourceLease = undefined;
  }, 300_000);
});

function requireStageValue<T>(value: T | undefined, name: string): T {
  if (value === undefined) {
    throw new Error(`Publication smoke prerequisite is unavailable: ${name}.`);
  }

  return value;
}

function publicationProvider(
  environment: PublicationSmokeEnvironment,
  server: ServerInstance | undefined
): PublicationProviderInput {
  switch (environment.provider) {
    case 'cloudflare-containers':
      return {
        name: 'cloudflare-containers',
        accountId: environment.cloudflareAccountId!,
        size: 'nano',
        sleepAfter: '10m',
      };
    case 'laravel-cloud':
      return {
        name: 'laravel-cloud',
        region: 'eu-central-1',
      };
    case 'ssh-server':
      if (server === undefined) {
        throw new Error('SSH publication requires a connected Rook server.');
      }
      return { name: 'ssh-server', serverId: server.data.id };
  }
}

function publicationSlug(fixture: ProjectFixture, environment: PublicationSmokeEnvironment): string {
  const runId = fixture.environment.runId.replaceAll('.', '-');
  return `sdk-${environment.provider.replaceAll(/[^a-z0-9]/g, '-')}-${runId}`.slice(0, 63);
}

async function collectEvents(events: AsyncIterable<PublishStreamEvent>): Promise<PublishStreamEvent[]> {
  const collected: PublishStreamEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

async function collectStream<T>(stream: ReadableStream<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of stream) {
    values.push(value);
  }
  return values;
}

async function expectPublishedMarker(baseUrl: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const url = baseUrl.includes('/sdk-smoke') ? baseUrl : markerUrl(baseUrl);
      const response = await fetch(url);
      const body = await response.text();
      if (!response.ok || !body.includes(fixtureMarker)) {
        throw new Error(`published marker ${url} returned ${response.status}: ${body.slice(0, 500)}`);
      }
    },
    { interval: 2_000, timeout: 120_000 }
  );
}

async function expectPublicationRouteRemoved(baseUrl: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const response = await fetchPreview(markerUrl(baseUrl));
      expect(response.status).toBeGreaterThanOrEqual(400);
    },
    { interval: 2_000, timeout: 120_000 }
  );
}

async function expectLaravelCloudApplicationCount(
  environment: PublicationSmokeEnvironment,
  slug: string,
  expectedCount: number
): Promise<void> {
  await vi.waitFor(
    async () => {
      const url = new URL('https://cloud.laravel.com/api/applications');
      url.searchParams.set('filter[slug]', slug);
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${environment.laravelCloudApiKey!}` },
      });
      expect(response.ok).toBe(true);
      const payload = (await response.json()) as { readonly data?: readonly unknown[] };
      expect(payload.data).toHaveLength(expectedCount);
    },
    { interval: 3_000, timeout: 120_000 }
  );
}

async function verifyLaravelCloudCredential(environment: PublicationSmokeEnvironment): Promise<void> {
  const url = new URL('https://cloud.laravel.com/api/applications');
  url.searchParams.set('filter[slug]', 'phpsandbox-sdk-credential-check');
  const response = await operation('verify Laravel Cloud credential', () =>
    fetch(url, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${environment.laravelCloudApiKey!}`,
      },
    })
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Laravel Cloud credential preflight returned ${response.status}: ${body.slice(0, 500)}`);
  }
}

function markerUrl(baseUrl: string): string {
  return withPath(baseUrl, '/sdk-smoke');
}

function withPath(input: string, path: string): string {
  const url = new URL(input);
  url.pathname = path;
  return url.toString();
}

async function downloadRookInstaller(): Promise<string> {
  const response = await fetch(rookInstallerUrl);
  if (!response.ok) {
    throw new Error(`Rook installer returned ${response.status} ${response.statusText}.`);
  }
  const directory = await mkdtemp(join(tmpdir(), 'phpsandbox-sdk-rook-'));
  const path = join(directory, 'install.sh');
  await writeFile(path, await response.text(), { mode: 0o700 });
  return path;
}

async function uninstallRook(installer: string): Promise<void> {
  await executeFile('sudo', ['bash', installer, '--uninstall', '--purge'], { timeout: 120_000 });
}

async function commandSucceeds(command: string, args: readonly string[]): Promise<boolean> {
  try {
    await executeFile(command, [...args]);
    return true;
  } catch {
    return false;
  }
}

async function attachSmokeIntegration(fixture: ProjectFixture, integration: Integration): Promise<void> {
  const bindings = await fixture.sandbox.integrations.list();
  if (bindings.some((binding) => binding.data.integration.id === integration.data.id)) {
    return;
  }

  await fixture.sandbox.integrations.attach({ integration });
}

async function refreshLaravelCloudSourceCredentials(
  fixture: ProjectFixture,
  environment: PublicationSmokeEnvironment
): Promise<string> {
  const targets = await operation('read Laravel Cloud fixture Git targets', () => fixture.sandbox.git.targets.list());
  const target = targets.find(({ data }) => data.default);
  if (target?.data.provider !== 'github' || target.data.repository !== environment.repository) {
    throw new Error('The Laravel Cloud fixture must already sync to the configured GitHub repository.');
  }

  const bindings = await operation('read Laravel Cloud fixture integrations', () => fixture.sandbox.integrations.list());
  const binding = bindings.find(({ integration }) => integration.provider === 'github');
  const integrations = await operation('list GitHub integrations', () => fixture.client.integrations.list());
  const authorization = { type: 'token' as const, token: environment.github.token };
  const existing =
    integrations.find(({ id }) => id === binding?.integration.id) ?? integrations.find(({ provider }) => provider === 'github');
  const integration = await operation('refresh GitHub credentials for Laravel Cloud fixture', () =>
    existing ? existing.update({ authorization }) : fixture.client.integrations.link({ provider: 'github', authorization })
  );
  if (binding) {
    // Publishing supplies the Git credential. A sandbox network effect can override it with an older token.
    await operation('refresh the Laravel Cloud fixture GitHub binding', () => binding.update({ integration, effects: [] }));
  } else {
    await operation('attach GitHub integration to Laravel Cloud fixture', () =>
      fixture.sandbox.integrations.attach({ integration })
    );
  }
  return target.data.branch;
}

async function diagnoseLaravelCloudSourceSync(
  fixture: ProjectFixture,
  environment: PublicationSmokeEnvironment,
  branch: string
): Promise<void> {
  const url = `https://github.com/${environment.repository}.git`;
  const author = 'PHPSandbox SDK Smoke <sdk-smoke@phpsandbox.io>';
  await operation('checkpoint Laravel Cloud fixture source', () =>
    fixture.sandbox.git.checkpoint(author, 'Prepare SDK smoke fixture for publication', branch)
  );
  const diff = await operation('compare Laravel Cloud fixture to its remote branch', () =>
    fixture.sandbox.git.diff({ url, token: environment.github.token, ref: branch, patch: false })
  );
  console.info('Laravel Cloud fixture source comparison', { status: diff.status, ahead: diff.ahead, behind: diff.behind });
  await operation('synchronize Laravel Cloud fixture source', () =>
    fixture.sandbox.invoke('git.sync', { url, token: environment.github.token, ref: branch, author, direction: 'push' })
  );
}

async function updateLaravelCloudFixtureLock(fixture: ProjectFixture): Promise<void> {
  const compatibility = await operation('check Laravel Cloud fixture lock for PHP 8.6', () =>
    fixture.sandbox.exec(['composer', 'prohibits', 'php', '8.6.0', '--locked', '--no-ansi'])
  );
  if (compatibility.exitCode === 0) {
    return;
  }
  if (compatibility.exitCode !== 1 || !/nette\/(schema|utils)\s/.test(compatibility.stdout)) {
    throw new Error(processResultDiagnostics(compatibility));
  }

  // Laravel Cloud builds with PHP 8.6. Update the two blocked fixture dependencies before reviewing the source.
  const result = await operation('update the Laravel Cloud fixture lock for PHP 8.6', () =>
    fixture.sandbox.exec([
      'composer',
      'update',
      'nette/schema:1.4.0',
      'nette/utils:4.1.6',
      '--no-install',
      '--no-scripts',
      '--no-plugins',
      '--no-interaction',
    ])
  );
  if (result.exitCode !== 0) {
    throw new Error(processResultDiagnostics(result));
  }
  const updated = await operation('verify the updated Laravel Cloud fixture lock', () =>
    fixture.sandbox.exec(['composer', 'prohibits', 'php', '8.6.0', '--locked', '--no-ansi'])
  );
  if (updated.exitCode !== 0) {
    throw new Error(processResultDiagnostics(updated));
  }
}
