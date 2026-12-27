import { ProjectRepositories, type ProjectRepository } from './projects.js';
import type { Client, MutationResult, Action, NotebookInstance } from './index.js';

export interface ConfigPortMapping {
  localPort: number;
  externalPort?: number;
  primary?: boolean;
  exposeLocalhost?: boolean;
}

export interface RepositoryConfig {
  services?: string[] | undefined;
  env?: Record<string, string | boolean | number | { required: boolean; description?: string | undefined }> | undefined;
  up?: Record<string, string> | undefined;
  processes?: Record<string, string | { command: string; autostart?: boolean | undefined }> | undefined;
  ports?: Array<{ port: number; primary?: boolean | undefined }> | undefined;
}

export interface ProjectConfig {
  ports?: ConfigPortMapping[];
  [key: string]: unknown;
}

export interface ConfigSelection {
  directory?: string;
}
export interface ConfigPlan {
  directories: string[];
  changes: Array<{ directory: string; action: string; target: string }>;
  restartRequired: boolean;
}
export interface ApplyConfigOptions extends ConfigSelection {
  allowRestart?: boolean;
  prepare?: string[];
}

export interface MissingVariable {
  name: string;
  directory: string;
  description?: string;
}
export interface UpOutput extends Required<ConfigSelection> {
  name: string;
  output: string;
}
export interface UpResult extends UpOutput {
  exitCode: number;
}
export interface UpOptions extends ConfigSelection {
  onOutput?: (chunk: UpOutput) => void;
}
export type ConfigEvents = { [K in `config.output.${string}`]: UpOutput };
export interface ConfigActions {
  'config.up': Action<ConfigSelection & { name?: string; list?: boolean; id?: string }, UpResult[]>;
  'env.missing': Action<ConfigSelection, MissingVariable[]>;
  'ports.expose': Action<{ port: number; persist?: boolean }, MutationResult<ConfigPortMapping[]>>;
  'ports.unexpose': Action<{ port: number }, MutationResult<ConfigPortMapping[]>>;
  'ports.default': Action<{ port: number }, MutationResult<ConfigPortMapping[]>>;
  'config.get': Action<ConfigSelection, ProjectConfig>;
  'config.resolve': Action<ConfigSelection, ProjectConfig>;
  'config.validate': Action<ConfigSelection, { valid: boolean; missing: MissingVariable[] }>;
  'config.diff': Action<ConfigSelection, ConfigPlan>;
  'config.apply': Action<ApplyConfigOptions, MutationResult<ConfigPlan>>;
  'config.update': Action<
    ConfigSelection & { config: ProjectConfig | RepositoryConfig; stepOrder?: string[] },
    ProjectConfig | MutationResult<RepositoryConfig>
  >;
  'config.set-ports': Action<{ ports: ConfigPortMapping[] }, ProjectConfig>;
}

export default class Config {
  constructor(
    protected okra: NotebookInstance,
    private readonly project?: { client: Client; projectId: string }
  ) {}

  public get(options: Required<ConfigSelection>): Promise<RepositoryConfig | ProjectConfig>;
  public get(options?: ConfigSelection): Promise<ProjectConfig>;
  public get(options: ConfigSelection = {}): Promise<ProjectConfig | RepositoryConfig> {
    return options.directory === undefined ? this.okra.invoke('config.get') : this.okra.invoke('config.get', options);
  }

  public resolve(options: ConfigSelection = {}) {
    return this.okra.invoke('config.resolve', options);
  }

  public validate(options: ConfigSelection = {}) {
    return this.okra.invoke('config.validate', options);
  }

  private async pending(options: ConfigSelection) {
    if (!this.project) {
      return [];
    }
    const repos = await this.project.client.projects.repositories(this.project.projectId, this.okra.data.id);
    return repos.filter(
      (repo) => (!options.directory || repo.directory === options.directory) && (repo.present === false || repo.setupPending)
    );
  }

  private checkoutPlan(repos: ProjectRepository[]): ConfigPlan {
    return {
      directories: repos.map((repo) => repo.directory),
      restartRequired: false,
      changes: repos.map((repo) => ({
        directory: repo.directory,
        action: repo.present ? 'prepare_checkout' : 'clone_checkout',
        target: repo.repository,
      })),
    };
  }

  public async diff(options: ConfigSelection = {}): Promise<ConfigPlan> {
    const pending = await this.pending(options);
    if (options.directory && pending.some((repo) => !repo.present)) {
      return this.checkoutPlan(pending);
    }
    const runtime = await this.okra.invoke('config.diff', options);
    if (!pending.length) {
      return runtime;
    }
    const plan = this.checkoutPlan(pending);
    return {
      ...runtime,
      directories: [...new Set([...plan.directories, ...runtime.directories])],
      changes: [...plan.changes, ...runtime.changes],
    };
  }

  public async apply(options: ApplyConfigOptions = {}): Promise<MutationResult<ConfigPlan>> {
    const pending = options.prepare ? [] : await this.pending(options);
    const invoke = () => this.okra.invoke('config.apply', options, { timeout: 30 * 60_000 });
    if (!this.project || !pending.length) {
      return invoke();
    }
    const repositories = new ProjectRepositories(this.project.client, {
      id: this.project.projectId,
      sandboxId: this.okra.data.id,
    });
    const result = await repositories.addMany(
      pending.map(({ repository, directory, branch }) => ({ repository, directory, branch })),
      { up: true, allowRestart: options.allowRestart }
    );
    const plan = this.checkoutPlan(pending);
    if (result.nextSteps?.some((step) => step.required)) {
      plan.restartRequired = result.nextSteps.some((step) => step.action === 'restart_sandbox' || step.action === 'apply_config');
      return { data: plan, nextSteps: result.nextSteps };
    }
    const applied = await invoke();
    return {
      data: { ...applied.data, changes: [...plan.changes, ...applied.data.changes] },
      nextSteps: [...(result.nextSteps ?? []), ...(applied.nextSteps ?? [])],
    };
  }

  public update(config: ProjectConfig | RepositoryConfig): Promise<ProjectConfig>;
  public update(
    config: ProjectConfig | RepositoryConfig,
    options: Required<ConfigSelection>
  ): Promise<MutationResult<RepositoryConfig>>;
  public update(
    config: ProjectConfig | RepositoryConfig,
    options?: ConfigSelection
  ): Promise<ProjectConfig | MutationResult<RepositoryConfig>>;
  public update(config: ProjectConfig | RepositoryConfig, options: ConfigSelection = {}) {
    const stepOrder = config.up && typeof config.up === 'object' ? Object.keys(config.up) : [];
    return this.okra.invoke('config.update', { ...options, config, ...(stepOrder.length ? { stepOrder } : {}) });
  }

  public setPorts(ports: ConfigPortMapping[]) {
    return this.okra.invoke('config.set-ports', { ports });
  }
}
