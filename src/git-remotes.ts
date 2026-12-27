import type { NotebookInstance } from './index.js';

const githubName = /^[a-zA-Z0-9][a-zA-Z0-9_-]*\/[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;

export function remoteUrl(repository: string) {
  if (githubName.test(repository)) {
    return 'https://github.com/' + repository.replace(/\.git$/, '') + '.git';
  }
  const url = URL.canParse(repository) ? new URL(repository) : undefined;
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.password ||
    url.username ||
    url.search ||
    url.hash ||
    url.pathname === '/' ||
    repository.includes('\\')
  ) {
    throw new Error('Use owner/repo or a credential-free HTTPS repository URL.');
  }
  return url.href;
}

// Pass every user input as an argument. Native Git and gh share the sandbox network policy.
export async function runGitOperation(sandbox: NotebookInstance, script: string, args: string[]) {
  const result = await sandbox.exec(
    'bash',
    ['-ec', 'export GIT_TERMINAL_PROMPT=0 GH_PROMPT_DISABLED=1\n' + script, 'git-operation', ...args],
    { cwd: '/var/www' }
  );
  if (result.exitCode !== 0) {
    const message = result.stderr.split('\n').find((line) => line.startsWith('checkout: '));
    throw new Error(message ?? 'Git operation failed. Check repository access, branch and working tree.');
  }
  return result.stdout.trim();
}

// The command transport requires every supplied argument to be nonempty.
export function branchArgument(branch?: string) {
  return branch ? [branch] : [];
}

export const cloneRepository = `
test ! -e "$1" && test ! -L "$1" || { echo "checkout: Directory already exists." >&2; exit 1; }
args=()
if [ -n "\${3:-}" ]; then
 git check-ref-format --branch "$3" >/dev/null
 args+=(--branch "$3")
fi
git clone --quiet "\${args[@]}" -- "$2" "$1"
`;

const checkout = `
test -d "$1" && test ! -L "$1" && test -d "$1/.git" && test ! -L "$1/.git" || { echo "checkout: Select an independent Git checkout." >&2; exit 1; }
cd -- "$1"
`;
const branch = `
current=$(git symbolic-ref --quiet --short HEAD)
branch=\${3:-}
if [ -z "$branch" ]; then
 branch=$(git config --get "branch.$current.merge" || true)
 branch=\${branch#refs/heads/}
 branch=\${branch:-$current}
fi
git check-ref-format --branch "$branch" >/dev/null
`;

export const transfer =
  checkout +
  branch +
  `
git remote get-url origin >/dev/null
if [ "$2" = push ]; then
 git push --quiet origin "HEAD:refs/heads/$branch"
else
 test -z "$(git status --porcelain)" || { echo "checkout: Commit or stash local edits before pulling." >&2; exit 1; }
 git pull --quiet --ff-only origin "refs/heads/$branch"
fi
git rev-parse HEAD
`;

export const linkRepository =
  checkout +
  branch +
  `
if git remote get-url origin >/dev/null 2>&1 && [ "$(git remote get-url origin)" != "$2" ]; then
 echo "checkout: Unlink the existing origin first." >&2; exit 1
fi
tip=$(git ls-remote --heads "$2" "refs/heads/$branch")
tip=\${tip%%[[:space:]]*}
state=missing
if [ -n "$tip" ]; then
 head=$(git rev-parse HEAD)
 if [ "$tip" = "$head" ]; then state=equal
 else
   # Compare an unseen branch in an isolated object store. Never change the working
   # tree, remote-tracking refs or FETCH_HEAD while inspecting history.
   state=$(
     if ! git cat-file -e "$tip" 2>/dev/null; then
       tmp=$(mktemp -d)
       trap 'rm -rf -- "$tmp"' EXIT
       export GIT_ALTERNATE_OBJECT_DIRECTORIES="$(git rev-parse --path-format=absolute --git-path objects)"
       git init --quiet --bare "$tmp"
       cd "$tmp"
       git fetch --quiet --no-tags --no-write-fetch-head --filter=tree:0 "$2" "refs/heads/$branch"
       git cat-file -e "$tip" || exit 1
     fi
     if git merge-base --is-ancestor "$tip" "$head"; then echo ahead
     elif git merge-base --is-ancestor "$head" "$tip"; then echo behind
     else echo diverged; fi
   )
 fi
fi
git remote get-url origin >/dev/null 2>&1 || git remote add origin "$2"
git config --local helfer.unlinked false
git config "branch.$current.remote" origin
git config "branch.$current.merge" "refs/heads/$branch"
printf '%s\\n%s\\n' "$branch" "$state"
`;
export const unlinkRepository =
  checkout +
  `git remote remove origin
git config --local helfer.unlinked true`;

export async function exportRepository(
  sandbox: NotebookInstance,
  directory: string,
  repository: string,
  options: { branch?: string; public?: boolean }
) {
  if (!githubName.test(repository)) {
    throw new Error('Choose a new GitHub repository as owner/repo.');
  }
  const url = remoteUrl(repository);
  const ref = await runGitOperation(
    sandbox,
    `
test -d "$1" && test ! -L "$1" && test ! -L "$1/.git" || { echo "checkout: Choose an existing directory." >&2; exit 1; }
cd -- "$1"
if [ -d .git ] && git remote get-url origin >/dev/null 2>&1; then
 echo "checkout: Unlink the existing origin first." >&2; exit 1
fi
branch=\${5:-}
if [ -z "$branch" ] && [ -d .git ]; then branch=$(git symbolic-ref --quiet --short HEAD); fi
branch=\${branch:-main}
git check-ref-format --branch "$branch" >/dev/null
if [ -d .git ] && git ls-files --cached | grep -Eq '(^|/)(\\.env|database\\.sqlite)$'; then
 echo "checkout: Remove tracked local environment files before exporting." >&2; exit 1
fi
gh repo create "$2" "$3" >/dev/null
if [ ! -d .git ]; then git init --quiet -b "$branch"; fi
git remote add origin "$4"
git config --local helfer.unlinked false
if ! git rev-parse --verify HEAD >/dev/null 2>&1 || [ -n "$(git status --porcelain)" ]; then
 git add -A -- . ':!.env' ':!**/.env' ':!database.sqlite' ':!**/database.sqlite'
 git -c user.name=Sandbox -c user.email=export@example.invalid commit --quiet --allow-empty -m 'Export project [skip ci]'
fi
git push --quiet --set-upstream origin "HEAD:refs/heads/$branch"
git rev-parse HEAD
`,
    [directory, repository, options.public ? '--public' : '--private', url, ...branchArgument(options.branch)]
  );
  return { repository, ref, url };
}
