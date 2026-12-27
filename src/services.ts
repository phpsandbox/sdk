import { type MutationResult, Action, Disposable, NotebookInstance } from './index.js';
import { nanoid } from 'nanoid';
import { once } from './utils/promise.js';

export type NotebookServiceKind = 'app' | 'web' | 'cache' | 'task';
export type NotebookServiceSource = 'built_in' | 'setup_task' | 'sidecar';
export type NotebookServiceState =
  | 'available'
  | 'running'
  | 'starting'
  | 'stopping'
  | 'backoff'
  | 'exited'
  | 'fatal'
  | 'stopped'
  | 'unknown';

export const notebookBuiltinServices = ['redis'] as const;
export type NotebookBuiltinServiceName = (typeof notebookBuiltinServices)[number];

export const notebookKnownServices = ['start', 'nginx', ...notebookBuiltinServices] as const;
export type NotebookKnownServiceName = (typeof notebookKnownServices)[number];
export type NotebookServiceName = NotebookKnownServiceName | (string & {});

export interface NotebookServiceStatus {
  name: string;
  displayName: string;
  kind: NotebookServiceKind;
  source: NotebookServiceSource;
  state: NotebookServiceState;
  description: string;
  running: boolean;
  pid: number | null;
  uptimeSeconds: number | null;
  requiredBy?: string[];
  override?: boolean;
  serviceName?: string;
  restartRequired?: boolean;
}

export interface ServiceLogEventData {
  'service.log': {
    name: string;
    output: string;
  };
}

type PrefixKey<K extends keyof ServiceLogEventData> = `${K}.${string}`;
type ServiceLogEventPattern = PrefixKey<keyof ServiceLogEventData>;
export type ServiceEvents = ServiceLogEventData & {
  [K in ServiceLogEventPattern]: ServiceLogEventData['service.log'];
};

export interface ServiceLogsInput {
  process?: boolean;
  name: NotebookServiceName;
  tail?: number;
  follow?: boolean;
  id?: string;
}

export type NotebookServiceCommand = string | string[];

export interface ServiceActions {
  'service.inspect': Action<{ processes?: boolean }, NotebookServiceStatus[]>;
  'service.manage': Action<
    { name: string; operation: 'start' | 'stop' | 'restart' | 'reset'; persist?: boolean; process?: boolean },
    MutationResult<NotebookServiceStatus>
  >;
  'service.list': Action<{}, NotebookServiceStatus[]>;
  'service.run': Action<
    { name: NotebookServiceName; command?: NotebookServiceCommand; persist?: boolean },
    NotebookServiceStatus
  >;
  'service.stop': Action<{ name: NotebookServiceName }, NotebookServiceStatus>;
  'service.logs': Action<ServiceLogsInput, { output: string } | { streaming: true; id: string }>;
  'service.stop-logs': Action<{ id: string }, boolean>;
}

export interface ServiceLogStreamOptions {
  tail?: number;
  follow: true;
  id?: string;
}

export interface ServiceLogOptions {
  tail?: number;
  follow?: false;
}

class ManagedPrograms {
  constructor(
    protected okra: NotebookInstance,
    private readonly process: boolean
  ) {}
  public list() {
    return this.okra.invoke('service.inspect', { processes: this.process });
  }
  protected manage(name: string, operation: 'start' | 'stop' | 'restart' | 'reset', options: { persist?: boolean } = {}) {
    return this.okra.invoke('service.manage', { name, operation, ...options, ...(this.process ? { process: true } : {}) });
  }
  public restart(name: string) {
    return this.manage(name, 'restart');
  }

  public logs(name: NotebookServiceName, options: ServiceLogStreamOptions): ReadableStream<string>;
  public logs(name: NotebookServiceName, options?: ServiceLogOptions): Promise<string>;
  public logs(
    name: NotebookServiceName,
    options: ServiceLogOptions | ServiceLogStreamOptions = {}
  ): Promise<string> | ReadableStream<string> {
    if (options.follow) {
      return this.followLogs(name, options);
    }

    return this.okra
      .invoke('service.logs', {
        name,
        tail: options.tail,
        ...(this.process ? { process: true } : {}),
      })
      .then((response) => {
        if (!('output' in response)) {
          throw new Error(`Unexpected service.logs response for ${name}`);
        }

        return response.output;
      });
  }

  private followLogs(name: NotebookServiceName, options: ServiceLogStreamOptions): ReadableStream<string> {
    const id = options.id || nanoid();
    const disposables = new Set<Disposable>();
    let controller: ReadableStreamDefaultController<string> | null = null;
    let closed = false;

    const dispose = () => {
      for (const disposable of disposables) {
        disposable.dispose();
      }

      disposables.clear();
    };

    const close = () => {
      if (closed) {
        return;
      }

      closed = true;
      dispose();

      if (controller) {
        try {
          controller.close();
        } catch {
          // Ignore close errors after cancellation.
        }
      }
    };

    const fail = (error: unknown) => {
      if (closed) {
        return;
      }

      closed = true;
      dispose();

      if (controller) {
        controller.error(error);
      }
    };

    const stop = once(() => {
      close();
      return this.okra.invoke('service.stop-logs', { id });
    });

    return new ReadableStream<string>({
      start: (_controller) => {
        controller = _controller;
        disposables.add(
          this.okra.listen(`service.log.${id}`, (data) => {
            controller?.enqueue(data.output);
          })
        );

        void this.okra
          .invoke('service.logs', {
            name,
            tail: options.tail,
            ...(this.process ? { process: true } : {}),
            follow: true,
            id,
          })
          .catch((error) => {
            fail(error);
          });
      },
      cancel: () => {
        return stop().then(() => undefined);
      },
    });
  }
}

export class Processes extends ManagedPrograms {
  constructor(notebook: NotebookInstance) {
    super(notebook, true);
  }
  public start(name: string) {
    return this.manage(name, 'start');
  }
  public stop(name: string) {
    return this.manage(name, 'stop');
  }
}

export default class Services extends ManagedPrograms {
  constructor(notebook: NotebookInstance) {
    super(notebook, false);
  }
  public start(name: string, options: { persist?: boolean } = {}) {
    return this.manage(name, 'start', options);
  }
  public reset(name: string) {
    return this.manage(name, 'reset');
  }
  public run(name: NotebookServiceName, command?: NotebookServiceCommand) {
    return this.okra.invoke('service.run', { name, command });
  }
  public stop(name: NotebookServiceName, options: { persist?: boolean }): Promise<MutationResult<NotebookServiceStatus>>;
  public stop(name: NotebookServiceName): Promise<NotebookServiceStatus>;
  public async stop(name: NotebookServiceName, options?: { persist?: boolean }) {
    if (options === undefined && !['redis', 'mysql', 'docker'].includes(name)) {
      return this.okra.invoke('service.stop', { name });
    }
    const result = await this.manage(name, 'stop', options);
    return options === undefined ? result.data : result;
  }
}
