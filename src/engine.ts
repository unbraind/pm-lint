import { certifyCompleteListResult, createPmCliExpectedError, normalizeItemId, normalizeStatusInput, readSettings } from '@unbrained/pm-cli/sdk';
import type { ItemMetadata, PmClient, PmCompleteListCertificate, PmCompleteListResult } from '@unbrained/pm-cli/sdk';
import { analyzeDuplicateItems } from '@unbrained/pm-cli/sdk/query';
import type { DuplicateItemsAnalysis } from '@unbrained/pm-cli/sdk/query';
import { RULES } from './rules.ts';
import { readLintSettings, resolveConfig } from './settings.ts';
import type { LintOptions } from './settings.ts';
import type { Finding, LintConfig, RuleCode, RuleScope, Severity } from './types.ts';
import { assertBaselinePolicy, isAcknowledged, parseBaseline, RULE_VERSION, sourceDigest } from './baseline.ts';
import { DEFAULT_STATUSES, readLintStatuses } from './statuses.ts';
import type { LintStatusRegistry } from './statuses.ts';
import type { Rule, RuleContext } from './rules.ts';
import { linkedTestInspector } from './linked-tests.ts';
import type { LinkedTestInspection } from './linked-tests.ts';

/** Privacy-conscious lint result with corpus certification and deterministic exit status. */
export interface LintResult {
  debt_count: number;
  new_count: number;
  /** Entries whose finding is absent or evidence has changed; never treated as current debt. */
  stale_count: number;
  findings: Finding[];
  count: number;
  scanned: number;
  corpus_count: number;
  /** Findings counted by rule and severity so CI can trend rule pressure at a glance. */
  summary: Record<RuleCode, Record<Severity, number>>;
  complete_list: PmCompleteListCertificate;
  fail_on: Severity;
  exit_code: number;
}

/** Map severities to their stable CI ordering. */
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, error: 2 };

/** Maximum characters of offending text one finding carries. */
export const EXCERPT_LIMIT = 160;

/** Trim one offending value and bound it to the documented excerpt ceiling. */
export function excerptText(value: string): string {
  return value.trim().slice(0, EXCERPT_LIMIT);
}

/** Decide whether one item status falls inside a rule's lifecycle scope. */
export function inScope(scope: RuleScope, status: string, registry: LintStatusRegistry = DEFAULT_STATUSES): boolean {
  if (scope === 'all') return true;
  if (scope === 'non_terminal' || scope === 'active') return !registry.terminal_statuses.has(status);
  if (scope === 'terminal') return registry.terminal_statuses.has(status);
  if (scope === 'closed') return registry.terminal_done_statuses.has(status);
  if (scope === 'canceled') return registry.terminal_canceled_statuses.has(status);
  if (scope === 'blocked') return registry.blocked_statuses.has(status);
  const open = registry.by_id.get(status)?.roles.includes('default_open') === true;
  return scope === 'open' ? open : registry.active_statuses.has(status) && !open;
}

/** Parse a comma-separated status selection into nonempty status tokens. */
export function statusSelection(value: string): string[] {
  const statuses = value.split(',').map(/** Trim surrounding whitespace from each status. */ entry => entry.trim()).filter(/** Refuse a selection that names no status. */ entry => entry !== '');
  if (statuses.length === 0) throw new Error('--status requires one or more statuses');
  return statuses;
}

/** Parse a calendar date or an explicitly zoned ISO timestamp without permissive Date coercion. */
export function sinceTimestamp(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) throw new Error('--since requires a calendar date or zoned ISO timestamp');
  const time = Date.parse(value);
  const calendar = value.slice(0, 10);
  const day = Date.parse(calendar);
  if (!Number.isFinite(time) || new Date(day).toISOString().slice(0, 10) !== calendar) throw new Error('Invalid --since date');
  return time;
}

/** Compare stored and requested statuses using the SDK's write normalization. */
function selectedStatus(status: string, registry: LintStatusRegistry): string {
  return normalizeStatusInput(status, registry) ?? status;
}

/** Give invalid selectors a distinct failure and a way to discover valid values. */
function selectionError(code: string, message: string, remedy: string): never {
  throw createPmCliExpectedError(message, { context: { code, nextSteps: [remedy] } });
}

/** Apply selection after whole-corpus certification, retaining complete relationship context. */
function selectItems(items: readonly ItemMetadata[], options: LintOptions, registry: LintStatusRegistry): ItemMetadata[] {
  const since = options.since === undefined ? undefined : sinceTimestamp(options.since);
  const ids = options.id === undefined ? undefined : new Set(options.id);
  const statuses = options.status === undefined ? undefined : new Set(statusSelection(options.status).map(
    /** Follow native writes for aliases while allowing exact legacy values. */
    status => selectedStatus(status, registry),
  ));
  if (ids && [...ids].some(/** Refuse an ID absent from the certified tracker. */ id => !items.some(/** Match the selected canonical ID. */ item => item.id === id))) {
    selectionError('lint_unknown_item', 'Unknown lint item id', 'Run pm list --all and use an item ID from this tracker.');
  }
  if (statuses && [...statuses].some(/** Accept statuses declared by schema or present on legacy items. */ status =>
    !registry.by_id.has(status) && !items.some(/** Keep older, unregistered status values selectable. */ item => selectedStatus(item.status, registry) === status))) {
    selectionError('lint_unknown_status', 'Unknown lint status', 'Run pm schema list and use a status from this tracker.');
  }
  return items.filter(/** Filters restrict findings while rules retain the complete corpus. */ item => (options.type === undefined || item.type === options.type) && (statuses === undefined || statuses.has(selectedStatus(item.status, registry))) && (ids === undefined || ids.has(item.id)) && (since === undefined || Date.parse(item.updated_at) >= since));
}

/** Reconcile the SDK duplicate scan with certified active counts before using its findings. */
export function duplicateItemIds(result: DuplicateItemsAnalysis, items: readonly ItemMetadata[], registry: LintStatusRegistry = DEFAULT_STATUSES): Set<string> {
  const active = items.filter(/** Match the SDK duplicate operation's explicit lifecycle selection. */ item => registry.active_statuses.has(item.status) || registry.blocked_statuses.has(item.status));
  if (result.cost.item_count !== active.length) throw new Error('Duplicate source does not match the certified corpus');
  if (result.count >= 1000) throw new Error('SDK duplicate cluster cap reached; completeness cannot be proven');
  const ids = new Set<string>();
  for (const cluster of result.clusters) {
    for (const item of cluster.items) ids.add(item.id);
  }
  return ids;
}

/** Lint the certified SDK corpus, reuse SDK duplication analysis and fail on configured severity. */
export async function lintItems(client: PmClient, pmRoot: string, options: LintOptions = {}, now: number = Date.now(), workspaceRoot?: string): Promise<LintResult> {
  const config = resolveConfig(await readLintSettings(pmRoot), options);
  const baseline = options.baseline === undefined ? undefined : parseBaseline(options.baseline);
  if (baseline !== undefined) assertBaselinePolicy(config, resolveConfig(undefined), options);
  const source = await client.listAllComplete();
  const { id, type } = options;
  if (type !== undefined && !source.items.some(/** Keep filtering by types on legacy items. */ item => item.type === type)) {
    const schema = await client.schemaList();
    if (![...schema.builtin, ...schema.custom, ...schema.extension].some(/** A registered type may currently have no items. */ entry => entry.name === type)) {
      selectionError('lint_unknown_type', 'Unknown lint item type', 'Run pm schema list and use an item type from this tracker.');
    }
  }
  if (id !== undefined) {
    const { id_prefix } = await readSettings(pmRoot);
    options = { ...options, id: id.map(/** Retain exact legacy IDs and apply native prefix handling to short IDs. */ value =>
      source.items.some(/** A canonical ID can also use an older prefix. */ item => item.id === value) ? value : normalizeItemId(value, id_prefix)) };
  }
  return lintCorpus(source, config, options, now, await readLintStatuses(pmRoot), evaluateRule, config.rules.PML011.enabled ? linkedTestInspector(workspaceRoot, pmRoot) : undefined);
}

/** Optional evaluation strategy; rendering and complete result accounting remain shared. */
export type RuleEvaluator = (rule: Rule, item: ItemMetadata, context: RuleContext) => { matched: boolean; excerpt: string; inspection?: LinkedTestInspection };

/** Evaluate an SDK-certified snapshot with the same rule engine used by ordinary lint. */
export function lintCorpus(source: PmCompleteListResult, config: LintConfig, options: LintOptions = {}, now: number = Date.now(), statuses: LintStatusRegistry = DEFAULT_STATUSES, evaluate: RuleEvaluator = evaluateRule, linkedTests?: RuleContext['linkedTests']): LintResult {
  const baseline = options.baseline === undefined ? undefined : parseBaseline(options.baseline);
  const corpus = certifyCompleteListResult(source);
  const selected = selectItems(corpus.items, options, statuses);
  let duplicateIds = new Set<string>();
  if (config.rules.PML010.enabled) {
    const active = corpus.items.filter(/** The SDK receives only the registry's active lifecycle corpus. */ item => statuses.active_statuses.has(item.status) || statuses.blocked_statuses.has(item.status));
    const duplicates = analyzeDuplicateItems(active, { threshold: config.rules.PML010.parameters.threshold ?? 0.92, limit: 1000 });
    duplicateIds = duplicateItemIds(duplicates, corpus.items, statuses);
  }
  const findings: Finding[] = [];
  let acknowledged = 0;
  const summary = Object.fromEntries(RULES.map(/** Every rule reports a stable per-severity count, zero included. */ rule => [rule.code, { info: 0, warn: 0, error: 0 }])) as Record<RuleCode, Record<Severity, number>>;
  for (const item of selected) {
    for (const rule of RULES) {
      const effective = config.rules[rule.code];
      if (!effective.enabled) continue;
      // An explicit --status selection overrides every rule's scope: the caller named the lifecycle to judge.
      if (options.status === undefined && !inScope(effective.scope, item.status, statuses)) continue;
      const context = { items: corpus.items, now, parameters: effective.parameters, duplicateIds, statuses, linkedTests };
      const verdict = evaluate(rule, item, context);
      if (!verdict.matched) continue;
      const inspection = verdict.inspection;
      const digest = sourceDigest(inspection === undefined ? item : [item, inspection]);
      const rows = inspection?.diagnostics ?? [{ excerpt: verdict.excerpt, detail: '' }];
      const accepted = baseline !== undefined && isAcknowledged({ item_id: item.id, rule: rule.code, rule_version: RULE_VERSION, source_digest: digest }, baseline);
      if (accepted) acknowledged += 1;
      for (const { excerpt, detail } of rows) {
        findings.push({ item_id: item.id, rule: rule.code, rule_version: RULE_VERSION, source_digest: digest, disposition: accepted ? 'debt' : 'new', severity: effective.severity, field: rule.field, hint: detail ? `${detail} ${rule.hint}` : rule.hint, title: item.title, excerpt: inspection === undefined ? excerpt : excerptText(excerpt) });
      }
      summary[rule.code][effective.severity] += rows.length;
    }
  }
  findings.sort(/** Keep host output deterministic independently of tracker scan ordering. */ (left, right) => left.item_id.localeCompare(right.item_id) || left.rule.localeCompare(right.rule));
  const debtCount = findings.filter(/** Retain acknowledged debt in the ordinary finding rows. */ finding => finding.disposition === 'debt').length;
  const staleCount = baseline === undefined ? 0 : baseline.acknowledgments.length - acknowledged;
  const failed = findings.some(/** Baseline gates fail every new finding; ordinary lint retains severity policy. */ finding => baseline === undefined ? SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[config.failOn] : finding.disposition === 'new');
  return { findings, debt_count: debtCount, new_count: findings.length - debtCount, stale_count: staleCount, count: findings.length, scanned: selected.length, corpus_count: corpus.items.length, summary, complete_list: corpus.complete_list, fail_on: baseline === undefined ? config.failOn : 'info', exit_code: failed ? 1 : 0 };
}

/** Default full-scan evaluator; incremental scans replace only this predicate call. */
export function evaluateRule(rule: Rule, item: ItemMetadata, context: RuleContext): ReturnType<RuleEvaluator> {
  if (rule.inspect !== undefined) {
    const inspection = rule.inspect(item, context);
    const first = inspection?.diagnostics[0];
    return { matched: first !== undefined, excerpt: excerptText(first?.excerpt ?? ''), inspection };
  }
  const matched = rule.check(item, context);
  return { matched, excerpt: matched ? excerptText(rule.excerpt?.(item, context) ?? '') : '' };
}
