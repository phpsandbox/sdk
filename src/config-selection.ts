import type { Client, NotebookInstance } from './index.js';
import type { ConfigSelection } from './config.js';

export async function inventory<T extends ConfigSelection>(client: Client, data: NotebookInstance['data'], options: T) {
  const repos = data.projectId ? await client.projects.repositories(data.projectId, data.id) : [];
  const include = repos.filter((repo) => repo.present === true).map((repo) => repo.directory);
  const pending = repos.filter(
    (repo) => (!options.directory || repo.directory === options.directory) && (repo.present === false || repo.setupPending)
  );
  const selection = !options.directory && include.length ? { ...options, include } : options;
  return { selection, pending };
}

// A tracked checkout can be present without having applied its first configuration.
export async function configSelection<T extends ConfigSelection>(client: Client, data: NotebookInstance['data'], options: T) {
  if (options.directory || !data.projectId) {
    return options;
  }
  return (await inventory(client, data, options)).selection;
}
