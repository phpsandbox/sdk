import { describe, expect, it, vi } from 'vitest';
import { createPHPSandboxProvider } from '@phpsandbox/sdk/codemode';
import { PHPSandbox } from '@phpsandbox/sdk';

function openNotebook(id: string) {
  return PHPSandbox.rest('test-token').notebook.open({
    id,
    runtimeUrl: `wss://runtime.example/n/${id}?ticket=test-ticket`,
    gitUrl: `https://git.example/${id}.git`,
  });
}

describe('Code Mode notebook provider', () => {
  it('keeps file operations bound to the selected notebook, including empty writes', async () => {
    const first = openNotebook('first');
    const second = openNotebook('second');
    const write = vi.spyOn(first.files, 'write').mockResolvedValue();
    vi.spyOn(first.files, 'readText').mockResolvedValue('');
    vi.spyOn(second.files, 'readText').mockResolvedValue('second notebook');

    const firstProvider = createPHPSandboxProvider(first);
    const secondProvider = createPHPSandboxProvider(second);
    await firstProvider.tools.writeText.execute('hello.txt', '');
    expect(write).toHaveBeenCalledWith('hello.txt', '');
    await expect(firstProvider.tools.readText.execute('hello.txt')).resolves.toBe('');
    await expect(secondProvider.tools.readText.execute('hello.txt')).resolves.toBe('second notebook');
  });

  it('preserves literal arguments and nonzero command results', async () => {
    const notebook = openNotebook('commands');
    const result = { exitCode: 2, stdout: 'out', stderr: 'err', output: 'outerr' };
    const exec = vi.spyOn(notebook, 'exec').mockResolvedValue(result);
    const provider = createPHPSandboxProvider(notebook);

    await expect(provider.tools.exec.execute('php', ['two words', ''])).resolves.toBe(result);
    expect(exec).toHaveBeenCalledWith(['php', 'two words', '']);
    await provider.tools.exec.execute('pwd');
    expect(exec).toHaveBeenLastCalledWith(['pwd']);
  });

  it('rejects invalid arguments before calling the notebook and propagates notebook errors', async () => {
    const notebook = openNotebook('errors');
    const failure = new Error('File unavailable');
    const read = vi.spyOn(notebook.files, 'readText').mockRejectedValue(failure);
    const write = vi.spyOn(notebook.files, 'write');
    const exec = vi.spyOn(notebook, 'exec');
    const { tools } = createPHPSandboxProvider(notebook);

    await expect(tools.readText.execute({ path: 'file.txt' })).rejects.toThrow();
    await expect(tools.writeText.execute('file.txt')).rejects.toThrow();
    await expect(tools.exec.execute('php', [null])).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    await expect(tools.readText.execute('missing.txt')).rejects.toBe(failure);
  });
});
