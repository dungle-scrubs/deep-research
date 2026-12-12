/**
 * dr fulfill verdicts batch.json
 *   grounded quote -> briefing if all pairs resolved
 *   changed number or omitted negation -> E205, unchanged, retry with original
 *
 * For every checkable supported entry require at least 16 normalized code
 * points and either a continuous span or ordered tokens within 3x their count.
 * Preserve numeric punctuation. Never bridge no, not or never in a gap.
 * For every rejection preserve accepted state and allow a correct retry.
 * Valid submissions return normally. See templates/verdict.md:30-53 and
 * Kevin Frilot (dungle-scrubs), 2026-12-12, decision on numbers and negation.
 *
 * dr retry-fetch -> retry unresolved fetches while verdicts are open
 * dr fulfill verdicts -> reject duplicate pairs and stale support with E205
 * dr retry-fetch after completion -> unchanged run and ledger, exit 2
 *
 * For every batch keep verdicts open until all pairs resolve, including
 * explicit skips. Recheck support after recovery and allow stale repairs.
 * For every late retry leave all records and fetched text alone. The model
 * tracks a recovered document and two pairs across retry and submit calls.
 * Rejections include invalid batches and missing evidence. For a completed
 * two-pair run, the accepted choices predict both rows and their caveats.
 * It counts unfilled pairs separately from conflict markers. A URL alias
 * means the same pair. Unknown pairs and duplicates leave the batch intact.
 * See templates/verdict.md:3-7,57-66 and the same owner's retry decision.
 *
 * The model starts with known words, changes one span and counts the gap.
 * It knows the source independently of the CLI's text normalization and
 * observes the command and durable files. It cannot judge entailment.
 */
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { cmdCitations } from "../src/commands/citations.js";
import { cmdRetryFetch } from "../src/commands/fetch.js";
import { cmdFulfill } from "../src/commands/fulfill.js";
import { cmdHelp } from "../src/commands/help.js";
import { cmdNext } from "../src/commands/next.js";
import { cmdStatus } from "../src/commands/status.js";
import { writeLedger } from "../src/fetch.js";
import { urlHash } from "../src/url.js";

const owner = "Kevin Frilot (dungle-scrubs), 2026-12-12. ";
const a = "https://93.184.216.34/gauge";
const b = "https://93.184.216.35/lake";
const original = "The lake level rose by five meters.";
const files = [
  "state/state.json",
  "steps/verdicts.json",
  "state/matrix.json",
  "steps/claims.json",
  "state/fetch-ledger.json",
];
function snapshot(run: string): (string | null)[] {
  return files.map((f) =>
    existsSync(join(run, f)) && !fs.statSync(join(run, f)).isDirectory()
      ? readFileSync(join(run, f), "utf8")
      : null,
  );
}
function setup(page: string, pair = false): string {
  const run = mkdtempSync(join(tmpdir(), "verdict-oracle-"));
  for (const dir of ["state", "steps", "fetched"]) mkdirSync(join(run, dir));
  writeFileSync(
    join(run, "state/state.json"),
    JSON.stringify({
      version: 1,
      created: "2026-12-12",
      completed: ["fetch"],
      topic: "Lake",
      step: "verdicts",
    }),
  );
  const urls = pair ? [a, b] : [a];
  writeFileSync(
    join(run, "steps/claims.json"),
    JSON.stringify(
      urls.map((url, i) => ({
        id: i ? "c002" : "c001",
        tier: 2,
        statement: original,
        citations: [{ url, title: "Gauge", locator: "p1" }],
      })),
    ),
  );
  writeLedger(
    run,
    urls.map((url) => ({
      url,
      hash: urlHash(url),
      normalized: url,
      attempts: 1,
      bytes: page.length,
      contentType: "text/plain",
      fetchedAt: "2026-12-12",
      finalUrl: url,
      reason: null,
      status: pair && url === a ? ("unreachable" as const) : ("ok" as const),
      tier: "plain" as const,
    })),
  );
  for (const url of urls)
    if (!pair || url !== a) writeFileSync(join(run, "fetched", `${urlHash(url)}.txt`), page);
  return run;
}
function submit(run: string, entries: readonly unknown[]): ReturnType<typeof cmdFulfill> {
  const file = join(run, "batch.json");
  writeFileSync(file, JSON.stringify(entries));
  return cmdFulfill({ runDir: run, step: "verdicts", file });
}
interface Example {
  readonly label: string;
  readonly page: string;
  readonly quote?: string;
}
const examples: Example[] = [];
function example(label: string, page: string, quote: string | undefined): void {
  examples.push({ label, page: `${page} ${original}`, quote });
}
for (const number of ["5.2", "5,2", "52", "-52", "5.3", "1,024", "1024", "٥٫٢", "٥٢"]) {
  for (const quote of new Set([number, number.replace(/\p{P}/gu, ""), "52"])) {
    example(
      `${number} as ${quote}`,
      `The annual rate was ${number} percent.`,
      `The annual rate was ${quote} percent.`,
    );
  }
}
for (const [number, part] of [
  ["5.2", "5"],
  ["5.2", "2"],
  ["-52", "52"],
  ["52.1", "52"],
] as const) {
  example(
    `prefix ${number} ${part}`,
    `The annual rate was ${number} percent`,
    `The annual rate was ${part}`,
  );
  example(
    `suffix ${number} ${part}`,
    `The annual rate was ${number} percent of sales`,
    `${part} percent of sales`,
  );
}
for (const gap of [
  "not",
  "NO",
  "never",
  "not, always",
  "usually",
  "almost never",
  "often not",
  "very often",
  "",
]) {
  const prefix = "The intervention did";
  const suffix = "reduce total waste";
  example(`gap ${gap}`, `${prefix} ${gap} ${suffix}.`, `${prefix} ${suffix}`);
  example(`exact ${gap}`, `${prefix} ${gap} ${suffix}.`, `${prefix} ${gap} ${suffix}`);
}
for (const count of [0, 1, 5, 6, 7, 9]) {
  example(
    `gap size ${count}`,
    `Rain gauges ${"extra ".repeat(count)}disappeared`,
    "rain gauges disappeared",
  );
}
for (const n of [14, 15, 16, 17]) {
  const text = "𐐀".repeat(n);
  example(`code points ${n}`, text, text);
}
for (const [page, quote] of [
  ["5.2", ".2"],
  [".2", ".2"],
  ["-.2", ".2"],
  ["-.2", "-.2"],
  ["5,2", ",2"],
  ["٥٫٢", "٫٢"],
  ["52.1", "2.1"],
  ["52", "52"],
] as const) {
  example(
    `fraction ${page} as ${quote}`,
    `Rate ${page} percent of sales`,
    `${quote} percent of sales`,
  );
}
example(
  "later complete number",
  "5.2 percent of sales and 2 percent of sales",
  "2 percent of sales",
);
example("folding", "Straße und große Wirkungen.", "STRASSE UND GROSSE WIRKUNGEN");
example("collapse", "The “ANNUAL”    rate\nwas 5.2 percent.", "the annual rate was 5.2 percent");
example(
  "reused token",
  "The treatment reduced turnover",
  "The treatment treatment reduced turnover",
);
example("reverse", "The treatment reduced turnover", "Turnover reduced treatment");
example("partial token", "The treatment reduced turnover", "reatment reduced turnover");
example(
  "another start",
  "Rain did not decrease runoff. Rain did decrease annual runoff.",
  "Rain did decrease runoff",
);
example("starts with number and ends inside word", "5.2 percent of sales", "5.2 percent of sale");
example(
  "ends with number and starts inside word",
  "Annual sales increased to 5.2",
  "nnual sales increased to 5.2",
);
example("no quote", "", undefined);
example("punctuation", "", "!".repeat(18));
// Exhaustively try contiguous spans and ordered token windows on these short
// pages. A number, including its sign and decimal separator, is indivisible.
function grounded({ page, quote }: Example): boolean {
  const words = (text: string): string[] =>
    text.toUpperCase().match(/-?(?:\p{N}+(?:[.,٫]\p{N}+)*|[.,٫]\p{N}+)|\p{L}+/gu) ?? [];
  const source = words(page);
  const wanted = words(quote ?? "");
  if ([...wanted.join(" ")].length < 16) return false;
  const numeral = (word: string): boolean => /\p{N}/u.test(word);
  for (let start = 0; start < source.length; start++) {
    const contiguous = wanted.every((word, i) => {
      const token = source[start + i];
      if (!token) return false;
      if (numeral(token) || numeral(word)) return token === word;
      if (wanted.length === 1) return token.includes(word);
      if (i === 0) return token.endsWith(word);
      if (i === wanted.length - 1) return token.startsWith(word);
      return token === word;
    });
    if (contiguous) return true;
    const window = source.slice(start, start + 3 * wanted.length);
    let matched = 0;
    for (const token of window) {
      if (token === wanted[matched]) matched++;
      else if (["NO", "NOT", "NEVER"].includes(token)) break;
      if (matched === wanted.length) return true;
    }
  }
  return false;
}
oracleProperty({
  id: "quote",
  owns: ["src/verdicts.ts#quoteIssues"],
  law: {
    statement:
      "For every supported quote enforce the normalized length, span and numeric and negation constraints. Reject with E205 without changes and accept valid repairs.",
    authority: `${owner}templates/verdict.md:30-53`,
    limits:
      "Checkable text. Numeric separators, signs and the three named English negators. No entailment.",
  },
  histories: { enumerated: examples, states: ["accept", "repair"] },
  label: (t) => t.label,
  model: (t) => (grounded(t) ? ["accepted"] : ["rejected", "accepted"]),
  reached: (t) => [grounded(t) ? "accept" : "repair"],
  async driver(t, observe) {
    const run = setup(t.page);
    try {
      for (const quote of [t.quote, original]) {
        const before = snapshot(run);
        const { code, envelope } = submit(run, [
          { claimId: "c001", url: a, verdict: "supported", quote },
        ]);
        const after = snapshot(run);
        const accepted =
          code === 0 &&
          envelope.ok &&
          envelope.step === "briefing" &&
          JSON.parse(after[0] ?? "{}").step === "briefing" &&
          JSON.parse(after[1] ?? "[]")[0]?.quote === quote &&
          JSON.parse(after[2] ?? "{}").claims?.[0]?.status === "single-source";
        const rejected =
          code === 2 &&
          !envelope.ok &&
          envelope.step === "verdicts" &&
          envelope.errors.length === 1 &&
          envelope.errors.every(
            (e) =>
              e.startsWith("E205:") && e.includes("c001") && e.includes(a) && e.includes("0.quote"),
          ) &&
          JSON.stringify(before) === JSON.stringify(after);
        observe("submit", accepted ? "accepted" : rejected ? "rejected" : "unexpected");
        if (code !== 2) break;
      }
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, expected) =>
    differs(
      "submit",
      "quote",
      trace.map((t) => t.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "accept every changed quote",
      history: { enumerated: 1 },
      law: "quote",
      corrupt: () => [{ checkpoint: "submit", value: "accepted" }],
    },
  ],
});

type Choice = "supported" | "skipped" | "not-found";
type Phase = "before" | "during" | "briefing" | "synthesis" | "finalize" | "done";
interface Schedule {
  readonly phase: Phase;
  readonly verdict: Choice;
}
const schedules: Schedule[] = [];
for (const phase of ["before", "during", "briefing", "synthesis", "finalize", "done"] as const)
  for (const verdict of ["supported", "skipped", "not-found"] as const)
    schedules.push({ phase, verdict });

function predict({ phase, verdict }: Schedule): string[] {
  const open = phase === "before" || phase === "during";
  const expected: string[] = [];
  if (phase === "before") expected.push("recovered");
  expected.push("one pending", "duplicate refused");
  if (phase === "during") {
    expected.push("recovered");
    if (verdict === "supported") expected.push("stale refused");
  }
  expected.push("complete");
  if (!open) expected.push("retry refused");
  expected.push(open ? "fetched" : "unfetched");
  return expected;
}
oracleProperty({
  id: "batches",
  owns: [
    "src/commands/fetch.ts#cmdRetryFetch",
    "src/commands/fulfill-verdicts.ts#fulfillVerdicts",
    "src/verdicts.ts#validateVerdicts",
    "src/verdicts.ts#unresolvedPairs",
  ],
  law: {
    statement:
      "For every batch use the advertised draft path without overwriting accepted decisions, reject duplicates, count remaining pairs, recheck recovered support and permit correction. For every retry after verdicts close refuse without writing evidence.",
    authority: `${owner}templates/verdict.md:3-7,57-66, tests/verdict-batches.test.ts:263-354`,
    limits:
      "Two claims with one source each. Synthetic plain fetch. No scraper or network failures.",
  },
  histories: { enumerated: schedules, states: ["early", "stale", "late"] },
  label: (t) => `${t.phase} ${t.verdict}`,
  model: predict,
  reached: (t) =>
    t.phase === "before"
      ? ["early"]
      : t.phase === "during"
        ? t.verdict === "supported"
          ? ["stale"]
          : []
        : ["late"],
  async driver({ verdict, phase }, observe) {
    const run = setup(original, true);
    const first = {
      claimId: "c001",
      url: a,
      verdict,
      quote: phase === "before" && verdict === "supported" ? original : undefined,
    };
    const second = { claimId: "c002", url: b, verdict: "supported", quote: original };
    let requests = 0;
    vi.stubEnv("DR_FETCH_TIER", "plain");
    vi.stubGlobal("fetch", async (input: string): Promise<Response> => {
      requests++;
      return new Response(input.endsWith("/robots.txt") ? "" : original, {
        headers: { "content-type": "text/plain" },
      });
    });
    const retry = async (): Promise<void> => {
      const before = snapshot(run);
      const { code, envelope } = await cmdRetryFetch(run);
      const after = snapshot(run);
      const ledger = JSON.parse(after[4] ?? "[]");
      const fresh = join(run, "fetched", `${urlHash(a)}.txt`);
      const ok =
        code === 0 &&
        envelope.ok &&
        envelope.step === "verdicts" &&
        Array.isArray(envelope.data?.entries) &&
        envelope.data.entries.length === 1 &&
        envelope.data.entries[0]?.normalized === a &&
        envelope.data.entries[0]?.status === "ok" &&
        JSON.stringify(envelope.data.ledger) === JSON.stringify(ledger) &&
        typeof envelope.data.counts === "string" &&
        envelope.data.counts.includes("ok") &&
        ledger[0]?.status === "ok" &&
        ledger[0]?.attempts === 2 &&
        ledger[1]?.attempts === 1 &&
        readFileSync(fresh, "utf8").includes(original) &&
        before[0] === after[0];
      const preserved =
        code === 2 &&
        !envelope.ok &&
        envelope.step === phase &&
        envelope.errors[0]?.startsWith(phase === "done" ? "E201:" : "E202:") &&
        requests === 0 &&
        !existsSync(fresh) &&
        JSON.stringify(before) === JSON.stringify(after);
      observe("call", ok ? "recovered" : preserved ? "retry refused" : "unexpected retry");
    };
    const submitDraft = (batch: readonly unknown[]): ReturnType<typeof cmdFulfill> => {
      const next = cmdNext(run);
      const help = cmdHelp(run, "verdicts");
      const output = next.envelope.data?.output;
      if (
        typeof output !== "string" ||
        help.envelope.data?.output !== output ||
        !next.human.includes(output) ||
        !help.human.includes(output)
      )
        throw new Error("Missing or conflicting verdict batch instructions");
      const file = join(run, output);
      writeFileSync(file, JSON.stringify(batch));
      return cmdFulfill({ runDir: run, step: "verdicts", file });
    };
    const rejected = (batch: readonly unknown[], label: string): void => {
      const before = snapshot(run);
      const { code, envelope } = submitDraft(batch);
      observe(
        "call",
        code === 2 &&
          envelope.errors[0]?.startsWith("E205:") &&
          envelope.errors[0]?.includes("c001") &&
          (label === "duplicate refused"
            ? envelope.errors[0].includes("batch 2") && envelope.errors[0].includes("batch 1")
            : envelope.errors[0].includes("batch 1[0].quote")) &&
          JSON.stringify(before) === JSON.stringify(snapshot(run))
          ? label
          : "unexpected submission",
      );
    };
    try {
      mkdirSync(join(run, "prompts"));
      writeFileSync(join(run, "prompts/verdict.md"), "Judge the cited sources.");
      if (phase === "before") await retry();
      const part = submitDraft([first]);
      const pending = snapshot(run);
      observe(
        "call",
        part.code === 0 &&
          part.envelope.data?.remaining === 1 &&
          part.envelope.data.batch === 1 &&
          part.envelope.step === "verdicts" &&
          !JSON.parse(pending[0] ?? "{}").completed.includes("verdicts") &&
          JSON.parse(pending[0] ?? "{}").step === "verdicts" &&
          JSON.parse(pending[2] ?? "{}").claims?.[1]?.citations[0]?.verdict === null
          ? "one pending"
          : "bad count",
      );
      rejected([{ ...first, url: `${a}#alias` }], "duplicate refused");
      let last = [second];
      if (phase === "during") {
        await retry();
        if (verdict === "supported") {
          rejected([second], "stale refused");
          last = [{ ...first, quote: original }, second];
        }
      }
      const full = submitDraft(last);
      const saved = snapshot(run);
      const state = JSON.parse(saved[0] ?? "{}");
      const matrix: import("../src/verdicts.js").Matrix = JSON.parse(saved[2] ?? "{}");
      const rows = matrix.claims;
      const recovered = phase === "before" || phase === "during";
      const status =
        verdict === "skipped"
          ? "skipped"
          : !recovered
            ? "unreachable"
            : verdict === "supported"
              ? "single-source"
              : "not-found";
      const projection =
        rows.length === 2 &&
        rows.every((row, i) => {
          const id = i ? "c002" : "c001";
          const url = i ? b : a;
          const expectedVerdict = i ? "supported" : verdict;
          const ok = i === 1 || recovered;
          const citation = row.citations[0];
          return (
            row.id === id &&
            row.statement === original &&
            row.tier === 2 &&
            row.status === (i ? "single-source" : status) &&
            row.citations.length === 1 &&
            citation?.claimId === id &&
            citation.url === url &&
            citation.document === url &&
            citation.normalized === url &&
            citation.reachable === ok &&
            citation.ledgerStatus === (ok ? "ok" : "unreachable") &&
            citation.verdict === expectedVerdict
          );
        });
      const reasons = [
        ...(verdict === "skipped" ? ["skipped"] : []),
        ...(!recovered ? ["unreachable"] : []),
      ];
      const caveats =
        matrix.caveats.length === reasons.length &&
        reasons.every((reason) =>
          matrix.caveats.some(
            (note) =>
              note.includes(a) &&
              note.includes("c001") &&
              note.includes(reason) &&
              note.includes("source-not-checked"),
          ),
        );
      const coverage = matrix.coverage.tier2;
      const count = status === "single-source" ? 2 : 1;
      const complete =
        projection &&
        caveats &&
        Number.isFinite(Date.parse(matrix.derivedAt)) &&
        coverage?.[status] === count &&
        coverage?.["single-source"] === count &&
        typeof full.envelope.data?.derivation === "string" &&
        full.envelope.data.derivation.includes(status) &&
        full.code === 0 &&
        full.envelope.step === "briefing" &&
        full.envelope.data?.remaining === 0 &&
        full.envelope.data.batch === 2 &&
        state.step === "briefing" &&
        state.completed.includes("verdicts") &&
        full.envelope.data.output === "steps/verdicts.json" &&
        full.envelope.data.fulfilled === "verdicts" &&
        state.verdictBatches?.length === 2 &&
        JSON.stringify(state.verdictBatches.flat()) ===
          JSON.stringify(JSON.parse(saved[1] ?? "[]")) &&
        pending[3] === saved[3] &&
        state.verdictBatches[0]?.[0]?.note === "";
      observe("call", complete ? "complete" : "bad completion");
      if (phase !== "before" && phase !== "during") {
        if (phase !== "briefing") {
          const later = ["briefing", "synthesis", "finalize"];
          writeFileSync(
            join(run, "state/state.json"),
            JSON.stringify({
              ...state,
              step: phase,
              completed: [
                ...state.completed,
                ...later.slice(0, phase === "done" ? 3 : later.indexOf(phase)),
              ],
            }),
          );
        }
        await retry();
      }
      const { envelope } = await cmdCitations(run, undefined);
      const exported = envelope.data?.citations as import("../src/citations.js").CitationsExport;
      observe(
        "call",
        exported.unfetched.some((d) => d.url === a)
          ? "unfetched"
          : exported.documents.some((d) => d.url === a && d.fetch.status === "ok")
            ? "fetched"
            : "missing",
      );
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, expected) =>
    differs(
      "call",
      "batches",
      trace.map((t) => t.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "forget the first retry",
      history: { enumerated: 0 },
      law: "batches",
      corrupt: (trace) => trace.slice(1),
    },
  ],
});

// A conflict marker has an identity, but cannot stand in for either pair.
// The reference set uses symbolic identities. Only the driver sees URL aliases.
type Symbolic = "A" | "B" | "alias" | "conflict" | "other" | "unknown";
interface History {
  readonly first: readonly Symbolic[];
  readonly last: readonly Symbolic[];
}
const pairHistories: History[] = [];
for (const first of [["A"], ["B"], ["conflict"], ["conflict", "alias"]] as const)
  for (const last of [
    ["A"],
    ["B"],
    ["A", "alias"],
    ["alias", "B"],
    ["conflict"],
    ["unknown"],
    ["other"],
    ["conflict", "conflict"],
  ] as const)
    pairHistories.push({ first, last });
function counts(h: History): string[] {
  const seen = new Set<Symbolic>();
  return [h.first, h.last].map((batch) => {
    for (const value of batch) {
      const id = value === "alias" ? "A" : value;
      if (id === "other" || id === "unknown" || seen.has(id)) return "refused";
      seen.add(id);
    }
    return String(Number(!seen.has("A")) + Number(!seen.has("B")));
  });
}
oracleProperty({
  id: "pairs",
  owns: [
    "src/verdicts.ts#validateVerdicts",
    "src/verdicts.ts#unresolvedPairs",
    "src/commands/fulfill-verdicts.ts#fulfillVerdicts",
  ],
  law: {
    statement:
      "For every batch count distinct outstanding claim and URL pairs, reject duplicate or unknown entries unchanged and advance only at zero.",
    authority: `${owner}templates/verdict.md:3-7,57-66`,
    limits: "Two distinct pairs, one URL alias, duplicate conflicts and explicit skips.",
  },
  histories: { enumerated: pairHistories, states: ["refused", "open", "closed"] },
  label: (h) => `${h.first.join("+")} then ${h.last.join("+")}`,
  model: counts,
  reached: (_h, _trace, expected) => [
    expected[1] === "refused" ? "refused" : expected[1] === "0" ? "closed" : "open",
  ],
  async driver(h, observe) {
    const run = setup(original, true);
    const entry = (value: Symbolic): unknown =>
      value === "conflict"
        ? { claimId: "c001", conflict: true }
        : {
            claimId: value === "unknown" ? "c999" : value === "B" ? "c002" : "c001",
            url:
              value === "alias"
                ? `${a}?utm_source=probe`
                : value === "B" || value === "other"
                  ? b
                  : a,
            verdict: "skipped",
          };
    try {
      for (const batch of [h.first, h.last]) {
        const before = snapshot(run);
        const result = submit(run, batch.map(entry));
        const after = snapshot(run);
        const { envelope, code } = result;
        const remaining = envelope.data?.remaining;
        const step = remaining === 0 ? "briefing" : "verdicts";
        const valid =
          code === 0 &&
          envelope.ok &&
          envelope.step === step &&
          JSON.parse(after[0] ?? "{}").step === step &&
          before[3] === after[3] &&
          (!batch.includes("conflict") ||
            JSON.parse(after[2] ?? "{}").claims?.[0]?.status === "conflict");
        const refused =
          code === 2 &&
          envelope.errors[0]?.startsWith("E205:") &&
          envelope.errors.every(
            (e) => !e.includes("undefined") && (e.includes("c0") || e.includes("c999")),
          ) &&
          JSON.stringify(before) === JSON.stringify(after);
        observe("submit", valid ? String(remaining) : refused ? "refused" : "unexpected");
      }
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, model) =>
    differs(
      "submit",
      "pairs",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "advance with one outstanding pair",
      history: { enumerated: 0 },
      law: "pairs",
      corrupt: (trace) => [{ checkpoint: "submit", value: "0" }, ...trace.slice(1)],
    },
  ],
});

// Each rejected candidate is followed by a valid replacement in the same run.
const rejections = ["syntax", "empty", "bad verdict", "missing ledger", "missing text"] as const;
oracleProperty({
  id: "rejected-batch",
  owns: ["src/verdicts.ts#validateVerdicts", "src/commands/fulfill-verdicts.ts#fulfillVerdicts"],
  law: {
    statement:
      "For every rejected submission preserve accepted state, identify the error and allow a valid correction.",
    authority: `${owner}templates/verdict.md:39-48,57-66`,
    limits: "Missing evidence and malformed batches. No projection write failures.",
  },
  histories: { enumerated: [...rejections], states: ["candidate", "evidence"] },
  label: (t) => t,
  model: () => ["retained", "accepted"],
  reached: (t) => [t.startsWith("missing") ? "evidence" : "candidate"],
  driver(t, observe) {
    const run = setup(original);
    const entry = { claimId: "c001", url: a, verdict: "supported", quote: original };
    try {
      const batch = join(run, "batch.json");
      const raw =
        t === "syntax"
          ? "["
          : JSON.stringify(
              t === "empty" ? [] : [t === "bad verdict" ? { ...entry, verdict: "invalid" } : entry],
            );
      writeFileSync(batch, raw);
      const missing =
        t === "missing ledger"
          ? join(run, "state/fetch-ledger.json")
          : t === "missing text"
            ? join(run, "fetched", `${urlHash(a)}.txt`)
            : null;
      const saved = join(run, "saved");
      if (missing) renameSync(missing, saved);
      const before = snapshot(run);
      const { code, envelope } = cmdFulfill({ runDir: run, step: "verdicts", file: batch });
      const error = envelope.errors[0] ?? "";
      const identified = missing
        ? error.includes("c001") &&
          error.includes(a) &&
          error.includes(t === "missing ledger" ? "ledger" : "fetched text")
        : t === "syntax"
          ? error.includes("JSON")
          : error.length > 25;
      observe(
        "submit",
        code === 2 &&
          envelope.step === "verdicts" &&
          identified &&
          error.startsWith("E205:") &&
          !error.includes("undefined") &&
          JSON.stringify(before) === JSON.stringify(snapshot(run))
          ? "retained"
          : "unexpected",
      );
      if (missing) renameSync(saved, missing);
      const repair = submit(run, [entry]);
      observe(
        "submit",
        repair.code === 0 && repair.envelope.step === "briefing" ? "accepted" : "blocked",
      );
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, model) =>
    differs(
      "submit",
      "rejected-batch",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "discard valid correction",
      history: { enumerated: 0 },
      law: "rejected-batch",
      corrupt: (trace) => trace.slice(0, 1),
    },
  ],
});

// Two URLs for the same claim must stay distinct. Recovery makes only the
// stale pair replaceable, and only once in a proposed batch.
oracleProperty({
  id: "shared-claim",
  owns: [
    "src/verdicts.ts#validateVerdicts",
    "src/verdicts.ts#unresolvedPairs",
    "src/commands/fulfill-verdicts.ts#fulfillVerdicts",
  ],
  law: {
    statement:
      "For every multi-source claim keep each citation outstanding until resolved and reject repeated corrections, including aliases.",
    authority: `${owner}templates/verdict.md:3-7,57-66`,
    limits: "Two independent documents cited by the same claim.",
  },
  histories: { enumerated: ["early", "recovered"], states: ["early", "recovered"] },
  label: (t) => t,
  model: () => ["pending", "duplicate refused", "complete"],
  reached: (t) => [t],
  driver(t, observe) {
    const run = setup(original, true);
    const file = join(run, "steps/claims.json");
    try {
      const [first, second] = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(
        file,
        JSON.stringify([{ ...first, citations: [...first.citations, ...second.citations] }]),
      );
      const recover = (): void => {
        const ledger = JSON.parse(readFileSync(join(run, "state/fetch-ledger.json"), "utf8"));
        ledger[0].status = "ok";
        writeLedger(run, ledger);
        writeFileSync(join(run, "fetched", `${urlHash(a)}.txt`), original);
      };
      const entry = (url: string): unknown => ({
        claimId: "c001",
        url,
        verdict: "supported",
        quote: original,
      });
      if (t === "early") recover();
      const part = submit(run, [
        t === "early" ? entry(a) : { claimId: "c001", url: a, verdict: "supported" },
      ]);
      observe(
        "submit",
        part.code === 0 && part.envelope.step === "verdicts" && part.envelope.data?.remaining === 1
          ? "pending"
          : "early close",
      );
      if (t === "recovered") recover();
      const before = snapshot(run);
      const bad = submit(run, [entry(a), entry(`${a}#copy`)]);
      observe(
        "submit",
        bad.code === 2 &&
          bad.envelope.errors[0]?.startsWith("E205:") &&
          JSON.stringify(snapshot(run)) === JSON.stringify(before)
          ? "duplicate refused"
          : "duplicate accepted",
      );
      const end = submit(run, t === "early" ? [entry(b)] : [entry(a), entry(b)]);
      const matrix = JSON.parse(snapshot(run)[2] ?? "{}");
      observe(
        "submit",
        end.code === 0 &&
          end.envelope.step === "briefing" &&
          end.envelope.data?.remaining === 0 &&
          matrix.version === 1 &&
          matrix.claims[0]?.status === "verified"
          ? "complete"
          : "unexpected",
      );
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, expected) =>
    differs(
      "submit",
      "shared-claim",
      trace.map((t) => t.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "lose one citation",
      history: { enumerated: 0 },
      law: "shared-claim",
      corrupt: (trace) => trace.slice(1),
    },
  ],
});

// Kevin Frilot (dungle-scrubs), 2026-12-12, storage decisions 1-3.
// dr fulfill verdicts -> E401 preserves the prior batch in files and both readers.
// dr retry-fetch -> invalid input stops before acquisition. Successful recovery
// of an open batch flags changed evidence until the next validated submission.
const storageAuthority = `${owner}templates/verdict.md:57-66, README.md:106-120, docs/drive.md:99-103,137`;
const storageLimits = "Handled local I/O failures. No power loss or parallel writers.";
const writes = ["verdicts", "matrix", "commit", "bad claims", "missing claims"] as const;
const failures = writes.flatMap((at) => [false, true].map((prior) => ({ at, prior })));
async function visible(run: string): Promise<string> {
  const citations = await cmdCitations(run, undefined);
  const data = citations.envelope.data?.citations as Record<string, unknown> | undefined;
  return JSON.stringify([
    snapshot(run),
    cmdStatus(run).envelope.data,
    citations.code,
    data ? { ...data, generatedAt: null } : null,
  ]);
}
oracleProperty({
  id: "batch-storage",
  owns: ["src/publication.ts#publishFiles", "src/commands/fulfill-verdicts.ts#fulfillVerdicts"],
  law: {
    statement:
      "For every batch save failure preserve the last accepted files and public results and let a corrected retry commit exactly once.",
    authority: storageAuthority,
    limits: storageLimits,
  },
  histories: { enumerated: failures, states: ["first", "later"] },
  label: (f) => `${f.at} prior=${f.prior}`,
  model: () => ["unchanged", "repaired"],
  reached: (f) => [f.prior ? "later" : "first"],
  async driver({ at, prior }, observe) {
    const run = setup(original, true);
    const candidate = [{ claimId: "c002", url: b, verdict: "supported", quote: original }];
    try {
      if (prior && submit(run, [{ claimId: "c001", url: a, verdict: "skipped" }]).code !== 0) {
        observe("batch", "setup failed");
        return;
      }
      const bad = at === "bad claims";
      const file = join(
        run,
        bad || at === "missing claims"
          ? "steps/claims.json"
          : at === "matrix"
            ? "state/matrix.json"
            : at === "verdicts"
              ? "steps/verdicts.json"
              : "state/state.json",
      );
      const saved = join(run, "previous");
      if (at === "commit") {
        const move = fs.renameSync;
        vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
          if (to === file) throw new Error("simulated failed state commit");
          move(from, to);
        });
        syncBuiltinESMExports();
      } else if (existsSync(file)) renameSync(file, saved);
      if (bad) writeFileSync(file, "[]");
      else if (at !== "missing claims" && at !== "commit") mkdirSync(file);
      const before = await visible(run);
      const failed = submit(run, candidate);
      const message = failed.envelope.errors[0] ?? "";
      const ok =
        failed.code === (bad ? 2 : 4) &&
        message.startsWith(bad ? "E205:" : "E401:") &&
        !message.includes("undefined") &&
        before === (await visible(run));
      observe("batch", ok ? "unchanged" : "failure exposed changes");
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      if (!bad && at !== "missing claims" && at !== "commit")
        renameSync(file, join(run, "blocker"));
      if (existsSync(saved)) renameSync(saved, file);
      const retry = submit(run, candidate);
      const state = JSON.parse(snapshot(run)[0] ?? "{}");
      observe(
        "batch",
        retry.code === 0 &&
          retry.envelope.step === (prior ? "briefing" : "verdicts") &&
          state.verdictBatches?.length === (prior ? 2 : 1) &&
          JSON.parse(snapshot(run)[1] ?? "[]").length === (prior ? 2 : 1)
          ? "repaired"
          : "retry failed",
      );
    } catch {
      observe("batch", "command threw or returned unreadable output");
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, model) =>
    differs(
      "batch",
      "batch-storage",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "publish uncommitted matrix",
      history: { enumerated: 0 },
      law: "batch-storage",
      corrupt: (trace) => [{ checkpoint: "batch", value: "changed" }, ...trace.slice(1)],
    },
  ],
});

// Once a verdict binds a quote to a statement, another batch cannot move
// that support. Restoring the original input must permit the same submission.
const changes = [
  "missing history",
  "older state",
  "substituted decision",
  "changed verdicts",
  "legacy statement",
  "lost projection",
  "statement",
  "locator",
  "missing ledger",
  "duplicate ledger",
  "wrong URL",
] as const;
function isLater(t: (typeof changes)[number]): boolean {
  return [
    "statement",
    "locator",
    "missing history",
    "older state",
    "substituted decision",
    "changed verdicts",
    "legacy statement",
    "lost projection",
  ].includes(t);
}
oracleProperty({
  id: "batch-attribution",
  owns: ["src/commands/fulfill-verdicts.ts#fulfillVerdicts"],
  law: {
    statement:
      "For every batch, including skips, require the complete fetch record and the original attribution of accepted support. Reject changes without overwriting the last batch.",
    authority: storageAuthority,
    limits: storageLimits,
  },
  histories: { enumerated: [...changes], states: ["first", "later"] },
  label: (t) => t,
  model: (t) => (t === "lost projection" ? ["accepted"] : ["retained", "accepted"]),
  reached: (t) => [isLater(t) ? "later" : "first"],
  driver(t, observe) {
    const run = setup(original, true);
    const later = isLater(t);
    const skip = { claimId: "c001", url: a, verdict: "skipped" };
    const batch = later ? [skip] : [skip, { claimId: "c002", url: b, verdict: "skipped" }];
    const support = { claimId: "c002", url: b, verdict: "supported", quote: original };
    const retryAfterRepair = (file: string, saved: string, prior: readonly unknown[]): void => {
      const before = snapshot(run);
      const result = submit(run, batch);
      observe(
        "batch",
        result.code === 4 &&
          result.envelope.errors[0]?.startsWith("E401:") &&
          isDeepStrictEqual(before, snapshot(run))
          ? "retained"
          : "lost history",
      );
      writeFileSync(file, saved);
      const repaired = submit(run, batch);
      const expected = [...prior, ...batch.map((entry) => ({ ...entry, note: "" }))];
      const [state, verdicts] = snapshot(run);
      observe(
        "batch",
        repaired.code === 0 &&
          repaired.envelope.step === "briefing" &&
          isDeepStrictEqual(JSON.parse(verdicts ?? "null"), expected) &&
          isDeepStrictEqual(JSON.parse(state ?? "{}").verdictBatches?.flat(), expected)
          ? "accepted"
          : "blocked",
      );
    };
    const accepted = later ? [{ ...support, note: "" }] : [];
    try {
      if (later && submit(run, [support]).code !== 0) {
        observe("batch", "setup failed");
        return;
      }
      if (t === "older state" || t === "substituted decision" || t === "changed verdicts") {
        const verdicts = join(run, "steps/verdicts.json");
        const state = join(run, "state/state.json");
        const first = readFileSync(state, "utf8");
        const conflict = { claimId: "c002", conflict: true, note: "synthetic disagreement" };
        if (submit(run, [conflict]).code !== 0) {
          observe("batch", "second batch failed");
          return;
        }
        const file = t === "changed verdicts" ? verdicts : state;
        const saved = readFileSync(file, "utf8");
        if (t === "older state") writeFileSync(state, first);
        else if (t === "substituted decision") {
          const data = JSON.parse(saved);
          data.verdictBatches[0][0].verdict = "skipped";
          writeFileSync(state, JSON.stringify(data));
        } else writeFileSync(verdicts, JSON.stringify(JSON.parse(saved).slice(0, 1)));
        retryAfterRepair(file, saved, [...accepted, conflict]);
        return;
      }
      if (t === "lost projection") {
        renameSync(join(run, "state/matrix.json"), join(run, "saved"));
        const result = submit(run, batch);
        observe(
          "batch",
          result?.code === 0 &&
            result.envelope.step === "briefing" &&
            JSON.parse(snapshot(run)[2] ?? "{}").claims?.[1]?.status === "single-source"
            ? "accepted"
            : "blocked",
        );
        return;
      }
      if (t === "legacy statement") {
        const state = JSON.parse(snapshot(run)[0] ?? "{}");
        delete state.acceptedClaimsHash;
        writeFileSync(join(run, "state/state.json"), JSON.stringify(state));
      }
      const path = join(
        run,
        t === "missing history"
          ? "state/state.json"
          : later
            ? "steps/claims.json"
            : "state/fetch-ledger.json",
      );
      const prior = readFileSync(path, "utf8");
      const rows = JSON.parse(prior);
      if (t === "missing history") delete rows.verdictBatches;
      if (t === "locator") rows[1].citations[0].locator = "p9";
      if (t === "statement" || t === "legacy statement")
        rows[1].statement = "The lake level fell by five meters.";
      if (t === "duplicate ledger") rows.push(rows[1]);
      if (t === "wrong URL") rows[0].url = b;
      if (t === "missing ledger") renameSync(path, join(run, "saved"));
      else writeFileSync(path, JSON.stringify(rows));
      retryAfterRepair(path, prior, accepted);
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_t, trace, m) =>
    differs(
      "batch",
      "batch-attribution",
      trace.map((x) => x.value),
      m,
    ) ?? pass,
  calibrations: [
    {
      name: "reassign an accepted quote",
      history: { enumerated: 0 },
      law: "batch-attribution",
      corrupt: (trace) => [{ checkpoint: "batch", value: "accepted damage" }, ...trace.slice(1)],
    },
  ],
});

const retryModes = [
  "early",
  "invalid tier",
  "invalid claims",
  "invalid state",
  "malformed",
  "empty",
  "incomplete",
  "duplicate",
  "duplicate replaces missing",
  "wrong hash",
  "wrong URL",
  "malformed URL",
  "staged read",
  "staged text",
  "staged raw",
  "scraper text",
  "zero attempts",
  "fractional attempts",
  "missing ledger",
  "staging failure",
  "text failure",
  "write failure",
  "plain",
  "scraper",
  "default",
  "drive",
] as const;
type Mode = (typeof retryModes)[number];
function outcome(mode: Mode): string {
  switch (mode) {
    case "early":
      return "E202";
    case "invalid tier":
      return "E106";
    case "plain":
    case "scraper":
    case "default":
      return mode === "plain" ? "plain" : "scraper";
    case "drive":
      return "no repeat";
    default:
      return "E401";
  }
}
oracleProperty({
  id: "retry-storage",
  owns: [
    "src/publication.ts#publishFiles",
    "src/commands/fetch.ts#cmdRetryFetch",
    "src/fetch.ts#fetchAll",
    "src/fetch.ts#completeLedger",
  ],
  law: {
    statement:
      "For every retry keep OK pages, validate the ledger before work, respect tier selection and publish page text with the ledger or neither.",
    authority: storageAuthority,
    limits: storageLimits,
  },
  histories: { enumerated: [...retryModes], states: ["reject", "fetch", "skip"] },
  label: (t) => t,
  model: outcome,
  reached: (_t, _trace, m) => [m.startsWith("E") ? "reject" : m === "no repeat" ? "skip" : "fetch"],
  async driver(mode, observe) {
    const run = setup(original, true);
    const ledger = join(run, "state/fetch-ledger.json");
    const state = join(run, "state/state.json");
    const raw = join(run, "fetched", `${urlHash(a)}.raw`);
    const txt = join(run, "fetched", `${urlHash(a)}.txt`);
    const file = (path: string): string | null =>
      existsSync(path) ? readFileSync(path, "utf8") : null;
    const recorded = JSON.parse(file(ledger) ?? "[]");
    const attempts: string[] = [];
    const originalMove = fs.renameSync,
      originalWrite = fs.writeFileSync;
    const directories = vi.spyOn(fs, "mkdtempSync");
    const staged = (target: unknown): boolean =>
      directories.mock.results.some(
        ({ value }) => typeof value === "string" && String(target).startsWith(`${value}/`),
      );
    const interrupt = (target: unknown): void => {
      if (
        mode === "staging failure" &&
        staged(target) &&
        String(target).endsWith("fetch-ledger.json")
      )
        throw new Error("simulated staging failure");
      if (
        staged(target) &&
        (((mode === "staged text" || mode === "scraper text") && String(target).endsWith(".txt")) ||
          (mode === "staged raw" && String(target).endsWith(".raw")))
      )
        throw new Error("simulated document write failure");
      if (mode === "text failure" && target === txt) throw new Error("simulated text failure");
      if (mode === "write failure" && target === ledger)
        throw new Error("simulated ledger failure");
    };
    try {
      if (mode === "early")
        writeFileSync(
          state,
          JSON.stringify({ ...JSON.parse(file(state) ?? "{}"), step: "fetch", completed: [] }),
        );
      if (mode === "invalid tier") vi.stubEnv("DR_FETCH_TIER", "other");
      else
        vi.stubEnv(
          "DR_FETCH_TIER",
          mode === "default"
            ? undefined
            : mode === "scraper" || mode === "scraper text"
              ? "scraper"
              : "plain",
        );
      if (mode === "invalid claims") writeFileSync(join(run, "steps/claims.json"), "[]");
      if (mode === "invalid state") writeFileSync(state, "{");
      if (mode === "malformed") writeFileSync(ledger, "{");
      if (mode === "empty") writeFileSync(ledger, "[]");
      if (mode === "incomplete") writeFileSync(ledger, JSON.stringify(recorded.slice(0, 1)));
      if (mode === "missing ledger") renameSync(ledger, join(run, "saved-ledger"));
      if (mode === "duplicate replaces missing") writeLedger(run, [recorded[0], recorded[0]]);
      if (mode === "wrong URL" || mode === "malformed URL")
        writeLedger(run, [
          { ...recorded[0], url: mode === "wrong URL" ? recorded[1].url : "not a URL" },
          recorded[1],
        ]);
      if (mode === "wrong hash")
        writeLedger(run, [{ ...recorded[0], hash: recorded[1].hash }, recorded[1]]);
      if (mode === "zero attempts" || mode === "fractional attempts")
        writeLedger(run, [
          { ...recorded[0], attempts: mode === "zero attempts" ? 0 : 1.5 },
          recorded[1],
        ]);
      if (mode === "duplicate") writeFileSync(ledger, JSON.stringify([...recorded, recorded[0]]));
      if (mode === "drive") {
        recorded[0].tier = "scraper";
        writeLedger(run, recorded);
      }
      writeFileSync(raw, "old");
      const snap = (): string =>
        JSON.stringify([
          snapshot(run),
          file(raw),
          file(txt),
          file(join(run, "fetched", `${urlHash(b)}.txt`)),
        ]);
      const before = snap();
      vi.stubGlobal("fetch", async (input: string): Promise<Response> => {
        attempts.push(input);
        return new Response(input.endsWith("robots.txt") ? "" : original, {
          headers: { "content-type": "text/plain" },
        });
      });
      const scraper = join(run, "scraper");
      writeFileSync(
        scraper,
        `#!${process.execPath}\nconsole.log(JSON.stringify({ok:true,markdown:${JSON.stringify(original)},error:null}));`,
        { mode: 0o700 },
      );
      vi.stubEnv("PATH", run);
      if (mode === "staged read") {
        const read = fs.readFileSync;
        vi.spyOn(fs, "readFileSync").mockImplementation((path, opts) => {
          if (staged(path) && String(path).endsWith("fetch-ledger.json"))
            throw new Error("simulated read failure");
          return read(path, opts);
        });
      }
      const failed = [
        "write failure",
        "text failure",
        "staged text",
        "staged raw",
        "scraper text",
      ].includes(mode);
      if (failed || mode === "staging failure") {
        vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
          interrupt(to);
          originalMove(from, to);
        });
        vi.spyOn(fs, "writeFileSync").mockImplementation((path, data, opts) => {
          interrupt(path);
          originalWrite(path, data, opts);
        });
      }
      syncBuiltinESMExports();
      const result = await cmdRetryFetch(run, mode === "drive");
      if (!result.envelope.ok) {
        const error = result.envelope.errors[0] ?? "";
        const safe =
          before === snap() &&
          !directories.mock.results.some(
            ({ value }) => typeof value === "string" && existsSync(value),
          ) &&
          (failed
            ? mode === "scraper text"
              ? attempts.some((x) => x.endsWith("robots.txt"))
              : attempts.includes(a)
            : attempts.length === 0) &&
          (mode !== "early" || error.includes("fetch has not run")) &&
          (mode !== "invalid claims" || error.includes("claims.json")) &&
          !error.includes("undefined") &&
          result.code === (error.startsWith("E106") ? 1 : error.startsWith("E202") ? 2 : 4);
        observe("retry", safe ? error.slice(0, 4) : "inconsistent");
      } else {
        const rows = JSON.parse(file(ledger) ?? "[]");
        const entries = result.envelope.data?.entries;
        const ok =
          rows.length === 2 &&
          isDeepStrictEqual(rows[1], recorded[1]) &&
          file(join(run, "fetched", `${urlHash(b)}.txt`)) === original &&
          !attempts.includes(b);
        const changed =
          Array.isArray(entries) &&
          entries.length === 1 &&
          rows[0].attempts === 2 &&
          rows[0].status === "ok" &&
          file(txt) === original &&
          file(raw) === original;
        observe(
          "retry",
          !ok
            ? "changed good page"
            : changed
              ? rows[0].tier
              : before === snap() &&
                  attempts.length === 0 &&
                  Array.isArray(entries) &&
                  entries.length === 0
                ? "no repeat"
                : "unexpected",
        );
      }
    } catch {
      observe("retry", "command threw or returned unreadable output");
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) => differs("retry", "retry-storage", trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: "ignore damaged ledger",
      history: { enumerated: 4 },
      law: "retry-storage",
      corrupt: () => [{ checkpoint: "retry", value: "plain" }],
    },
  ],
});

oracleProperty({
  id: "pending-review",
  owns: [
    "src/commands/fetch.ts#cmdRetryFetch",
    "src/commands/status.ts#cmdStatus",
    "src/citations.ts#renderCitations",
    "src/citations.ts#pendingReview",
  ],
  law: {
    statement:
      "For every recovered source on an open batch flag the stale pair until a successful recheck. Never count unreviewed support.",
    authority: storageAuthority,
    limits: "One recovered URL and one other pending pair.",
  },
  histories: {
    enumerated: ["supported", "skipped", "not-found", "contradicts"],
    states: ["needs quote", "other"],
  },
  label: (t) => t,
  model: (t) =>
    t === "supported"
      ? ["pending", "pending", "single-source"]
      : ["pending", t === "contradicts" ? "misrepresented" : t],
  reached: (t) => [t === "supported" ? "needs quote" : "other"],
  async driver(verdict, observe) {
    const run = setup(original, true);
    const first = { claimId: "c001", url: a, verdict };
    const other = { claimId: "c002", url: b, verdict: "supported", quote: original };
    const inspect = async (): Promise<void> => {
      const status = cmdStatus(run);
      const citations = (await cmdCitations(run, undefined)).envelope.data
        ?.citations as import("../src/citations.js").CitationsExport & { pendingReview?: unknown };
      const pending = [{ claimId: "c001", url: a }];
      const item = citations.documents.find((d) => d.url === a);
      const stale =
        isDeepStrictEqual(status.envelope.data?.pendingReview, pending) &&
        isDeepStrictEqual(citations.pendingReview, pending) &&
        status.human.includes("c001") &&
        !item &&
        !citations.unfetched.some((d) => d.url === a) &&
        !JSON.stringify(status.envelope.data?.coverage).includes("single-source");
      const cleared =
        !status.envelope.data?.pendingReview &&
        !citations.pendingReview &&
        item?.fetch.status === "ok";
      observe("view", stale ? "pending" : cleared ? item.citedBy[0]?.claimStatus : "ambiguous");
    };
    try {
      vi.stubEnv("DR_FETCH_TIER", "plain");
      vi.stubGlobal(
        "fetch",
        async (input: string): Promise<Response> =>
          new Response(input.endsWith("robots.txt") ? "" : original, {
            headers: { "content-type": "text/plain" },
          }),
      );
      if (submit(run, [first]).code !== 0 || (await cmdRetryFetch(run)).code !== 0) {
        observe("view", "setup failed");
        return;
      }
      await inspect();
      const next = submit(run, [other]);
      if (next.code === 2) {
        await inspect();
        if (submit(run, [{ ...first, quote: original }, other]).code !== 0) {
          observe("view", "blocked");
          return;
        }
      }
      await inspect();
    } catch {
      observe("view", "command threw or returned unreadable output");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs(
      "view",
      "pending-review",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "clear review on rejected repair",
      history: { enumerated: 0 },
      law: "pending-review",
      corrupt: (trace) => trace.slice(1),
    },
  ],
});
