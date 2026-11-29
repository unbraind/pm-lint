# npm releases outside the tag history

The main changelog groups changes by Git tag. On 2026-11-29 UTC, two published npm versions had no matching tag. These dated observations remain useful after a release owner restores a tag.

## 2026.11.5

The shipped changelog lists the SDK repair for preview transport and replay equality. The next tagged window, 2026.11.6, also lists that repair. [Changelog at the release commit](https://github.com/unbraind/pm-lint/blob/99825c76096b00c7bfda4b1b4111c0a6eb23138f/CHANGELOG.md)

npm published `@unbrained/pm-lint@2026.11.5` on November 5. Daily Release run 42017095728, attempt 2, verified the merged release and published on its first try at 16:08:40 UTC. GitHub rejected the tag push at 16:08:53 UTC with `fatal error in commit_refs_rules`. GitHub release creation, `resume_release` and `verify_bun` were skipped. The server message leaves the cause undetermined. [Release job](https://github.com/unbraind/pm-lint/actions/runs/42017095728/job/127309201562) · [Attempt 2](https://github.com/unbraind/pm-lint/actions/runs/42017095728/attempts/2)

| Artifact or reference | Evidence verified on 2026-11-29 UTC |
| --- | --- |
| Registry artifact | The downloaded tarball's SHA-256 was `a40771cc5dd2eeac4ac787281b701729d01a41dcc3660e91c1ac5500fed72918`, matching the release job's verified handoff. [Registry metadata](https://registry.npmjs.org/@unbrained%2fpm-lint/2026.11.5) |
| Provenance | `npm audit signatures` verified the publish and SLSA v1 bundles for this version. The tarball's SHA-512 matched both subjects and the registry integrity value. Its hex digest was `8df91662364e65312b326bea26f77967290dd561167e34c7b36c3e73ca32a169a69e4b7818cbef93d2aa9fb83d1382ab01e2b9e2ffadf57f6763fd4845419e37`. SLSA identifies the starting commit `75fc0ad3de5cfaf5d67d23bc081ae889b4f97acd` and attempt 2. [npm attestations](https://registry.npmjs.org/-/npm/v1/attestations/@unbrained%2fpm-lint@2026.11.5) |
| Release commit | The prepared commit `5962375e04f7dd3e5ff2d6e800070cd069d97b8d` and merged commit `99825c76096b00c7bfda4b1b4111c0a6eb23138f` share tree `f7ce87498f267afd4f7d79301a29b773431cd138`. The merged commit is the intended tag target. [PR #61](https://github.com/unbraind/pm-lint/pull/61) |
| GitHub delivery | `git ls-remote --exit-code --tags origin refs/tags/v2026.11.05` returned 2 with no match. GitHub returned HTTP 404 for the release by tag. The owner has the remaining tag and release-notes steps. [Owner recovery](https://github.com/unbraind/pm-lint/issues/114) |
| Consumer verification | In separate empty projects, npm 11.17.0 and Bun 1.3.5 each installed the exact registry coordinate with scripts disabled. Node 24.19.0 and Bun 1.3.5 each imported the extension and read package version `2026.11.5`. These checks ran on November 29. The workflow's November 5 Bun job remains skipped. [Workflow job](https://github.com/unbraind/pm-lint/actions/runs/42017095728/job/127364737495) |

If the exact ref is still absent, the release owner can restore the lightweight tag from a current clone with the following command. Verify the remote commit before creating the historical GitHub release from its approved notes.

```sh
git push origin 99825c76096b00c7bfda4b1b4111c0a6eb23138f:refs/tags/v2026.11.05
```

## 2026.10.13

npm records `@unbrained/pm-lint@2026.10.13` as published on October 26 at 12:29:00 UTC with `gitHead` `d7be5946289aed317aff4d7de73c9935a2b6d39e`. On November 29 its registry metadata listed no provenance attestation, and GitHub had neither a matching tag nor a release. The first recorded Daily Release run was on October 28. There is no evidence of a rejected tag push for the October 26 publication. [Registry metadata](https://registry.npmjs.org/@unbrained%2fpm-lint/2026.10.13) · [Scoped package metadata](https://github.com/unbraind/pm-lint/commit/d7be5946289aed317aff4d7de73c9935a2b6d39e)
