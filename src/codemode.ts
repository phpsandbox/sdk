import { z } from 'zod';
import type { NotebookInstance } from './index.js';
export { createPHPSandboxCodeMode, forwardPHPSandboxRequest, type PHPSandboxOutboundOptions } from './codemode/sdk.js';

const path = z.string().min(1);
const readArguments = z.tuple([path]);
const writeArguments = z.tuple([path, z.string()]);
const execArguments = z.tuple([z.string().min(1), z.array(z.string()).optional()]);

/** A Code Mode tool provider bound to one authenticated notebook. */
export function createPHPSandboxProvider(notebook: NotebookInstance) {
  return {
    name: 'sandbox',
    types: `declare const sandbox: {
  /** Read a UTF-8 file in this notebook. */
  readText(path: string): Promise<string>;
  /** Create or overwrite a UTF-8 file in this notebook. */
  writeText(path: string, contents: string): Promise<void>;
  /** Run an executable with literal arguments. A nonzero exit code is returned in the result. */
  exec(command: string, args?: string[]): Promise<{ stdout: string; stderr: string; output: string; exitCode: number }>;
};`,
    tools: {
      readText: {
        async execute(...input: unknown[]) {
          const [filePath] = readArguments.parse(input);
          return notebook.files.readText(filePath);
        },
      },
      writeText: {
        async execute(...input: unknown[]) {
          const [filePath, contents] = writeArguments.parse(input);
          await notebook.files.write(filePath, contents);
        },
      },
      exec: {
        async execute(...input: unknown[]) {
          const [command, args = []] = execArguments.parse(input);
          return notebook.exec([command, ...args]);
        },
      },
    },
  };
}
