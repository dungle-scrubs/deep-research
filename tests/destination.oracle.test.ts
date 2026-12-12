/**
 * For every new run, successful fetches sharing a normalized destination
 * count once, including across declared study groups. For every older run,
 * only submitted links and explicit study relationships decide identity.
 * A batch still owes a verdict per submitted pair. Both readers must keep
 * original links and locators, including on reopening the run.
 * A failed acquisition cannot merge studies. After recovery, the accepted
 * grouping holds until the recovered page has been reviewed.
 * An unknown rule or state version must stop both readers and writes.
 *
 * Owner decision 2026-12-12. docs/drive.md:48-67 sets the pre-fetch floor.
 * Hand-labelled partitions give the expected groups independently of URL
 * normalization, graph traversal and the order of verdict submissions.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { CitationsExport } from "../src/citations.js";
import { cmdCitations } from "../src/commands/citations.js";
import { cmdFulfill } from "../src/commands/fulfill.js";
import { cmdNew } from "../src/commands/shared.js";
import { cmdStatus } from "../src/commands/status.js";
import { writeLedger } from "../src/fetch.js";
import { urlHash } from "../src/url.js";

const a = "https://example.org/a",
  b = "https://example.org/b",
  c = "https://example.org/c",
  x = "https://example.org/destination";
const urls = [a, b, c];
const quote = "Lake levels rose by five meters.";
const created = "2026-12-12T00:00:00.000Z";
interface Example {
  readonly name: string;
  readonly targets: readonly (string | null)[];
  readonly groups: string;
  readonly declared?: boolean;
  readonly recover?: boolean;
}
const examples: readonly Example[] = [
  { name: "redirect to first", targets: [a, a], groups: "AA" },
  { name: "two redirects", targets: [x, x], groups: "AA" },
  { name: "fragments", targets: [x, `${x}#page`], groups: "AA" },
  { name: "tracking", targets: [`${x}?utm_source=example`, x], groups: "AA" },
  { name: "different papers", targets: [`${x}?id=1`, `${x}?id=2`], groups: "AB" },
  { name: "path case", targets: [x, x.toUpperCase()], groups: "AB" },
  { name: "one missing", targets: [null, a], groups: "AB" },
  { name: "both missing", targets: [null, null], groups: "AB" },
  { name: "separate", targets: [a, b], groups: "AB" },
  { name: "three mirrors", targets: [x, x, x], groups: "AAA" },
  { name: "independent third", targets: [x, x, c], groups: "AAB" },
  { name: "nonadjacent aliases", targets: [x, b, x], groups: "ABA" },
  { name: "declared only", targets: [a, b, c], groups: "AAB", declared: true },
  { name: "transitive", targets: [a, b, b], groups: "AAA", declared: true },
  { name: "retry", targets: [a, c, c], groups: "AAA", declared: true, recover: true },
  { name: "overlap", targets: [x, x, c], groups: "AAB", declared: true },
];
const histories = examples.flatMap((e) =>
  [false, true].flatMap((legacy) =>
    [false, true].map((reverse) => ({
      ...e,
      legacy,
      reverse,
      order: e.recover
        ? reverse
          ? [1, 2, 0]
          : [1, 0, 2]
        : Array.from(e.groups, (_, i) => (reverse ? e.groups.length - i - 1 : i)),
      partition: legacy ? (e.declared ? "AAB" : "ABC").slice(0, e.groups.length) : e.groups,
    })),
  ),
);
function sorted(rows: readonly (readonly string[])[]): string[] {
  return rows.map((row) => [...row].sort().join("|")).sort();
}
oracleProperty({
  id: "destination-evidence",
  owns: [
    "src/documents.ts#documentsFor",
    "src/state.ts#initialState",
    "src/verdicts.ts#deriveMatrix",
    "src/reader-evidence.ts#inspectEvidence",
    "src/commands/fulfill-verdicts.ts#fulfillVerdicts",
  ],
  law: {
    statement:
      "For every new run count shared successful destinations once, keeping every original reference. For every older run preserve the submitted-URL rule through the last verdict and subsequent reads.",
    authority: "Owner decision 2026-12-12 and docs/drive.md:48-67.",
    limits:
      "Sequential, synthetic plain fetches. No content similarity, real network or identity inference from absent destinations.",
  },
  histories: { enumerated: histories, states: ["new", "legacy"] },
  label: (s) => `${s.name} legacy=${s.legacy} reverse=${s.reverse}`,
  reached: (s) => [s.legacy ? "legacy" : "new"],
  model(s) {
    const groups = sorted(
      [...new Set(s.partition)].map((group) =>
        s.order.filter((i) => s.partition[i] === group).map((i) => `${urls[i]} section ${i}`),
      ),
    );
    const batches: unknown[] = s.order.map((_, n) => {
      const distinct = new Set(s.order.slice(0, n + 1).map((i) => s.partition[i])).size;
      const outcome = distinct === 1 ? "single-source" : "verified";
      const visible = n + 1 === s.order.length ? outcome : "pending";
      return {
        outcome,
        remaining: s.order.length - n - 1,
        coverage: { tier3: { [visible]: 1 } },
        groups,
        statuses: [visible],
      };
    });
    if (s.recover) {
      const existing = sorted([[a], [c]]);
      batches.unshift(
        { groups: existing, failed: [b], pending: [] },
        { groups: existing, failed: [], pending: [b] },
      );
    }
    return batches;
  },
  async driver(s, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr-dest-"));
    try {
      const run = cmdNew({ rootFlag: root, topic: "Lake" }).envelope.run;
      if (!run) throw new Error("creation failed");
      const state = join(run, "state/state.json");
      const initial = s.legacy
        ? { created, topic: "Lake", version: 1 }
        : JSON.parse(readFileSync(state, "utf8"));
      writeFileSync(state, JSON.stringify({ ...initial, step: "verdicts", completed: ["fetch"] }));
      const citations = s.order.map((i) => ({
        url: urls[i],
        title: "Study",
        locator: `section ${i}`,
        ...(s.declared && i === 1 ? { sameStudyAs: a } : {}),
      }));
      writeFileSync(
        join(run, "steps/claims.json"),
        JSON.stringify([{ id: "c001", tier: 3, statement: quote, citations }]),
      );
      const ledger = s.order.map((i) => {
        const url = urls[i];
        if (!url) throw new Error("missing test link");
        if (!s.recover || url !== b)
          writeFileSync(join(run, "fetched", `${urlHash(url)}.txt`), quote);
        return {
          url,
          normalized: url,
          hash: urlHash(url),
          attempts: 1,
          bytes: quote.length,
          contentType: "text/plain",
          fetchedAt: created,
          finalUrl: s.targets[i] ?? null,
          reason: null,
          status: "ok" as const,
          tier: "plain" as const,
        };
      });
      if (s.recover) {
        const inspect = async (): Promise<void> => {
          const data = (await cmdCitations(run, undefined)).envelope.data?.citations as
            | CitationsExport
            | undefined;
          observe("recovery", {
            groups: sorted((data?.documents ?? []).map((doc) => doc.citedBy.map((row) => row.url))),
            failed: data?.unfetched.map((doc) => doc.url),
            pending: data?.pendingReview?.map((row) => row.url) ?? [],
          });
        };
        writeLedger(
          run,
          ledger.map((row) => (row.url === b ? { ...row, status: "unreachable", bytes: 0 } : row)),
        );
        const file = join(run, "failed.json");
        writeFileSync(file, JSON.stringify([{ claimId: "c001", url: b, verdict: "supported" }]));
        if (cmdFulfill({ runDir: run, step: "verdicts", file }).code !== 0)
          throw new Error("failed-page batch rejected");
        await inspect();
        writeFileSync(join(run, "fetched", `${urlHash(b)}.txt`), quote);
        writeLedger(run, ledger);
        await inspect();
      } else writeLedger(run, ledger);
      for (const i of s.order) {
        const file = join(run, "batch.json");
        writeFileSync(
          file,
          JSON.stringify([{ claimId: "c001", url: urls[i], verdict: "supported", quote }]),
        );
        const result = cmdFulfill({ runDir: run, step: "verdicts", file });
        const data = (await cmdCitations(run, undefined)).envelope.data?.citations as
          | CitationsExport
          | undefined;
        const docs = data?.documents ?? [];
        observe("batch", {
          outcome:
            result.code === 0
              ? JSON.parse(readFileSync(join(run, "state/matrix.json"), "utf8")).claims[0].status
              : "rejected",
          remaining: result.envelope.data?.remaining,
          coverage: cmdStatus(run).envelope.data?.coverage,
          groups: sorted(docs.map((doc) => doc.citedBy.map((row) => `${row.url} ${row.locator}`))),
          statuses: [...new Set(docs.flatMap((doc) => doc.citedBy.map((row) => row.claimStatus)))],
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_s, trace, model) =>
    differs(
      "batch",
      "destination-evidence",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "discard a submitted link",
      history: { enumerated: 0 },
      law: "destination-evidence",
      corrupt: (trace) => [...trace.slice(0, -1), { checkpoint: "batch", value: [] }],
    },
  ],
});

oracleProperty({
  id: "unknown-document-rule",
  owns: ["src/state.ts#readState"],
  law: {
    statement:
      "For every unknown document rule or unsupported state version reject the run without rewriting it under a different rule.",
    authority:
      "Owner decision to preserve each run's rule, 2026-12-12. src/commands/shared.ts loadStateOrFail.",
    limits: "Well-formed JSON with an unsupported value in a single field.",
  },
  histories: {
    enumerated: [{ version: 2 }, { documentIdentity: "future-rule" }, { documentIdentity: null }],
    states: ["unsupported"],
  },
  reached: () => ["unsupported"],
  label: (s) => JSON.stringify(s),
  model: () => [true, true, true, true],
  async driver(s, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr-unknown-"));
    try {
      const run = cmdNew({ rootFlag: root, topic: "Lake" }).envelope.run;
      if (!run) throw new Error("creation failed");
      const path = join(run, "state/state.json");
      const raw = JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...s });
      writeFileSync(path, raw);
      for (const command of [
        () => cmdStatus(run),
        () => cmdCitations(run, undefined),
        () => cmdFulfill({ runDir: run, step: "brief", file: path }),
      ]) {
        try {
          const result = await command();
          const error = result.envelope.errors[0];
          observe(
            "read",
            result.code === 4 &&
              error?.startsWith("E401:") &&
              error.includes(Object.keys(s)[0] ?? ""),
          );
        } catch {
          observe("read", false);
        }
      }
      observe("state", readFileSync(path, "utf8") === raw);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_s, trace, model) =>
    differs(
      "read",
      "unknown-document-rule",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "accept unknown rule",
      history: { enumerated: 1 },
      law: "unknown-document-rule",
      corrupt: (trace) => [{ checkpoint: "read", value: false }, ...trace.slice(1)],
    },
  ],
});
