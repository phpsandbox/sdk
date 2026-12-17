import type { Client, IntegrationData, NotebookSecretData } from '../index.js';

export interface PublicationApplicationKey {
  state: 'created' | 'existing';
  name: 'APP_KEY';
  environment: 'production';
  framework: 'laravel' | 'adonisjs';
}

export interface PublicationSecretInput {
  name: string;
  value: string;
  managed?: boolean;
}

export type PublicationIntegration = IntegrationData & { provider: 'cloudflare' | 'laravel-cloud' };

export class PublicationSecrets {
  public constructor(
    private readonly client: Client,
    private readonly path: string
  ) {}

  /** Initialize a missing production application key without returning its value. */
  public async initializeApplicationKey(): Promise<PublicationApplicationKey> {
    return (await this.client.post<PublicationApplicationKey>(`${this.path}/application-key`, {})).data;
  }

  public async list(): Promise<NotebookSecretData[]> {
    return (await this.client.get<NotebookSecretData[]>(this.path)).data;
  }

  public async set(name: string, value: string): Promise<NotebookSecretData> {
    return (await this.client.post<NotebookSecretData>(this.path, { name, value })).data;
  }

  public async setMany(secrets: PublicationSecretInput[]): Promise<NotebookSecretData[]> {
    return (
      await this.client.post<NotebookSecretData[]>(this.path, {
        secrets: secrets.map(({ name, value, managed }) => ({ name, value, managed })),
      })
    ).data;
  }

  public async delete(name: string): Promise<void> {
    await this.client.delete(`${this.path}/${encodeURIComponent(name)}`);
  }
}

export class PublicationIntegrations {
  public constructor(
    private readonly client: Client,
    private readonly path: string
  ) {}

  public async list(): Promise<PublicationIntegration[]> {
    return (await this.client.get<PublicationIntegration[]>(this.path)).data;
  }

  /** Select an account connection for this project, replacing the same provider's previous selection. */
  public async bind(integration: string): Promise<PublicationIntegration> {
    return (await this.client.put<PublicationIntegration>(this.path, { integration })).data;
  }

  public async detach(provider: PublicationIntegration['provider']): Promise<void> {
    await this.client.delete(`${this.path}/${provider}`);
  }
}
