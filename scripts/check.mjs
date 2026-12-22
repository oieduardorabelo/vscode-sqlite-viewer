// Every check that runs without VS Code. The pre-push hook and CI both use it.
import { spawn, spawnSync } from 'node:child_process';

const run = (name, command) =>
  new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, { shell: true });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      console.log(`${code === 0 ? '✔' : '✖'} ${name} (${seconds}s)`);
      if (code !== 0) console.error(output);
      resolve(code === 0);
    });
  });

const hasActionlint = spawnSync('actionlint', ['-version']).status === 0;
if (!hasActionlint) console.log('- workflows: skipped, actionlint is not installed (CI runs it)');

const independent = await Promise.all([
  ...(hasActionlint ? [run('workflows', 'actionlint')] : []),
  run('typecheck', 'npm run typecheck'),
  run('test', 'npm test'),
  run('changelog', 'node scripts/checkChangelog.mjs'),
  run('build', 'npm run build')
]);
const ok =
  independent.every(Boolean) &&
  (await run('package', 'npm run package')) &&
  (await run('package content', 'node scripts/checkPackage.mjs'));
process.exit(ok ? 0 : 1);
