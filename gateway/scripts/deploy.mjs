// #1132: the Workers Builds deploy command. `node scripts/deploy.mjs [wrangler deploy args]`.
// Skips the deploy when a newer commit already exists on the branch, so two quick pushes cannot end with the older
// build overwriting the newer one. Otherwise runs `wrangler deploy` with the commit as GIT_COMMIT and as the version tag.
// Local wrangler only: no --remote, no secrets. Uncertain checks deploy (fail open).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;

export function planDeploy({ env, branchHead, args = [] }) {
  const commit = (env.WORKERS_CI_COMMIT_SHA ?? '').trim().toLowerCase();
  if (!SHA.test(commit)) return { action: 'deploy', args, commit: '' };
  if (SHA.test(branchHead ?? '') && branchHead !== commit) return { action: 'skip', reason: `branch head is ${branchHead.slice(0, 7)}, this build is ${commit.slice(0, 7)}` };
  return { action: 'deploy', commit, args: ['--var', `GIT_COMMIT:${commit}`, '--tag', commit, ...args] };
}

function remoteHead(branch) {
  if (!branch) return undefined;
  try {
    const out = execFileSync('git', ['ls-remote', 'origin', `refs/heads/${branch}`], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\s/)[0].toLowerCase() || undefined;
  } catch { return undefined; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const plan = planDeploy({ env: process.env, branchHead: remoteHead(process.env.WORKERS_CI_BRANCH), args: process.argv.slice(2) });
  if (plan.action === 'skip') {
    console.log(`Skipping deploy: ${plan.reason}. A newer build deploys instead.`);
    process.exit(0);
  }
  const isStaging = plan.args.some((arg, i) => arg === 'staging' && plan.args[i - 1] === '--env')
    || plan.args.some(arg => arg === '--env=staging');
  const renderScript = fileURLToPath(new URL('../../scripts/render-wrangler.mjs', import.meta.url));
  execFileSync(process.execPath, [renderScript, 'gateway', '--if-missing', '--env', isStaging ? 'staging' : 'production'], { stdio: 'inherit' });
  execFileSync('npx', ['wrangler', 'deploy', ...plan.args], { stdio: 'inherit' });
}
