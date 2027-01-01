import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ItemMetadata } from '@unbrained/pm-cli/sdk';
import { testInvocations } from './test-command.ts';
import type { TestRunner } from './test-command.ts';
import { readTestTitles } from './test-titles.ts';
import type { TestTitle } from './test-titles.ts';
import { closestTestTitle, unmatchedTestPatterns } from './test-patterns.ts';

/** Maximum bytes read from a source file or npm manifest. */
const SOURCE_LIMIT = 2 * 1024 * 1024;

/** Diagnostic text for one missing file or unmatched name alternative. */
export interface LinkedTestDiagnostic { excerpt: string; detail: string }

/** Observations shared by all findings for an item and bound into baseline evidence. */
export interface LinkedTestInspection {
  diagnostics: LinkedTestDiagnostic[];
  evidence: string[];
}

interface ProjectFile {
  path: string;
  source?: { text: string; digest: string } | null;
  titles: Map<TestRunner, TestTitle[] | undefined>;
}

type FileLookup = ProjectFile | 'missing' | undefined;

/** Check component-aware containment for canonical and as-written project paths. */
function inside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

/** ENOENT is conclusive only when the closest existing ancestor stays in the project. */
function absent(root: string, path: string): boolean {
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path === root) return false;
    return absent(root, dirname(path));
  }
  // An existing link can lead to an internal directory or to an unavailable target.
  try { return inside(root, realpathSync(path)); } catch { return false; }
}

/** Open each canonical source once and close its descriptor after the bounded read. */
function readSource(root: string, file: ProjectFile): ProjectFile['source'] {
  let fd: number;
  try {
    fd = openSync(file.path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  const source = readOpenedSource(root, file.path, fd);
  closeSync(fd);
  return source;
}

/** Read bytes only when the opened regular file still identifies an in-project path. */
function readOpenedSource(root: string, path: string, fd: number): ProjectFile['source'] {
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > SOURCE_LIMIT) return null;
    const canonical = realpathSync(path);
    if (!inside(root, canonical)) return null;
    const current = lstatSync(canonical);
    if (stat.ino !== current.ino || stat.dev !== current.dev) return null;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== stat.size) return null;
    const after = fstatSync(fd);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) return null;
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), digest: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    return null;
  }
}

/** Build a read-only inspector for one explicitly identified local project. */
export function linkedTestInspector(workspaceRoot: string | undefined, pmRoot: string): ((item: ItemMetadata) => LinkedTestInspection) | undefined {
  if (workspaceRoot === undefined) return undefined;
  let root: string;
  try {
    root = realpathSync(workspaceRoot);
    const tracker = realpathSync(pmRoot);
    if (root === tracker || !inside(root, tracker)) return undefined;
  } catch {
    return undefined;
  }
  const paths = new Map<string, FileLookup>();
  const files = new Map<string, ProjectFile>();
  const commands = new Map<string, LinkedTestInspection>();

  /** Resolve literal operands once, deduplicating aliases to the same canonical source. */
  function lookup(name: string): FileLookup {
    if (!name || /[*?[\]{}$`\0]/.test(name) || name.split(/[/\\]/).includes('..') || name.startsWith('~')) return undefined;
    const path = resolve(root, name);
    if (!inside(root, path)) return undefined;
    if (paths.has(path)) return paths.get(path);
    let result: FileLookup;
    try {
      const canonical = realpathSync(path);
      if (inside(root, canonical) && lstatSync(canonical).isFile()) {
        result = files.get(canonical) ?? { path: canonical, titles: new Map() };
        files.set(canonical, result);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && absent(root, path)) result = 'missing';
    }
    paths.set(path, result);
    return result;
  }

  /** Share the manifest's read with all commands that refer to scripts. */
  function script(name: string, evidence: string[]): string | undefined {
    const file = lookup('package.json');
    if (!file || file === 'missing') return undefined;
    if (file.source === undefined) file.source = readSource(root, file);
    try {
      if (!file.source) return undefined;
      const scripts = JSON.parse(file.source.text)?.scripts;
      if (!scripts || !Object.hasOwn(scripts, name) || typeof scripts[name] !== 'string') return undefined;
      evidence.push(file.source.digest);
      return scripts[name];
    } catch {
      return undefined;
    }
  }

  /** Add normalized project-relative evidence, including absent files. */
  function missing(name: string): LinkedTestDiagnostic {
    return { excerpt: relative(root, resolve(root, name)), detail: 'Test file is missing.' };
  }

  /** Analyze a literal invocation once, even when different items link it. */
  function inspectCommand(command: string): LinkedTestInspection {
    const cached = commands.get(command);
    if (cached) return cached;
    const diagnostics: LinkedTestDiagnostic[] = [];
    const evidence: string[] = [];
    for (const { runner, files: names, patterns, exactFiles } of testInvocations(command, /** Include npm script source in acknowledgment evidence. */ name => script(name, evidence))) {
      const titles: TestTitle[] = [];
      let complete = names.length > 0 && exactFiles;
      for (const name of names) {
        const file = lookup(name);
        if (file === 'missing') diagnostics.push(missing(name));
        if (!file || file === 'missing' || !patterns.length || runner === 'pytest' || !exactFiles) { complete = false; continue; }
        if (file.source === undefined) file.source = readSource(root, file);
        if (!file.source) { complete = false; continue; }
        evidence.push(file.source.digest);
        if (!file.titles.has(runner)) file.titles.set(runner, readTestTitles(file.source.text, runner, file.path));
        const observed = file.titles.get(runner);
        if (!observed) { complete = false; continue; }
        for (const title of observed) titles.push(title);
      }
      if (!complete) continue;
      for (const pattern of patterns) {
        for (const branch of unmatchedTestPatterns(pattern, runner === 'node', titles)) {
          diagnostics.push({ excerpt: branch, detail: `No test title matches in ${names.map(name => relative(root, resolve(root, name))).join(', ').slice(0, 160)}. Closest title is ${JSON.stringify(closestTestTitle(branch, titles))}.` });
        }
      }
    }
    const result = { diagnostics, evidence };
    commands.set(command, result);
    return result;
  }

  return item => {
    const evidence: string[] = [];
    const diagnostics = new Map<string, LinkedTestDiagnostic>();
    for (const link of item.tests ?? []) {
      if (link.scope !== 'project' || link.workspace_context_mode === 'isolated') continue;
      const result = link.command === undefined ? { diagnostics: [], evidence: [] } : inspectCommand(link.command);
      const explicit = link.path !== undefined && lookup(link.path) === 'missing' ? [missing(link.path)] : [];
      for (const diagnostic of [...explicit, ...result.diagnostics]) diagnostics.set(JSON.stringify(diagnostic), diagnostic);
      evidence.push(...result.evidence);
    }
    return { diagnostics: [...diagnostics.values()], evidence };
  };
}
