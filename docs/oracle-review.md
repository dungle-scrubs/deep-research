# Evidence checks for the CLI

This record covers the seven oracle suites in this revision. The comparison build was [0.2.1](https://github.com/dungle-scrubs/deep-research/commit/56cbfda9a491d1df32507398940e884e71135e04). Review started at `19f1f1b84db86215e66f08249bab748840b2e9e8`. Run `pnpm test` for the histories and `pnpm test:oracles --contexts 5 --no-store` for the separate mutation check. The seed for mutations is 1212.

## What distinguished the builds

- Two URLs led to one successful response URL. The old CLI reported two documents and rejected a single-source briefing. The new CLI kept both original links and both locators on one document. A completed 0.2.1 fixture still resumed with two documents and no additional worker or fetch calls. Removing the legacy comparison broke that resume.
- With usage and tool-result events around the main reply, 0.2.1 rejected the stream. The new CLI kept the reply. Treating a child assistant as the main one failed 24 of the original 141 worker checks.
- On the first review build, changing a supported statement or locator before the next batch carried its old support forward. Removing the ledger also allowed a final batch of skips. The corrected CLI returned E401 for each and advanced the unchanged control. Failed retry writes now leave the retained page and ledger intact.
- The first review build accepted a discarded claim as verified and omitted the warning on an unreachable citation beside a working one. The table histories check each row, including rows before and after a valid one.
- The second review build refused completed 0.2.1 reports with `skipped/source-not-checked` or `skipped; source-not-checked`. Both now reopen without changing the saved report. A verified label on a skipped claim still fails.
- Restoring the first of two accepted batches in state used to erase the second decision on the next submission. The CLI now stops when the saved verdicts disagree. Restoring the matching state allows the third batch to proceed.

## Checklist for @tanstack/oracles 0.0.7

| Rule | Result and boundary |
| --- | --- |
| ORC-001 | Each law cites its contract and scope. The report gate checks the template table and appendix. It cannot judge the truth of prose. |
| ORC-002 | Models use source partitions, input events, file layouts and operation order. They never ask the production validator to predict its own answer. |
| ORC-003 | Each property separates the input history, reference model, driver, observations and comparison. |
| ORC-004 | Generated grammar checks do not apply. The histories are finite enumerations. |
| ORC-005 | Drivers exercise handlers, stream parsing and file operations. The compiled drive replays above also cross the command boundary. |
| ORC-006 | Corruptions include choosing a sibling, substituting tool text, publishing one file and accepting a changed claim. The checker must reject each at its own checkpoint. |
| ORC-007 | Random campaign replay does not apply. Select a named enumeration with Vitest. The mutation seed does not generate input histories. |
| ORC-008 | A pending pair, an explicit skip and a recovered source require different next operations. A complete run permits reads only. Unmarked runs use the original grouping. |
| ORC-009 | A pair means a claim ID and normalized submitted URL. A document groups references. A batch records accepted decisions. A pending pair carries no negative finding. |
| ORC-010 | The histories snapshot files around rejected operations and exercise repair. Faults at the final rename and failures during rollback are separate. The scope is a single writer handling ordinary errors. |
| ORC-011 | The compiled upgrade replay supplied a second check. Earlier synthetic legacy data missed that 0.2.1 exports lacked per-reference URLs. |
| ORC-012 | This record and its test sources are versioned together. The initial build and the reviewed source fingerprint identify the two snapshots. |
| ORC-013 | The quote law distinguishes 15 from 16 Unicode code points, and six from seven extra words for a three-word quote. A one-unit shift fails one of the adjacent cases. |
| ORC-014 | A real-provider handoff does not apply. The results cover controlled responses, subprocess records and local storage. Live provider behavior remains untested. |
| ORC-015 | Generated reach does not apply. The enumerations report counts by state, including 32 legacy and 32 new destination histories. |
| ORC-016 | Regressions use the same property drivers and checks as the other histories. No ordinary unit tests run inside the oracle files. |

The checks establish these examples and their enumerated neighbors. They do not establish crash durability, concurrent writer safety, semantic entailment or exhaustive mutation coverage.

## Mutation evidence

The initial 18-file run tried 2,173 changes. The laws caught 1,758, left 154 gaps and did not cover the functions containing another 261. Of the gaps, 78 mutations affected code the histories never reached. Another 43 produced indistinguishable results, including redundant guards on validated records. The remainder include unobserved branches, setup failures and inconclusive runs.

A separate five-file sample after the first repairs caught 221 of 300 mutations, with 65 gaps and 14 in functions outside the selected laws. It included the acquisition engine, which the initial run omitted. The two totals cannot measure improvement. Added histories now cover a missing projection, a legacy batch with edited claims and inline report caveats.

A focused rerun caught all 12 selected changes to batch admission and inline status checks. Replay these mutation IDs at commit `32172b6a10613d170f6429db5e0ae25c3b167966`. Later edits changed the numbering.

```sh
pnpm exec oracle-gaps --package . --source src/commands/fulfill-verdicts.ts,src/report.ts \
  --only commands/fulfill-verdicts.ts:M34,commands/fulfill-verdicts.ts:M35,commands/fulfill-verdicts.ts:M41,commands/fulfill-verdicts.ts:M42,commands/fulfill-verdicts.ts:M43,commands/fulfill-verdicts.ts:M45,commands/fulfill-verdicts.ts:M46,commands/fulfill-verdicts.ts:M49,commands/fulfill-verdicts.ts:M50,commands/fulfill-verdicts.ts:M51,commands/fulfill-verdicts.ts:M52,report.ts:M88 \
  --seed 1212 --contexts 5 --no-store
```

The SHA-256 of the reviewed source and tests is `3d319105692f0712c425bfae49a77bf1961c69fc02548277ed630342b49c81ab`. Reproduce it from the repository root.

```sh
git ls-files src tests | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256
```
