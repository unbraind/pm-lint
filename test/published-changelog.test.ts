import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const baselineTag = 'v2026.12.14';
const root = new URL('../', import.meta.url);

/** Read Git objects from the package checkout and keep their original bytes. */
function git(...args: string[]): Buffer {
  return execFileSync('git', args, { cwd: root });
}

/** Index versioned sections, including their heading and trailing separator. */
function sections(markdown: Buffer): Map<string, Buffer> {
  const headings = [...markdown.toString('latin1').matchAll(/^## (\d+\.\d+\.\d+) - /gm)];
  return new Map(headings.map((heading, index) => [
    heading[1], markdown.subarray(heading.index, headings[index + 1]?.index),
  ]));
}

/** Find the newest release tag, whose changelog holds the newest published copy of every section. */
function newestReleaseTag(): string {
  const releases = git('tag', '--list')
    .toString('latin1')
    .trim()
    .split('\n')
    .flatMap((name) => {
      const match = /^v(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(name);
      return match ? [{ name, key: `${match[1]}.${match[2].padStart(2, '0')}.${match[3].padStart(2, '0')}` }] : [];
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  const newest = releases.at(-1);
  assert.ok(newest, 'missing release tags');
  return newest.name;
}

const baseline = sections(git('show', `${baselineTag}:CHANGELOG.md`));
const changelog = readFileSync(new URL('CHANGELOG.md', root));
const current = sections(changelog);
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as {
  pmChangelog?: { publishedSectionOverrides: Record<string, unknown> };
};

test('the integrity-verified registry baseline contains 26 published sections', () => {
  assert.equal(baseline.size, 26);
});

const exceptions: string[] = [];
for (const [version, shipped] of baseline) {
  const [year, month, day] = version.split('.');
  const tag = `v${year}.${month.padStart(2, '0')}.${day.padStart(2, '0')}`;
  const own = sections(git('show', `${tag}:CHANGELOG.md`)).get(version);
  const original = own?.equals(shipped) === true;
  if (!original) exceptions.push(version);
  test(`${version} matches ${original ? tag : baselineTag} byte for byte`, () => {
    assert.ok(current.get(version)?.equals(shipped), `published section ${version} changed`);
  });
}

test('every later-tag correction is the newest published copy without an override', () => {
  assert.equal(pkg.pmChangelog?.publishedSectionOverrides, undefined, 'no published section overrides may remain');
  const newest = sections(git('show', `${newestReleaseTag()}:CHANGELOG.md`));
  for (const version of exceptions) {
    const shipped = baseline.get(version);
    assert.ok(
      shipped !== undefined && newest.get(version)?.equals(shipped) === true,
      `newest published copy of ${version} differs from the shipped copy`,
    );
  }
});

test('the published issue 101 closure is credited once under 2026.11.24', () => {
  const closure = '/issues/pm-lint-github-253a36d6af64-101.toon';
  assert.ok(current.get('2026.11.24')?.includes(closure));
  assert.equal(changelog.toString('utf8').split(closure).length - 1, 1);
});
