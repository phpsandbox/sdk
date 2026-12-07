import { z } from 'zod';

const DEFAULT_API_URL = 'https://api.phpsandbox.io/v1';

export type SmokeTransport = 'http' | 'realtime';

export interface SmokeEnvironment {
  readonly apiUrl: string;
  readonly runId: string;
  readonly token: string;
  readonly transport: SmokeTransport;
  readonly workflowAttempt: string;
  readonly workflowRunId: string;
}

export interface GitHubSmokeEnvironment {
  readonly owner: string;
  readonly token: string;
}

export interface ComposerCredentialSmokeEnvironment {
  readonly github: GitHubSmokeEnvironment;
  readonly repository: string;
}

export interface FeedbackReviewerSmokeEnvironment {
  readonly email: string;
  readonly inboxUrl: URL;
  readonly inboxToken: string;
}

export type PublicationSmokeProvider = 'cloudflare-containers' | 'laravel-cloud' | 'ssh-server';

export interface PublicationSmokeEnvironment {
  readonly cloudflareAccountId?: string;
  readonly cloudflareApiToken?: string;
  readonly github: GitHubSmokeEnvironment;
  readonly laravelCloudApiKey?: string;
  readonly provider: PublicationSmokeProvider;
  readonly resourceRegistry: SmokeResourceRegistryEnvironment;
  readonly repository: string;
}

export interface SmokeResourceRegistryEnvironment {
  readonly branch: string;
  readonly repository: string;
}

export interface ResourceReaperEnvironment extends SmokeEnvironment {
  readonly github: GitHubSmokeEnvironment;
  readonly maxAgeHours: number;
  readonly provider: PublicationSmokeProvider;
  readonly resourceRegistry: SmokeResourceRegistryEnvironment;
}

export function hasGitHubSmokeEnvironment(): boolean {
  const owner = optionalEnvironmentValue('PHPSANDBOX_SMOKE_GITHUB_OWNER');
  const token = optionalEnvironmentValue('PHPSANDBOX_SMOKE_GITHUB_TOKEN');

  if ((owner === undefined) !== (token === undefined)) {
    throw new Error('PHPSANDBOX_SMOKE_GITHUB_OWNER and PHPSANDBOX_SMOKE_GITHUB_TOKEN must be configured together.');
  }

  return owner !== undefined && token !== undefined;
}

export function readGitHubSmokeEnvironment(): GitHubSmokeEnvironment {
  const owner = optionalEnvironmentValue('PHPSANDBOX_SMOKE_GITHUB_OWNER');
  const token = optionalEnvironmentValue('PHPSANDBOX_SMOKE_GITHUB_TOKEN');

  if (owner === undefined || token === undefined) {
    throw new Error('Missing GitHub provider smoke environment.');
  }

  return { owner, token };
}

export function readComposerCredentialSmokeEnvironment(): ComposerCredentialSmokeEnvironment {
  const repository = optionalEnvironmentValue('PHPSANDBOX_SMOKE_COMPOSER_REPOSITORY');
  if (repository === undefined || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new TypeError('PHPSANDBOX_SMOKE_COMPOSER_REPOSITORY must be an owner/name repository.');
  }

  return {
    github: readGitHubSmokeEnvironment(),
    repository,
  };
}

export function readFeedbackReviewerSmokeEnvironment(): FeedbackReviewerSmokeEnvironment {
  const inboxUrl = new URL(requiredEnvironmentValue('PHPSANDBOX_SMOKE_REVIEWER_INBOX_URL'));
  if (inboxUrl.protocol !== 'https:' || inboxUrl.username || inboxUrl.password) {
    throw new Error('PHPSANDBOX_SMOKE_REVIEWER_INBOX_URL must be an HTTPS URL.');
  }

  return {
    email: requiredEnvironmentValue('PHPSANDBOX_SMOKE_REVIEWER_EMAIL'),
    inboxUrl,
    inboxToken: requiredEnvironmentValue('PHPSANDBOX_SMOKE_REVIEWER_INBOX_TOKEN'),
  };
}

export function readPublicationSmokeEnvironment(): PublicationSmokeEnvironment {
  const provider = optionalEnvironmentValue('PHPSANDBOX_SMOKE_PUBLICATION_PROVIDER');
  if (provider !== 'cloudflare-containers' && provider !== 'laravel-cloud' && provider !== 'ssh-server') {
    throw new TypeError(
      'PHPSANDBOX_SMOKE_PUBLICATION_PROVIDER must be "cloudflare-containers", "laravel-cloud", or "ssh-server".'
    );
  }

  const repository = optionalEnvironmentValue('PHPSANDBOX_SMOKE_PUBLICATION_REPOSITORY');
  if (repository === undefined || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new TypeError('PHPSANDBOX_SMOKE_PUBLICATION_REPOSITORY must be an owner/name repository.');
  }

  const laravelCloudApiKey = optionalEnvironmentValue('PHPSANDBOX_SMOKE_LARAVEL_CLOUD_API_KEY');
  if (provider === 'laravel-cloud' && laravelCloudApiKey === undefined) {
    throw new Error('Missing PHPSANDBOX_SMOKE_LARAVEL_CLOUD_API_KEY.');
  }

  const cloudflareAccountId = optionalEnvironmentValue('PHPSANDBOX_SMOKE_CLOUDFLARE_ACCOUNT_ID');
  const cloudflareApiToken = optionalEnvironmentValue('PHPSANDBOX_SMOKE_CLOUDFLARE_API_TOKEN');
  if (provider === 'cloudflare-containers' && (cloudflareAccountId === undefined || cloudflareApiToken === undefined)) {
    throw new Error('Missing PHPSANDBOX_SMOKE_CLOUDFLARE_ACCOUNT_ID or PHPSANDBOX_SMOKE_CLOUDFLARE_API_TOKEN.');
  }

  return {
    ...(cloudflareAccountId === undefined ? {} : { cloudflareAccountId }),
    ...(cloudflareApiToken === undefined ? {} : { cloudflareApiToken }),
    github: readGitHubSmokeEnvironment(),
    ...(laravelCloudApiKey === undefined ? {} : { laravelCloudApiKey }),
    provider,
    resourceRegistry: readSmokeResourceRegistryEnvironment(),
    repository,
  };
}

export function readResourceReaperEnvironment(): ResourceReaperEnvironment {
  const provider = readPublicationProvider('PHPSANDBOX_SMOKE_REAPER_PROVIDER');
  const maxAge = optionalEnvironmentValue('PHPSANDBOX_SMOKE_RESOURCE_MAX_AGE_HOURS') ?? '6';
  const maxAgeHours = Number(maxAge);
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
    throw new TypeError('PHPSANDBOX_SMOKE_RESOURCE_MAX_AGE_HOURS must be a positive number.');
  }

  return {
    ...readSmokeEnvironment(),
    github: readGitHubSmokeEnvironment(),
    maxAgeHours,
    provider,
    resourceRegistry: readSmokeResourceRegistryEnvironment(),
  };
}

function readSmokeResourceRegistryEnvironment(): SmokeResourceRegistryEnvironment {
  const repository = optionalEnvironmentValue('PHPSANDBOX_SMOKE_RESOURCE_REGISTRY');
  if (repository === undefined || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new TypeError('PHPSANDBOX_SMOKE_RESOURCE_REGISTRY must be an owner/name repository.');
  }

  const branch = optionalEnvironmentValue('PHPSANDBOX_SMOKE_RESOURCE_REGISTRY_BRANCH');
  if (branch === undefined || !/^[A-Za-z0-9._/-]+$/.test(branch)) {
    throw new TypeError('PHPSANDBOX_SMOKE_RESOURCE_REGISTRY_BRANCH must be a branch name.');
  }

  return { branch, repository };
}

function readPublicationProvider(name: string): PublicationSmokeProvider {
  const provider = optionalEnvironmentValue(name);
  if (provider !== 'cloudflare-containers' && provider !== 'laravel-cloud' && provider !== 'ssh-server') {
    throw new TypeError(`${name} must be "cloudflare-containers", "laravel-cloud", or "ssh-server".`);
  }

  return provider;
}

function optionalEnvironmentValue(name: string): string | undefined {
  const value = process.env[name]?.trim();

  return value === '' ? undefined : value;
}

function requiredEnvironmentValue(name: string): string {
  const value = optionalEnvironmentValue(name);
  if (value === undefined) {
    throw new Error(`Missing ${name}.`);
  }
  return value;
}

export function readSmokeEnvironment(): SmokeEnvironment {
  const transport = process.env.PHPSANDBOX_SMOKE_TRANSPORT;
  if (transport !== 'http' && transport !== 'realtime') {
    throw new TypeError('PHPSANDBOX_SMOKE_TRANSPORT must be either "http" or "realtime".');
  }

  const token = process.env.PHPSANDBOX_SMOKE_TOKEN;
  if (token === undefined || token.trim() === '') {
    throw new Error('Missing PHPSANDBOX_SMOKE_TOKEN.');
  }

  const apiUrl = process.env.PHPSANDBOX_API_URL ?? DEFAULT_API_URL;
  try {
    new URL(apiUrl);
  } catch {
    throw new TypeError('PHPSANDBOX_API_URL must be a valid URL.');
  }

  const workflowRunId = process.env.GITHUB_RUN_ID ?? 'local';
  const workflowAttempt = process.env.GITHUB_RUN_ATTEMPT ?? '1';

  return {
    apiUrl,
    runId: `${workflowRunId}.${workflowAttempt}`,
    token,
    transport,
    workflowAttempt,
    workflowRunId,
  };
}

/** Workflow targets use separate mutable projects; local runs may supply one explicit pair. */
export function readProjectFixtureEnvironment(environment: NodeJS.ProcessEnv = process.env): {
  projectId: string;
  notebookId: string;
} {
  const pair = z.object({ projectId: z.string().trim().min(1), notebookId: z.string().trim().min(1) });
  const target = environment.PHPSANDBOX_SMOKE_PROJECT_FIXTURE;
  if (target) {
    const encoded = environment.PHPSANDBOX_SMOKE_PROJECT_FIXTURES;
    if (!encoded) {
      throw new Error(
        'Configure PHPSANDBOX_SMOKE_PROJECT_FIXTURES with dedicated disposable projects before running project smoke coverage.'
      );
    }

    const fixtures = z.record(z.string(), pair).parse(JSON.parse(encoded));
    const projects = new Set<string>();
    const notebooks = new Set<string>();
    for (const fixture of Object.values(fixtures)) {
      if (projects.has(fixture.projectId) || notebooks.has(fixture.notebookId)) {
        throw new Error('Smoke targets must use separate projects and main notebooks to prevent concurrent fixture changes.');
      }

      projects.add(fixture.projectId);
      notebooks.add(fixture.notebookId);
    }

    const selected = fixtures[target];
    if (!selected) {
      throw new Error(`Configure a dedicated disposable project fixture for ${target}.`);
    }
    return selected;
  }

  return pair.parse({
    projectId: environment.PHPSANDBOX_SMOKE_PROJECT_ID,
    notebookId: environment.PHPSANDBOX_SMOKE_PROJECT_NOTEBOOK_ID,
  });
}
