import { z } from 'zod';
import type { Client } from './index.js';

const projectSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  sandboxId: z.string().min(1),
});

const workspaceSchema = z.object({
  kind: z.enum(['main', 'fork']),
  sandboxId: z.string().min(1),
});

const repositorySchema = z.object({
  id: z.number().int().positive(),
  repository: z.string().min(1),
  directory: z.string().min(1),
  branch: z.string().min(1),
  isSyncEnabled: z.boolean(),
  setup: z.boolean().optional(),
});

const reviewSchema = z.object({
  id: z.string().uuid(),
  state: z.enum(['review', 'applying', 'merged']),
  changes: z.array(
    z.object({
      repositoryId: z.number().int().positive(),
      directory: z.string(),
      ref: z.string(),
      source: z.string(),
      target: z.string(),
      prepared: z.string(),
      applied: z.boolean(),
      sync: z.enum(['pending', 'pushed', 'failed']).optional(),
    })
  ),
  patches: z.array(z.object({ repositoryId: z.number().int().positive(), patch: z.string() })).optional(),
});
export type ProjectForkReview = z.infer<typeof reviewSchema>;
export type ProjectRepository = z.infer<typeof repositorySchema>;
export type ProjectWorkspace = z.infer<typeof workspaceSchema>;
export type ProjectData = z.infer<typeof projectSchema>;

export interface ProjectCheckoutInput {
  /** Move this existing root repository into directory, preserving its branch and sync setting. */
  moveRootId?: number;
  /** Push the reviewed commit to this branch after every checkout has merged locally. */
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

export interface CreateProjectInput {
  /** Stable client-generated UUID. Reuse it when checking an uncertain result. */
  projectId: string;
  title: string;
  template?: string;
}

const operationSchema = z.object({ operationId: z.string().uuid() });

export class ProjectsApi {
  public constructor(private readonly client: Client) {}

  /** Look up the compute sandbox for a product workspace without starting it. */
  public async get(projectId: string): Promise<ProjectData> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}`);
    return projectSchema.parse(data);
  }

  /** List the project's Main sandbox and provisioned forks without starting them. */
  public async workspaces(projectId: string): Promise<ProjectWorkspace[]> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/workspaces`);
    return workspaceSchema.array().parse(data);
  }

  /** List linked repositories and their checkout directories, including the root (.). */
  public async repositories(projectId: string): Promise<ProjectRepository[]> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/repositories`);
    return repositorySchema.array().parse(data);
  }

  private async waitForWorkspace(projectId: string, initial: unknown): Promise<unknown> {
    const operation = operationSchema.safeParse(initial);
    if (!operation.success) {
      return initial;
    }

    const path = `/platform/projects/${encodeURIComponent(projectId)}/operations/${operation.data.operationId}`;
    const deadline = Date.now() + 30 * 60_000;
    while (Date.now() < deadline) {
      const { data } = await this.client.get<unknown>(path);
      if (!operationSchema.safeParse(data).success) {
        return data;
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    throw new Error('Workspace preparation is taking longer than expected. Check the project before retrying.');
  }

  /** Attach GitHub repositories and wait for workspace setup. */
  public async attachRepositories(projectId: string, repositories: ProjectCheckoutInput[]): Promise<ProjectRepository[]> {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/repositories`, {
      repositories,
    });
    return repositorySchema.array().parse(await this.waitForWorkspace(projectId, data));
  }

  /** Replace the setup selection on Main and run the selected hooks. An empty list selects manual startup. */
  public async setup(projectId: string, repositoryIds: number[]): Promise<ProjectRepository[]> {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/setup`, {
      repositoryIds,
    });
    return repositorySchema.array().parse(await this.waitForWorkspace(projectId, data));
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
  public async fork(projectId: string, requestId: string) {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/forks`, {
      requestId: z.string().uuid().parse(requestId),
    });
    return workspaceSchema.extend({ kind: z.literal('fork') }).parse(await this.waitForWorkspace(projectId, data));
  }

  /** Inspect a standalone fork before approving its changes. */
  public async reviewFork(projectId: string, sandboxId: string): Promise<ProjectForkReview> {
    return this.forkReview(projectId, sandboxId, {});
  }

  /** Approve the exact review or resume it after an interrupted merge. */
  public async mergeFork(projectId: string, sandboxId: string, reviewId: string): Promise<ProjectForkReview> {
    return this.forkReview(projectId, sandboxId, { reviewId: z.string().uuid().parse(reviewId) });
  }

  private async forkReview(projectId: string, sandboxId: string, input: { reviewId?: string }) {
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

  public async create(input: CreateProjectInput): Promise<ProjectData> {
    const { data } = await this.client.post<unknown>('/platform/projects', input);
    return projectSchema.parse(data);
  }
}
