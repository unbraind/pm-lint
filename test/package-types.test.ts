/** Items whose type another package registered, in a real pm process with both packages installed. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { getActiveExtensionRegistrations, runWithActiveExtensions } from '@unbrained/pm-cli/sdk';
import { readTracker } from '../src/package-types.ts';
import { installBuiltExtension, runGitFreeCli, tracker } from './helpers.ts';

test('lint and its repair preview see an item of a package type and start no hook of the package', async t => {
  const { client, root, pmRoot } = await tracker(t);
  await installBuiltExtension(pmRoot);
  const garden = join(pmRoot, 'extensions', 'garden'); const log = join(root, 'reads.log');
  await mkdir(garden, { recursive: true });
  await writeFile(join(garden, 'manifest.json'), JSON.stringify({ name: 'garden', version: '1.0.0', entry: './index.mjs', manifest_version: 1, capabilities: ['schema', 'hooks'] }));
  await writeFile(join(garden, 'index.mjs'), `import { appendFileSync } from 'node:fs';
export default { activate(api) { api.registerItemTypes([{ name: 'Plant', folder: 'plants' }]); api.hooks.onRead(({ path }) => appendFileSync(${JSON.stringify(log)}, path + '\\n')); } };\n`);
  /** Run pm with JSON output. A finding makes lint end with an exit code of its own. */
  const pm = (...args: string[]) => {
    const { stdout, stderr } = runGitFreeCli(root, pmRoot, [...args, '--json']);
    assert.ok(stdout.trim(), stderr);
    return JSON.parse(stdout) as Record<string, unknown>;
  };
  const created = pm('create', 'Plant', 'stuff', '--description', 'Needs water', '--tags', 'b,a') as { item?: { id: string }; id?: string };
  const plant = (created.item?.id ?? created.id)!;
  await client.create({ title: 'Buy soil for the roses', type: 'Task', description: 'Two bags' });
  await rm(log, { force: true });

  const report = pm('lint', '--id', plant) as { findings: { item_id?: string; id?: string; code: string; rule_version?: string; source_digest?: string }[] };
  assert.ok(report.findings.length > 0, JSON.stringify(report));
  assert.match(JSON.stringify(report.findings), new RegExp(plant));
  const repair = pm('lint', 'repair', '--id', plant) as { id?: string; corpus_count?: number };
  assert.deepEqual([repair.id, repair.corpus_count], [plant, 2], JSON.stringify(repair));
  const itemReads = existsSync(log) ? (await readFile(log, 'utf8')).split('\n').filter(line => line.endsWith('.toon')) : [];
  assert.deepEqual(itemReads, []);

  await runWithActiveExtensions({ path: pmRoot }, async () => {
    const before = getActiveExtensionRegistrations();
    assert.equal((await readTracker({ pmRoot }, reader => reader.listAllComplete())).items.length, 2);
    assert.equal(getActiveExtensionRegistrations(), before, 'the running pm keeps its packages');
  });
  // Outside a running pm only the types of pm are known. Since 2026.12.30 pm says so instead of leaving the item out.
  await assert.rejects(() => readTracker({ pmRoot }, reader => reader.listAllComplete()), { code: 'list_source_incomplete', message: /plants: 1/ });
});
