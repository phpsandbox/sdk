import { inventory, configSelection } from './config-selection.js';
import { ProjectRepositories, type ProjectRepository } from './projects.js';
import type { NextStep, Client, MutationResult, Action, NotebookInstance } from './index.js';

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
  nextSteps?: NextStep[];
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
    private readonly client: Client
  ) {}

  public get(options: Required<ConfigSelection>): Promise<RepositoryConfig | ProjectConfig>;
  public get(options?: ConfigSelection): Promise<ProjectConfig>;
  public get(options: ConfigSelection = {}): Promise<ProjectConfig | RepositoryConfig> {
    return options.directory === undefined ? this.okra.invoke('config.get') : this.okra.invoke('config.get', options);
  }

  public async resolve(options: ConfigSelection = {}) {
    return this.okra.invoke('config.resolve', await configSelection(this.client, this.okra.data, options));
  }

  public async validate(options: ConfigSelection = {}) {
    return this.okra.invoke('config.validate', await configSelection(this.client, this.okra.data, options));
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
    const { pending, selection } = await inventory(this.client, this.okra.data, options);
    if (options.directory && pending.some((repo) => !repo.present)) {
      return this.checkoutPlan(pending);
    }
    const runtime = await this.okra.invoke('config.diff', selection);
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
    const { pending, selection } = options.prepare
      ? { pending: [], selection: options }
      : await inventory(this.client, this.okra.data, options);
    const invoke = () => this.okra.invoke('config.apply', selection, { timeout: 30 * 60_000 });
    if (!this.okra.data.projectId || !pending.length) {
      return invoke();
    }
    const repositories = new ProjectRepositories(this.client, {
      id: this.okra.data.projectId,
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
    if (Array.isArray(config.ports)) {
      const numbers = config.ports.flatMap((entry) => ('port' in entry ? [entry.port] : []));
      if (new Set(numbers).size !== numbers.length) {
        throw new Error('Declare each port number only once.');
      }
    }
    const stepOrder = config.up && typeof config.up === 'object' ? Object.keys(config.up) : [];
    return this.okra.invoke('config.update', { ...options, config, ...(stepOrder.length ? { stepOrder } : {}) });
  }

  public setPorts(ports: ConfigPortMapping[]) {
    return this.okra.invoke('config.set-ports', { ports });
  }
}
