import { PublicationSecrets, PublicationIntegrations } from './inputs.js';
import type { Client } from '../index.js';
import { RemoteError } from '../errors/index.js';
import { PublicationInstance } from './instance.js';
import { PublicationRun } from './run.js';
import { PublicationResources } from './resources.js';
import type {
  PublicationProjectConfiguration,
  PublicationConfigurationUpdate,
  PublicationApplicationPlan,
  PublicationApplicationPlanInput,
  PublicationApplicationPublishInput,
  PublicationApplicationPublishResult,
  PublicationApplicationData,
  PublicationData,
  PublicationProviderName,
  PublicationReadiness,
  PublicationSourceRevision,
  PublicationResourceCatalog,
} from './types.js';

export class ProjectPublication {
  public readonly secrets: PublicationSecrets;
  public readonly integrations: PublicationIntegrations;
  public readonly resources: PublicationResources;
  public constructor(
    private readonly projectId: string,
    private readonly client: Client
  ) {
    this.secrets = new PublicationSecrets(client, `${this.path}/publication/secrets`);
    this.integrations = new PublicationIntegrations(client, `${this.path}/publication/integrations`);
    this.resources = new PublicationResources(client, `${this.path}/publication/resources`);
  }

  private get path(): string {
    return `/projects/${encodeURIComponent(this.projectId)}`;
  }

  public async current(): Promise<PublicationInstance | null> {
    try {
      const response = await this.client.get<PublicationData>(`${this.path}/publication`);
      return new PublicationInstance(response.data, this.client);
    } catch (error) {
      if (RemoteError.is(error) && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  public async readiness(): Promise<PublicationReadiness> {
    return (await this.client.get<PublicationReadiness>(`${this.path}/publication/readiness`)).data;
  }

  /** Inspect saved configuration and the actual inventory, including removed and legacy apps. */
  public async configuration(): Promise<PublicationProjectConfiguration> {
    return (await this.client.get<PublicationProjectConfiguration>(`${this.path}/publication/configuration`)).data;
  }

  /** Explicit operations preserve omitted apps. Removals never stop deployments or delete resource data. */
  public async updateConfiguration(input: PublicationConfigurationUpdate): Promise<PublicationProjectConfiguration> {
    return (await this.client.patch<PublicationProjectConfiguration>(`${this.path}/publication/configuration`, input)).data;
  }

  /** Save the current accepted project source without starting a deployment. */
  public async captureRevision(): Promise<PublicationSourceRevision> {
    return (await this.client.post<PublicationSourceRevision>(`${this.path}/publication/revisions`, {})).data;
  }

  /** Up to 100 distinct source revisions, newest first. */
  public async revisions(): Promise<PublicationSourceRevision[]> {
    return (await this.client.get<PublicationSourceRevision[]>(`${this.path}/publication/revisions`)).data;
  }

  /** Review all or selected configured apps at an exact saved revision. */
  public async prepare(input: PublicationApplicationPlanInput): Promise<PublicationApplicationPlan> {
    const choices = [input.sourceRevisionId, input.commit, input.sourceSandboxId].filter((value) => value !== undefined);
    if (choices.length > 1) {
      throw new Error('Choose a sandbox, a commit or a saved revision.');
    }
    return (await this.client.post<PublicationApplicationPlan>(`${this.path}/publication/plan`, input)).data;
  }

  /** Publish the exact app selection in a server-owned review. */
  public async publish(input: PublicationApplicationPublishInput): Promise<PublicationApplicationPublishResult> {
    const application = (await this.client.post<PublicationApplicationPublishResult>(`${this.path}/publication`, input)).data;
    if (!('confirmationRequired' in application)) {
      this.startApplicationRuns(application);
    }
    return application;
  }

  public async application(applicationId: string): Promise<PublicationApplicationData> {
    return (
      await this.client.get<PublicationApplicationData>(
        `${this.path}/publication/application/${encodeURIComponent(applicationId)}`
      )
    ).data;
  }

  /** Retry failed apps and pending route attachments while preserving running releases. */
  public async retryApplication(applicationId: string): Promise<PublicationApplicationData> {
    const application = (
      await this.client.post<PublicationApplicationData>(
        `${this.path}/publication/application/${encodeURIComponent(applicationId)}/retry`,
        {}
      )
    ).data;
    this.startApplicationRuns(application);
    return application;
  }

  public async destroyApplication(applicationId: string, options: { deleteResources?: boolean } = {}): Promise<void> {
    const query = options.deleteResources ? '?deleteResources=1' : '';
    await this.client.delete(`${this.path}/publication/application/${encodeURIComponent(applicationId)}${query}`);
  }

  private startApplicationRuns(application: PublicationApplicationData): void {
    for (const app of application.apps) {
      if (!(application.selectedAppIds ?? []).includes(app.appId)) {
        continue;
      }
      if (!['pending', 'queued', 'building', 'deploying'].includes(app.publication.status)) {
        continue;
      }
      new PublicationRun(new PublicationInstance(app.publication, this.client), this.client).start();
    }
  }

  public catalog(provider: 'laravel-cloud' | 'cloudflare-containers'): Promise<PublicationResourceCatalog>;
  public catalog(provider: 'ssh-server', serverId: string): Promise<PublicationResourceCatalog>;
  public async catalog(provider: PublicationProviderName, serverId?: string): Promise<PublicationResourceCatalog> {
    const query = new URLSearchParams({ provider });
    if (serverId !== undefined) {
      query.set('serverId', serverId);
    }
    return (await this.client.get<PublicationResourceCatalog>(`${this.path}/publication/catalog?${query}`)).data;
  }
}
