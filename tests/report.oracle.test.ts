/**
 * This oracle checks the evidence table at dr next and the files a reader
 * receives at completion. It owns src/report.ts#gateReport and
 * src/commands/finalize.ts#cmdFinalize.
 *
 * dr next --json  // valid report: done with sources.md and citations.json
 *                 // invalid report: E207 at finalize, ready for repair
 * dr next --json  // after correction: done
 *                 // after closure: exit 3
 *
 * Why does a second row matter? A claim can have two sources. An accurate
 * second row cannot retract a wrong status or an unrelated link in the first.
 * The matrix records the references and status for each claim, while the
 * appendix identifies each discarded claim by its entire ID.
 *
 * Decision by Kevin Frilot (GitHub dungle-scrubs), 2026-12-12, applying
 * templates/synthesis.md lines 19-47 and docs/drive.md lines 82-85 and 134:
 * For every evidence row the ID and URL must identify a pair on that claim.
 * For every used claim at least one row must exist and all its statuses must
 * agree with the matrix, in any order. For every row with skipped or
 * unreachable evidence the applicable caveat must appear. For every discarded
 * claim the appendix must include the complete ID. Every report must have the
 * required sections and table and return normally. Every rejected report
 * must remain repairable, every valid one must close with both exports, and
 * every further next call on the closed run must return exit 3.
 *
 * The model works from rows before Markdown rendering, so it never needs the
 * parser it checks. The enumerated cases vary one obligation at a time,
 * including shared prefixes, two row orders and mixed support. The command
 * histories compare the response, recovery instructions, exported citations
 * and persisted state after each call, including a missing report. Two
 * claims share a document so its source entry must survive without duplication.
 * The domain is ordinary template tables with bare URLs and healthy local
 * storage except for the recovery law below. For every failed export,
 * preserve both previous exports or their absence and permit a clean retry.
 * Kevin Frilot (dungle-scrubs), 2026-12-12. dr next -> E401, still finalize.
 * For every finalization, reject damaged evidence with E401 before report
 * errors. Preserve the step and both previous outputs through each rejection.
 * On repair publish once from the same evidence as the readers, including
 * ordered locators and titles, then keep closed runs closed. The publication
 * histories pair each fault with a known good report and also vary prior
 * exports and the order of repair. These are sequential local calls.
 * On every completed drive resume check the evidence before the report,
 * sources and saved citations. For every mismatch, including a different
 * saved run directory, return E401 with repair guidance and keep done.
 * For every clean or restored run return the published paths and coverage.
 * Check 0.2.1 exports against their original citation format only on older
 * runs. A missing URL in a current export remains damage.
 * No resume may rewrite the run, fetch a page or start a worker. Formatting
 * and valid generation timestamps may differ. See docs/drive.md:82-85 and
 * the same owner's decision on completed runs, 2026-12-12.
 * Free-form prose, other Markdown dialects, process crashes and judgments
 * about the source text require separate checks.
 */
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { differs, type OraclePropertyOptions, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { CitationsExport } from "../src/citations.js";
import { execute } from "../src/commands/execute.js";
import { cmdFinalize } from "../src/commands/finalize.js";
import { drive } from "../src/drive.js";
import { driveConfigTemplate, MODEL_STEPS } from "../src/drive-config.js";
import * as hcn from "../src/hcn.js";
import { gateReport } from "../src/report.js";
import { urlHash } from "../src/url.js";
import type { ClaimStatus, Matrix, MatrixClaim } from "../src/verdicts.js";

const sections = [
  "Question",
  "Verified findings",
  "Single-source findings",
  "Conflicts",
  "Gaps and uncertainty",
  "Practical implications",
  "Evidence table",
  "Discarded claims",
];
const header = ["Claim", "Citation", "Status", "Caveat"];
const used = ["verified", "single-source", "conflict"] as const;
const owner = "Decision by Kevin Frilot (GitHub dungle-scrubs), 2026-12-12. ";
const authority = `${owner}templates/synthesis.md:19-47`;
const limits =
  "Ordinary template headings, pipe rows and bare URLs. No prose analysis or I/O faults.";
type Row = readonly [string, string, string, string];
interface Report {
  readonly headings: readonly string[];
  readonly columns: readonly string[];
  readonly rows: readonly Row[];
  readonly discarded: readonly string[];
}
function source(id: string, status: ClaimStatus, skip = false): MatrixClaim {
  const urls = [
    id === "c200" ? "https://example.org/c100-b" : `https://example.org/${id}`,
    `https://example.org/${id}-b`,
  ];
  return {
    id,
    status,
    tier: 2,
    statement: `Statement ${id}`,
    citations: urls
      .slice(0, status === "verified" || status === "conflict" || skip ? 2 : 1)
      .map((url, i) => ({
        claimId: id,
        url,
        normalized: url,
        document: url,
        reachable: status !== "unreachable",
        ledgerStatus: status === "unreachable" ? "unreachable" : "ok",
        verdict:
          status === "skipped" || (skip && i === 1)
            ? "skipped"
            : status === "misrepresented" || (status === "conflict" && i === 1)
              ? "contradicts"
              : status === "not-found" || status === "unreachable"
                ? "not-found"
                : "supported",
      })),
  };
}
const claims = [
  source("c100", "verified"),
  source("c200", "single-source"),
  source("c300", "conflict"),
  source("c001", "not-found"),
  source("c0010", "misrepresented"),
  source("c400", "skipped"),
  source("c500", "unreachable"),
  source("c600", "single-source", true),
];
const matrix: Matrix = {
  claims,
  version: 1,
  derivedAt: "2026-12-12",
  coverage: {
    tier2: {
      verified: 1,
      "single-source": 2,
      conflict: 1,
      skipped: 1,
      unreachable: 1,
      "not-found": 1,
      misrepresented: 1,
    },
  },
  caveats: [],
};
const standard: Report = {
  headings: sections,
  columns: header,
  rows: [
    ["c100", "https://example.org/c100", "verified", ""],
    ["c200", "https://example.org/c100-b", "single-source", ""],
    ["c300", "https://example.org/c300", "conflict", ""],
    ["c400", "https://example.org/c400", "skipped", "skipped source-not-checked"],
    ["c500", "https://example.org/c500", "unreachable", "source-not-checked"],
    ["c600", "https://example.org/c600", "single-source", "skipped source-not-checked"],
  ],
  discarded: ["c001", "c0010"],
};
function render(r: Report): string {
  const pipe = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
  return (
    "# Lake\n\n" +
    r.headings
      .map(
        (h) =>
          "## " +
          h +
          "\n\n" +
          (h === "Evidence table"
            ? [pipe(r.columns), pipe(r.columns.map(() => "---")), ...r.rows.map(pipe)].join("\n")
            : h === "Discarded claims"
              ? r.discarded.map((id) => `- ${id}`).join("\n")
              : "Text."),
      )
      .join("\n\n")
  );
}
// The second citation is unavailable even though the first supports the claim.
const mixed = source("c700", "single-source", true);
const tableClaims = [
  ...claims,
  {
    ...mixed,
    citations: mixed.citations.map((c, i) =>
      i === 0
        ? c
        : {
            ...c,
            reachable: false,
            ledgerStatus: "unreachable" as const,
            verdict: "not-found" as const,
          },
    ),
  },
];
const tableMatrix = { ...matrix, claims: tableClaims };
// The reference relation is a set of claim/URL pairs, independent of row order.
const rules = {
  citation: (r: Report): boolean =>
    r.rows.every(([id, url]) =>
      claims.some((c) => c.id === id && c.citations.some((x) => x.url === url)),
    ),
  status: (r: Report): boolean =>
    claims
      .filter((c) => used.some((s) => s === c.status))
      .every((c) => r.rows.some(([id]) => id === c.id)) &&
    r.rows.every(([id, , label]) => {
      const claim = claims.find((c) => c.id === id);
      const value = label.replace(
        /(?:[;/]\s*| )(?:source-not-checked|\(source-not-checked\))$/,
        "",
      );
      return (
        claim?.status === label ||
        ((value === "skipped" || value === "unreachable") && claim?.status === value)
      );
    }),
  caveat: (r: Report): boolean =>
    r.rows.every(([id, url, status, note]) => {
      const words = new Set(`${status} ${note}`.split(/\s+/));
      const claim = tableClaims.find((c) => c.id === id);
      if (claim?.citations.some((c) => c.url === url && !c.reachable))
        return words.has("source-not-checked");
      if (claim?.citations.some((c) => c.verdict === "skipped"))
        return words.has("source-not-checked") && words.has("skipped");
      return true;
    }),
  discarded: (r: Report): boolean =>
    claims
      .filter((c) => c.status === "not-found" || c.status === "misrepresented")
      .every((c) => r.discarded.includes(c.id)),
  structure: (r: Report): boolean =>
    sections.every((s) => r.headings.includes(s)) &&
    header.slice(0, 3).every((h, i) => r.columns[i] === h),
};
interface Trial {
  readonly name: string;
  readonly report: Report;
}
function trial(name: string, changes: Partial<Report> = {}): Trial {
  return { name, report: { ...standard, ...changes } };
}
const controls = [
  trial("valid"),
  trial("reverse", { rows: [...standard.rows].reverse() }),
  trial("two sources", {
    rows: [...standard.rows, ["c100", "https://example.org/c100-b", "verified", ""]],
  }),
];
const citation = [...controls],
  status = [...controls],
  caveat = [...controls],
  discarded = [...controls],
  structure = [...controls];
for (const c of claims.filter((c) => !used.some((s) => s === c.status))) {
  const url = c.citations[0]?.url ?? "";
  const note =
    c.status === "skipped"
      ? "skipped source-not-checked"
      : c.status === "unreachable"
        ? "source-not-checked"
        : "";
  if (c.status === "skipped" || c.status === "unreachable")
    for (const suffix of [
      "source-not-checked",
      "(source-not-checked)",
      "verified (source-not-checked)",
    ])
      status.push(
        trial(`${c.id} inline ${suffix}`, {
          rows: [...standard.rows, [c.id, url, `${c.status} ${suffix}`, ""]],
        }),
      );
  if (c.status === "skipped" || c.status === "unreachable") {
    for (const separator of ["/", "; "]) {
      for (const suffix of ["source-not-checked", "verified/source-not-checked"])
        status.push(
          trial(`${c.id} ${separator}${suffix}`, {
            rows: [...standard.rows, [c.id, url, `${c.status}${separator}${suffix}`, ""]],
          }),
        );
    }
  }
  for (const label of [c.status, ...used])
    status.push(
      trial(`${c.id} as ${label}`, { rows: [...standard.rows, [c.id, url, label, note]] }),
    );
}
for (const url of ["https://example.org/c700", "https://example.org/c700-b"]) {
  for (const note of ["", "source-not-checked"])
    caveat.push(
      trial(`${url} mixed ${note}`, {
        rows: [...standard.rows, ["c700", url, "single-source", note]],
      }),
    );
}
// Vary both positions of a second row so a correct last row cannot hide an error.
for (const [i, row] of standard.rows.entries()) {
  const [id, url, label, note] = row;
  const replace = (edited: Row): Row[] => standard.rows.map((r, j) => (i === j ? edited : r));
  for (const other of [
    "",
    "TBD",
    "https://wrong.example/",
    ...standard.rows.filter((r) => r[0] !== id).map((r) => r[1]),
  ]) {
    citation.push(trial(`${id} URL ${other}`, { rows: replace([id, other, label, note]) }));
  }
  citation.push(trial(`${id} invented`, { rows: [...standard.rows, ["c999", url, label, note]] }));
  if (used.some((s) => s === label)) {
    status.push(trial(`${id} missing`, { rows: standard.rows.filter((r) => r[0] !== id) }));
    for (const wrong of used.filter((s) => s !== label)) {
      const bad: Row = [id, url, wrong, note];
      status.push(
        trial(`${id} only ${wrong}`, { rows: replace(bad) }),
        trial(`${id} first ${wrong}`, { rows: [bad, ...standard.rows] }),
        trial(`${id} last ${wrong}`, { rows: [...standard.rows, bad] }),
      );
    }
  }
  if (note)
    for (const text of ["", "skipped", "source-not-checked", "skipped source-not-checked"]) {
      const changed: Row = [id, url, label, text];
      caveat.push(
        trial(`${id} note ${text}`, { rows: replace(changed) }),
        trial(`${id} first note ${text}`, { rows: [changed, ...standard.rows] }),
      );
    }
}
for (const ids of [[], ["c001"], ["c0010"], ["c00100"], ["c0010", "c001"]])
  discarded.push(trial(`IDs ${ids.join(",")}`, { discarded: ids }));
for (const h of sections)
  structure.push(trial(`omit ${h}`, { headings: sections.filter((x) => x !== h) }));
for (const h of header.slice(0, 3))
  structure.push(trial(`rename ${h}`, { columns: header.map((x) => (x === h ? "Other" : x)) }));
structure.push(
  trial("empty header", { columns: [] }),
  trial("no sections", { headings: [] }),
  trial("bad header with valid pair", {
    columns: ["c100", "https://example.org/c100", "verified"],
  }),
);
// Each group holds the other requirements fixed. A thrown exception is distinct from refusal.
function table(
  id: keyof typeof rules,
  statement: string,
  enumerated: Trial[],
): OraclePropertyOptions<Trial, boolean> {
  return {
    id,
    law: { statement, authority, limits },
    histories: { enumerated, states: ["valid", "invalid"] },
    label: (t) => t.name,
    model: (t) => rules[id](t.report),
    reached: (_p, _t, valid) => [valid ? "valid" : "invalid"],
    driver: ({ report }, observe) => {
      try {
        const issues = gateReport(
          render(report),
          id === "caveat" && report.rows.some(([key]) => key === "c700") ? tableMatrix : matrix,
        );
        observe("gate", issues.length === 0);
        observe(
          "diagnostics",
          issues.every(
            (issue) => issue.fixableAt === "synthesis" && Boolean(issue.message?.trim()),
          ),
        );
      } catch (e) {
        observe("gate", String(e));
      }
    },
    check: (_, trace, valid) =>
      differs("gate", id, trace[0]?.value, valid) ??
      differs("diagnostics", id, trace[1]?.value, true) ??
      pass,
    calibrations: [
      {
        name: "refuse a valid table",
        history: { enumerated: 0 },
        law: id,
        corrupt: () => [{ checkpoint: "gate", value: false }],
      },
    ],
  };
}
oracleProperty({
  ...table("citation", "For every row, the ID and URL must be paired on that claim.", citation),
  owns: ["src/report.ts#gateReport"],
});
oracleProperty({
  ...table(
    "status",
    "For every used claim a row must exist. Every displayed status must agree with the matrix, including discarded claims.",
    status,
  ),
  owns: ["src/report.ts#gateReport"],
});
oracleProperty({
  ...table(
    "caveat",
    "For every skipped or unreachable citation shown, include its applicable caveat.",
    caveat,
  ),
  owns: ["src/report.ts#gateReport"],
});
oracleProperty({
  ...table(
    "discarded",
    "For every discarded claim the appendix must contain its complete ID.",
    discarded,
  ),
  owns: ["src/report.ts#gateReport"],
});
oracleProperty({
  ...table(
    "structure",
    "For every template report, return normally and enforce headings and evidence columns.",
    structure,
  ),
  work: { ratio: 2.37 },
  owns: ["src/report.ts#gateReport"],
});

// Each command history gets independent storage. Rejected reports are repaired in place.
const retained = "The annual rate was 5.2 percent.";
const pageFile = (url: string): string => `fetched/${urlHash(url)}.txt`;
function seedFinalization(run: string, repeat = false): void {
  const write = (name: string, value: unknown): void =>
    writeFileSync(join(run, name), JSON.stringify(value));
  for (const dir of ["state", "steps", "fetched"]) mkdirSync(join(run, dir));
  const entries = claims.flatMap((c) =>
    c.citations.map((row) => ({
      claimId: c.id,
      url: row.url,
      verdict: row.verdict,
      note: "",
      ...(row.verdict === "supported" ? { quote: retained } : {}),
    })),
  );
  const verdicts = [...entries, { claimId: "c300", conflict: true, note: "" }];
  write("state/state.json", {
    version: 1,
    topic: "Lake",
    created: "2026-12-12",
    completed: ["fetch", "verdicts", "briefing", "synthesis"],
    verdictBatches: [verdicts],
    step: "finalize",
  });
  write("steps/verdicts.json", verdicts);
  const rows = claims.flatMap((c) => c.citations);
  const pages = new Map(rows.map((row) => [row.url, row]));
  write(
    "state/fetch-ledger.json",
    [...pages.values()].map((row) => {
      if (row.reachable) writeFileSync(join(run, pageFile(row.url)), retained);
      return {
        url: row.url,
        normalized: row.url,
        hash: urlHash(row.url),
        status: row.ledgerStatus,
        attempts: 1,
        bytes: row.reachable ? retained.length : 0,
        contentType: "text/plain",
        fetchedAt: matrix.derivedAt,
        finalUrl: row.url,
        reason: null,
        tier: "plain",
      };
    }),
  );
  const stored = claims.map((c) => {
    const citations = c.citations.map((row) => ({ ...row, locator: "p1" }));
    if (repeat && c.id === "c100" && citations[0])
      citations.push({ ...citations[0], locator: "p2" });
    return { ...c, citations };
  });
  write("state/matrix.json", {
    ...matrix,
    claims: stored,
    caveats: [
      "c400: citation https://example.org/c400 is skipped; source-not-checked",
      "c500: citation https://example.org/c500 is unreachable; source-not-checked",
      "c600: citation https://example.org/c600-b is skipped; source-not-checked",
    ],
  });
  write(
    "steps/claims.json",
    stored.map(({ id, tier, statement, citations }) => ({
      id,
      tier,
      statement,
      citations: citations.map(({ url, locator }) => ({
        url,
        locator,
        title: locator === "p1" ? "Source" : "Second reference",
      })),
    })),
  );
}
const transitions = [
  controls[0],
  structure[3],
  citation[4],
  status[5],
  caveat[3],
  discarded[5],
  trial("missing report", { headings: [] }),
].filter((t): t is Trial => t !== undefined);
const expectedUrls = [...new Set(claims.flatMap((c) => c.citations.map((t) => t.url)))].sort();
function exported(run: string): boolean {
  const sources = readFileSync(join(run, "sources.md"), "utf8");
  const urls = [...sources.matchAll(/^- Source - (https:\/\/\S+)$/gm)].map((m) => m[1]).sort();
  const citations: import("../src/citations.js").CitationsExport = JSON.parse(
    readFileSync(join(run, "citations.json"), "utf8"),
  );
  const cited = [...citations.documents, ...citations.unfetched].map((c) => c.url).sort();
  return (
    citations.run === run &&
    citations.topic === "Lake" &&
    Number.isFinite(Date.parse(citations.generatedAt)) &&
    JSON.stringify(urls) === JSON.stringify(expectedUrls) &&
    JSON.stringify(cited) === JSON.stringify(expectedUrls) &&
    [1, 2, 3].every((t) => sources.includes(`## Tier ${t} - `)) &&
    sources.includes("\n\n## Tier 3") &&
    sources.split("_(none)_").length === 3
  );
}
const success = {
  code: 0,
  step: "done",
  ok: true,
  files: [true, true],
  complete: true,
  result: "passed",
  unchanged: false,
};
const closed = {
  code: 3,
  step: "done",
  ok: false,
  files: [true, true],
  complete: true,
  result: "E301",
  unchanged: true,
};
const rejected = {
  code: 2,
  step: "finalize",
  ok: false,
  files: [false, false],
  complete: true,
  result: "E207",
  unchanged: true,
};
oracleProperty({
  id: "finalize",
  owns: ["src/commands/finalize.ts#cmdFinalize"],
  law: {
    statement:
      "For every report, reject without advancing until corrected, close valid reports with both exports, and keep closed runs closed.",
    authority: `${owner}docs/drive.md:82-85,134 and tests/cli.test.ts:283-307`,
    limits,
  },
  histories: { enumerated: transitions, states: ["first pass", "repair"] },
  label: (t) => t.name,
  model: ({ report }) =>
    Object.values(rules).every((rule) => rule(report))
      ? [success, closed]
      : [rejected, success, closed],
  reached: (_p, _t, expected) => [expected.length === 2 ? "first pass" : "repair"],
  async driver({ report, name }, observe) {
    const run = mkdtempSync(join(tmpdir(), "dr-law-"));
    try {
      seedFinalization(run);
      const state = (): string => readFileSync(join(run, "state/state.json"), "utf8");
      if (name !== "missing report") writeFileSync(join(run, "report.md"), render(report));
      for (let i = 0; i < 3; i++) {
        const before = state();
        const { code, envelope, human } = await execute({ kind: "next", run });
        const data = envelope.data;
        const complete =
          code === 0
            ? data?.report === join(run, "report.md") &&
              data.citations === join(run, "citations.json") &&
              data.sources === "sources.md" &&
              JSON.stringify(data.coverage) === JSON.stringify(matrix.coverage) &&
              exported(run)
            : code === 2
              ? data?.artifact === join(run, "report.md") &&
                data.state === join(run, "state/state.json") &&
                typeof data.repair === "string" &&
                data.repair.includes("dr next") &&
                data.repair.includes(run) &&
                human.includes("report.md") &&
                !human.includes("undefined") &&
                envelope.errors.every((e) => e.startsWith("E207:") && !e.includes("undefined"))
              : exported(run);
        observe("next", {
          code,
          complete,
          step: JSON.parse(state()).step,
          ok: envelope.ok,
          files: ["sources.md", "citations.json"].map((f) => existsSync(join(run, f))),
          result: envelope.data?.gate ?? envelope.errors[0]?.slice(0, 4),
          unchanged: state() === before,
        });
        if (code === 3) break;
        if (code === 2) writeFileSync(join(run, "report.md"), render(standard));
      }
    } catch (e) {
      observe("error", String(e));
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, expected) =>
    differs(
      "next",
      "finalize",
      trace.map((t) => t.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "drop terminal result",
      history: { enumerated: 0 },
      law: "finalize",
      corrupt: (trace) => trace.slice(0, -1),
    },
  ],
});

const failures = [
  "sources.md",
  "citations.json",
  "state commit",
  "invalid claims",
  "empty claims",
  "missing matrix",
] as const;
interface Fault {
  readonly at: (typeof failures)[number];
  readonly prior: boolean;
}
const faults: Fault[] = failures.flatMap((at) => [false, true].map((prior) => ({ at, prior })));
function outputs(run: string): string[] {
  return ["sources.md", "citations.json"].map((name) => {
    const file = join(run, name);
    return !existsSync(file)
      ? "absent"
      : statSync(file).isDirectory()
        ? "blocked"
        : readFileSync(file, "utf8");
  });
}
oracleProperty({
  id: "recovery",
  owns: ["src/commands/finalize.ts#cmdFinalize", "src/reader-evidence.ts#inspectEvidence"],
  law: {
    statement:
      "For every failed export leave both files as found, stay at finalize with E401, and after repair publish both and close.",
    authority: `${owner}docs/drive.md:137`,
    limits:
      "Ordinary synchronous I/O failures with working rollback. No process kill or concurrent writers.",
  },
  histories: { enumerated: faults, states: ["fresh", "previous"] },
  label: (f) => `${f.at} ${f.prior ? "replace" : "create"}`,
  model: () => ["preserved", "complete"],
  reached: (f) => [f.prior ? "previous" : "fresh"],
  async driver({ at, prior }, observe) {
    const run = mkdtempSync(join(tmpdir(), "dr-recovery-"));
    try {
      seedFinalization(run);
      writeFileSync(join(run, "report.md"), render(standard));
      for (const name of ["sources.md", "citations.json"])
        if (prior && name !== at) writeFileSync(join(run, name), `old ${name}`);
      const obstacle = join(
        run,
        at === "state commit"
          ? "state/state.json"
          : at === "invalid claims" || at === "empty claims"
            ? "steps/claims.json"
            : at === "missing matrix"
              ? "state/matrix.json"
              : at,
      );
      const saved = join(run, "saved");
      if (at === "invalid claims" || at === "empty claims" || at === "missing matrix") {
        renameSync(obstacle, saved);
        if (at === "invalid claims" || at === "empty claims")
          writeFileSync(obstacle, at === "empty claims" ? "[]" : "{}");
      } else if (at === "state commit") {
        const move = fs.renameSync;
        vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
          if (to === obstacle) throw new Error("simulated failed state commit");
          move(from, to);
        });
        syncBuiltinESMExports();
      } else mkdirSync(obstacle);
      const snapshot = (): string =>
        JSON.stringify([
          readFileSync(join(run, "state/state.json"), "utf8"),
          outputs(run),
          readdirSync(run).sort(),
        ]);
      const before = snapshot();
      let failed: ReturnType<typeof cmdFinalize>;
      try {
        failed = cmdFinalize(run);
      } catch {
        observe("publish", "threw");
        return;
      }
      if (!failed) {
        observe("publish", "no result");
        return;
      }
      const diagnostics = failed.envelope.errors[0] ?? "";
      const preserved =
        failed.code === 4 &&
        failed.envelope.errors.length === 1 &&
        !failed.envelope.ok &&
        failed.envelope.step === "finalize" &&
        diagnostics.startsWith("E401:") &&
        !diagnostics.includes("undefined") &&
        (at !== "invalid claims" || diagnostics.includes("claims.json is not an array")) &&
        (at !== "missing matrix" || diagnostics.includes("matrix.json")) &&
        snapshot() === before;
      observe("publish", preserved ? "preserved" : "unexpected change");
      if (at === "invalid claims" || at === "empty claims" || at === "missing matrix")
        renameSync(saved, obstacle);
      else if (at !== "state commit") renameSync(obstacle, saved);
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      const retry = cmdFinalize(run);
      observe(
        "publish",
        retry.code === 0 &&
          retry.envelope.step === "done" &&
          exported(run) &&
          !readdirSync(run).some((name) => name.startsWith(".finalize-"))
          ? "complete"
          : "failed retry",
      );
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_p, trace, model) =>
    differs(
      "publish",
      "recovery",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "publish only sources",
      history: { enumerated: 0 },
      law: "recovery",
      corrupt: (trace) => [
        { checkpoint: "publish", value: "unexpected change" },
        ...trace.slice(1),
      ],
    },
  ],
});

// Kevin Frilot (dungle-scrubs), 2026-12-12. A second failure while handling
// the first must leave an explicit recovery path. A post-commit cleanup
// failure must preserve the new pair and identify the completed state.
const recoveryCases = ["second", "rollback", "cleanup before", "cleanup after"] as const;
oracleProperty({
  id: "recovery-errors",
  owns: ["src/publication.ts#publishFiles", "src/commands/finalize.ts#cmdFinalize"],
  law: {
    statement:
      "For every secondary failure distinguish committed exports from incomplete restoration. Preserve the backup and name its location if restoration fails.",
    authority: `${owner}docs/drive.md:137`,
    limits:
      "One synchronous failure during restoration or cleanup, with a writable local run directory.",
  },
  histories: { enumerated: [...recoveryCases], states: ["saved", "unsaved"] },
  label: (t) => t,
  model: (t) => (t === "cleanup after" ? "committed" : t === "rollback" ? "backup" : "restored"),
  reached: (t) => [t === "cleanup after" ? "saved" : "unsaved"],
  driver(mode, observe) {
    const run = mkdtempSync(join(tmpdir(), "dr-double-"));
    try {
      seedFinalization(run);
      writeFileSync(join(run, "report.md"), render(standard));
      const sources = join(run, "sources.md"),
        citations = join(run, "citations.json");
      writeFileSync(sources, "previous sources");
      writeFileSync(citations, "previous citations");
      const move = fs.renameSync,
        remove = fs.rmSync;
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (mode === "second" && to === citations)
          throw new Error("simulated second export failure");
        if (
          (mode === "rollback" || mode === "cleanup before") &&
          to === join(run, "state/state.json")
        )
          throw new Error("simulated state failure");
        if (mode === "rollback" && to === sources && String(from).includes("previous-"))
          throw new Error("simulated restore failure");
        move(from, to);
      });
      vi.spyOn(fs, "rmSync").mockImplementation((file, options) => {
        if (mode.startsWith("cleanup") && String(file).startsWith(join(run, ".finalize-")))
          throw new Error("simulated cleanup failure");
        remove(file, options);
      });
      syncBuiltinESMExports();
      const { code, envelope } = cmdFinalize(run);
      const diagnostics = envelope.errors.join(" ");
      const data = envelope.data;
      const committed =
        JSON.parse(readFileSync(join(run, "state/state.json"), "utf8")).step === "done";
      const error =
        code === 4 && diagnostics.includes("E401") && !diagnostics.includes("undefined");
      const backup = data?.recovery;
      const recovery =
        typeof backup === "string" &&
        backup.startsWith(join(run, ".finalize-")) &&
        diagnostics.includes(backup) &&
        readdirSync(backup).some(
          (name) => readFileSync(join(backup, name), "utf8") === "previous sources",
        );
      const result =
        error &&
        committed &&
        data?.committed === true &&
        data.state === join(run, "state/state.json") &&
        exported(run) &&
        diagnostics.includes("simulated cleanup failure")
          ? "committed"
          : error &&
              !committed &&
              data?.committed === false &&
              recovery &&
              diagnostics.includes("simulated restore failure") &&
              (!existsSync(sources) || readFileSync(sources, "utf8") === "previous sources") &&
              readFileSync(citations, "utf8") === "previous citations"
            ? "backup"
            : error &&
                !committed &&
                outputs(run).join("|") === "previous sources|previous citations" &&
                diagnostics.includes(
                  mode === "second"
                    ? "simulated second export failure"
                    : "simulated cleanup failure",
                )
              ? "restored"
              : "unexpected";
      observe("recover", result);
    } catch {
      observe("recover", "command threw or returned unreadable output");
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs("recover", "recovery-errors", trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: "report success after failed publication",
      history: { enumerated: 0 },
      law: "recovery-errors",
      corrupt: () => [{ checkpoint: "recover", value: "committed" }],
    },
  ],
});

const firstPage = pageFile("https://example.org/c100");
const otherPage = pageFile("https://example.org/c100-b");
const matrixFile = "state/matrix.json",
  ledgerFile = "state/fetch-ledger.json";
const stateFile = "state/state.json",
  verdictFile = "steps/verdicts.json",
  claimFile = "steps/claims.json";
const evidenceEdits = [
  [firstPage, "number"],
  [otherPage, "negation"],
  [firstPage, "missing"],
  [firstPage, "empty"],
  [matrixFile, "coverage"],
  [matrixFile, "status"],
  [matrixFile, "missing"],
  [matrixFile, "malformed"],
  [matrixFile, "verdict"],
  [matrixFile, "no rows"],
  [matrixFile, "bad URL"],
  [matrixFile, "no caveats"],
  [claimFile, "missing"],
  [claimFile, "truncated"],
  [claimFile, "statement"],
  [claimFile, "locator"],
  [claimFile, "bad URL"],
  [verdictFile, "missing"],
  [verdictFile, "truncated"],
  [verdictFile, "quote"],
  [ledgerFile, "missing"],
  [ledgerFile, "truncated"],
  [ledgerFile, "duplicate"],
  [ledgerFile, "dropped"],
  [ledgerFile, "unreachable"],
  [ledgerFile, "hash"],
  [stateFile, "history"],
  [stateFile, "no derivation"],

  [firstPage, "spacing"],
  [firstPage, "short gap"],
  [claimFile, "reordered"],
  [ledgerFile, "reordered"],
  [stateFile, "legacy"],
  [matrixFile, "legacy"],
] as const;
interface Publication {
  readonly file: string;
  readonly change: string;

  readonly prior: boolean;
  readonly report: "valid" | "missing" | "unrelated";
  readonly reportFirst: boolean;
}
// Layout and harmless wording changes leave the accepted evidence intact.
// These unmarked runs also predate stored history and matrix locators.
function preservesEvidence({ file, change }: Pick<Publication, "file" | "change">): boolean {
  if (file.startsWith("fetched/")) return change === "spacing" || change === "short gap";
  if (file === claimFile || file === ledgerFile) return change === "reordered";
  return (file === matrixFile || file === stateFile) && change === "legacy";
}
const publications: Publication[] = [];
for (const prior of [false, true]) {
  for (const [file, change] of evidenceEdits)
    publications.push({ file, change, prior, report: "valid", reportFirst: false });
  for (const report of ["missing", "unrelated"] as const)
    for (const reportFirst of [false, true])
      publications.push({
        file: firstPage,
        change: "number",
        prior,
        report,
        reportFirst,
      });
}
function alterEvidence(
  { file, change }: Pick<Publication, "file" | "change">,
  raw: string,
): string | null {
  switch (change) {
    case "missing":
      return null;
    case "truncated":
      return "{";
    case "malformed":
      return "{}";
    case "empty":
      return "";
    case "number":
      return retained.replace("5.2", "52");
    case "negation":
      return retained.replace("was", "was not");
    case "spacing":
      return "The  ANNUAL rate was 5.2 percent.";
    case "short gap":
      return "The annual sample rate was 5.2 percent.";
  }
  const data = JSON.parse(raw);
  switch (change) {
    case "coverage":
      data.coverage.tier2.verified = 77;
      break;
    case "status":
      data.claims[0].status = "single-source";
      break;
    case "verdict":
      data.claims[0].citations[0].verdict = "not-found";
      break;
    case "no rows":
      data.claims[0].citations = [];
      break;
    case "bad URL":
      (file === matrixFile ? data.claims : data)[0].citations[0].url =
        "https://example.org/unrelated";
      break;
    case "no caveats":
      delete data.caveats;
      break;
    case "statement":
      data[0].statement = "Unrelated result.";
      break;
    case "locator":
      data[0].citations[0].locator = "p99";
      break;
    case "quote":
      data[0].quote = "Something else entirely.";
      break;
    case "duplicate":
      data.push({ ...data[0], status: "unreachable" });
      break;
    case "dropped":
      data.shift();
      break;
    case "unreachable":
      data[0].status = "unreachable";
      break;
    case "hash":
      data[0].hash = data[1].hash;
      break;
    case "no derivation":
      delete data.verdictBatches;
      data.completed = ["synthesis"];
      break;
    case "history":
      data.verdictBatches[0][0].verdict = "not-found";
      break;
    case "legacy":
      if (file === stateFile) delete data.verdictBatches;
      else for (const item of data.claims) for (const row of item.citations) delete row.locator;
      break;
    case "reordered":
      if (file === claimFile) data[0].citations.reverse();
      else data.reverse();
      break;
  }
  return JSON.stringify(data);
}

async function observePublication(run: string, t: Publication): Promise<string> {
  const state = (): string => readFileSync(join(run, stateFile), "utf8");
  const before = state(),
    prior = outputs(run);
  const reader = await execute({ kind: "citations", run });
  const status = await execute({ kind: "status", run });
  const { code, envelope, human } = await execute({ kind: "next", run });
  const after = state(),
    files = outputs(run);
  const message = envelope.errors.join(" ");
  if (code !== 0) {
    if (
      before !== after ||
      !isDeepStrictEqual(prior, files) ||
      envelope.ok ||
      envelope.step !== JSON.parse(before).step ||
      envelope.data?.gate
    )
      return "changed on rejection";
    if (code === 3 && message.startsWith("E301:") && envelope.step === "done") return "closed";
    if (
      code === 2 &&
      message.startsWith("E207:") &&
      message.includes("report.md") &&
      reader.code === 0
    )
      return "report";
    if (
      code === 4 &&
      message.startsWith("E401:") &&
      message.includes(t.file) &&
      /restore/i.test(message) &&
      human.includes(t.file) &&
      /restore/i.test(human) &&
      !message.includes("E207") &&
      reader.code !== 0
    )
      return "evidence";
    return "wrong diagnostic";
  }
  if (
    !envelope.ok ||
    envelope.step !== "done" ||
    JSON.parse(after).step !== "done" ||
    envelope.data?.gate !== "passed" ||
    !exported(run)
  )
    return "incomplete publication";
  if (
    reader.code !== 0 ||
    status.code !== 0 ||
    !isDeepStrictEqual(status.envelope.data?.coverage, matrix.coverage) ||
    !isDeepStrictEqual(envelope.data.coverage, matrix.coverage)
  )
    return "published rejected evidence";
  const expected = reader.envelope.data?.citations as CitationsExport;
  if (!files[1]) return "missing citation file";
  const stored: CitationsExport = JSON.parse(files[1]);
  if (!isDeepStrictEqual(stored, { ...expected, generatedAt: stored.generatedAt }))
    return "different export";
  const doc = stored.documents.find((d) => d.url === "https://example.org/c100");
  if (
    doc?.title !== "Source" ||
    !isDeepStrictEqual(
      doc.citedBy.map((row) => row.locator),
      ["p1", "p2"],
    )
  )
    return "lost locators";
  return "published";
}

oracleProperty({
  id: "publication-evidence",
  owns: [
    "src/commands/finalize.ts#cmdFinalize",
    "src/commands/finalize.ts#doneResult",
    "src/commands/finalize.ts#publishedResult",
    "src/citations.ts#renderCitations",
    "src/reader-evidence.ts#inspectEvidence",
    "src/report.ts#generateSources",
  ],
  law: {
    statement:
      "For every finalization, reject invalid evidence before report errors without changing state or exports. After repair publish exactly once with coverage and source links matching the checked readers.",
    authority:
      owner +
      "README.md:3-11, templates/synthesis.md:3-5, docs/drive.md:82-85,134. Evidence errors take priority.",
    limits:
      "Sequential calls with readable run state, one altered evidence file and optional report damage. Export times may differ.",
  },
  histories: { enumerated: publications, states: ["valid", "damaged", "both"] },
  label: (t) =>
    [
      t.file,
      t.change,
      t.prior ? "replace" : "new",
      t.report,
      t.reportFirst ? "report first" : "evidence first",
    ].join(" "),
  model: (t) => [
    ...(!preservesEvidence(t) ? ["evidence"] : []),
    ...(t.report === "valid" ? [] : [t.reportFirst ? "evidence" : "report"]),
    "published",
    "closed",
  ],
  reached: (t) => [t.report !== "valid" ? "both" : !preservesEvidence(t) ? "damaged" : "valid"],
  async driver(t, observe) {
    const run = mkdtempSync(join(tmpdir(), "dr-publish-"));
    try {
      seedFinalization(run, true);
      const target = join(run, t.file),
        original = readFileSync(target, "utf8"),
        replacement = alterEvidence(t, original);
      const report = join(run, "report.md");
      const repairReport = (): void => writeFileSync(report, render(standard));
      if (t.prior)
        for (const name of ["sources.md", "citations.json"])
          writeFileSync(join(run, name), `prior ${name}`);
      if (t.report === "valid") repairReport();
      if (t.report === "unrelated")
        writeFileSync(
          report,
          render(standard).replace("https://example.org/c100", "https://example.org/wrong"),
        );
      if (replacement === null) renameSync(target, join(run, "saved"));
      else writeFileSync(target, replacement);
      const attempt = async (): Promise<void> =>
        observe("publication", await observePublication(run, t));
      await attempt();
      if (t.reportFirst) {
        repairReport();
        await attempt();
      }
      if (!preservesEvidence(t)) {
        writeFileSync(target, original);
        await attempt();
      }
      if (t.report !== "valid" && !t.reportFirst) {
        repairReport();
        await attempt();
      }
      await attempt();
    } catch (e) {
      observe("publication", String(e));
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_t, trace, expected) =>
    differs(
      "publication",
      "publication-evidence",
      trace.map((step) => step.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "publish the stale report",
      history: { enumerated: 0 },
      law: "publication-evidence",
      corrupt: (trace) => [{ checkpoint: "publication", value: "published" }, ...trace.slice(1)],
    },
  ],
});

interface ResumeCase {
  readonly file: string;
  readonly change: string;

  readonly alsoReport?: boolean;
  readonly oldExport?: boolean;
}
const resumeCases: ResumeCase[] = [
  ...evidenceEdits.map(([file, change]) => ({ file, change })),
  { file: firstPage, change: "number", alsoReport: true },
];
for (const file of ["report.md", "sources.md", "citations.json"]) {
  for (const change of ["missing", "empty", "truncated"]) resumeCases.push({ file, change });
  resumeCases.push({ file, change: "formatting" });
}
for (const [file, changes] of [
  ["report.md", ["unrelated", "missing heading", "wrong status"]],
  ["sources.md", ["title", "unrelated", "extra line"]],
  [
    "citations.json",
    [
      "run path",
      "timestamp missing",
      "timestamp invalid",
      "timestamp type",
      "topic",
      "locator",
      "verdict",
      "drop document",
      "unfetched",
      "extra key",
      "null",
      "empty object",
    ],
  ],
] as const)
  for (const change of changes) resumeCases.push({ file, change });
resumeCases.push(
  { file: "citations.json", change: "old format" },
  { file: "citations.json", change: "formatting", oldExport: true },
  { file: "citations.json", change: "locator", oldExport: true },
  { file: "citations.json", change: "run path", oldExport: true },
  { file: "citations.json", change: "unfetched", oldExport: true },
  { file: "citations.json", change: "timestamp" },
  { file: "report.md", change: "prose" },
);

for (const separator of ["/", "; "]) {
  for (const label of ["skipped", "verified"])
    resumeCases.push({
      file: "report.md",
      change: `${label}${separator}source-not-checked`,
      oldExport: true,
    });
}
function preservesResult(t: ResumeCase): boolean {
  if (t.file.includes("/")) return preservesEvidence(t);
  if (t.change === "formatting") return true;
  if (t.file === "report.md") {
    if (t.change === "prose") return true;
    const [status, caveat] = t.change.split(/[;/]\s*/);
    return status === "skipped" && caveat === "source-not-checked";
  }
  return t.file === "citations.json" && t.change === "timestamp";
}

function changeResumeFile(t: ResumeCase, raw: string): string | null {
  if (t.file === "report.md" && t.change.endsWith("source-not-checked"))
    return raw.replace("| skipped | skipped source-not-checked |", `| ${t.change} | |`);
  if (t.file.includes("/") || ["missing", "empty", "truncated"].includes(t.change))
    return alterEvidence(t, raw);
  if (t.file !== "citations.json") {
    switch (t.change) {
      case "formatting":
        return `${raw.replaceAll("\n", "\r\n")}\r\n`;
      case "unrelated":
        return raw.replace("https://example.org/c100", "https://example.org/unrelated");
      case "missing heading":
        return raw.replace("## Question", "## Unknown");
      case "wrong status":
        return raw.replace("| verified |", "| not-found |");
      case "title":
        return raw.replace("- Source -", "- Different -");
      case "extra line":
        return `${raw}- Extra - https://example.org/extra\n`;
      case "prose":
        return raw.replace("Text.", "Revised explanation.");
    }
  }
  const data = JSON.parse(raw);
  switch (t.change) {
    case "old format":
      // 0.2.1 kept the last title and locator for repeated URLs per claim.
      for (const doc of data.documents) {
        for (const row of doc.citedBy) {
          if (row.claimId === "c100" && row.url === "https://example.org/c100") {
            row.locator = "p2";
            doc.title = "Second reference";
          }
          delete row.url;
        }
      }
      for (const doc of data.unfetched)
        for (const row of doc.citedBy) {
          delete row.url;
          delete row.locator;
        }
      break;
    case "run path":
      data.run += "-elsewhere";
      break;
    case "timestamp":
      data.generatedAt = "2000-01-01T01:00:00+01:00";
      break;
    case "timestamp invalid":
      data.generatedAt = "not a date";
      break;
    case "timestamp missing":
      delete data.generatedAt;
      break;
    case "timestamp type":
      data.generatedAt = 2000;
      break;
    case "topic":
      data.topic = "Another topic";
      break;
    case "locator":
      data.documents[0].citedBy[0].locator = "p99";
      break;
    case "verdict":
      data.documents[0].citedBy[0].verdict = "supported";
      break;
    case "drop document":
      data.documents.shift();
      break;
    case "unfetched":
      data.unfetched = [];
      break;
    case "extra key":
      data.other = true;
      break;
    case "null":
      return "null";
    case "empty object":
      return "{}";
    case "formatting":
      return JSON.stringify(Object.fromEntries(Object.entries(data).reverse()));
  }
  return JSON.stringify(data);
}

function seedCompleted(run: string): void {
  seedFinalization(run, true);
  const state = join(run, stateFile);
  const policy = { minDistinctCitations: 1 };
  writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, "utf8")), policy }));
  writeFileSync(join(run, "report.md"), render(standard));
  const result = cmdFinalize(run);
  if (result.code !== 0) throw new Error("failed to prepare completed run");
  const choice = {
    query: { task: "research" },
    selection: {
      route: "good@pi",
      harness: "pi",
      provider: "fixture",
      modelId: "good",
      effort: "high",
      hosted: true,
    },
    fallbacks: [],
    excluded: [],
    warnings: [],
  };
  const config = {
    ...driveConfigTemplate(),
    policy,
    steps: {
      brief: { kind: "topic" },
      ...Object.fromEntries(MODEL_STEPS.map((step) => [step, choice])),
    },
  };
  mkdirSync(join(run, "state/drive"));
  writeFileSync(join(run, "state/drive/config.json"), JSON.stringify(config));
}
function resumeSnapshot(run: string): string {
  return JSON.stringify(
    readdirSync(run, { recursive: true, encoding: "utf8" })
      .sort()
      .map((file) => {
        const path = join(run, file);
        return [file, statSync(path).isDirectory() ? null : readFileSync(path, "utf8")];
      }),
  );
}

oracleProperty({
  id: "completed-resume",
  owns: [
    "src/commands/finalize.ts#sourceLines",
    "src/commands/finalize.ts#publishedResult",
    "src/commands/finalize.ts#doneResult",
    "src/reader-evidence.ts#inspectEvidence",
    "src/report.ts#gateReport",
    "src/report.ts#generateSources",
    "src/citations.ts#renderCitations",
  ],
  law: {
    statement:
      "For every completed resume return the original paths and coverage only after checking evidence, report, sources, citations and exact directory. On mismatch identify the file and repair with E401. Stay closed without research or writes.",
    authority:
      owner +
      "docs/drive.md:82-85,137,142-146. The saved run path must equal the current directory.",
    limits:
      "Sequential normal-mode resumes. Formatting and valid timestamps may change. Report prose is outside the report gate.",
  },
  histories: { enumerated: resumeCases, states: ["evidence", "outputs", "valid"] },
  label: (t) =>
    [t.file, t.change, t.oldExport ? "0.2.1" : "", t.alsoReport ? "with bad report" : ""]
      .join(" ")
      .trim(),
  model: (t) => ["passed", preservesResult(t) ? "passed" : "repair", "passed"],
  reached: (t) => [preservesResult(t) ? "valid" : t.file.includes("/") ? "evidence" : "outputs"],
  async driver(t, observe) {
    const run = mkdtempSync(join(tmpdir(), "dr-resume-"));
    const worker = vi.spyOn(hcn, "runHcn").mockRejectedValue(new Error("unexpected worker"));
    const fetch = vi.fn().mockRejectedValue(new Error("unexpected fetch"));
    vi.stubGlobal("fetch", fetch);
    const progress = vi.fn();
    const read = async (): Promise<string> => {
      const before = resumeSnapshot(run);
      const { code, envelope, human } = await drive({ resume: run, onEvent: progress });
      if (
        before !== resumeSnapshot(run) ||
        worker.mock.calls.length ||
        fetch.mock.calls.length ||
        progress.mock.calls.length
      )
        return "changed run or started work";
      if (envelope.step !== "done" || envelope.run !== run) return "wrong run";
      const data = envelope.data;
      if (
        code === 0 &&
        envelope.ok &&
        !envelope.errors.length &&
        human.includes("done") &&
        data?.gate === "passed" &&
        data.report === join(run, "report.md") &&
        data.sources === "sources.md" &&
        data.citations === join(run, "citations.json") &&
        isDeepStrictEqual(data.coverage, matrix.coverage)
      )
        return "passed";
      const error = envelope.errors.join(" ");
      if (
        code === 4 &&
        !envelope.ok &&
        !data?.gate &&
        !data?.coverage &&
        error.startsWith("E401:") &&
        [human, error].every(
          (text) =>
            text.includes(t.file) && /restore|repair/i.test(text) && !text.includes("undefined"),
        ) &&
        (!t.alsoReport || !error.includes("report.md"))
      )
        return "repair";
      return "wrong response";
    };
    try {
      seedCompleted(run);
      if (t.oldExport) {
        const path = join(run, matrixFile);
        const stored = JSON.parse(readFileSync(path, "utf8"));
        for (const claim of stored.claims) for (const row of claim.citations) delete row.locator;
        writeFileSync(path, JSON.stringify(stored));
        const output = join(run, "citations.json");
        const old = changeResumeFile({ ...t, change: "old format" }, readFileSync(output, "utf8"));
        if (!old) throw new Error("missing export");
        writeFileSync(output, old);
      }
      const path = join(run, t.file),
        original = readFileSync(path, "utf8"),
        changed = changeResumeFile(t, original);
      if (
        changed === original ||
        (t.file === "citations.json" &&
          t.change !== "formatting" &&
          changed &&
          !["truncated", "null"].includes(t.change) &&
          isDeepStrictEqual(JSON.parse(changed), JSON.parse(original)))
      )
        throw new Error("no change");
      observe("resume", await read());
      if (changed === null) renameSync(path, join(run, "saved"));
      else writeFileSync(path, changed);
      if (t.alsoReport) writeFileSync(join(run, "report.md"), "broken");
      observe("resume", await read());
      if (changed === null) renameSync(join(run, "saved"), path);
      else writeFileSync(path, original);
      if (t.alsoReport) writeFileSync(join(run, "report.md"), render(standard));
      observe("resume", await read());
    } catch (e) {
      observe("resume", String(e));
    } finally {
      worker.mockRestore();
      vi.unstubAllGlobals();
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs(
      "resume",
      "completed-resume",
      trace.map((step) => step.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "trust the saved done flag",
      history: { enumerated: 0 },
      law: "completed-resume",
      corrupt: (trace) => [
        ...trace.slice(0, 1),
        { checkpoint: "resume", value: "passed" },
        ...trace.slice(2),
      ],
    },
  ],
});
