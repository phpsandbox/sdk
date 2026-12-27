import { configSelection } from './config-selection.js';
import { z } from 'zod';
import type {
  Client,
  NotebookInstance,
  NotebookSecretData,
  NotebookSecretDeleteOptions,
  NotebookSecretListOptions,
  UpsertNotebookSecretInput,
  UpsertNotebookSecretsInput,
} from './index.js';

export const stepSchema = z.object({
  action: z.string().min(1),
  target: z.string().min(1),
  sandboxId: z.string().min(1).optional(),
  required: z.boolean(),
  reason: z.string().min(1),
});

export type NextStep = z.infer<typeof stepSchema>;

export interface MutationResult<T> {
  data: T;
  /** Absent on older servers. An empty list means no further work is needed. */
  nextSteps?: NextStep[];
}

// Strip unknown fields at the boundary, even if a server ever includes a secret value.
const metadata = z.object({
  uuid: z.string(),
  name: z.string(),
  type: z.enum(['environment_variable', 'credential']),
  environment: z.enum(['development', 'production']),
  managedBy: z.string().nullish(),
  inheritOnFork: z.boolean().optional(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

const single = z.object({ data: metadata, nextSteps: stepSchema.array().optional() });
const bulk = z.object({ data: metadata.array(), nextSteps: stepSchema.array().optional() });
const removed = z.object({ data: z.null().optional(), nextSteps: stepSchema.array().optional() });

export function normalizeNotebookSecretInputs(input: UpsertNotebookSecretsInput) {
  if (Array.isArray(input)) {
    return input;
  }

  return Object.entries(input).map(([name, value]) => ({
    name,
    ...(typeof value === 'string' ? { value } : value),
  }));
}

export class NotebookEnvironment {
  private readonly path: string;

  public constructor(
    private readonly client: Client,
    id: string,
    private readonly notebook: NotebookInstance
  ) {
    this.path = `/notebook/${encodeURIComponent(id)}/secrets`;
  }

  public async missing(options: { directory?: string } = {}) {
    return this.notebook.invoke('env.missing', await configSelection(this.client, this.notebook.data, options));
  }

  public async list(options?: NotebookSecretListOptions): Promise<NotebookSecretData[]> {
    const query = options?.environment ? `?environment=${options.environment}` : '';
    return bulk.parse(await this.client.get<unknown>(this.path + query)).data;
  }

  public async set(name: string, input: string | UpsertNotebookSecretInput): Promise<MutationResult<NotebookSecretData>> {
    const payload = typeof input === 'string' ? { name, value: input } : { name, ...input };
    return single.parse(await this.client.put<unknown>(this.path, payload));
  }

  public async setMany(input: UpsertNotebookSecretsInput): Promise<MutationResult<NotebookSecretData[]>> {
    return bulk.parse(await this.client.put<unknown>(this.path, { secrets: normalizeNotebookSecretInputs(input) }));
  }

  public async delete(name: string, options?: NotebookSecretDeleteOptions): Promise<MutationResult<null>> {
    const query = new URLSearchParams({ nextSteps: '1' });
    if (options?.environment) {
      query.set('environment', options.environment);
    }
    const result = removed.parse(await this.client.delete<unknown>(`${this.path}/${encodeURIComponent(name)}?${query}`));
    return { ...result, data: null };
  }
}
