# pm-lint

Lint item titles, acceptance criteria, closure evidence, and related context. Use `pm validate` for structure and references, `pm health` for workspace health, and `pm duplicates` for duplicate discovery.

`@unbrained/pm-lint` is published on npm. It requires Node.js `>=22.18.0` and `@unbrained/pm-cli` `>=2026.11.23`. On Node.js 23 and on 24 before 24.11 it works too, but npm shows an engine warning for `@babel/parser`. It runs through the pm host and has no separate executable. An npm or Bun install makes the SDK available. Activate the extension in each tracker to use `pm lint`.

## Install and activate

Use one recipe in a new project.

**npm**

```sh
npm install --save-dev @unbrained/pm-lint @unbrained/pm-cli
npx --no-install pm init lint-consumer --defaults --agent-guidance skip --no-merge-fence
npx --no-install pm package install ./node_modules/@unbrained/pm-lint
npx --no-install pm lint rules
```

**Bun**

```sh
bun add --dev @unbrained/pm-lint @unbrained/pm-cli
bunx --bun --no-install pm init lint-consumer --defaults --agent-guidance skip --no-merge-fence
bunx --bun --no-install pm package install ./node_modules/@unbrained/pm-lint
bunx --bun --no-install pm lint rules
```

In an existing, initialized tracker with the host on your path, run `pm package install npm:@unbrained/pm-lint`. The `npm:` prefix selects the registry. A bare package name is treated as a local path. For a global SDK install, use `npm i -g @unbrained/pm-lint` or `bun add -g @unbrained/pm-lint`.

## Try a finding

In the new tracker created above, add a sample task without acceptance criteria. The first lint exits 1 with PML002. After adding criteria it exits 0.

```sh
export PATH="$PWD/node_modules/.bin:$PATH"
pm create --id sample --title 'Describe the expected behavior' --type Task --create-mode progressive
pm lint --id sample --rule PML002 --json
pm update sample --ac 'The report lists each selected item'
pm lint --id sample --rule PML002 --json
```

Other ways to run lint:

```sh
pm lint rules --json
pm lint --output-include item_id,rule,title,excerpt --output-budget 2000
pm lint --rule PML002 --rule PML004 --fail-on warn
pm lint --disable PML006 --severity error --type Feature --status open
pm lint --id sample --since 2026-10-01
```

To select another tracker from the command line, pass its directory in `--pm-path`.

`--rule`, `--disable` and `--id` are repeatable. `--rule` selects exactly those rules and can re-enable rules disabled in settings; `--disable` wins when both flags name the same rule. `--severity` overrides every enabled rule's severity. `--fail-on` defaults to `error` and is inclusive: `warn` fails on warnings and errors, `info` on every finding. `--since` selects items updated on or after a calendar date (UTC) or explicitly zoned ISO timestamp. Types match the names in `pm schema list`. `--status` accepts comma-separated status names or aliases and overrides each rule's default scope. Unknown types, statuses, and item IDs fail the command. Item IDs can omit the tracker prefix.

The commands use the host renderer: TOON by default and global `--json` for automation. Every finding has `item_id`, `rule`, `severity`, `field`, `hint`, the item `title`, and an `excerpt` of the offending value trimmed to at most 160 characters. Missing-field findings use an empty excerpt. PML003 excerpts the first failing criterion; PML009 excerpts the unresolvable blocker reference. Treat diagnostic output as source context: it may contain private item text.

`summary` counts findings for every rule and severity, including zeros. `scanned` is the selected item count; `corpus_count` and `complete_list` prove the entire tracker was read before selection. Lint never edits an item or records test results in the scanned tracker. Both `pm lint` and `pm lint rules` declare the SDK `read_output` contract, so host projection (`--output-include` / `--output-exclude`), row limits, output budgets and `--output-cursor` continuations apply. Bounded output can contain fewer rows than `count`; read the host truncation receipt and follow every cursor, or use `--output-budget unbounded --output-limit unbounded` for a full report. Exit status and summary describe the full evaluation even when rendered rows are bounded.

`pm lint rules` lists each rule's code, default severity, default scope, field, description, hint and settings key.

## MCP

Start `pm-mcp` from the project with `PM_MCP_PROFILE=custom PM_MCP_TOOLS=pm_run`. Call `pm_run` with `{"action":"lint","options":{"rule":["PML002"],"id":["sample"]}}`. PM CLI 2026.12.29 exposes core item tools in its default profile. Enable `pm_run` to reach extension commands.

## Incremental complete lint

```bash
pm lint incremental --state lint.local.json --rebuild --json
```

After editing an item, run the incremental scan again.

```bash
pm lint incremental --state lint.local.json --json
```

The first scan requires `--rebuild`. Later scans retain the **complete** result,
including findings on unchanged items. Each rule/item pair records its declared
native-field dependencies and outcome. An unchanged local predicate and its
bounded excerpt are reused; titles and full source digests come from the current
SDK read. `incremental.by_rule` reports actual predicate calls and reused pairs.
The receipt and findings support the host's TOON/JSON projection, output budgets
and continuation controls. The checkpoint itself is never printed.

| Rules | Declared inputs |
| --- | --- |
| PML001 | title |
| PML002 | type, acceptance criteria |
| PML003 | title, acceptance criteria |
| PML004 | title, resolution, actual result, close reason/time, comments |
| PML006 | type, files, tests |
| PML008 | title, description, notes |
| PML005, PML007, PML009, PML010 | Global: clock/activity, hierarchy, local blocker references, SDK duplicate clusters |
| PML011 | Fresh on every scan: linked tests and local test files |

Status affects every pair's applicability. Global predicates run on every scan
within their configured scope. The SDK owns duplicate analysis. PML011 rereads
test files on each incremental scan, including when there are no item events.
Every scan still certifies the complete corpus, hashes native metadata and
drains SDK event pages. This reduces rule evaluation work, while retaining full
read and certification costs. It is separate from `pm lint --since`, which
selects a partial set of items by time.

Cursor loss, missing history anchors, unrecorded native imports, rule/dependency
version changes and policy/status-role drift refuse explicitly. Review the
typed `refusal.code` and `refusal.remedy`, then use `--rebuild`. Foreign state is
skipped even with `--rebuild`; choose a separate file. A malformed checkpoint
must be preserved or removed deliberately before rebuilding. Limits are 50,000
items, 1,000,000 event rows per invocation (including anchor verification) and
64 MiB per checkpoint. No scan silently truncates.

Keep this derived cache in a trusted, ignored file: it includes item ids,
dependency hashes, outcome bits and bounded finding excerpts. Its checksum
detects accidental damage; it is not an authenticity signature. The file adapter
uses a core token-owned lease, checks current checkpoint ownership and re-reads
all source revisions through the SDK before fenced atomic publication. Peers'
checkpoints and foreign records are preserved. Native item state is read only.
Checkpoint and baseline publication finishes all awaited work before a final
synchronous generation/byte/access-policy check and rename under its held lease
or lock. New sidecars are owner-only (`0600` or stricter under the umask);
existing access bits, owner and group are retained. Staging files stay private
until commit, and cleanup verifies staging identity, owned bytes and access
policy before unlinking. Foreign data is retained even when it overwrites the
same staging inode.

The typed SDK exposes `lintIncremental`, `IncrementalLintSource`,
`IncrementalCheckpoint`, strict checkpoint/request parsers, `RULE_DEPENDENCIES`
and `IncrementalRefusal`. A source injects native SDK complete reads, event pages
and configured policy/roles, so hosted adapters can use their own compare-and-set
checkpoint storage. The optional `filesystemLintSource` / `lintIncrementalFile`
adapter implements the CLI's local cache. See the [SDK example](docs/incremental-example.md)
and [measured validation](docs/incremental-validation.md).

## Release approval

The [daily release caller](.github/workflows/release.yml) uses the pinned
pm-ops workflow to prepare releases on `main` at 03:23 UTC and reconcile
pending releases hourly at minute 41. Manual dispatch from `main` can also
request retirement of an owned, unpublished release candidate. The canonical
repository and `PM_RELEASE_APPROVED=true` are required for preparation and
automated release-tag continuation.

The shared workflow uses npm trusted publishing (OIDC) and provenance for
`@unbrained/pm-lint`. Local npm publication requires maintainer authentication
and prepublish checks. See
[npm release records](https://github.com/unbraind/pm-lint/blob/main/docs/npm-release-records.md) for registry releases outside
the Git tag history.

## Evidence-backed baselines

Use a baseline to keep specific old findings visible while failing every new finding. Each finding now includes `rule_version`, a SHA-256 `source_digest` of its full canonical source item, and `disposition` (`new` or `debt`). Digests include all item metadata and full text, including text beyond the displayed excerpt. Any source-item change invalidates its acknowledgments; unrelated new items preserve existing debt. Rule semantics changes require a `RULE_VERSION` increment and invalidate older evidence.

Try this with `jq` in the sample tracker. The first lint exits 1 and saves the observed evidence.

```sh
pm create --id debt-example --title 'Document a known gap' --type Task --create-mode progressive
pm lint --id debt-example --rule PML002 --json > finding.json
```

Review the finding and its item before acknowledging it.

```bash
pm lint acknowledge --baseline lint-baseline.json \
  --id "$(jq -r '.findings[0].item_id' finding.json)" --rule PML002 \
  --reason 'Legacy criteria debt scheduled for repair' \
  --rule-version "$(jq -r '.findings[0].rule_version' finding.json)" \
  --source-digest "$(jq -r '.findings[0].source_digest' finding.json)"
pm lint --baseline lint-baseline.json --json
pm lint --baseline lint-baseline.json \
  --output-include item_id,rule,disposition --output-budget 2000
```

Acknowledgment creates or updates only the named JSON file. It rechecks the complete tracker and refuses missing findings or changed evidence. A nonempty reason of at most 1,000 characters is required. There is no bulk acknowledgment or wildcard. A PML011 acknowledgment covers the current findings for one item. The digest includes the inspected test sources, so changes to that evidence require a fresh acknowledgment. Commit the reviewable baseline file alongside the policy decision. Cooperating CLI writers use an exclusive lock and atomic replacement; a busy lock returns a retry remedy. Do not edit the file concurrently with a command.

The baseline gate requires the complete tracker and all default rules. It refuses selection flags, severity/failure-threshold overrides, disabled rules and nondefault lint settings with `unsafe_policy`; restore default settings before using it. Output retains **all** findings and the ordinary per-rule summary, adds `debt_count`, `new_count`, `stale_count`, and labels each row. `stale_count` includes resolved findings and obsolete evidence; stale entries never count as debt. Exit `0` means no new findings, `1` means new findings at **any** severity (`fail_on: info`), and `2` is a typed baseline refusal with `code`, `message` and `remedy`. Malformed or missing baseline files fail closed. Host projection and continuation controls apply to baseline checks too.

The SDK exports `LintBaseline`, `Acknowledgment`, `BaselineRefusal`, `parseBaseline`, `sourceDigest`, `RULE_VERSION` and `acknowledgeFinding`. `lintItems(client, pmRoot, { baseline })` uses the same complete gate on any SDK tracker backend. SDK baseline refusals throw `BaselineRefusal`. CLI command handlers adapt them with `createPmCliExpectedError`: exit 2, the same domain code and message, and the remedy in `context.nextSteps`. The host owns error rendering and expected-error classification. This replaces the former successful-output `{ ok: false, refusal: { code, message, remedy } }` envelope; CLI consumers must read the native error diagnostic instead (on the error stream). Successful lint and acknowledgment receipts are unchanged. See [the SDK example](docs/baseline-example.md), [public-data validation](docs/baseline-validation.md) and [SDK adoption evidence](docs/sdk-adoption-validation.md). A baseline records an explicit authoring-debt decision; it does not certify that the finding or its reason is true.

## Acceptance-criterion witnesses

`pm lint witnesses --contract criterion-witnesses.json` checks the declared link
from **every** stored criterion to a linked test, a file observation, or explicitly
pending proof. It never runs code, reads a Git history, fetches URLs, or guesses
that prose establishes support. Core SDK criteria parsing and certified complete
reads apply to every lifecycle status, including closed and canceled items.

```sh
printf '%s\n' '{"version":1,"bindings":[]}' > criterion-witnesses.json
pm lint witnesses --contract criterion-witnesses.json --json
pm lint witnesses --contract criterion-witnesses.json \
  --output-include item_id,criterion,state,citation --output-budget 2000
```

An empty contract is the start: the command lists every criterion as `missing` and exits with 1 until each has a witness. The strict version 1 JSON contract contains `bindings`, each with `item_id`, exact
`criterion` text, and a nonempty `witnesses` array. Unknown keys and duplicate
item/criterion bindings refuse. Criteria use core's semicolon boundaries; exact
text identity survives reordering and unrelated item edits. Every criterion
without a binding reports `missing`, even if its item contains tests or comments.

| Witness kind | Required fields beyond `kind` | Meaning |
| --- | --- | --- |
| `test` | `command` and/or `path`, `sha256`, `outcome` | Match one exact linked-test declaration; `sourceDigest(test)` binds all metadata, including provenance and assertions |
| `observation` | `path`, `sha256`, `outcome` | Hash the exact local artifact bytes with `observationDigest(bytes)` |
| `pending` | `reason` | Explicitly unfinished proof with a nonblank reason |

Test and observation outcomes are explicitly declared `pass` or `fail`. A
`supported` row means the reference and digest match the declaration. It does
**not** certify that a test ran, that an observation proves the criterion, or
that a claimed outcome is true. Digest refreshes require evidence review.
`pending` is visible unfinished work and always fails the gate.

| State | Interpretation |
| --- | --- |
| `supported` | Evidence reference and complete digest match a declared pass |
| `pending` | Proof is explicitly deferred |
| `missing` | Current criterion has no declared binding |
| `dangling` | Referenced item, linked test, or file does not exist |
| `stale` | Criterion text was removed/changed, or referenced evidence digest changed |
| `contradictory` | Outcome declares failure against the criterion, or test identity is ambiguous |

Each witness produces a row. A failing outcome plus stale/dangling evidence
produces both findings so neither condition hides the other. Mixed pass/fail
witnesses remain contradictory; passing evidence cannot suppress any failure or
pending proof. Removed-item bindings are dangling; removed-criterion bindings
are stale, and replacement criteria remain missing until explicitly bound.

Observation paths are relative to the evidence workspace. They retain exact
citation spelling, including `:line[:column]` or `#Lline[-Lline]`; the digest
covers the whole file. Traversal, absolute observation paths and symlinks escaping
the workspace refuse. Missing files are dangling; unreadable artifacts refuse.
Test paths are exact tracker identities, with no filesystem lookup.

The host renders TOON by default or JSON with `--json`. `findings` rows carry
`item_id`, `criterion`, `state`, exact `citation`, and a remedy. Rows sort by exact
UTF-16 `item_id`, `criterion`, `citation`, then `state`, independently of host locale
and declaration order. Unicode spellings are never normalized. Counts and summary
cover the full evaluation; host projection, budgets, row limits and cursor
continuations apply. `count` counts finding rows, `criteria_count` counts stored
criteria, and `corpus_count` counts certified items. Exit `0` means every finding is
`supported`, including when the tracker has no criteria (a contract binding for a
removed item still emits `dangling` and exits `1`), `1` means any
unfinished/invalid proof, and `2` means a typed refusal with `code`, `message` and
`remedy`. SDK input/I/O refusals throw `WitnessRefusal`; incomplete tracker reads
remain SDK errors and never become a passing empty corpus.

SDK exports include `lintWitnesses(client, contract, evidenceRoot)`,
`parseWitnessContract`, `readWitnessContract`, `observationDigest`,
`WitnessRefusal`, and typed contract/result interfaces. The sidecar and artifacts
are caller-owned local inputs; the client can target any supported tracker
backend. No witness command changes tracker data. See the
[SDK and JSON example](docs/witness-example.md) and
[public tracker validation](docs/witness-validation.md).

## Linked test files and names

```bash
pm lint --rule PML011
pm lint --rule PML011 --status closed,canceled
```

PML011 checks unfinished items by default. To include every configured lifecycle
status, set `lint.rules.PML011.scope` to `"all"` in tracker settings. A missing
file reports its project-relative path. An unmatched name filter reports the
pattern or alternative and a closest title from the named files.

The rule reads literal file arguments to `node --test`, `bun test`, Vitest,
Jest and pytest. It recognizes Node and Bun `--test-name-pattern`, Bun
`-t`, and Vitest and Jest `-t` or `--testNamePattern`. It reads pytest
`-k` for file existence only. Node also accepts `/pattern/flags` and lint
ignores `--test-skip-pattern`. Use a `./` prefix for Bun file arguments
so Bun treats them as paths. Use Jest’s `--runTestsByPath` for exact file
arguments. Nested suite names are joined with spaces.

Lint handles literal shell words, `&&`, environment assignments, `timeout`,
`npx` and `npm run … --`. It never executes a command. Unresolved glob or
directory arguments, shell expansion and dynamically computed test titles
can leave a command undiagnosed. Template literal substitutions are treated
as wildcards. The rule reads each source file once per scan, up to 2 MiB.
It inspects filters up to 4,096 UTF-16 code units and 128 alternatives.

Project-scoped links resolve from the source workspace identified by the host.
This works in a plain directory without Git. PML011 stays silent if the host
cannot identify a workspace or the tracker selected by `--pm-path` is outside
that workspace. Absolute paths and symlinks are inspected only when they stay
inside the workspace. Embedded callers can pass the local workspace root as
the fifth argument to `lintItems` or the second to `filesystemLintSource`.

## Without git

Linting, incremental checkpoints, rule listing, acknowledgment, baseline checks and witness checks work in plain directory trackers without a git executable. These commands do not require repository history. The SDK baseline model is independent of git and tracker storage; CLI baseline and checkpoint files use the local filesystem.

| Code | Default severity | Default scope | Field | Checks |
| --- | --- | --- | --- | --- |
| PML001 | warn | non_terminal | title | Placeholder, under three words, or ticket-only title |
| PML002 | error | non_terminal | acceptance_criteria | Feature, Issue or Task lacks criteria |
| PML003 | warn | non_terminal | acceptance_criteria | Placeholder criterion, title restatement, or fewer than three words without an observable noun or verb |
| PML004 | error | closed | resolution | Missing closure evidence beyond the title |
| PML005 | warn | active | updated_at | Stale in-progress work or stale ownership without recent activity |
| PML006 | info | all | files | Feature has neither linked files nor linked tests |
| PML007 | warn | non_terminal | parent | Epic has no children in the complete tracker |
| PML008 | info | non_terminal | description | Description or notes only repeat the title |
| PML009 | error | blocked | blocked_reason | Missing blocker reason or unresolvable local blocker |
| PML010 | warn | active | title | Active titles form SDK duplicate clusters |
| PML011 | warn | non_terminal | tests | Missing linked test files and name filters with unmatched alternatives |

Authoring rules skip terminal history by default. `non_terminal` and `active` cover unfinished statuses, including blocked and draft. PML010 uses statuses carrying the SDK registry's active or blocked roles. Scope restricts which items emit findings; hierarchy and duplicate context still use the complete corpus. A per-rule `scope` setting changes that default; explicit `--status` takes precedence over settings and evaluates every enabled rule on the named lifecycle. Rule-specific conditions still apply (for example, PML002 checks only work types and PML005 checks working or owned work). Working statuses carry the active role without default-open; custom status names retain those semantics.

PML003 deliberately flags vague assertions rather than requiring every fragment to match a verb whitelist. `works`, `done`, `fixed`, `complete`, `ok`, `as expected`, `looks good`, `should work`, `TBD`, `N/A`, and `see description` are rejected, as are assertions identical to the title. Concrete examples such as `pm-cli-data.json regenerated`, `Any drifted snippet is corrected in all locales`, and `Publication and deployment state distinguished from candidate validation` pass. Semicolons and newlines delimit assertions; the first vague fragment produces one item-level finding. The short-fragment check uses English words. Review warnings on short criteria in other languages. A lint result does not verify the outcome itself.

Each rule is individually configurable. Heuristics are authoring prompts and do not certify the truth of item evidence. PML010 uses the public SDK `analyzeDuplicateItems` capability on the certified active corpus. It preserves the SDK scorer and candidate-pair safety bound. The SDK caps output at 1,000 clusters; reaching that cap causes an error because complete duplicate findings cannot be proven. A refused SDK analysis fails the command rather than reporting a passing gate.

Place a `lint` section in the tracker's `settings.json`:

```json
{
  "lint": {
    "enable": ["PML001"],
    "disable": ["PML006"],
    "failOn": "error",
    "rules": {
      "PML003": { "severity": "info", "scope": "all" },
      "PML005": { "parameters": { "staleDays": 14 } },
      "PML010": { "enabled": true, "parameters": { "threshold": 0.92 } }
    }
  }
}
```

All rules start enabled. Settings apply enable/disable lists, then per-rule entries, then CLI overrides. Supported severities are `error`, `warn`, and `info`. Supported scopes are `all`, `non_terminal`, `active`, `terminal`, `closed`, `canceled`, `open`, `in_progress`, and `blocked`. Lifecycle scopes use configured SDK registry roles: closed means terminal-done, canceled means terminal-canceled, open means default-open, and in-progress means active without default-open. `staleDays` must be finite and positive; duplicate `threshold` must be greater than zero and at most one. Unknown codes, parameters, keys and invalid values are errors. The package reads `lint` through the public SDK `readSettingsSection` API. The SDK owns document parsing and typed refusals (`settings_section_document_malformed` and `settings_section_invalid`); pm-lint retains rule codes, lifecycle scopes, numeric windows and precedence because these are package policy. An absent section uses the defaults. Core schema and sibling extension sections remain independent.

Exit code `0` means no finding met the failure threshold. Exit code `1` means one or more findings met it. Invalid arguments, settings, incomplete storage, or refused duplicate analysis cause a host error and nonzero exit, rather than a clean lint receipt.

A tracker quality gate can start with errors and progressively adopt warnings:

```yaml
- run: npm ci
- run: pm lint --fail-on error --json
```

Run the host in a workspace where the package is activated. The package's own `release:check` covers identity/privacy, TypeScript, ESLint, jscpd, docstrings, all authored source coverage, production audit, package contents, changelog, release attestation and packed npm/native-Bun consumers.

Dogfood receipts, heuristic tuning decisions, coverage and behavioural revert proofs are recorded in the package tracker. The aggregate before/after corpus comparison and hand-checked PML003 sample are in [the dogfood report](docs/dogfood-round.md). Public evidence contains only aggregate counts and generic verdicts; raw titles, criteria and tracker configuration stay out of the repository.

## Portable organization authoring rules

`pm lint pack --pack authoring-rules.json` checks semantic authoring conventions
through the same certified complete reader as the built-in rules. It reads every
status, then applies the pack's explicit selectors. It does not change items or
settings. pm-presets can distribute configuration and templates; core owns field
types; this contract adds organization-specific assertions over canonical text.
See the shipped [example pack](examples/authoring-rules.json).
Measured public-data and adapter evidence is in the
[validation report](docs/portable-rule-packs-validation.md).

```sh
pm lint pack --pack ./node_modules/@unbrained/pm-lint/examples/authoring-rules.json
pm lint pack --pack ./node_modules/@unbrained/pm-lint/examples/authoring-rules.json --json
```

The command exits with 1 when an item breaks a rule of severity `error`; warnings alone exit with 0.

The strict version 1 contract is `{ "version": 1, "rules": [...] }`. Each rule
requires `id`, `field`, `predicate`, `severity`, `explanation`, and `remedy`.
Rule ids are unique, case-sensitive ASCII identifiers beginning with a letter;
subsequent characters may be letters, digits, `_`, `.` or `-`. Unknown keys fail
at every level, including predicates and selectors; unknown versions fail closed.

| Property | Version 1 semantics |
| --- | --- |
| `field` | `tags`, `priority`, `title`, `description`, `acceptance_criteria`, `definition_of_ready`, `resolution`, `blocked_reason`, `outcome`, `value`, `why_now` |
| `predicate` | `{ "op": "present" }`, or `{ "op": "contains" / "not_contains" / "starts_with", "value": "literal" }`, or `{ "op": "min_length" / "max_length", "value": integer }` |
| `severity` | `info`, `warn`, `error`; only failed `error` assertions fail the gate |
| `explanation`, `remedy` | Required nonblank organization-authored diagnostic text, at most 256 characters each |
| `when` | Optional object with `statuses` and/or `types` exact string arrays; OR within each array, AND between them; no selector means all items |

Matching is case-sensitive and literal, including characters such as `*` and `+`.
Missing text fields behave as empty strings. `present` tests trimmed nonemptiness;
other predicates use the original text. Length counts UTF-16 code units.
Regex, glob and executable expression modes refuse with `unsafe_pattern` and a
literal-predicate remedy. There are no imports, nested expressions or commands.

Hard ceilings are 64 KiB of UTF-8 JSON, 64 rules, 64 characters per id/selector,
32 values per selector list, 512 characters per literal, 65,536 characters per
checked item field or length threshold, 100,000 potential item/rule pairs before
selection, and 1,000 findings. Empty rule/selector arrays refuse. Exceeding a
ceiling returns `limit_exceeded`; no partial result can pass. For SDK input the
byte ceiling applies to the detached canonical pack; for files it also applies
to the raw bytes, including whitespace. Regular files only are accepted.
Literal ceilings count UTF-16 code units before and after SDK tag normalization;
case mappings that expand a tag past 512 units return `limit_exceeded` on every
SDK and CLI path. Accepted canonical packs remain valid when parsed again.

Rows contain `item_id`, `rule`, `field`, `severity`, `explanation` and `remedy`.
They sort by exact item id then rule id, independent of locale, declaration order
and storage order. Receipts include corpus/check/finding counts, severity counts
and core's complete-list certificate. Item titles and text are not copied into
rows. Host output budgets and continuation controls apply to `findings` in TOON
and JSON. Exit codes are 0 for no error findings, 1 for error findings, and 2 for
typed pack refusals (`invalid_pack`, `unsafe_pattern`, `limit_exceeded`, `pack_io`, `conflicting_pack`).
Core read/certification failures retain core's diagnostic instead of becoming a
successful or partial pack result. Baseline acknowledgments do not suppress pack
rules; they belong to the separate built-in lint command.

```ts
import { PmClient } from '@unbrained/pm-cli/sdk';
import { lintRulePack, readRulePack, RulePackRefusal } from '@unbrained/pm-lint';
import type { RulePack } from '@unbrained/pm-lint';

const pack: RulePack = await readRulePack('authoring-rules.json');
try {
  const result = await lintRulePack(new PmClient({ pmRoot: '.agents/pm' }), pack);
  console.log(result.summary, result.exit_code);
} catch (error) {
  if (error instanceof RulePackRefusal) console.error(error.code, error.remedy);
  else throw error;
}
```

`parseRulePack(unknown)` validates SDK-supplied data. `lintRulePack` accepts the
`listAllComplete` portion of the typed `PmClient` contract so adapters can supply
the same certified canonical metadata without filesystem access in the evaluator.
Tests compare real TOON and legacy JSON Markdown reader results; the pinned host
migrates legacy Markdown during reading. These tests do not attest hosted database
or network deployment. Pack semantics never inspect storage paths or invoke git.

## Conflicting rule-pack witnesses

Run `pm lint conflicts --pack ./node_modules/@unbrained/pm-lint/examples/conflicting-rules.json` (or add `--json`)
before applying an organization policy. The typed `analyzeRulePack` SDK returns
the smallest conflicting rule-ID set for required/forbidden tags, inclusive
native priority ranges and text-length bounds. Rule ordering never changes
identities or witness selection. Selectors must overlap for rules to conflict.

Literal text predicates outside the proof fragment return `unknown` with rule
IDs and a remedy. Proven contradictions stop `pm lint pack` before its tracker
read. See the [grammar, example and exit contracts](docs/conflicting-rule-packs.md)
and the shipped [conflicting pack](examples/conflicting-rules.json). These
observational commands also work in plain directory trackers without git.

## Minimal authoring repair previews

`pm lint repair --id lint-consumer-sample --json` returns one revision-bound patch
and explicit questions. `--revision <sha256>` refuses saved context after a
source edit. TOON is the default; JSON uses the same compact receipt. A successful
preview exits 0 even when questions remain. Typed refusals exit 2 with a code and
remedy; incomplete SDK reads remain errors.

The only patches are title-edge whitespace and SDK tag normalization (including
duplicates). Blank titles, missing or vague acceptance criteria, absent Issue
expected behavior, and other lint findings stay questions. Markdown body,
criteria, relationships, status, ownership and evidence are never authored.
Patches are limited to 16 KiB and one target per invocation. `remaining_mechanical`
is the projected mechanical count; `validation` carries core's disposable semantic
validation and its unresolved commit constraints. This does not certify substantive
answers or future application.

`previewAuthoringRepairs(pmRoot, { id, revision? })` exposes the same typed SDK
receipt and throws `RepairRefusal` with `code` and `remedy`. Revisions bind original
item bytes and all SDK-read native fields; plan keys also bind the certified
corpus and lint configuration. Every invocation reads fresh state. There is no
apply, saved-plan import, sync, journal recovery or background worker. A consumer
that applies a patch must revalidate the target revision under its SDK mutation
preconditions immediately before writing.

SDK reads can create caches and migrate legacy documents, so all reads and core
mutation validation run in an owned temporary snapshot. Source fingerprints
reject concurrent edits; preview leaves source files, caches, history and journals
unchanged. Foreign runtime, lock, journal, checkpoint, search and executable extension state is excluded with
reasons in `excluded_state`; no peer record is replayed or deleted. Scratch files
are removed when the invocation finishes. Referenced schema must stay in retained tracker directories (for example `schema/`); references into excluded operational state refuse rather than falling back to defaults. Configuration and regular native
tracker files are required; unsafe filesystem entries refuse with a remedy.

Repair previews work in plain directory trackers without git. They require local
tracker storage for byte-bound evidence; hosted database/network execution is not
attested. See [the SDK example](docs/repair-preview-example.md) and
[validation evidence](docs/repair-preview-validation.md).

Every workflow job granted write permissions, including CodeQL, Dependabot and
reusable workflow calls, requires the exact repository `unbraind/pm-lint`.

Changelog generation explicitly includes empty daily release windows. When a
daily version tag has no qualifying tracker changes, its section says
“No changes.” Current in-progress fixes remain under Unreleased until their
release window is selected.

## Try a packed build

In the package checkout, run `npm ci`, `npm run build`, then `npm pack`. Copy the archive into a fresh consumer directory. Install the host and archive with npm or Bun, initialize a tracker, and activate `./node_modules/@unbrained/pm-lint` as shown above. You can also activate the archive directly with `pm package install ./*.tgz` when the directory contains just that archive.
