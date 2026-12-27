import type { NextStep } from './environment.js';
import {
  runGitOperation,
  branchArgument,
  cloneRepository,
  remoteUrl,
  linkRepository,
  unlinkRepository,
  exportRepository,
  transfer,
} from './git-remotes.js';
import type { Client } from './index.js';
import { Action, NotebookInstance } from './index.js';

export interface GitLog {
  hash: string;
  message: string;
  author: string;
  date: string;
}

export interface GitRef {
  ref: string;
}

export interface GitStatus {
  origin?: string;
  repositories?: Array<GitStatus & { directory: string }>;
  initialized: boolean;
  clean: boolean;
  branch: string;
  ref: string;
}

export type GitReviewFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked';

export interface GitReviewFile {
  path: string;
  oldPath?: string;
  status: GitReviewFileStatus;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
}

export interface GitReview extends GitStatus {
  repositories?: Array<GitReview & { directory: string }>;
  files: GitReviewFile[];
  stagedPatch: string;
  unstagedPatch: string;
  patch: string;
  stagedStat: string;
  unstagedStat: string;
}

export interface GitIndexInput {
  path?: string;
  paths?: string[];
  all?: boolean;
}

export interface GitRevertInput extends GitIndexInput {
  staged?: boolean;
}

export interface GitCredentials {
  url: string;
  username: string;
  password: string;
  token: string;
  abilities: string[];
  expiresAt: string;
}

export type GitProvider = 'github' | (string & {});

export type GitSyncDirection = 'pull' | 'push' | 'both';

export interface GitSyncAuthor {
  name: string;
  email: string;
}

export interface GitTargetConfiguration {
  provider: GitProvider;
  repository: string;
  author: GitSyncAuthor;
  branch?: string;
  setDefault?: boolean;
}

export interface GitSyncExistingTargetInput {
  direction?: GitSyncDirection;
  author?: GitSyncAuthor;
  force?: boolean;
}

export interface GitTargetData {
  id: string;
  provider: GitProvider;
  repository: string;
  url: string | null;
  branch: string;
  default: boolean;
  lastCommitSha: string | null;
  lastSyncedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export type GitTargetReference = string | GitTarget;

export interface GitCheckoutResult extends GitRef {
  branch: string;
  created: boolean;
}

export interface GitChangedFile {
  path: string;
  oldPath?: string;
  status: string;
}

export interface GitConflict {
  file: string;
  type: string;
  status: string;
  markers?: number;
}

type GitRemoteSource =
  | { url: string; notebookId?: never; target?: never }
  | { notebookId: string; url?: never; target?: never }
  | { target: string; url?: never; notebookId?: never };

export type GitDiffInput = GitRemoteSource & {
  token?: string;
  ref?: string;
  base?: string;
  patch?: boolean;
};

export interface GitDiffPreview {
  status: 'ready' | 'unrelated';
  message?: string;
  baseRef: string;
  targetRef: string;
  mergeBase?: string;
  files: GitChangedFile[];
  patch: string;
  stat: string;
  ahead: number;
  behind: number;
}

export type GitMergeInput = GitRemoteSource & {
  token?: string;
  ref?: string;
  expectedBaseRef?: string;
  /** Apply only changes after this source checkpoint, using three-way conflict detection. Requires runtime baselineRef support. */
  baselineRef?: string;
  author?: string;
  message?: string;
};

export type GitMergeResult =
  | {
      status: 'merged';
      /** Confirms that the runtime applied the requested baseline delta. */
      baselineRef?: string;
      message: string;
      baseRef: string;
      targetRef: string;
      ref: string;
    }
  | {
      status: 'conflict';
      baselineRef?: string;
      message: string;
      baseRef: string;
      targetRef: string;
      conflicts: GitConflict[];
    }
  | {
      status: 'base_changed';
      message: string;
      expectedBaseRef: string;
      baseRef: string;
    }
  | {
      status: 'up_to_date' | 'unrelated';
      baselineRef?: string;
      message: string;
      baseRef: string;
      targetRef: string;
      ref?: string;
    };

export interface GitConflictsResult {
  hasConflicts: boolean;
  conflicts: GitConflict[];
}

export type GitResolveInput =
  | { action: 'abort'; author?: string; message?: string }
  | { action: 'continue'; author: string; message?: string };

export interface GitResolveResult {
  ref?: string;
  message: string;
}

type GitAction<Input, Output> = Action<Input & { directory?: string }, Output>;

export interface GitActions {
  'git.checkpoint': GitAction<{ author: string; message: string; branch: string; allowEmpty?: boolean }, GitRef>;
  'git.checkout': GitAction<{ branch: string; create?: boolean }, GitCheckoutResult>;
  'git.log': GitAction<{ ref: string }, GitLog[]>;
  'git.sync': GitAction<
    { url: string; author: string; ref: string; token?: string; direction?: 'pull' | 'push' | 'both'; force?: boolean },
    GitRef
  >;
  'git.diff': GitAction<GitDiffInput, GitDiffPreview>;
  'git.merge': GitAction<GitMergeInput, GitMergeResult>;
  'git.conflicts': GitAction<object, GitConflictsResult>;
  'git.resolve': GitAction<GitResolveInput, GitResolveResult>;
  'git.review': GitAction<object, GitReview>;
  'git.stage': GitAction<GitIndexInput, GitReview>;
  'git.unstage': GitAction<GitIndexInput, GitReview>;
  'git.revert': GitAction<GitRevertInput, GitReview>;
  'git.restore': GitAction<{ ref: string }, GitRef>;
  'git.status': GitAction<object, GitStatus>;
}

class GitCheckout {
  constructor(
    protected okra: NotebookInstance,
    private readonly scope: { directory?: string },
    public readonly nextSteps?: NextStep[]
  ) {}

  public get directory() {
    return this.scope.directory ?? '.';
  }

  private async destination() {
    if (this.scope.directory) {
      return this.scope.directory;
    }
    const status = await this.status();
    if ((status.repositories?.length ?? 0) > 1) {
      throw new Error('Choose a directory for this operation.');
    }
    return status.repositories?.[0]?.directory ?? '.';
  }
  private async target() {
    if (!this.okra.data.projectId || this.scope.directory) {
      return this.scope;
    }
    return { directory: await this.destination() };
  }

  public async link(repository: string, options: { branch?: string } = {}) {
    const url = remoteUrl(repository);
    const [branch, state] = (
      await runGitOperation(this.okra, linkRepository, [await this.destination(), url, ...branchArgument(options.branch)])
    ).split('\n');
    if (!branch || !state) {
      throw new Error('Could not verify the remote branch.');
    }
    return { url, branch, state };
  }

  public async unlink() {
    await runGitOperation(this.okra, unlinkRepository, [await this.destination()]);
  }
  public async push(options: { branch?: string } = {}): Promise<GitRef> {
    return {
      ref: await runGitOperation(this.okra, transfer, [await this.destination(), 'push', ...branchArgument(options.branch)]),
    };
  }
  public async pull(options: { branch?: string } = {}): Promise<GitRef> {
    return {
      ref: await runGitOperation(this.okra, transfer, [await this.destination(), 'pull', ...branchArgument(options.branch)]),
    };
  }
  public async exportToGitHub(repository: string, options: { branch?: string; public?: boolean } = {}) {
    return exportRepository(this.okra, await this.destination(), repository, options);
  }

  public async checkpoint(author: string, message: string, branch = 'main', allowEmpty = false) {
    return this.okra.invoke('git.checkpoint', { ...(await this.target()), author, message, branch, allowEmpty });
  }

  public async checkout(branch: string, create = true) {
    return this.okra.invoke('git.checkout', { ...(await this.target()), branch, create });
  }

  public async log(ref: string = 'main') {
    return this.okra.invoke('git.log', { ...(await this.target()), ref });
  }

  public async diff(input: GitDiffInput) {
    return this.okra.invoke('git.diff', { ...this.normalizeRemoteInput(input), ...(await this.target()) });
  }

  public async merge(input: GitMergeInput) {
    return this.okra.invoke('git.merge', { ...this.normalizeRemoteInput(input), ...(await this.target()) });
  }

  public async conflicts() {
    return this.okra.invoke('git.conflicts', { ...(await this.target()) });
  }

  public async abortMerge() {
    return this.okra.invoke('git.resolve', { ...(await this.target()), action: 'abort' });
  }

  public async continueMerge(author: string, message?: string) {
    return this.okra.invoke('git.resolve', { ...(await this.target()), action: 'continue', author, message });
  }

  public review() {
    return this.okra.invoke('git.review', { ...this.scope });
  }

  public async stage(input: GitIndexInput = { all: true }) {
    return this.okra.invoke('git.stage', { ...input, ...(await this.target()) });
  }

  public async unstage(input: GitIndexInput = { all: true }) {
    return this.okra.invoke('git.unstage', { ...input, ...(await this.target()) });
  }

  public async revert(input: GitRevertInput) {
    return this.okra.invoke('git.revert', { ...input, ...(await this.target()) });
  }

  public async restore(ref: string) {
    return this.okra.invoke('git.restore', { ...(await this.target()), ref });
  }

  public status() {
    return this.okra.invoke('git.status', { ...this.scope });
  }

  private normalizeRemoteInput<T extends { notebookId?: string; target?: string; url?: string }>(input: T): T {
    if (input.notebookId === undefined) {
      return input;
    }

    const notebookId = input.notebookId.trim();
    if (!notebookId) {
      throw new Error("'notebookId' cannot be empty.");
    }

    if (input.url?.trim()) {
      throw new Error("Pass either 'url' or 'notebookId', not both.");
    }

    if (input.target?.trim()) {
      throw new Error("Pass either 'target' or 'notebookId', not both.");
    }

    const { notebookId: _notebookId, ...payload } = input;

    return {
      ...payload,
      url: this.gitUrlForNotebook(notebookId),
    } as T;
  }

  private gitUrlForNotebook(notebookId: string): string {
    const url = new URL(this.okra.data.gitUrl);
    url.username = '';
    url.password = '';
    url.pathname = `/${encodeURIComponent(notebookId)}.git`;
    url.search = '';
    url.hash = '';

    return url.toString();
  }
}

export default class Git extends GitCheckout {
  public readonly targets: GitTargetApi;

  constructor(
    okra: NotebookInstance,
    private readonly client: Client
  ) {
    super(okra, {});
    this.targets = new GitTargetApi(okra.data.id, client);
  }

  public async repositories() {
    const status = await this.status();
    return status.repositories ?? (status.initialized ? [{ ...status, directory: '.' }] : []);
  }

  public async clone(
    repository: string,
    options: { directory?: string; branch?: string; up?: boolean } = {}
  ): Promise<GitCheckout> {
    const url = remoteUrl(repository);
    const directory = options.directory ?? url.slice(url.lastIndexOf('/') + 1).replace(/\.git$/, '');
    const checkout = this.inDirectory(directory);
    await runGitOperation(this.okra, cloneRepository, [directory, url, ...branchArgument(options.branch)]);
    if (!options.up) {
      return checkout;
    }
    const result = await this.okra.config.apply({ prepare: [directory] });
    return new GitCheckout(this.okra, { directory }, result.nextSteps);
  }

  public inDirectory(directory: string): GitCheckout {
    if (directory !== '.' && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(directory)) {
      throw new Error('Choose a single checkout directory under the workspace root.');
    }
    return new GitCheckout(this.okra, { directory });
  }

  public async credentials(): Promise<GitCredentials> {
    const response = await this.client.post<GitCredentials>(`/notebook/${this.okra.data.id}/git/credentials`);

    return response.data;
  }
}

export class GitTargetApi {
  public constructor(
    private readonly notebookId: string,
    private readonly client: Client
  ) {}

  public async create(input: GitTargetConfiguration): Promise<GitTarget> {
    const response = await this.client.post<GitTargetData>(
      `/notebook/${this.notebookId}/git/targets`,
      omitUndefined({ ...input })
    );

    return new GitTarget(response.data, this.notebookId, this.client);
  }

  public async list(): Promise<GitTarget[]> {
    const response = await this.client.get<GitTargetData[]>(`/notebook/${this.notebookId}/git/targets`);

    return response.data.map((target) => new GitTarget(target, this.notebookId, this.client));
  }

  public async get(target: GitTargetReference): Promise<GitTarget> {
    const response = await this.client.get<GitTargetData>(
      `/notebook/${this.notebookId}/git/targets/${encodeURIComponent(gitTargetId(target))}`
    );

    return new GitTarget(response.data, this.notebookId, this.client);
  }
}

export class GitTarget {
  public constructor(
    public readonly data: GitTargetData,
    private readonly notebookId: string,
    private readonly client: Client
  ) {}

  public get id(): string {
    return this.data.id;
  }

  public async sync(input: GitSyncExistingTargetInput = {}): Promise<GitTarget> {
    const response = await this.client.post<GitTargetData>(
      `/notebook/${this.notebookId}/git/targets/${encodeURIComponent(this.id)}/sync`,
      omitUndefined({ ...input })
    );

    return new GitTarget(response.data, this.notebookId, this.client);
  }
}

function gitTargetId(target: GitTargetReference): string {
  return typeof target === 'string' ? target : target.id;
}

function omitUndefined<T extends Record<string, unknown>>(input: T): T {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as T;
}
