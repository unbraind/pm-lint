import { parse } from '@babel/parser';
import type { Node } from '@babel/types';
import type { TestRunner } from './test-command.ts';

/** A test title represented by literal fragments separated by arbitrary runtime text. */
export type TestTitle = readonly string[];

type Binding = 'test' | 'suite' | 'namespace' | 'context';
const RUNNER_MODULES = { node: ['node:test'], bun: ['bun:test', 'node:test'], vitest: ['vitest'], jest: ['@jest/globals'] };
const TEST_BINDINGS = new Map<string, Binding>([['test', 'test'], ['it', 'test'], ['describe', 'suite'], ['suite', 'suite'], ['specify', 'test']]);
const MODIFIERS = new Set(['skip', 'only', 'todo', 'fails', 'concurrent', 'sequential', 'serial']);

type Call = { binding: Binding; each: boolean; uncertain: boolean };

/** Read the test API as a dotted member chain, including curried table tests. */
function testCallee(node: Node, bindings: ReadonlyMap<string, Binding>): Call | undefined {
  if (node.type === 'Identifier') {
    const binding = bindings.get(node.name);
    return binding === undefined ? undefined : { binding, each: false, uncertain: false };
  }
  if (node.type === 'MemberExpression') {
    const base = testCallee(node.object, bindings);
    if (!base) return undefined;
    const name = !node.computed && node.property.type === 'Identifier' ? node.property.name : undefined;
    const member = name === undefined ? undefined : TEST_BINDINGS.get(name);
    if (member !== undefined && (base.binding === 'namespace' || base.binding === 'test')) return { ...base, binding: member };
    if (base.binding === 'context') return name === 'test' ? { ...base, binding: 'test' } : undefined;
    if (name === 'each') return { ...base, each: true };
    return { ...base, uncertain: base.uncertain || !MODIFIERS.has(name ?? '') };
  }
  if (node.type === 'CallExpression' || node.type === 'TaggedTemplateExpression') {
    const base = testCallee(node.type === 'CallExpression' ? node.callee : node.tag, bindings);
    return base && { ...base, uncertain: base.uncertain || !base.each };
  }
  return undefined;
}

/** Extract cooked JS strings and treat template and table substitutions as wildcards. */
function titleParts(node: Node | undefined, each: boolean): string[] | undefined {
  if (node?.type === 'StringLiteral') return each ? node.value.split(/%[%sdifjoOp#$]|\$[\w.]+/g) : [node.value];
  if (node?.type === 'TemplateLiteral') {
    return node.quasis.flatMap(/** Keep the static parts, preserving wildcard boundaries. */ part => {
      // Babel rejects invalid escape sequences in untagged templates.
      const cooked = part.value.cooked!;
      return each ? cooked.split(/%[%sdifjoOp#$]|\$[\w.]+/g) : [cooked];
    });
  }
  return undefined;
}

/** Concatenate a suite and child title without losing dynamic boundaries. */
function joinTitle(parent: TestTitle, child: TestTitle): TestTitle {
  return [...parent.slice(0, -1), parent[parent.length - 1] + ' ' + child[0], ...child.slice(1)];
}

/** Walk only AST child nodes, ignoring source ranges, tokens and comments. */
function children(node: Node): Node[] {
  return Object.values(node).flat().filter(/** Babel represents syntax nodes with a string type. */ (value): value is Node => typeof value?.type === 'string');
}

/** Collect the identifiers declared by a binding pattern, excluding defaults and property keys. */
function boundNames(node: Node | null): string[] {
  switch (node?.type) {
    case 'Identifier': return [node.name];
    case 'AssignmentPattern': return boundNames(node.left);
    case 'RestElement': return boundNames(node.argument);
    case 'ObjectProperty': return boundNames(node.value);
    case 'ObjectPattern': return node.properties.flatMap(boundNames);
    case 'ArrayPattern': return node.elements.flatMap(boundNames);
    default: return [];
  }
}

/** Hide names redeclared by a nested function or a lexical block. */
function shadowedBindings(scope: ReadonlyMap<string, Binding>, bindings: readonly Node[]): ReadonlyMap<string, Binding> {
  const hidden = bindings.flatMap(boundNames);
  if (!hidden.some(/** Copy the map only when a runner binding is affected. */ name => scope.has(name))) return scope;
  const local = new Map(scope);
  for (const name of hidden) local.delete(name);
  return local;
}

/** Collect declarations whose bindings apply to the entire current block. */
function blockBindings(block: Extract<Node, { type: 'BlockStatement' }>): Node[] {
  return block.body.flatMap(/** Keep only declarations that introduce local names. */ statement => {
    if (statement.type === 'VariableDeclaration') return statement.declarations.map(/** Use the binding pattern, excluding the initializer. */ declaration => declaration.id);
    if ((statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') && statement.id) return [statement.id];
    return [];
  });
}

/** Match a CommonJS require of the active runner, without running it. */
function isRunnerRequire(node: Node | null | undefined, modules: readonly string[]): boolean {
  return node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require' &&
    node.arguments[0]?.type === 'StringLiteral' && modules.includes(node.arguments[0].value);
}

/** Index the runner bindings that are visible through imports or top-level CommonJS declarations. */
function readBindings(program: ReturnType<typeof parse>['program'], runner: keyof typeof RUNNER_MODULES): Map<string, Binding> {
  const bindings = new Map(runner === 'node' || runner === 'bun' ? [] : TEST_BINDINGS);
  const modules = RUNNER_MODULES[runner];
  for (const raw of program.body) {
    const statement = raw.type === 'ExportNamedDeclaration' ? raw.declaration : raw;
    if (statement?.type === 'ImportDeclaration') {
      for (const specifier of statement.specifiers) {
        const name = specifier.type === 'ImportSpecifier' && specifier.imported.type === 'Identifier' ? specifier.imported.name : 'test';
        const binding = specifier.type === 'ImportNamespaceSpecifier' ? 'namespace' : TEST_BINDINGS.get(name);
        if (modules.includes(statement.source.value) && binding) bindings.set(specifier.local.name, binding);
        else bindings.delete(specifier.local.name);
      }
    }
    if ((statement?.type === 'FunctionDeclaration' || statement?.type === 'ClassDeclaration') && statement.id) bindings.delete(statement.id.name);
    if (statement?.type === 'VariableDeclaration') {
      for (const { id, init } of statement.declarations) {
        for (const name of boundNames(id)) bindings.delete(name);
        if (id.type === 'Identifier' && isRunnerRequire(init, modules)) bindings.set(id.name, 'test');
        if (id.type === 'ObjectPattern' && isRunnerRequire(init, modules)) {
          for (const property of id.properties) {
            if (property.type !== 'ObjectProperty' || property.key.type !== 'Identifier' || property.value.type !== 'Identifier') continue;
            const binding = TEST_BINDINGS.get(property.key.name);
            if (binding) bindings.set(property.value.name, binding);
          }
        }
      }
    }
  }
  return bindings;
}

/** Extract provable titles, or leave the file undiagnosed when registration is dynamic. */
export function readTestTitles(source: string, runner: Exclude<TestRunner, 'pytest'>, path = 'test.ts'): TestTitle[] | undefined {
  const titles: TestTitle[] = [];
  let uncertain = false;
  try {
    const jsx = /\.[jt]sx$/.test(path) || ((runner === 'jest' || runner === 'vitest') && /\.[cm]?js$/.test(path));
    const { program } = parse(source, { sourceType: 'unambiguous', plugins: ['typescript', ...(jsx ? ['jsx' as const] : []), 'decorators-legacy'], attachComment: false });
    const bindings = readBindings(program, runner);
    /** Follow lexical suite nesting and Node's test-context subtests. */
    function visit(node: Node, scope: ReadonlyMap<string, Binding>, parent?: TestTitle) {
      if (uncertain) return;
      if (node.type === 'BlockStatement') scope = shadowedBindings(scope, blockBindings(node));
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'ObjectMethod' || node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod') {
        scope = shadowedBindings(scope, node.params);
      }
      if (node.type === 'CallExpression') {
        const call = testCallee(node.callee, scope);
        if (call) {
          const parts = titleParts(node.arguments[0], call.each);
          if (!parts || call.uncertain || call.binding === 'namespace' || call.binding === 'context') { uncertain = true; return; }
          const full = parent === undefined ? parts : joinTitle(parent, parts);
          if (runner === 'node') {
            // Node also matches the trimmed full name. An empty name falls
            // back to the callback name, which can be a runtime value.
            if (parts.length === 1 && parts[0] === '') { uncertain = true; return; }
            const normalized = full.slice();
            const last = normalized.length - 1;
            normalized[0] = normalized[0].trimStart();
            normalized[last] = normalized[last].trimEnd();
            titles.push(normalized);
            if (parent !== undefined || normalized[0] !== parts[0] || normalized[last] !== parts[last]) titles.push(parts);
          } else if (call.binding === 'test') titles.push(full);
          for (const argument of node.arguments) {
            if (argument.type !== 'ArrowFunctionExpression' && argument.type !== 'FunctionExpression') continue;
            const nested = new Map(shadowedBindings(scope, argument.params));
            const context = argument.params[0];
            if (runner === 'node' && !call.each && context?.type === 'Identifier') nested.set(context.name, 'context');
            visit(argument.body, nested, full);
          }
          return;
        }
        if (node.arguments.some(/** Passing a runner binding to a helper can register arbitrary titles. */ arg => {
          const passed = testCallee(arg, scope);
          return passed !== undefined && passed.binding !== 'context';
        })) { uncertain = true; return; }
      }
      if (node.type === 'VariableDeclarator' && node.init) {
        const assigned = testCallee(node.init, scope);
        if (assigned && assigned.binding !== 'context') { uncertain = true; return; }
      }
      for (const child of children(node)) visit(child, scope, parent);
    }
    visit(program, bindings);
  } catch {
    return undefined;
  }
  return uncertain || titles.length === 0 ? undefined : titles;
}
