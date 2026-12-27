import { z } from 'zod';
import type { Client } from '../index.js';
import { integrationId, type IntegrationReference } from './account.js';
import type { SandboxIntegrationData } from './sandbox.js';

const binding = z.object({
  id: z.uuid(),
  integration: z.object({
    id: z.string().min(1),
    provider: z.enum(['github', 'cloudflare', 'laravel-cloud']),
    label: z.string().nullable(),
    createdAt: z.string().nullable(),
    unlinkedAt: z.string().nullable().optional(),
  }),
  repositories: z.array(z.string()).optional(),
  effects: z.array(z.literal('network')),
});

export class ProjectIntegrations {
  constructor(
    private readonly client: Client,
    private readonly projectId: string
  ) {}
  private get path() {
    return '/projects/' + encodeURIComponent(this.projectId) + '/integrations';
  }
  public async attach(
    input: { github: IntegrationReference; repositories?: string[] } | { integration: IntegrationReference }
  ): Promise<SandboxIntegrationData> {
    const options =
      'github' in input
        ? { provider: 'github', integration: integrationId(input.github), repositories: input.repositories }
        : { integration: integrationId(input.integration) };
    const response = await this.client.post<unknown>(this.path, { ...options, effects: ['network'] });
    return binding.parse(response.data);
  }
  public async list(): Promise<SandboxIntegrationData[]> {
    return binding.array().parse((await this.client.get<unknown>(this.path)).data);
  }
  public async detach(id: string): Promise<void> {
    await this.client.delete<void>(this.path + '/' + z.uuid().parse(id));
  }
}
