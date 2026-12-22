// Bumps the version, and moves the "Unreleased" notes in CHANGELOG.md under it.
// Usage: node scripts/prepareRelease.mjs <patch|minor|major>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { changelogSection, UNRELEASED } from './changelog.mjs';

const bump = process.argv[2];
if (!['patch', 'minor', 'major'].includes(bump)) {
  console.error('Pass patch, minor or major');
  process.exit(1);
}

if (!changelogSection(UNRELEASED)) {
  console.error('Write the release notes under "## Unreleased" in CHANGELOG.md first');
  process.exit(1);
}

execFileSync('npm', ['version', bump, '--no-git-tag-version'], { stdio: 'ignore' });
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
fs.writeFileSync(
  'CHANGELOG.md',
  fs
    .readFileSync('CHANGELOG.md', 'utf8')
    .replace(/^## Unreleased[ \t]*$/m, () => `## Unreleased\n\n## ${version}`)
);

if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
console.log(`Prepared ${version}`);
