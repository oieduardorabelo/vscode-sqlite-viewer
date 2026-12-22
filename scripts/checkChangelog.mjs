// Fails when the extension code changed since the last release, but CHANGELOG.md has no notes.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { changelogSection, UNRELEASED } from './changelog.mjs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const released = git('tag', '--list', `v${version}`) !== '';

function findProblem() {
  // Version not tagged yet: this is the release build itself
  if (!released) {
    return changelogSection(version) ? null : `CHANGELOG.md has no text for ${version}. If it is released, run: git fetch --tags`;
  }
  const paths = ['src', 'webview/src'];
  const changed = [
    git('diff', '--name-only', `v${version}`, '--', ...paths),
    git('ls-files', '--others', '--exclude-standard', '--', ...paths)
  ].join('');
  return changed && !changelogSection(UNRELEASED)
    ? `Extension code changed since v${version}. Add a note under "## ${UNRELEASED}" in CHANGELOG.md`
    : null;
}

const problem = findProblem();
if (problem) {
  console.error(problem);
  process.exit(1);
}
