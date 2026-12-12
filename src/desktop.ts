import type { Action, NotebookInstance } from './index.js';
import { TransportError } from './errors/index.js';

export interface NotebookDesktopState {
  control: 'stopped' | 'owner';
  revision: string;
}

export interface NotebookDesktopViewer extends NotebookDesktopState {
  viewerUrl: string;
}

type DesktopControl = { control: 'start-direct' | 'stop' } | { control: 'view'; viewerOrigin: string; keepViewer: true };

export interface DesktopActions {
  'desktop.invoke': Action<{ control?: DesktopControl }, NotebookDesktopState & { viewerUrl?: string }>;
}

export default class Desktop {
  constructor(private readonly notebook: NotebookInstance) {}

  public status() {
    return this.notebook.invoke('desktop.invoke', {});
  }

  public start() {
    return this.notebook.invoke('desktop.invoke', { control: { control: 'start-direct' } });
  }

  public async view(viewerOrigin: string): Promise<NotebookDesktopViewer> {
    const { viewerUrl, ...state } = await this.notebook.invoke('desktop.invoke', {
      control: { control: 'view', viewerOrigin, keepViewer: true },
    });
    if (!viewerUrl) {
      throw new TransportError('Desktop did not return a viewer URL.', 'InvalidResponse');
    }

    return { ...state, viewerUrl };
  }

  public stop() {
    return this.notebook.invoke('desktop.invoke', { control: { control: 'stop' } });
  }
}
