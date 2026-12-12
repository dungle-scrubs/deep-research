# Repository instructions

Read [the contributor guide](CONTRIBUTING.md) before changing pipeline behavior.
Architecture decisions live in `docs/adr/`. Read the governing decision before changing its behavior.

<!-- BEGIN @tanstack/oracles (template 4) -->

## Oracle tests

The maintainers own the laws in `tests/**/*.oracle.test.ts`. Get their
approval for a new law or a change to an existing promise. Record its
authority and limits. Probe the real CLI and keep a reproducible example.

Write the failing history before changing production code. Predict each
observable outcome from the contract independently of the implementation.
Give each law a calibration that rejects a wrong answer. Keep assertions,
budgets and existing histories intact. Fix failures before adding more cases.

Run `pnpm test:oracles` for the gap check. Read the baseline first, then
investigate each surviving change. Report gaps separately from confirmed
bugs, with the affected rule and the share of inputs that failed.
Run `pnpm typecheck` and `pnpm lint`. Biome checks both source and tests.
The Oracles ESLint preset requires a parser that supports this project's
TypeScript version.

Read the matching installed skill in full before each task.

- Explore a behavior with `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md`.
- Change a law, oracle or covered function with `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`.
- Review an oracle with `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md`.
- Evaluate findings with `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md`.
- Upgrade the framework with `node_modules/@tanstack/oracles/skills/oracles-setup/SKILL.md`.

<!-- END @tanstack/oracles -->
