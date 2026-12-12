# Contributing

`dr` is a deterministic deep-research pipeline CLI. The caller supplies the
intelligence; the CLI holds state, validates, fetches, and gates. Read
`docs/rfc/01_*.rfc.md` before changing pipeline behavior - the RFC is the
spec the tests enforce.

## Setup

```sh
pnpm install
pnpm build     # tsdown bundle + templates into dist/
pnpm test      # builds first (pretest), then runs the vitest suite
```

Node via mise. pnpm is the package manager (Corepack or standalone).

## Before you commit

- `pnpm typecheck` - tsc --noEmit, strict.
- `pnpm lint` - Biome check over src, tests, scripts.
- `pnpm test` - the full suite; the e2e tests drive the built binary.
- `pnpm smoke` - fixture run end to end; exits green or the script fails.

The test suite includes the oracle histories. Run `pnpm test:oracles` for
mutation testing across the owned source files. Check the baseline line
before reading the gap count. A provisional result means at least one law
failed on unchanged code. A completed run can still have gaps.

Lefthook runs Biome and tsc on staged files at pre-commit and TruffleHog at
pre-push once installed (`pnpm exec lefthook install`).

## Pull requests

- One concern per PR. The CLI never calls a model - keep it that way; caller
  intelligence stays outside the tool.
- New pipeline behavior needs a test that fails without it.
- Commit messages: a conventional prefix (`feat:`, `fix:`, `docs:`, `chore:`)
  and a plain imperative summary line; no agent co-author lines. `feat:` and
  `fix:` start a release and set its version; `docs:` and `chore:` alone do
  not (see Releases).
- `main` is the only branch. PRs squash-merge and the branch deletes.

## Releases

release-please keeps a release PR open on `main`. It bumps the version in
`package.json` and writes `CHANGELOG.md` from the commit prefixes since the
last release. Merging that PR tags the release, and the `publish` job in
`.github/workflows/release.yml` publishes the package to npm with trusted
publishing. No npm token is stored anywhere. Do not edit `CHANGELOG.md` by
hand.

The `publish` job publishes only the merge commit of the release PR, and
only when the release tag points at that commit and matches its
`package.json` version. When it refuses, it prints how to publish the release
from the right run.
