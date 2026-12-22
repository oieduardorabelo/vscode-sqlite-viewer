// Prints the CHANGELOG.md text of one version, and fails when it is missing.
// Usage: node scripts/changelogSection.mjs 0.2.1
import { changelogSection } from './changelog.mjs';

const text = changelogSection(process.argv[2]);
if (!text) {
  console.error(`CHANGELOG.md has no text for ${process.argv[2]}`);
  process.exit(1);
}
console.log(text);
