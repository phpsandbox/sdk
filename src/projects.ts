import { integrationId, type IntegrationReference } from './integrations/account.js';
import { RemoteError } from './errors/index.js';
import { ProjectIntegrations } from './integrations/project.js';
import { z } from 'zod';
import { stepSchema, type NextStep, type MutationResult } from './environment.js';
import type { Client, NotebookInstance } from './index.js';

const checkoutDirectory = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/);
const workspaceFailureSchema = z.object({
  operationId: z.uuid(),
  sandboxId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
  stage: z.enum(['checkout', 'environment', 'configuration', 'services', 'up']),
  directories: checkoutDirectory.array(),
  setupPending: checkoutDirectory.array(),
  directory: checkoutDirectory.optional(),
  name: z.string().min(1).optional(),
  exitCode: z.number().int().optional(),
  missing: z.array(z.object({ directory: checkoutDirectory, name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) })).optional(),
  nextSteps: stepSchema.array().optional(),
});

export type WorkspaceFailure = z.infer<typeof workspaceFailureSchema>;

/** Read the verified progress of a failed repository operation without replaying it. */
export function workspaceFailure(error: unknown): WorkspaceFailure | undefined {
  if (!RemoteError.is(error) || error.source !== 'platform') {
    return undefined;
  }

  return workspaceFailureSchema.safeParse(error.details).data;
}

const projectSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  sandboxId: z.string().min(1),
});

const workspaceSchema = z.object({
  kind: z.enum(['main', 'fork']),
  parentSandboxId: z.string().optional(),
  review: z.enum(['project', 'session']).optional(),
  sandboxId: z.string().min(1),
});

const repositorySchema = z.object({
  id: z.number().int().positive(),
  repository: z.string().min(1),
  directory: z.string().min(1),
  isSyncEnabled: z.boolean(),
  setup: z.boolean().optional(),
  present: z.boolean().optional(),
  setupPending: z.boolean().optional(),
});

const reviewSchema = z.object({
  id: z.string().uuid(),
  state: z.enum(['review', 'applying', 'merged', 'conflicted', 'aborted']),
  status: z.enum(['conflicted', 'merged', 'aborted']).optional(),
  sourceId: z.string().optional(),
  destinationId: z.string().optional(),
  squash: z.boolean().optional(),
  incoming: z.boolean().optional(),
  conflicts: z.array(z.object({ directory: z.string(), paths: z.array(z.string()) })).optional(),
  nextSteps: stepSchema.array().optional(),
  setupError: z.string().optional(),
  changes: z.array(
    z.object({
      repositoryId: z.number().int().positive().nullable(),
      bootstrap: z.boolean().optional(),
      head: z.string().optional(),
      directory: z.string(),
      ref: z.string(),
      source: z.string(),
      target: z.string(),
      prepared: z.string(),
      applied: z.boolean(),
      sync: z.enum(['pending', 'pushed', 'failed']).optional(),
    })
  ),
  patches: z.array(z.object({ repositoryId: z.number().int().positive().nullable(), patch: z.string() })).optional(),
});
export type MergeOptions =
  | { into?: SandboxReference; from?: never; squash?: boolean }
  | { from: SandboxReference; into?: never; squash?: never };
export type ProjectForkReview = z.infer<typeof reviewSchema>;
/** Project membership. Read the current branch and commit from sandbox.git.inDirectory(directory).status(). */
export type ProjectRepository = z.infer<typeof repositorySchema>;
export type ProjectWorkspace = z.infer<typeof workspaceSchema>;
export type ProjectData = z.infer<typeof projectSchema>;

export interface ProjectCheckoutInput {
  /** Move this existing root repository into directory, preserving its branch and sync setting. */
  moveRootId?: number;
  /** @deprecated Automatic pushes are retired. Use explicit push instead. */
  sync?: boolean;
  /** Run this checkout's setup. Multiple checkouts may opt in. */
  setup?: boolean;
  repository: string;
  directory: string;
  branch?: string;
}

const variableSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  repositoryId: z.number().int().positive().nullable(),
  environments: z.array(z.enum(['development', 'production'])),
});

export type ProjectVariable = z.infer<typeof variableSchema>;
export interface ProjectVariableInput {
  name: string;
  value: string;
  /** Omit to share the variable across the project. */
  repositoryId?: number;
  environments: Array<'development' | 'production'>;
}

export type RepositoryInput = string | { repository: string; directory?: string; branch?: string };
export type SandboxReference = string | ProjectSandboxRef | NotebookInstance;

export interface CreateProjectInput {
  /** Attach an existing GitHub integration before cloning. */
  github?: IntegrationReference;
  repositories?: RepositoryInput[];
  /** Stable client-generated UUID. Reuse it when checking an uncertain result. */
  projectId?: string;
  title: string;
  template?: string;
}

export interface ProjectVariableOptions {
  directory?: string;
  environments?: ProjectVariableInput['environments'];
}

const variableMutation = z.object({ data: variableSchema, nextSteps: stepSchema.array().optional() });
const variableRemoval = z.object({ data: z.null().optional(), nextSteps: stepSchema.array().optional() });

class ProjectEnvironment {
  public constructor(
    private readonly client: Client,
    private readonly projectId: string
  ) {}

  public list() {
    return this.client.projects.variables(this.projectId);
  }

  public async set(name: string, value: string, options: ProjectVariableOptions = {}): Promise<MutationResult<ProjectVariable>> {
    const response = await this.client.put<unknown>(`/platform/projects/${this.projectId}/variables`, {
      name,
      value,
      directory: options.directory,
      environments: options.environments ?? ['development'],
    });
    return variableMutation.parse(response);
  }

  public async setMany(
    values: Record<string, string>,
    options: ProjectVariableOptions = {}
  ): Promise<MutationResult<ProjectVariable[]>> {
    const response = await this.client.put<unknown>(`/platform/projects/${this.projectId}/variables/bulk`, {
      variables: Object.entries(values).map(([name, value]) => ({ name, value })),
      directory: options.directory,
      environments: options.environments ?? ['development'],
    });
    return variableMutation.extend({ data: variableSchema.array() }).parse(response);
  }

  public async delete(id: string): Promise<MutationResult<null>> {
    const response = await this.client.delete<unknown>(
      `/platform/projects/${this.projectId}/variables/${z.uuid().parse(id)}?nextSteps=1`
    );
    return { ...variableRemoval.parse(response), data: null };
  }
}

export interface ProjectSandboxRef {
  readonly id: string;
  fork(options?: { requestId?: string }): Promise<NotebookInstance>;
  open(): Promise<NotebookInstance>;
}

export function sandboxIdOf(sandbox: SandboxReference): string {
  if (typeof sandbox === 'string') {
    return sandbox;
  }
  return 'data' in sandbox ? sandbox.data.id : sandbox.id;
}

const repositoryMutation = z.object({ data: repositorySchema, nextSteps: stepSchema.array().optional() });
const batchMutation = repositoryMutation.extend({ data: repositorySchema.array().min(1) });

export class ProjectRepositories {
  public constructor(
    private readonly client: Client,
    private readonly project: Pick<ProjectData, 'id' | 'sandboxId'>
  ) {}

  /** List membership without starting a sandbox. Pass a sandbox to include checkout presence. */
  public list(options: { sandbox?: SandboxReference } = {}) {
    return this.client.projects.repositories(this.project.id, options.sandbox ? sandboxIdOf(options.sandbox) : undefined);
  }

  public async add(
    repository: string,
    options: { sandbox?: SandboxReference; branch?: string; directory?: string; up?: boolean; allowRestart?: boolean } = {}
  ): Promise<MutationResult<ProjectRepository>> {
    const entry =
      options.branch || options.directory ? { repository, branch: options.branch, directory: options.directory } : repository;
    const result = await this.addMany([entry], options);
    const record = result.data[0];
    if (!record) {
      throw new Error('The checkout response is missing its repository.');
    }
    return { ...result, data: record };
  }

  public async addMany(
    repositories: RepositoryInput[],
    options: { sandbox?: SandboxReference; up?: boolean; allowRestart?: boolean } = {}
  ): Promise<MutationResult<ProjectRepository[]>> {
    const response = await this.client.post<unknown>(`/platform/projects/${this.project.id}/repositories/add`, {
      sandboxId: sandboxIdOf(options.sandbox ?? this.project.sandboxId),
      repositories,
      up: options.up,
      allowRestart: options.allowRestart,
    });
    return batchMutation.parse(await waitForWorkspace(this.client, this.project.id, response));
  }

  public async track(
    directory: string,
    options: { sandbox?: SandboxReference } = {}
  ): Promise<MutationResult<ProjectRepository>> {
    const result = await this.client.post<unknown>(`/platform/projects/${this.project.id}/repositories/track`, {
      directory,
      sandboxId: sandboxIdOf(options.sandbox ?? this.project.sandboxId),
    });
    return repositoryMutation.parse(result);
  }

  public async untrack(directory: string): Promise<MutationResult<null>> {
    const path = z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/)
      .parse(directory);
    const response = await this.client.delete<unknown>(`/platform/projects/${this.project.id}/repositories/${path}`);
    return { ...variableRemoval.parse(response), data: null };
  }
}

export type PublishSource =
  | { from?: SandboxReference; commit?: never; revision?: never }
  | { from?: never; commit: string; revision?: never }
  | { from?: never; commit?: never; revision: string };

export class Project implements ProjectData {
  readonly #client: Client;
  public readonly id: string;
  public readonly title: string;
  public readonly sandboxId: string;

  public readonly nextSteps?: NextStep[];

  public constructor(client: Client, data: ProjectData, nextSteps?: NextStep[]) {
    if (nextSteps) {
      this.nextSteps = nextSteps;
    }
    this.#client = client;
    this.id = data.id;
    this.title = data.title;
    this.sandboxId = data.sandboxId;
  }

  /** Review the selected source. Only an explicit approval starts a release. */
  public get applications() {
    const publisher = this.#client.publications.forProject(this.id);
    return {
      get: (name: string) => ({
        publish: async (source: PublishSource = {}) => {
          const configuration = await publisher.configuration();
          const matches = configuration.apps.filter(
            (app) =>
              app.id === name || app.name.toLowerCase() === name.toLowerCase() || app.routing?.managedAddress?.slug === name
          );
          const app = matches[0];
          if (!app || matches.length !== 1) {
            throw new Error('Select a unique configured application by name or ID.');
          }
          const plan = await publisher.prepare({
            appIds: [app.id],
            expectedRevision: configuration.revision,
            ...(source.from !== undefined ? { sourceSandboxId: sandboxIdOf(source.from) } : {}),
            ...(source.commit !== undefined ? { commit: source.commit } : {}),
            ...(source.revision !== undefined ? { sourceRevisionId: source.revision } : {}),
          });
          const { id, proposal, ready } = plan.review;
          return {
            ...plan,
            approve: async () => {
              if (!ready) {
                throw new Error('Resolve the publishing blockers and review again.');
              }
              return publisher.publish({ reviewId: id, proposal, appIds: [app.id] });
            },
          };
        },
      }),
    };
  }

  public get integrations() {
    return this.#client.projects.integrations(this.id);
  }
  public get repositories() {
    return new ProjectRepositories(this.#client, this);
  }

  public get env() {
    return new ProjectEnvironment(this.#client, this.id);
  }

  public get main(): ProjectSandboxRef {
    return {
      id: this.sandboxId,
      fork: (options) => this.#client.projects.forkSandbox(this.id, this.sandboxId, options?.requestId),
      open: () => this.#client.notebook.get(this.sandboxId, { projectId: this.id }),
    };
  }
}

const operationSchema = z.object({ operationId: z.string().uuid() });

async function waitForWorkspace(client: Client, projectId: string, initial: { data: unknown }) {
  const operation = operationSchema.safeParse(initial.data);
  if (!operation.success) {
    return initial;
  }
  const path = `/platform/projects/${encodeURIComponent(projectId)}/operations/${operation.data.operationId}`;
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const response = await client.get<unknown>(path);
    if (!operationSchema.safeParse(response.data).success) {
      return response;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error('Workspace preparation is taking longer than expected. Check the project before retrying.');
}

export class ProjectsApi {
  public constructor(private readonly client: Client) {}

  /** Look up the compute sandbox for a product workspace without starting it. */
  public async get(projectId: string): Promise<Project> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}`);
    return new Project(this.client, projectSchema.parse(data));
  }

  public integrations(projectId: string) {
    return new ProjectIntegrations(this.client, projectId);
  }

  /** List the project's Main sandbox and provisioned forks without starting them. */
  public async workspaces(projectId: string): Promise<ProjectWorkspace[]> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/workspaces`);
    return workspaceSchema.array().parse(data);
  }

  /** List linked repositories and their checkout directories, including the root (.). */
  public async repositories(projectId: string, sandboxId?: string): Promise<ProjectRepository[]> {
    const query = sandboxId ? '?sandboxId=' + encodeURIComponent(sandboxId) : '';
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/repositories` + query);
    return repositorySchema.array().parse(data);
  }

  /** Attach GitHub repositories and wait for workspace setup. */
  public async attachRepositories(projectId: string, repositories: ProjectCheckoutInput[]): Promise<ProjectRepository[]> {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/repositories`, {
      repositories,
    });
    return repositorySchema.array().parse((await waitForWorkspace(this.client, projectId, { data })).data);
  }

  /** Replace the setup selection on Main and run the selected hooks. An empty list selects manual startup. */
  public async setup(projectId: string, repositoryIds: number[]): Promise<ProjectRepository[]> {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/setup`, {
      repositoryIds,
    });
    return repositorySchema.array().parse((await waitForWorkspace(this.client, projectId, { data })).data);
  }

  /** List assignments without returning secret values. */
  public async variables(projectId: string): Promise<ProjectVariable[]> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/variables`);
    return variableSchema.array().parse(data);
  }

  /** Add a shared or repository-specific variable without replacing existing assignments. */
  public async addVariable(projectId: string, input: ProjectVariableInput): Promise<ProjectVariable> {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/variables`, input);
    return variableSchema.parse(data);
  }

  public async removeVariable(projectId: string, variableId: string): Promise<void> {
    await this.client.delete(`/platform/projects/${encodeURIComponent(projectId)}/variables/${encodeURIComponent(variableId)}`);
  }

  /** Fork Main. Reuse the same request ID when retrying an uncertain response. */
  public async fork(projectId: string, requestId: string, sourceSandboxId?: string) {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/forks`, {
      requestId: z.string().uuid().parse(requestId),
      sourceSandboxId,
    });
    return workspaceSchema
      .extend({ kind: z.literal('fork') })
      .parse((await waitForWorkspace(this.client, projectId, { data })).data);
  }

  /** Apply existing project grants to a newly registered project sandbox. */
  public async inheritIntegrations(projectId: string, sandboxId: string): Promise<void> {
    const result = await this.client.post<unknown>('/projects/' + encodeURIComponent(projectId) + '/integrations/inherit', {
      sandboxId,
    });
    z.object({ sandboxId: z.literal(sandboxId) }).parse(result.data);
  }

  public async forkSandbox(projectId: string, sourceSandboxId: string, requestId: string = crypto.randomUUID()) {
    try {
      const fork = await this.fork(projectId, requestId, sourceSandboxId);
      return await this.client.notebook.get(fork.sandboxId, { projectId });
    } catch (error) {
      if (error instanceof Error) {
        Object.assign(error, { requestId });
      }
      throw error;
    }
  }

  /** Inspect a standalone fork before approving its changes. */
  public async reviewFork(projectId: string, sandboxId: string, options: MergeOptions = {}): Promise<ProjectForkReview> {
    return this.forkReview(projectId, sandboxId, {
      ...(options.into !== undefined ? { into: sandboxIdOf(options.into) } : {}),
      ...(options.from !== undefined ? { from: sandboxIdOf(options.from) } : {}),
      ...(options.squash !== undefined ? { squash: options.squash } : {}),
    });
  }

  /** Approve the exact review or resume it after an interrupted merge. */
  public async mergeFork(projectId: string, sandboxId: string, reviewId: string): Promise<ProjectForkReview> {
    return this.forkReview(projectId, sandboxId, { reviewId: z.string().uuid().parse(reviewId) });
  }

  public async resolveMerge(projectId: string, sandboxId: string, action: 'continue' | 'abort') {
    return this.forkReview(projectId, sandboxId, { action });
  }

  private async forkReview(
    projectId: string,
    sandboxId: string,
    input: { reviewId?: string; from?: string; into?: string; squash?: boolean; action?: 'continue' | 'abort' }
  ) {
    const { data } = await this.client.post<unknown>(
      `/platform/projects/${encodeURIComponent(projectId)}/forks/${encodeURIComponent(sandboxId)}/review`,
      input
    );
    return reviewSchema.parse(data);
  }

  /** Delete a standalone project fork. Main and chat workspaces cannot be removed here. */
  public async removeFork(projectId: string, sandboxId: string): Promise<void> {
    await this.client.delete(`/platform/projects/${encodeURIComponent(projectId)}/forks/${encodeURIComponent(sandboxId)}`);
  }

  public async create(input: CreateProjectInput): Promise<Project> {
    const projectId = input.projectId ?? crypto.randomUUID();
    try {
      const response = await this.client.post<unknown>('/platform/projects', {
        ...input,
        github: input.github ? integrationId(input.github) : undefined,
        projectId,
      });
      const result = z
        .object({ data: projectSchema, nextSteps: stepSchema.array().optional() })
        .parse(await waitForWorkspace(this.client, projectId, response));
      return new Project(this.client, result.data, result.nextSteps);
    } catch (error) {
      if (error instanceof Error) {
        Object.assign(error, { requestId: projectId });
      }
      throw error;
    }
  }
}
