import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloneRepository, linkRepository, unlinkRepository, transfer } from '../../src/git-remotes.js';
import { expect, it, vi } from 'vitest';
import { PHPSandbox } from '../../src/index.js';

async function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ data: { id: 'sandbox', runtimeUrl: 'https://runtime.example.test/?ticket=test' } })
  );
  const sandbox = await PHPSandbox.rest('example', 'https://api.example.test/v1', { fetch }).notebook.get('sandbox');
  const exec = vi.spyOn(sandbox, 'exec').mockResolvedValue({ stdout: '', stderr: '', output: '', exitCode: 0 });
  const apply = vi
    .spyOn(sandbox.config, 'apply')
    .mockResolvedValue({ data: { changes: [], directories: ['sdk'], restartRequired: false }, nextSteps: [] });
  return { sandbox, exec, apply };
}

it('selects HTTPS credentials by host and makes bootstrap opt in', async () => {
  const { sandbox, exec, apply } = await fixture();
  const checkout = await sandbox.git.clone('example/sdk');
  expect(checkout.directory).toBe('sdk');
  expect(exec.mock.calls[0]?.[1]).not.toContain('');
  expect(exec.mock.calls[0]?.[1]).toContain('https://github.com/example/sdk.git');
  expect(apply).not.toHaveBeenCalled();
  await sandbox.git.clone('https://gitlab.example.test/example/sdk.git', { directory: 'next', branch: 'develop', up: true });
  expect(exec.mock.calls[1]?.[1]).toContain('https://gitlab.example.test/example/sdk.git');
  expect(apply).toHaveBeenCalledWith({ prepare: ['next'] });
  sandbox.dispose();
});

it('omits absent branch arguments for link, pull, push and export', async () => {
  const { sandbox, exec } = await fixture();
  const api = sandbox.git.inDirectory('api');
  exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'main\nequal', output: '', stderr: '' });
  await api.link('example/api');
  await api.pull();
  await api.push();
  await api.exportToGitHub('example/new-api');
  expect(exec).toHaveBeenCalledTimes(4);
  for (const call of exec.mock.calls) {
    expect(call[1]).not.toContain('');
  }
  sandbox.dispose();
});

it('rejects credentials, local paths and checkout traversal before running Git', async () => {
  const { sandbox, exec } = await fixture();
  await expect(sandbox.git.clone('https://user:password@example.test/repo')).rejects.toThrow('HTTPS');
  await expect(sandbox.git.clone('../sdk')).rejects.toThrow();
  await expect(sandbox.git.clone('example/sdk', { directory: '../dir' })).rejects.toThrow();
  expect(exec).not.toHaveBeenCalled();
  sandbox.dispose();
});

it('clones the default branch and transfers commits only on explicit push and pull', ({ onTestFinished }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'git-operations-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const run = (script: string, ...args: string[]) =>
    execFileSync('bash', ['-ec', script, 'git-operation', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '--bare', '-q', '-b', 'release', 'upstream.git');
  git('clone', '-q', 'upstream.git', 'seed');
  const commit = (directory: string, message: string) => {
    writeFileSync(join(cwd, directory, 'file'), message);
    git('-C', directory, 'add', 'file');
    git(
      '-C',
      directory,
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=Tester',
      '-c',
      'user.email=test@example.org',
      'commit',
      '-qm',
      message + ' [skip ci]'
    );
    return git('-C', directory, 'rev-parse', 'HEAD');
  };
  const initial = commit('seed', 'first');
  git('-C', 'seed', 'push', '-q', 'origin', 'release');
  const remote = join(cwd, 'upstream.git');
  run(cloneRepository, 'api', remote);
  expect(git('-C', 'api', 'branch', '--show-current')).toBe('release');
  run(unlinkRepository, 'api');
  const second = commit('api', 'second');
  expect(run(linkRepository, 'api', remote, 'release')).toBe('release\nahead');
  expect(git('-C', 'upstream.git', 'rev-parse', 'HEAD')).toBe(initial);
  expect(run(transfer, 'api', 'push')).toBe(second);
  git('-C', 'seed', 'pull', '-q', '--ff-only');
  const third = commit('seed', 'third');
  git('-C', 'seed', 'push', '-q');
  expect(run(linkRepository, 'api', remote, 'release')).toBe('release\nbehind');
  expect(git('-C', 'api', 'rev-parse', 'HEAD')).toBe(second);
  expect(git('-C', 'api', 'rev-parse', 'origin/release')).toBe(second);
  run(cloneRepository, 'other', remote);
  commit('other', 'independent');
  commit('seed', 'fourth');
  git('-C', 'seed', 'push', '-q');
  expect(run(linkRepository, 'other', remote, 'release')).toBe('release\ndiverged');
  const latest = git('-C', 'seed', 'rev-parse', 'HEAD');
  expect(latest).not.toBe(third);
  expect(run(transfer, 'api', 'pull')).toBe(latest);
  expect(git('-C', 'api', 'rev-parse', 'HEAD')).toBe(latest);
});
