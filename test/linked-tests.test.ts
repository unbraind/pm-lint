import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { filesystemLintSource, lintIncremental, RULE_DEPENDENCIES, RULE_VERSION, sourceDigest } from '../index.ts';
import { acknowledgeFinding } from '../src/baseline.ts';
import { runAcknowledgeCommand, runLintCommand } from '../src/commands.ts';
import { lintItems } from '../src/engine.ts';
import { linkedTestInspector } from '../src/linked-tests.ts';
import { RULES } from '../src/rules.ts';
import { splitTestCommand, testInvocations } from '../src/test-command.ts';
import { closestTestTitle, unmatchedTestPatterns } from '../src/test-patterns.ts';
import { readTestTitles } from '../src/test-titles.ts';
import { installBuiltExtension, runGitFreeCli, tracker } from './helpers.ts';

test('PML011 splits literal shell words and leaves expansion and control syntax unresolved', () => {
  assert.deepEqual(splitTestCommand(String.raw`FOO='a b' node --test --test-name-pattern="adds \"numbers\"\d" 'a b.test.ts'&&printf '' a\ b\&c # comment`), [
    ['FOO=a b', 'node', '--test', '--test-name-pattern=adds "numbers"\\d', 'a b.test.ts'],
    ['printf', '', 'a b&c'],
  ]);
  assert.deepEqual(splitTestCommand("node \\\n --test 'a&&b' x'!'y '$x'\n"), [['node', '--test', 'a&&b', 'x!y', '$x']]);
  assert.deepEqual(splitTestCommand(String.raw`node a#b "\\d\$" $literal`.replace(' $literal', '')), [['node', 'a#b', '\\d$']]);
  assert.deepEqual(splitTestCommand('node --test --test-name-pattern=ends$'), [['node', '--test', '--test-name-pattern=ends$']]);
  assert.deepEqual(splitTestCommand('node --test --test-name-pattern="ends$"'), [['node', '--test', '--test-name-pattern=ends$']]);
  assert.equal(splitTestCommand("node --test --test-name-pattern=$'ansi quote'"), undefined);
  for (const command of ['', '# comment', '&& node', 'node &&', 'node \\', "node 'quote", 'node "$FILE"', 'node $FILE', 'node `pwd`', 'node $(pwd)', 'node *.js', 'node ~/a.js', 'node > log', 'node | cat', 'node; node', 'node & node', 'node\nnode', 'node # comment\nnode', 'node {a,b}']) {
    assert.equal(splitTestCommand(command), undefined, command);
  }
});

test('PML011 distinguishes runner flags, exact file arguments and script forwarding', () => {
  const commands = new Map([
    ['verify', 'echo before && env MODE=ci timeout --signal=TERM --kill-after=2s 5.2m npx --yes --no-install -- vitest run --reporter json'],
    ['recursive', 'npm run recursive --'],
  ]);
  const found = testInvocations("npm run verify -- -t 'adds numbers' ./one.test.ts && node --test --test-name-pattern=keep --test-skip-pattern drop --test-reporter=spec -- ./two.test.mjs && bun test --timeout 100 -t keep ./three.test.ts && npx jest --runTestsByPath --testNamePattern keep ./four.test.js && pytest -q -k 'keep and not skip' ./five.py::test_keep", name => commands.get(name));
  assert.deepEqual(found.map(row => [row.runner, row.files[0], row.patterns, row.exactFiles]), [
    ['vitest', './one.test.ts', ['adds numbers'], true],
    ['node', './two.test.mjs', ['keep'], true],
    ['bun', './three.test.ts', ['keep'], true],
    ['jest', './four.test.js', ['keep'], true],
    ['pytest', './five.py', [], true],
  ]);
  assert.equal(testInvocations('timeout -s INT --kill-after 2s -- 30s node --test a.js', () => undefined)[0].runner, 'node');
  assert.deepEqual(testInvocations('timeout', () => undefined), []);
  assert.equal(testInvocations('npm run-script verify -- ./one.test.ts', name => commands.get(name))[0].runner, 'vitest');
  assert.equal(testInvocations('bun test bare.test.ts', () => undefined)[0].exactFiles, false);
  assert.deepEqual(testInvocations('jest -t absent missing.test.js', () => undefined)[0], { runner: 'jest', files: [], patterns: ['absent'], exactFiles: false });
  for (const path of [resolve('test', 'proof.test.ts'), `.${sep}test${sep}proof.test.ts`]) {
    assert.deepEqual(testInvocations(`bun test '${path}'`, () => undefined)[0].files, [path]);
  }
  assert.equal(testInvocations("node --test 'test/*.ts' test", () => undefined)[0].exactFiles, false);
  for (const command of ['npm run recursive --', 'npm run missing', 'npm run verify arg', 'cd somewhere && node --test a.js', 'MODE=ci && node --test a.js', 'timeout invalid node --test a.js', 'node a.js', 'bun run test', 'jest --unknown a.js', 'jest -t', 'jest --config=config.js a.js', 'node --test $FILE']) {
    assert.deepEqual(testInvocations(command, name => commands.get(name)), [], command);
  }
  assert.deepEqual(testInvocations('node --test ./a.ts --test-name-pattern=missing', () => undefined)[0].patterns, []);
  assert.equal(testInvocations('vitest watch --coverage ./one.test.ts', () => undefined)[0].runner, 'vitest');
});

test('PML011 extracts syntax-aware titles from Node and Bun with aliases and nesting', () => {
  const source = `
    import node, { describe as suite, it as check } from 'node:test';
    import { test as fake } from 'unrelated';
    // node('line comment')
    /* check("block comment") */
    const expected = 'node("string")';
    const expression = /node\\("regex"\\)/;
    const fixture = <div>node("jsx")</div>;
    fake('unrelated title');
    suite('outer', () => {
      check.skip("adds \\"numbers\\"", () => {});
      node.test('nested', async ctx => {
        ctx.diagnostic('ignore');
        await ctx.test("supports \\u03c0", () => {});
      });
    });
    const text = \`a \${expected} b \${fixture} c\`;
    node(\`generated \${text} report\`, () => {});
  `;
  assert.deepEqual(readTestTitles(source, 'node', 'example.tsx'), [
    ['outer'], ['outer adds "numbers"'], ['adds "numbers"'], ['outer nested'], ['nested'],
    ['outer nested supports π'], ['supports π'], ['generated ', ' report'],
  ]);
  assert.deepEqual(readTestTitles("import { test, describe } from 'node:test'; describe(' outer', () => test('inner ')); test(' standalone'); test('trailing ');", 'node'), [
    ['outer'], [' outer'], ['outer inner'], ['inner '], ['standalone'], [' standalone'], ['trailing'], ['trailing '],
  ]);
  assert.equal(readTestTitles("import test from 'node:test'; test('', customCallback);", 'node'), undefined);
  assert.deepEqual(readTestTitles("import * as b from 'bun:test'; b.test.describe('colors', () => b.it('red', () => {}));", 'bun'), [['colors red']]);
  assert.deepEqual(readTestTitles("import { test } from 'node:test'; test('compatibility');", 'bun'), [['compatibility']]);
  assert.deepEqual(readTestTitles("const { test: check, describe, ...rest } = require('node:test'); const t = require('node:test'); describe('scope', () => { check('works', () => {}); t('runs', () => {}); });", 'node'), [['scope'], ['scope works'], ['works'], ['scope runs'], ['runs']]);
});

test('PML011 reads Vitest and Jest table titles and declines uncertain registrations', () => {
  assert.deepEqual(readTestTitles("test.describe('outer', () => it.each([1, 2])('formats %d as $value', () => {})); it.each`key`('fixed', () => {});", 'vitest'), [['outer formats ', ' as ', ''], ['fixed']]);
  assert.deepEqual(readTestTitles("export const t = require('bun:test'); t.each([1])(`keeps %d`, () => {});", 'bun'), [['keeps ', '']]);
  assert.deepEqual(readTestTitles("import { test as spec } from '@jest/globals'; spec.concurrent('keeps test', () => {});", 'jest'), [['keeps test']]);
  assert.deepEqual(readTestTitles("const test = custom(); test('fake'); it('real');", 'jest'), [['real']]);
  assert.deepEqual(readTestTitles("const element = <div />; test('real', () => element);", 'jest', 'example.test.js'), [['real']]);
  assert.deepEqual(readTestTitles("const element = <div />; test('real', () => element);", 'vitest', 'example.test.js'), [['real']]);
  assert.deepEqual(readTestTitles(`
    import { test, describe } from 'node:test';
    function unrelated({ call: test = custom }) { test('wrong'); }
    const aliases = { handler([, ...[test]]) { test('wrong'); } };
    describe('outer', () => {
      {
        const { run: test } = fake;
        test('wrong');
      }
      {
        class test {}
        test('wrong');
      }
      test('real', () => {});
    });
  `, 'node'), [['outer'], ['outer real'], ['real']]);
  assert.deepEqual(readTestTitles("export function test() {} test('wrong'); it('real');", 'jest'), [['real']]);
  assert.deepEqual(readTestTitles("const { test } = fake; test('wrong'); it('real');", 'jest'), [['real']]);
  for (const source of ["test('unterminated", 'const s = "test(\\"fake\\")";', 'test(name, () => {});', "test[modifier]('computed');", 'register(test);', 'const alias = test; alias(name);', "import * as j from '@jest/globals'; j('test');"]) {
    assert.equal(readTestTitles(source, 'jest'), undefined, source);
  }
});

test('PML011 honors runner regex syntax, escaped alternatives, flags and template wildcards', () => {
  const titles = [['outer adds numbers'], ['a|b'], ['z'], ['generated ', ' report']];
  assert.deepEqual(unmatchedTestPatterns('/^OUTER ADDS NUMBERS$|^removed$/i', true, [['outer adds numbers']]), ['^removed$']);
  assert.deepEqual(unmatchedTestPatterns('^outer (adds|removes) numbers$', false, titles), ['removes']);
  assert.deepEqual(unmatchedTestPatterns(String.raw`a\|b|[z|x]|^other$`, false, titles), ['^other$']);
  assert.deepEqual(unmatchedTestPatterns('^generated sample report$|^unrelated$', false, titles), ['^unrelated$']);
  assert.deepEqual(unmatchedTestPatterns('/foo/i', false, [['FOO']]), ['/foo/i']);
  assert.deepEqual(unmatchedTestPatterns('/foo/i', true, [['FOO']]), []);
  assert.deepEqual(unmatchedTestPatterns('^([ab])\\1$|qq', false, [['aa']]), []);
  assert.deepEqual(unmatchedTestPatterns('^([ab])\\1$|qq', false, [['xy']]), ['^([ab])\\1$|qq']);
  assert.deepEqual(unmatchedTestPatterns('^(a.) b$', false, [['x ', 'b']]), ['^(a.) b$']);
  assert.deepEqual(unmatchedTestPatterns('^x+y$', false, [['xxy']]), []);
  assert.deepEqual(unmatchedTestPatterns('/[\\q{a|b}]/v', true, [['b']]), []);
  assert.deepEqual(unmatchedTestPatterns('/x/g', true, [['a'], ['x'], ['x']]), []);
  assert.deepEqual(unmatchedTestPatterns('/x/y', true, [['possible x']]), []);
  assert.deepEqual(unmatchedTestPatterns('^(?i:FOO) case$', true, [['foo ', ' case']]), []);
  assert.deepEqual(unmatchedTestPatterns('^(?:FOO) case$', true, [['foo ', ' case']]), ['^(?:FOO) case$']);
  assert.deepEqual(unmatchedTestPatterns('[', false, titles), []);
  assert.deepEqual(unmatchedTestPatterns('/x/bad', true, titles), []);
  assert.deepEqual(unmatchedTestPatterns('^(foo|bar) (x|y)$', false, [['foo x']]), ['bar', 'y']);
  assert.deepEqual(unmatchedTestPatterns('^generated .* deleted$', false, [['generated ', ' report']]), ['^generated .* deleted$']);
  assert.deepEqual(unmatchedTestPatterns('^generated example deleted$', false, [['generated ', ' report']]), ['^generated example deleted$']);
  assert.deepEqual(unmatchedTestPatterns('^foo( end)$', false, [['foo', ' end']]), []);
  assert.deepEqual(unmatchedTestPatterns('x'.repeat(4097), false, titles), []);
  assert.deepEqual(unmatchedTestPatterns(Array.from({ length: 129 }, (_entry, index) => `name${index}`).join('|'), false, titles), []);
  assert.equal(closestTestTitle('^subtracts numbers$', [['unrelated'], ['adds numbers'], ['addition suite adds numbers']]), 'adds numbers');
});

test('PML011 inspects local files, handles baseline groups, and respects scope and disable', async t => {
  const { client, root, pmRoot } = await tracker(t);
  const title = 'Check linked test evidence';
  const create = (links: string[]) => client.create({ type: 'Task', title, acceptanceCriteria: 'Test passes with the expected number', test: links });
  const testPath = join(root, 'a.test.mjs');
  await writeFile(testPath, "import test from 'node:test'; test('adds numbers', () => {});");
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { proof: 'node --test --test-reporter spec' } }));
  const { item } = await create([
    "command=npm run proof -- --test-name-pattern='adds numbers|subtracts numbers|divides numbers' a.test.mjs,scope=project",
    'command=pytest -k adds ./removed.py::test_adds,scope=project',
    'command=true,path=removed.py,scope=project',
    'command=node -e "process.exit(99)",path=reference.txt,scope=project',
  ]);
  const select = { rule: ['PML011'] };
  const host = { pm_root: pmRoot, source_workspace_root: root, command: 'lint', args: [], options: select, global: {} };
  const observed = await runLintCommand(host);
  assert.deepEqual(observed.findings.map(row => row.excerpt), ['subtracts numbers', 'divides numbers', 'removed.py', 'reference.txt']);
  assert.deepEqual(observed.summary.PML011, { info: 0, warn: 4, error: 0 });
  assert.match(observed.findings[0].hint, /a.test.mjs.*Closest title is "adds numbers"/);
  assert.ok(observed.findings.every(row => row.field === 'tests' && row.source_digest === observed.findings[0].source_digest));
  assert.equal((await runLintCommand({ ...host, options: { ...select, disable: ['PML011'] } })).count, 0);
  assert.equal((await runLintCommand({ ...host, repo_root: root, source_workspace_root: undefined })).count, 4);
  assert.equal((await runLintCommand({ ...host, source_workspace_root: undefined })).count, 0);
  const empty = { version: 1 as const, acknowledgments: [] };
  const { item_id, rule, rule_version, source_digest } = observed.findings[0];
  const baseline = acknowledgeFinding(observed.findings, empty, { item_id, rule, rule_version, source_digest, reason: 'Reviewed linked-test evidence' });
  const baselinePath = join(root, 'lint-baseline.json');
  const acknowledgment = await runAcknowledgeCommand({ ...host, command: 'lint acknowledge', options: { baseline: baselinePath, id: item_id, rule, ruleVersion: rule_version, sourceDigest: source_digest, reason: 'Reviewed linked-test evidence' } });
  assert.equal(acknowledgment.ok, true);
  assert.deepEqual(JSON.parse(await readFile(baselinePath, 'utf8')), baseline);
  const debt = await lintItems(client, pmRoot, { baseline }, undefined, root);
  assert.equal(debt.debt_count, 4);
  assert.equal(debt.stale_count, 0);
  await writeFile(testPath, "import test from 'node:test'; test('adds numbers', () => {}); // changed evidence");
  const stale = await lintItems(client, pmRoot, { baseline }, undefined, root);
  assert.equal(stale.debt_count, 0);
  assert.equal(stale.stale_count, 1);
  await client.close(item.id, 'Historical evidence was checked');
  assert.equal((await runLintCommand(host)).count, 0);
  assert.equal((await runLintCommand({ ...host, options: { ...select, status: 'closed' } })).count, 4);
  const settings = join(pmRoot, 'settings.json');
  await writeFile(settings, JSON.stringify({ ...JSON.parse(await readFile(settings, 'utf8')), lint: { rules: { PML011: { scope: 'all' } } } }));
  assert.equal((await runLintCommand(host)).count, 4);
});

test('PML011 stays silent on uncertain paths, oversized files and external trackers', async t => {
  const { client, root, pmRoot } = await tracker(t);
  const outside = await mkdtemp(join(tmpdir(), 'pm-lint-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(join(root, 'test.directory'));
  await writeFile(join(outside, 'external.test.ts'), "import test from 'node:test'; test('external');");
  await writeFile(join(root, 'dynamic.test.ts'), "import test from 'node:test'; test(getTitle(), () => {});");
  await writeFile(join(root, 'invalid.test.ts'), Buffer.from([255]));
  await writeFile(join(root, 'big.test.ts'), ' '.repeat(2 * 1024 * 1024 + 1));
  await symlink(outside, join(root, 'external'));
  await symlink(join(root, 'test.directory'), join(root, 'inside'));
  await symlink(join(outside, 'missing.test.ts'), join(root, 'dangling.test.ts'));
  await symlink(join(root, 'dynamic.test.ts'), join(root, 'alias.test.ts'));
  const commands = [
    "node --test --test-name-pattern=absent dynamic.test.ts alias.test.ts big.test.ts invalid.test.ts",
    "node --test --test-name-pattern=absent external/external.test.ts external/missing.test.ts dangling.test.ts",
    "node --test --test-name-pattern=absent test.directory",
    "node --test --test-name-pattern=absent '$test'",
    "node --test --test-name-pattern=absent a/../missing.test.ts",
    `node --test --test-name-pattern=absent "${join(outside, 'outside.test.ts')}"`,
    "bun test -t absent no-file.test.ts",
    "npm run missing -- -t absent missing.test.ts",
    "node --test --test-skip-pattern=ignored dynamic.test.ts",
  ];
  const { item } = await client.create({ type: 'Task', title: 'Leave unresolvable links silent', test: [...commands.map(command => `command=${command},scope=project`), 'command=true,path=global.ts,scope=global', 'command=node --test isolated.ts,scope=project,workspace_context_mode=isolated'] });
  const inspect = linkedTestInspector(root, pmRoot)!;
  assert.deepEqual(inspect(item).diagnostics, []);
  assert.deepEqual(inspect({ ...item, tests: [{ command: 'node --test inside/missing.test.ts', scope: 'project' }] }).diagnostics.map(row => row.excerpt), ['inside/missing.test.ts']);
  const rule = RULES.find(entry => entry.code === 'PML011')!;
  const context = { items: [item], now: Date.now(), parameters: {}, duplicateIds: new Set<string>() };
  assert.equal(rule.check(item, context), false);
  assert.equal(rule.check({ ...item, tests: [{ path: 'gone.test.ts', scope: 'project' }] }, { ...context, linkedTests: inspect }), true);
  assert.equal(linkedTestInspector(root, root), undefined);
  assert.equal(linkedTestInspector(root, outside), undefined);
  assert.equal(linkedTestInspector(root, join(root, 'unknown-tracker')), undefined);
  assert.equal(linkedTestInspector(undefined, pmRoot), undefined);
});

test('PML011 refreshes test-file state independently of SDK events and works without Git', async t => {
  const { client, root, pmRoot } = await tracker(t);
  await client.create({ type: 'Task', title: 'Read fresh test source', acceptanceCriteria: 'The current test body executes', test: ['command=node --test --test-name-pattern=expected expected.test.ts,scope=project'] });
  const path = join(root, 'expected.test.ts');
  await writeFile(path, "import test from 'node:test'; test('expected', () => {});");
  const source = filesystemLintSource(pmRoot, root);
  const first = await lintIncremental(source, { rebuild: true });
  assert.equal(first.result.summary.PML011.warn, 0);
  const { PML011: _rule, ...oldDependencies } = RULE_DEPENDENCIES;
  const { digest: _digest, ...checkpoint } = first.checkpoint;
  const legacy = { ...checkpoint, rule_version: sourceDigest({ version: RULE_VERSION, dependencies: oldDependencies }), items: checkpoint.items.map(item => ({ ...item, inputs: item.inputs.slice(0, -1), excerpts: item.excerpts.slice(0, -1) })) };
  await assert.rejects(lintIncremental(source, { checkpoint: { ...legacy, digest: sourceDigest(legacy) } }), { code: 'rule_drift' });
  await writeFile(path, "import test from 'node:test'; test('renamed', () => {});");
  const next = await lintIncremental(source, { checkpoint: first.checkpoint });
  assert.deepEqual(next.incremental.by_rule.PML011, { evaluated: 1, reused: 0, global: true });
  assert.equal(next.incremental.changed_items, 0);
  assert.equal(next.result.findings.find(row => row.rule === 'PML011')?.excerpt, 'expected');
  await installBuiltExtension(pmRoot);
  const cli = runGitFreeCli(root, pmRoot, ['lint', '--rule', 'PML011', '--json']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).summary.PML011.warn, 1);
  await rm(path);
  const removed = await lintIncremental(source, { checkpoint: next.checkpoint });
  assert.equal(removed.result.findings.find(row => row.rule === 'PML011')?.excerpt, 'expected.test.ts');
  const settings = join(pmRoot, 'settings.json');
  await writeFile(settings, JSON.stringify({ ...JSON.parse(await readFile(settings, 'utf8')), lint: { disable: ['PML011'] } }));
  const disabled = await lintIncremental(source, { rebuild: true });
  assert.deepEqual(disabled.incremental.by_rule.PML011, { evaluated: 0, reused: 0, global: true });
  assert.equal(disabled.result.summary.PML011.warn, 0);
});

test('PML011 agrees with real Node and Bun when no named test executed', async t => {
  const { client, root, pmRoot } = await tracker(t);
  for (const runner of ['node', 'bun']) {
    if (runner === 'bun' && spawnSync('bun', ['--version']).error) { t.diagnostic('Bun is unavailable'); continue; }
    const filename = `${runner}.test.mjs`;
    await writeFile(join(root, filename), `import { test } from '${runner}:test'; test('adds numbers', () => console.log('BODY EXECUTED'));`);
    const args = runner === 'node' ? ['--test', '--test-reporter=spec', '--test-name-pattern=subtracts numbers', `./${filename}`] : ['test', '-t', 'subtracts numbers', `./${filename}`];
    const command = [runner, ...args.map(arg => JSON.stringify(arg))].join(' ');
    const { item } = await client.create({ type: 'Task', title: `Verify ${runner} empty run`, test: [`command=${command},scope=project`] });
    const findings = await lintItems(client, pmRoot, { rule: ['PML011'], id: [item.id] }, undefined, root);
    assert.deepEqual(findings.findings.map(row => row.excerpt), ['subtracts numbers']);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(runner === 'node' ? process.execPath : runner, args, { cwd: root, env, encoding: 'utf8' });
    const output = result.stdout + result.stderr;
    assert.doesNotMatch(output, /BODY EXECUTED/);
    if (runner === 'node') {
      assert.equal(result.status, 0);
      assert.match(output, /✔ .*node\.test\.mjs/);
      assert.match(output, /pass 1/);
    } else {
      assert.equal(result.status, 1);
      assert.match(output, /matched 0 tests/);
    }
    const positive = spawnSync(runner === 'node' ? process.execPath : runner, args.map(arg => arg.replace('subtracts numbers', 'adds numbers')), { cwd: root, env, encoding: 'utf8' });
    assert.equal(positive.status, 0, positive.stderr);
    assert.match(positive.stdout, /BODY EXECUTED/);
    t.diagnostic(`${runner} exit=${result.status} ${output.split('\n').filter(line => /✔|pass 1|matched 0 tests/.test(line)).join(' ')}`);
  }
  await writeFile(join(root, 'padded.test.mjs'), "import { test, describe } from 'node:test'; describe(' outer', () => test('inner ', () => console.log('PADDED EXECUTED')));");
  const { item } = await client.create({ type: 'Task', title: 'Verify trimmed Node test titles', test: ["command=node --test --test-name-pattern='^outer inner$' padded.test.mjs,scope=project"] });
  const result = await lintItems(client, pmRoot, { rule: ['PML011'], id: [item.id] }, undefined, root);
  assert.equal(result.count, 0);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const pattern of ['^outer inner$', '^outer$']) {
    const padded = spawnSync(process.execPath, ['--test', `--test-name-pattern=${pattern}`, 'padded.test.mjs'], { cwd: root, env, encoding: 'utf8' });
    assert.equal(padded.status, 0, padded.stderr);
    assert.match(padded.stdout, /PADDED EXECUTED/);
  }
});

test('PML011 caches source reads and stays silent when reads are replaced or interrupted', async t => {
  const { client, root, pmRoot } = await tracker(t);
  const { item } = await client.create({ type: 'Task', title: 'Inspect changing test sources' });
  const dir = join(root, 'test');
  const outside = await mkdtemp(join(tmpdir(), 'pm-lint-external-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(dir);
  const code = "import test from 'node:test'; test('original', () => {});";
  const path = join(dir, 'one.test.ts');
  for (const name of ['one', 'replaced', 'short', 'open-removed', 'append', 'rewrite']) await writeFile(join(dir, `${name}.test.ts`), code);
  await symlink(path, join(dir, 'alias.test.ts'));
  await mkdir(join(outside, 'moved'));
  await mkdir(join(dir, 'moving'));
  await writeFile(join(dir, 'moving', 'escape.test.ts'), code);
  await writeFile(join(outside, 'moved', 'escape.test.ts'), code);
  const inspect = linkedTestInspector(root, pmRoot)!;
  assert.deepEqual(inspect(item).diagnostics, []);
  const disposable = join(root, 'disposable');
  await mkdir(join(disposable, '.agents', 'pm'), { recursive: true });
  const departed = linkedTestInspector(disposable, join(disposable, '.agents', 'pm'))!;
  await rm(disposable, { recursive: true });
  assert.deepEqual(departed({ ...item, tests: [{ path: 'vanished.ts', scope: 'project' }] }).diagnostics, []);
  /** Build a project-linked test from a literal command and the real tracker item. */
  const check = (command: string) => inspect({ ...item, tests: [{ command, scope: 'project' }] }).diagnostics;
  assert.deepEqual(check('node --test --test-name-pattern=original test/one.test.ts'), []);
  await writeFile(path, "import test from 'node:test'; test('renamed', () => {});");
  assert.deepEqual(check('node --test --test-name-pattern=original test/alias.test.ts'), []);
  assert.deepEqual(check('node --test --test-name-pattern=original test/one.test.ts'), []);
  assert.equal(linkedTestInspector(root, pmRoot)!({ ...item, tests: [{ command: 'node --test --test-name-pattern=original test/alias.test.ts', scope: 'project' }] }).diagnostics.length, 1);

  const lstat = fs.lstatSync;
  const realpath = fs.realpathSync;
  const open = fs.openSync;
  const read = fs.readSync;
  const escape = join(dir, 'moving', 'escape.test.ts');
  const replaced = join(dir, 'replaced.test.ts');
  const short = join(dir, 'short.test.ts');
  const append = join(dir, 'append.test.ts');
  const rewrite = join(dir, 'rewrite.test.ts');
  const before = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(rewrite, before, before);
  const reading = new Map<number, string>();
  t.mock.method(fs, 'realpathSync', (file: string) => {
    if (file === escape && fs.existsSync(join(dir, 'moving', 'swap'))) {
      fs.renameSync(join(dir, 'moving'), join(dir, 'before'));
      fs.symlinkSync(join(outside, 'moved'), join(dir, 'moving'));
    }
    return realpath(file);
  });
  t.mock.method(fs, 'openSync', (file: string, flags: number) => {
    if (file === join(dir, 'open-removed.test.ts')) fs.unlinkSync(file);
    const fd = open(file, flags);
    if (file === escape) fs.writeFileSync(join(dir, 'moving', 'swap'), '');
    reading.set(fd, file);
    if (file === replaced) {
      fs.renameSync(file, join(dir, 'older.test.ts'));
      fs.writeFileSync(file, code);
    }
    return fd;
  });
  t.mock.method(fs, 'readSync', (fd: number, bytes: Buffer) => {
    const file = reading.get(fd);
    if (file === short) fs.truncateSync(short, 0);
    const length = read(fd, bytes);
    if (file === append) fs.appendFileSync(append, '// growth');
    if (file === rewrite) fs.utimesSync(rewrite, before, new Date('2026-01-02T00:00:00Z'));
    return length;
  });
  t.mock.method(fs, 'lstatSync', (file: string) => {
    if (file === join(dir, 'blocked', 'missing.test.ts')) fs.writeFileSync(join(dir, 'blocked'), '');
    return lstat(file);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(check('node --test --test-name-pattern=absent test/moving/escape.test.ts test/replaced.test.ts test/short.test.ts test/open-removed.test.ts test/blocked/missing.test.ts test/append.test.ts test/rewrite.test.ts'), []);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('PML011 refuses invalid package scripts and never reuses observations across scans', async t => {
  const { client, root, pmRoot } = await tracker(t);
  const { item } = await client.create({ type: 'Task', title: 'Read package script evidence' });
  const manifest = join(root, 'package.json');
  /** Ask a fresh scan to resolve a project script. */
  const scan = (name = 'proof') => linkedTestInspector(root, pmRoot)!({ ...item, tests: [{ command: `npm run ${name} --`, scope: 'project' }] }).diagnostics.map(row => row.excerpt);
  await writeFile(manifest, JSON.stringify({ scripts: { proof: 'node --test unavailable.test.ts' } }));
  assert.deepEqual(scan(), ['unavailable.test.ts']);
  assert.deepEqual(scan('missing'), []);
  for (const content of ['bad JSON', 'null', '{"scripts":{"proof":1}}', ' '.repeat(2 * 1024 * 1024 + 1)]) {
    await writeFile(manifest, content);
    assert.deepEqual(scan(), []);
  }
});
