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

export type ProjectWorkspace = z.infer<typeof workspaceSchema>;
export type ProjectData = z.infer<typeof projectSchema>;

export interface CreateProjectInput {
  /** Stable client-generated UUID. Reuse it when checking an uncertain result. */
  projectId: string;
  title: string;
  template?: string;
}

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

  /** Fork Main. Reuse the same request ID when retrying an uncertain response. */
  public async fork(projectId: string, requestId: string) {
    const { data } = await this.client.post<unknown>(`/platform/projects/${encodeURIComponent(projectId)}/forks`, {
      requestId: z.string().uuid().parse(requestId),
    });
    return workspaceSchema.extend({ kind: z.literal('fork') }).parse(data);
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
