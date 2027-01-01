import { runInNewContext } from 'node:vm';
import { RegExpParser, visitRegExpAST } from '@eslint-community/regexpp';
import type { AST } from '@eslint-community/regexpp';
import type { TestTitle } from './test-titles.ts';

interface Alternative {
  label: string;
  source: string;
  prefix: string;
  suffix: string;
  literal: boolean;
}

const parser = new RegExpParser();

type Group = AST.Pattern | AST.Group | AST.CapturingGroup;

/** Find alternatives in mandatory groups without distributing repeated or asserted expressions. */
function positiveGroups(group: Group): Group[] {
  if (group.alternatives.length > 1) return [group];
  return group.alternatives[0].elements.flatMap(/** Only unquantified groups are mandatory. */ element =>
    element.type === 'Group' || element.type === 'CapturingGroup' ? positiveGroups(element) : []);
}

/** Find positive alternatives without splitting escaped pipes, character classes or assertions. */
function alternatives(source: string, flags: string): Alternative[] {
  const mode = { unicode: flags.includes('u'), unicodeSets: flags.includes('v') };
  const pattern = parser.parsePattern(source, 0, source.length, mode);
  let backreference = false;
  visitRegExpAST(pattern, { /** Removing a branch can change the numbering of a backreference. */ onBackreferenceEnter() { backreference = true; } });
  const groups = backreference ? [] : positiveGroups(pattern);
  if (!groups.length) return [describeAlternative(source, source, pattern.alternatives, flags)];
  if (groups.reduce((count, group) => count + group.alternatives.length, 0) > 128) return [];
  return groups.flatMap(/** Isolate each group independently, preserving surrounding context. */ group => {
    const first = group.alternatives[0].start;
    const last = group.alternatives[group.alternatives.length - 1].end;
    return group.alternatives.map(/** Preserve anchors and group context when isolating a branch. */ branch => {
      if (group === pattern) return describeAlternative(branch.raw, branch.raw, [branch], flags);
      const isolated = source.slice(0, first) + branch.raw + source.slice(last);
      const ast = parser.parsePattern(isolated, 0, isolated.length, mode);
      return describeAlternative(branch.raw, isolated, ast.alternatives, flags);
    });
  });
}

/** Classify expressions without backtracking for the common literal-filter case. */
function describeAlternative(label: string, source: string, branches: readonly AST.Alternative[], flags: string): Alternative {
  const literal = branches.length === 1 && branches[0].elements.every(
    /** Individual characters and start/end assertions have no branching or repetition. */
    element => element.type === 'Character' || (element.type === 'Assertion' && (element.kind === 'start' || element.kind === 'end')),
  );
  const parts = branches.length === 1 && !/[im]/.test(flags) ? branches[0].elements : [];
  return { label, source, prefix: literalEdge(parts, false), suffix: literalEdge(parts, true), literal };
}

/** Read the provable case-sensitive text next to an input anchor. */
function literalEdge(elements: AST.Element[], end: boolean): string {
  const [anchor, ...rest] = end ? elements.slice().reverse() : elements;
  if (anchor?.type !== 'Assertion' || anchor.kind !== (end ? 'end' : 'start')) return '';
  const edge: string[] = [];
  /** Consume mandatory literal characters, following simple anchored groups. */
  function append(parts: AST.Element[]): boolean {
    for (const element of parts) {
      if (element.type === 'Character') edge.push(String.fromCodePoint(element.value));
      else if ((element.type === 'CapturingGroup' || (element.type === 'Group' && !element.modifiers)) && element.alternatives.length === 1) {
        const child = element.alternatives[0].elements;
        if (!append(end ? child.slice().reverse() : child)) return false;
      } else return false;
    }
    return true;
  }
  append(rest);
  return (end ? edge.reverse() : edge).join('');
}

/** An arbitrary substitution may satisfy the filter if both anchored edges fit. */
function compatibleTitle(branch: Alternative, parts: TestTitle): boolean {
  const first = parts[0];
  const last = parts[parts.length - 1];
  return (first.startsWith(branch.prefix) || branch.prefix.startsWith(first)) &&
    (last.endsWith(branch.suffix) || branch.suffix.endsWith(last));
}

/** Find branches that cannot select any observed title, with a bound on regex execution. */
export function unmatchedTestPatterns(pattern: string, node: boolean, titles: readonly TestTitle[]): string[] {
  if (pattern.length > 4096) return [];
  const literal = node ? /^\/(.*)\/([a-z]*)$/.exec(pattern) : null;
  const source = literal?.[1] ?? pattern;
  const flags = literal?.[2] ?? '';
  // Earlier names can advance a sticky filter, so allow every possible start.
  const matchFlags = flags.replace('y', '');
  try {
    // Match the runtime's regex syntax before splitting. Reset stateful regexes
    // per title so state can never be the sole reason for a warning.
    new RegExp(source, flags);
    const branches = alternatives(source, flags);
    const literalMisses = new Set<Alternative>();
    const complex: Alternative[] = [];
    for (const branch of branches) {
      if (!branch.literal) { complex.push(branch); continue; }
      const expression = new RegExp(branch.source, matchFlags);
      const matched = titles.some(/** An arbitrary substitution might satisfy the filter. */ parts => {
        if (parts.length > 1) return compatibleTitle(branch, parts);
        expression.lastIndex = 0;
        return expression.test(parts[0]);
      });
      if (!matched) literalMisses.add(branch);
    }
    const complexMisses = complex.length === 0 ? [] : runInNewContext(`
      branches.filter(branch => {
        const expression = new RegExp(branch.source, matchFlags);
        return !titles.some(parts => {
          if (parts.length === 1) {
            expression.lastIndex = 0;
            return expression.test(parts[0]);
          }
          return compatibleTitle(branch, parts);
        });
      })
    `, { branches: complex, matchFlags, titles, compatibleTitle }, { timeout: 50 }) as Alternative[];
    const missing = new Set([...literalMisses, ...complexMisses]);
    return [...new Set(branches.filter(/** Keep filter order even when some branches need bounded evaluation. */ branch => missing.has(branch)).map(branch => branch.label))];
  } catch {
    return [];
  }
}

/** Measure bounded edit distance for a readable closest-title suggestion. */
function editDistance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_entry, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const previous = row[j];
      row[j] = Math.min(row[j - 1] + 1, previous + 1, diagonal + Number(left[i - 1] !== right[j - 1]));
      diagonal = previous;
    }
  }
  return row[right.length];
}

/** Select the closest observed title, preserving source order for ties. */
export function closestTestTitle(pattern: string, titles: readonly TestTitle[]): string {
  const query = pattern.replace(/^\^|\$$/g, '').slice(0, 120).toLowerCase();
  let closest = '';
  let distance = Infinity;
  for (const parts of titles) {
    const title = parts.join('${…}');
    const score = editDistance(query, title.slice(0, 120).toLowerCase());
    if (score < distance) { closest = title; distance = score; }
  }
  return closest.slice(0, 160);
}
