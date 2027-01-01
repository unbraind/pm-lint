import { runInNewContext } from 'node:vm';
import { RegExpParser, visitRegExpAST } from '@eslint-community/regexpp';
import type { AST } from '@eslint-community/regexpp';
import type { TestTitle } from './test-titles.ts';

interface Alternative {
  label: string;
  source: string;
  prefix: string;
  literal: boolean;
}

const parser = new RegExpParser();

/** Find positive alternatives without splitting escaped pipes, character classes or assertions. */
function alternatives(source: string, flags: string): Alternative[] {
  const mode = { unicode: flags.includes('u'), unicodeSets: flags.includes('v') };
  const pattern = parser.parsePattern(source, 0, source.length, mode);
  let group: AST.Pattern | AST.Group | AST.CapturingGroup = pattern;
  // Descend through mandatory concatenation only. Quantified and asserted branches
  // can interact, so the complete expression is the unit of evidence there.
  while (group.alternatives.length === 1) {
    const nested: (AST.Group | AST.CapturingGroup)[] = group.alternatives[0].elements.filter(/** Find immediate, unquantified, unconditional groups. */ element => element.type === 'Group' || element.type === 'CapturingGroup');
    if (nested.length !== 1) break;
    group = nested[0];
  }
  let backreference = false;
  visitRegExpAST(pattern, { /** Removing a branch can change the numbering of a backreference. */ onBackreferenceEnter() { backreference = true; } });
  if (backreference || group.alternatives.length === 1) return [describeAlternative(source, source, pattern.alternatives, flags)];
  const first = group.alternatives[0].start;
  const last = group.alternatives[group.alternatives.length - 1].end;
  return group.alternatives.map(/** Preserve anchors and group context when isolating a branch. */ branch => {
    if (group === pattern) return describeAlternative(branch.raw, branch.raw, [branch], flags);
    const isolated = source.slice(0, first) + branch.raw + source.slice(last);
    const ast = parser.parsePattern(isolated, 0, isolated.length, mode);
    return describeAlternative(branch.raw, isolated, ast.alternatives, flags);
  });
}

/** Classify expressions without backtracking for the common literal-filter case. */
function describeAlternative(label: string, source: string, branches: readonly AST.Alternative[], flags: string): Alternative {
  const literal = branches.length === 1 && branches[0].elements.every(
    /** Individual characters and start/end assertions have no branching or repetition. */
    element => element.type === 'Character' || (element.type === 'Assertion' && (element.kind === 'start' || element.kind === 'end')),
  );
  return { label, source, prefix: literalPrefix(branches, flags), literal };
}

/** Read the provable, case-sensitive prefix of an anchored branch. */
function literalPrefix(branches: readonly AST.Alternative[], flags: string): string {
  if (branches.length !== 1 || /[im]/.test(flags)) return '';
  const [anchor, ...rest] = branches[0].elements;
  if (anchor?.type !== 'Assertion' || anchor.kind !== 'start') return '';
  let prefix = '';
  /** Consume mandatory literal characters, following simple anchored groups. */
  function append(elements: AST.Element[]): boolean {
    for (const element of elements) {
      if (element.type === 'Character') prefix += String.fromCodePoint(element.value);
      else if ((element.type === 'CapturingGroup' || (element.type === 'Group' && !element.modifiers)) && element.alternatives.length === 1) {
        if (!append(element.alternatives[0].elements)) return false;
      } else return false;
    }
    return true;
  }
  append(rest);
  return prefix;
}

/** Find branches that cannot select any observed title, with a bound on regex execution. */
export function unmatchedTestPatterns(pattern: string, node: boolean, titles: readonly TestTitle[]): string[] {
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
    const literalMisses = new Set<string>();
    const complex: Alternative[] = [];
    for (const branch of branches) {
      if (!branch.literal) { complex.push(branch); continue; }
      const expression = new RegExp(branch.source, matchFlags);
      const matched = titles.some(/** An arbitrary substitution might satisfy the filter. */ parts => {
        if (parts.length > 1) return parts[0].startsWith(branch.prefix) || branch.prefix.startsWith(parts[0]);
        expression.lastIndex = 0;
        return expression.test(parts[0]);
      });
      if (!matched) literalMisses.add(branch.label);
    }
    const complexMisses = complex.length === 0 ? [] : runInNewContext(`
      branches.filter(branch => {
        const expression = new RegExp(branch.source, matchFlags);
        return !titles.some(parts => {
          if (parts.length === 1) {
            expression.lastIndex = 0;
            return expression.test(parts[0]);
          }
          return parts[0].startsWith(branch.prefix) || branch.prefix.startsWith(parts[0]);
        });
      }).map(branch => branch.label)
    `, { branches: complex, matchFlags, titles }, { timeout: 50 }) as string[];
    const missing = new Set([...literalMisses, ...complexMisses]);
    return [...new Set(branches.map(/** Keep filter order even when some branches need bounded evaluation. */ branch => branch.label).filter(label => missing.has(label)))];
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
