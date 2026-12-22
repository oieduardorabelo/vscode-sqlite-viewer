// CI only: commits the files changed by prepareRelease.mjs to main, and tags that commit.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));

function api(path, body) {
  const out = execFileSync('gh', ['api', path, '--input', '-'], {
    input: JSON.stringify(body),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit']
  });
  return JSON.parse(out);
}

const { data } = api('graphql', {
  query: `mutation ($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) { commit { oid } }
  }`,
  variables: {
    input: {
      branch: { repositoryNameWithOwner: repo, branchName: 'main' },
      // Fails when main has newer commits than the ones we tested
      expectedHeadOid: sha,
      message: { headline: `chore: release v${version}` },
      fileChanges: {
        additions: ['package.json', 'package-lock.json', 'CHANGELOG.md'].map((path) => ({
          path,
          contents: fs.readFileSync(path).toString('base64')
        }))
      }
    }
  }
});
const { oid } = data.createCommitOnBranch.commit;
api(`repos/${repo}/git/refs`, { ref: `refs/tags/v${version}`, sha: oid });
console.log(`Tagged v${version} at ${oid}`);
