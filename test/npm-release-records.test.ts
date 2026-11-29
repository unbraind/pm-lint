import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decode } from '@toon-format/toon';

const recordPath = 'docs/npm-release-records.md';
const releaseCommit = '99825c76096b00c7bfda4b1b4111c0a6eb23138f';
const workflowCommit = '75fc0ad3de5cfaf5d67d23bc081ae889b4f97acd';
const ownerIssue = 'https://github.com/unbraind/pm-lint/issues/114';

/** Read the committed release evidence without requiring network access or git history. */
function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

/** Select the dated verification independently of the imported issue and later comments. */
function reconciliation(): string {
  const item = decode(read('.agents/pm/issues/pm-lint-github-253a36d6af64-62.toon')) as {
    comments?: { text: string }[];
  };
  const receipt = item.comments?.find(comment => comment.text.startsWith('2026-11-29 UTC reconciliation'));
  assert.ok(receipt, 'missing registry and GitHub reconciliation');
  return receipt.text;
}

test('the generated changelog leads readers of both untagged versions to their delivery evidence', () => {
  const link = read('CHANGELOG.md').split('\n').find(line => line.includes(`/blob/main/${recordPath})`));
  assert.ok(link, 'missing npm delivery record link');
  const record = read(recordPath);
  for (const version of ['2026.11.5', '2026.10.13']) {
    assert.ok(link.includes(version));
    assert.ok(record.includes(`## ${version}\n`));
  }
  assert.ok(record.includes('d7be5946289aed317aff4d7de73c9935a2b6d39e'));
});

test('the tracker integrity and changelog identify the same attested artifact and release commit', () => {
  const receipt = reconciliation();
  const record = read(recordPath);
  const sha512 = /sha512-([A-Za-z0-9+/=]+)/u.exec(receipt);
  assert.ok(sha512, 'missing npm SRI');
  assert.equal(Buffer.from(sha512[1], 'base64').toString('hex'), record.match(/`([0-9a-f]{128})`/u)?.[1]);
  for (const value of ['@unbrained/pm-lint@2026.11.5', releaseCommit, workflowCommit]) {
    assert.ok(record.includes(value) && receipt.includes(value), value);
  }
  assert.ok(record.includes('a40771cc5dd2eeac4ac787281b701729d01a41dcc3660e91c1ac5500fed72918'));
  assert.ok(record.includes('/runs/42017095728/attempts/2'));
});

test('missing GitHub delivery stages point the owner at the verified tag target', () => {
  const delivery = read(recordPath).split('\n').find(line => line.startsWith('| GitHub delivery |'));
  assert.ok(delivery, 'missing GitHub state');
  assert.ok(delivery.includes('refs/tags/v2026.11.05') && delivery.includes('HTTP 404'));
  const markdownTarget = /\[Owner recovery\]\(([^)]+)\)/u.exec(delivery)?.[1];
  const trackerTarget = /Owner recovery is tracked in (\S+)\.$/u.exec(reconciliation())?.[1];
  assert.equal(markdownTarget, ownerIssue);
  assert.equal(trackerTarget, ownerIssue);
  assert.ok(read(recordPath).includes(`git push origin ${releaseCommit}:refs/tags/v2026.11.05`));
});

test('the November 29 consumer receipt distinguishes real installs from skipped workflow jobs', () => {
  const record = read(recordPath);
  const consumer = record.split('\n').find(line => line.startsWith('| Consumer verification |'));
  assert.ok(consumer, 'missing consumer evidence');
  assert.ok(consumer.includes('npm 11.17.0') && consumer.includes('Bun 1.3.5'));
  assert.ok(consumer.includes('imported the extension') && consumer.includes('2026.11.5'));
  assert.match(record, /GitHub release creation, `resume_release` and `verify_bun` were skipped/u);
  assert.ok(reconciliation().includes('registry installs and runtime imports passed'));
});
