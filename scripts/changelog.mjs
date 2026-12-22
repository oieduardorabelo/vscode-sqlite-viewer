import fs from 'node:fs';

export const UNRELEASED = 'Unreleased';

/** Text under one "## name" heading of CHANGELOG.md, or '' when missing or empty. */
export function changelogSection(name) {
  const sections = fs.readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).slice(1);
  const section = sections.find((s) => s.split('\n', 1)[0].trim() === name);
  return section ? section.slice(section.indexOf('\n')).trim() : '';
}
