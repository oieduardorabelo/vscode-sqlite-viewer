// Prints the CHANGELOG.md text of one version, and fails when it is missing.
// Usage: node scripts/changelogSection.mjs 0.2.1
import fs from 'node:fs';

const version = process.argv[2];
const sections = fs.readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).slice(1);
const section = sections.find((s) => s.split('\n', 1)[0].trim() === version);
const text = section?.slice(section.indexOf('\n')).trim();
if (!text) {
  console.error(`CHANGELOG.md has no text for ${version}`);
  process.exit(1);
}
console.log(text);
