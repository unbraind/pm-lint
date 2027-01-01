import { isAbsolute, sep } from 'node:path';

/** Split literal shell words and && chains without expanding or executing anything. */
export function splitTestCommand(command: string): string[][] | undefined {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let started = false;
  let quote = '';
  /** Preserve empty quoted arguments and joined quoted/unquoted fragments. */
  function finishWord() {
    if (started) words.push(word);
    word = '';
    started = false;
  }
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (char === quote) { quote = ''; continue; }
    if (quote === "'") { word += char; continue; }
    if (char === '\\') {
      const next = command[++i];
      if (next === undefined) return undefined;
      if (next === '\n') continue;
      word += quote === '"' && !'"\\$`'.includes(next) ? '\\' + next : next;
      started = true;
      continue;
    }
    if (char === '`') return undefined;
    if (char === '$' && (/[\w$#?*!@{([-]/.test(command[i + 1] ?? '') || (!quote && /['"]/.test(command[i + 1] ?? '')))) return undefined;
    if (quote) { word += char; continue; }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (char === '#' && !started) {
      if (command.slice(i).trimEnd().includes('\n')) return undefined;
      break;
    }
    if (char === '&' && command[i + 1] === '&') {
      finishWord();
      if (!words.length) return undefined;
      segments.push(words);
      words = [];
      i++;
      continue;
    }
    if (char === '\n' && command.slice(i).trim()) return undefined;
    if (/\s/.test(char)) { finishWord(); continue; }
    if (';&|<>()*?[]{!'.includes(char) || (char === '~' && !started)) return undefined;
    word += char;
    started = true;
  }
  finishWord();
  if (quote || !words.length) return undefined;
  segments.push(words);
  return segments;
}

/** Runners whose file and filter operands can be inspected statically. */
export type TestRunner = 'node' | 'bun' | 'vitest' | 'jest' | 'pytest';

/** One runner invocation with literal file operands and name filters. */
export interface TestInvocation {
  runner: TestRunner;
  files: string[];
  patterns: string[];
  exactFiles: boolean;
}

const NAME_OPTIONS: Record<TestRunner, readonly string[]> = {
  node: ['--test-name-pattern'],
  bun: ['-t', '--test-name-pattern'],
  vitest: ['-t', '--testNamePattern', '--test-name-pattern'],
  jest: ['-t', '--testNamePattern', '--test-name-pattern'],
  pytest: [],
};

const VALUE_OPTIONS = {
  node: ['--test-skip-pattern', '--test-concurrency', '--test-reporter', '--test-reporter-destination', '--test-timeout', '--test-isolation', '--experimental-test-isolation'],
  bun: ['--timeout', '--reporter', '--reporter-outfile', '--max-concurrency', '--rerun-each', '--seed'],
  vitest: ['--reporter', '--testTimeout', '--maxWorkers'],
  jest: ['--reporters', '--testTimeout', '--maxWorkers', '-w'],
  pytest: ['-k', '-m', '--maxfail', '--tb'],
} satisfies Record<TestRunner, string[]>;

const SWITCH_OPTIONS = {
  node: ['--test', '--no-warnings', '--expose-gc', '--no-concurrent-array-buffer-sweeping', '--enable-source-maps', '--experimental-strip-types', '--experimental-transform-types', '--experimental-test-coverage', '--test-only', '--test-force-exit'],
  bun: ['--bail', '--dots', '--coverage', '--only', '--todo', '--concurrent', '--randomize'],
  vitest: ['--run', '--watch', '--coverage', '--no-color', '--passWithNoTests'],
  jest: ['--runInBand', '-i', '--watchAll=false', '--coverage', '--no-cache', '--silent', '--runTestsByPath'],
  pytest: ['-q', '-v', '-vv', '-x', '-s', '--collect-only', '--disable-warnings'],
} satisfies Record<TestRunner, string[]>;

/** Limit file operands to unambiguous source names, including pytest node IDs. */
function fileOperand(runner: TestRunner, value: string): string | undefined {
  const path = runner === 'pytest' ? value.split('::', 1)[0] : value;
  const extension = runner === 'pytest' ? /\.py$/ : /\.(?:[cm]?[jt]s|[jt]sx)$/;
  return extension.test(path) && !/[*?[\]{}]/.test(path) ? path : undefined;
}

/** Skip only known options so their values cannot be confused with file operands. */
function readInvocation(words: string[]): TestInvocation | undefined {
  const runner = words[0] as TestRunner;
  if (!Object.hasOwn(NAME_OPTIONS, runner)) return undefined;
  const args = words.slice(1);
  if (runner === 'bun' && args.shift() !== 'test') return undefined;
  if (runner === 'vitest' && (args[0] === 'run' || args[0] === 'watch')) args.shift();

  const files: string[] = [];
  const patterns: string[] = [];
  let options = true;
  let exactFiles = true;
  let jestExact = false;
  let nodeTest = false;
  for (let i = 0; i < args.length; i++) {
    const value = args[i];
    if (options && value === '--') { options = false; continue; }
    if (options && value.startsWith('-')) {
      if (SWITCH_OPTIONS[runner].includes(value)) {
        if (value === '--test') nodeTest = true;
        if (value === '--runTestsByPath') jestExact = true;
        continue;
      }
      const eq = value.indexOf('=');
      const flag = eq === -1 ? value : value.slice(0, eq);
      const nameFilter = NAME_OPTIONS[runner].includes(flag);
      if (!nameFilter && !VALUE_OPTIONS[runner].includes(flag)) return undefined;
      const operand = eq === -1 ? args[++i] : value.slice(eq + 1);
      if (operand === undefined) return undefined;
      if (nameFilter) patterns.push(operand);
      continue;
    }
    // Node parses runner options before its first positional operand.
    if (runner === 'node') {
      options = false;
      if (value.startsWith('-')) continue;
    }
    const file = fileOperand(runner, value);
    if (file === undefined) { exactFiles = false; continue; }
    // Bun treats bare operands as substring filters over discovered files.
    if (runner === 'bun' && !isAbsolute(file) && !file.startsWith('./') && !file.startsWith('.' + sep)) { exactFiles = false; continue; }
    files.push(file);
  }
  if (runner === 'node' && !nodeTest) return undefined;
  if (runner === 'jest' && !jestExact) return { runner, files: [], patterns, exactFiles: false };
  return { runner, files, patterns, exactFiles };
}

const CHANGES_SHELL = /^(?:cd|pushd|popd|export|unset|set|source|\.|eval|alias|exec)$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z_0-9]*=/;

/** Unwrap only literal, working-directory-preserving runner prefixes. */
function unwrap(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    if (ASSIGNMENT.test(word) || word === 'env') { i++; continue; }
    if (word === 'npx') {
      i++;
      while (['-y', '--yes', '--no-install', '--'].includes(words[i])) i++;
      continue;
    }
    if (word === 'timeout') {
      i++;
      while (i < words.length) {
        const option = words[i];
        if (option === '--') { i++; break; }
        if (/^(?:--foreground|--preserve-status|--verbose|-v|--signal=\w+|--kill-after=[\d.]+[smhd]?)$/.test(option)) { i++; continue; }
        if (['-s', '--signal', '-k', '--kill-after'].includes(option)) { i += 2; continue; }
        break;
      }
      if (!/^\d+(?:\.\d+)?[smhd]?$/.test(words[i])) return [];
      i++;
      continue;
    }
    break;
  }
  return words.slice(i);
}

/** Resolve npm scripts using the caller's bounded project manifest reader. */
export function testInvocations(command: string, script: (name: string) => string | undefined): TestInvocation[] {
  const invocations: TestInvocation[] = [];
  /** Match npm's literal argument forwarding to the last shell segment of the script. */
  function inspect(value: string, forwarded: string[], depth: number) {
    const segments = splitTestCommand(value);
    if (!segments || depth > 4) return;
    segments[segments.length - 1].push(...forwarded);
    for (const segment of segments) {
      const words = unwrap(segment);
      if (CHANGES_SHELL.test(words[0]) || segment.every(/** A standalone assignment persists into the next command. */ word => ASSIGNMENT.test(word))) break;
      if (words[0] === 'npm' && (words[1] === 'run' || words[1] === 'run-script') && words[2] && (words.length === 3 || words[3] === '--')) {
        const body = script(words[2]);
        if (body !== undefined) inspect(body, words.slice(4), depth + 1);
        continue;
      }
      const invocation = readInvocation(words);
      if (invocation) invocations.push(invocation);
    }
  }
  inspect(command, [], 0);
  return invocations;
}
