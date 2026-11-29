import { z } from 'zod';
import type { Client } from './index.js';

const projectSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  sandboxId: z.string().min(1),
});

export type ProjectData = z.infer<typeof projectSchema>;

export class ProjectsApi {
  public constructor(private readonly client: Client) {}

  /** Look up the compute sandbox for a product workspace without starting it. */
  public async get(projectId: string): Promise<ProjectData> {
    const { data } = await this.client.get<unknown>(`/platform/projects/${encodeURIComponent(projectId)}`);
    return projectSchema.parse(data);
  }
}
