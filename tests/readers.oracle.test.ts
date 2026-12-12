/**
 * dr fulfill verdicts -> dr citations, dr status, repeat until briefing.
 * For every shared study preserve each claim's original URL and locator,
 * including repeated links and failed fetches. Grouping must not drop evidence.
 * For every open batch distinguish outstanding work from negative findings.
 * A claim is pending until its last distinct pair is checked or explicitly
 * skipped. Both readers must leave the run untouched.
 *
 * Kevin Frilot (dungle-scrubs), 2026-12-12. templates/verdict.md:17-27,57-66
 * and docs/drive.md:50-52. Bounded to synthetic studies and sequential writes.
 * The model derives final outcomes from the studies and verdicts in each input.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { CitationsExport } from "../src/citations.js";
import { cmdCitations } from "../src/commands/citations.js";
import { cmdFulfill } from "../src/commands/fulfill.js";
import { cmdStatus } from "../src/commands/status.js";
import { writeLedger } from "../src/fetch.js";
import { urlHash } from "../src/url.js";

const authority =
  "Kevin Frilot (dungle-scrubs), 2026-12-12. templates/verdict.md:17-27,57-66 and docs/drive.md:50-52";
const limits =
  "Sequential local batches with synthetic fetched and unreachable pages. No external retrieval or semantic judgment.";
const created = "2026-12-12T00:00:00.000Z";
const topic = "Lake levels";
const quote = "The lake level rose by five meters.";
const paper = "https://example.org/paper";
const summary = "https://example.org/summary";
const third = "https://example.org/gauge";
const links = {
  paper: { url: paper, base: paper, locator: "Page 2", title: "Study" },
  summary: {
    url: summary,
    base: summary,
    locator: "Table 4",
    title: "Summary",
    sameStudyAs: paper,
  },
  fragment: {
    url: `${paper}?utm_source=review#figure`,
    base: paper,
    locator: "Figure 7",
    title: "Illustration",
  },
  repeated: { url: paper, base: paper, locator: "Page 5", title: "Study" },
  gauge: { url: third, base: third, locator: "Appendix", title: "Gauge" },
};
type Link = keyof typeof links;
interface Item {
  readonly id: string;
  readonly tier: number;
  readonly refs: readonly Link[];
}
interface Pair {
  readonly claimId: string;
  readonly url: string;
  readonly verdict: string;
}
interface Scenario {
  readonly name: string;
  readonly claims: readonly Item[];
  readonly pairs: readonly Pair[];
  readonly offline: readonly string[];
}
const pair = (claimId: string, url: string, verdict = "not-found"): Pair => ({
  claimId,
  url,
  verdict,
});
const item = (id: string, tier: number, ...refs: Link[]): Item => ({
  id,
  tier,
  refs,
});
const a = "c001",
  b = "c002",
  c = "c003";
const cases: Scenario[] = [];
for (const reverse of [false, true]) {
  const order = <T>(rows: T[]): T[] => (reverse ? rows.reverse() : rows);
  for (const offline of [[], [summary], [paper, summary]]) {
    const claims = order([item(a, 3, "paper"), item(b, 1, "summary"), item(c, 1, "gauge")]);
    cases.push({
      name: `shared ${offline.length} offline reverse=${reverse}`,
      claims,
      offline,
      pairs: order([pair(a, paper), pair(b, summary, "supported"), pair(c, third, "skipped")]),
    });
  }
  cases.push({
    name: `two claims on one page reverse=${reverse}`,
    claims: order([item(a, 1, "paper", "gauge"), item(b, 1, "repeated")]),
    pairs: order([pair(a, paper, "supported"), pair(b, paper), pair(a, third, "supported")]),
    offline: [],
  });
  for (const ref of ["summary", "fragment", "repeated"] as const) {
    const shared = ref === "summary";
    cases.push({
      name: `${ref} reverse=${reverse}`,
      claims: [item(a, 2, ...order<Link>(["paper", ref])), item(b, 2, "gauge")],
      offline: [],
      pairs: order([
        pair(a, paper),
        ...(shared ? [pair(a, summary, "supported")] : []),
        pair(b, third, "contradicts"),
      ]),
    });
  }
}
const statement = (id: string): string => `Gauge reading for ${id}`;
function setup(s: Scenario): string {
  const run = mkdtempSync(join(tmpdir(), "dr-reader-"));
  for (const dir of ["state", "steps", "fetched"]) mkdirSync(join(run, dir));
  writeFileSync(
    join(run, "state/state.json"),
    JSON.stringify({ version: 1, created, topic, completed: ["fetch"], step: "verdicts" }),
  );
  const claims = s.claims.map(({ id, tier, refs }) => ({
    id,
    tier,
    statement: statement(id),
    citations: refs.map((ref) => links[ref]),
  }));
  writeFileSync(join(run, "steps/claims.json"), JSON.stringify(claims));
  const pages = [...new Set(s.pairs.map((p) => p.url))];
  writeLedger(
    run,
    pages.map((url) => ({
      attempts: 1,
      bytes: quote.length,
      contentType: "text/plain",
      fetchedAt: created,
      finalUrl: url,
      hash: urlHash(url),
      normalized: url,
      reason: null,
      status: s.offline.includes(url) ? ("unreachable" as const) : ("ok" as const),
      tier: "plain" as const,
      url,
    })),
  );
  for (const url of pages)
    if (!s.offline.includes(url)) writeFileSync(join(run, "fetched", `${urlHash(url)}.txt`), quote);
  return run;
}
function snapshot(run: string): string {
  return JSON.stringify(
    [
      "state/state.json",
      "steps/claims.json",
      "steps/verdicts.json",
      "state/fetch-ledger.json",
      "state/matrix.json",
    ].map((file) => (existsSync(join(run, file)) ? readFileSync(join(run, file), "utf8") : null)),
  );
}
type Reader = (run: string, s: Scenario, n: number) => Promise<unknown>;
async function exercise(
  s: Scenario,
  reader: Reader,
  record: (value: unknown) => void,
): Promise<void> {
  const run = setup(s);
  try {
    for (let n = 0; n <= s.pairs.length; n++) {
      const entry = s.pairs[n - 1];
      if (entry) {
        const file = join(run, "batch.json");
        writeFileSync(
          file,
          JSON.stringify([{ ...entry, ...(entry.verdict === "supported" ? { quote } : {}) }]),
        );
        if (cmdFulfill({ runDir: run, step: "verdicts", file }).code !== 0) {
          record("batch rejected");
          return;
        }
      }
      const before = snapshot(run);
      const value = await reader(run, s, n);
      record(before === snapshot(run) ? value : "reader changed run");
    }
  } catch {
    record("reader failed");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
}
function stages(s: Scenario, view: (n: number) => unknown): unknown[] {
  return Array.from({ length: s.pairs.length + 1 }, (_, n) => view(n));
}
function sorted(rows: readonly unknown[]): string[] {
  return rows.map((r) => JSON.stringify(r)).sort();
}
async function citations(run: string): Promise<CitationsExport | null> {
  const result = await cmdCitations(run, undefined);
  if (result.code === 1 && result.envelope.errors[0]?.startsWith("E104:")) return null;
  const data = result.envelope.data?.citations as CitationsExport;
  if (
    result.code !== 0 ||
    !isDeepStrictEqual(JSON.parse(result.human), data) ||
    data.run !== run ||
    data.topic !== topic ||
    !Number.isFinite(Date.parse(data.generatedAt))
  )
    throw new Error("unreadable export");
  return data;
}
function provenance(s: Scenario, n: number): unknown {
  if (n === 0) return null;
  const groups = new Map<string, unknown[]>();
  for (const claim of s.claims)
    for (const ref of claim.refs) {
      const link = links[ref];
      const failed = s.offline.includes(link.base);
      const key = `${ref === "gauge" ? "gauge" : "study"}-${failed}`;
      const list = groups.get(key) ?? [];
      const accepted = s.pairs
        .slice(0, n)
        .find((p) => p.claimId === claim.id && p.url === link.base);
      list.push([
        failed,
        claim.id,
        link.url,
        link.locator,
        ...(failed ? [] : [statement(claim.id), accepted?.verdict ?? null]),
      ]);
      groups.set(key, list);
    }
  return sorted([...groups.values()].map(sorted));
}
async function readSources(run: string, s: Scenario): Promise<unknown> {
  const data = await citations(run);
  if (!data) return null;
  const groups: string[][] = [];
  for (const group of [...data.documents, ...data.unfetched]) {
    const fetched = "fetch" in group;
    const refs = group.citedBy.map((row) => {
      const source = row as {
        url?: string;
        locator?: string;
        statement?: string;
        verdict?: string | null;
      };
      return [
        !fetched,
        row.claimId,
        source.url,
        source.locator,
        ...(fetched ? [source.statement, source.verdict] : []),
      ];
    });
    if (!refs.some((row) => row[2] === group.url)) return "wrong representative";
    if (fetched) {
      const ids = group.citedBy.map((row) => row.claimId);
      if (!isDeepStrictEqual(ids, [...ids].sort())) return "claim order changed";
      const doc = Object.values(links).find(
        (link) => link.url === group.url && link.title === group.title,
      );
      const tiers = [
        ...new Set(
          s.claims
            .filter((claim) => group.citedBy.some((r) => r.claimId === claim.id))
            .map((claim) => claim.tier),
        ),
      ].sort();
      if (
        !doc ||
        group.normalized !== doc.base ||
        !isDeepStrictEqual(group.tiers, tiers) ||
        !isDeepStrictEqual(group.fetch, {
          tier: "plain",
          status: "ok",
          finalUrl: doc.base,
          contentType: "text/plain",
          fetchedAt: created,
        })
      )
        return "wrong document";
    } else if (group.reason !== "unreachable" || group.tier !== "plain") return "wrong failure";
    groups.push(sorted(refs));
  }
  return sorted(groups);
}
oracleProperty({
  id: "source-links",
  owns: ["src/citations.ts#renderCitations"],
  law: {
    statement:
      "For every study group preserve all original claim, URL and locator associations, even for repeated or unavailable links.",
    authority,
    limits,
  },
  histories: { enumerated: cases, states: ["available", "unavailable"] },
  label: (s) => s.name,
  model: (s) => stages(s, (n) => provenance(s, n)),
  reached: (s) => [s.offline.length ? "unavailable" : "available"],
  driver: (s, observe) => exercise(s, readSources, (value) => observe("links", value)),
  check: (_s, trace, model) =>
    differs(
      "links",
      "source-links",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "collapse two source links",
      history: { enumerated: 0 },
      law: "source-links",
      corrupt: (trace) => [...trace.slice(0, -1), { checkpoint: "links", value: [] }],
    },
  ],
});

// The paper, its fragment and its summary describe one study. The gauge
// is independent. Count support across studies after all pairs resolve.
function resolved(s: Scenario, claim: Item): string {
  const pairs = s.pairs.filter((p) => p.claimId === claim.id);
  const available = pairs.filter((p) => !s.offline.includes(p.url));
  const studies = new Set(
    available
      .filter((p) => p.verdict === "supported")
      .map((p) => (p.url === summary ? paper : p.url)),
  );
  if (studies.size) return studies.size === 1 ? "single-source" : "verified";
  if (available.some((p) => p.verdict === "contradicts")) return "misrepresented";
  if (pairs.some((p) => p.verdict === "skipped")) return "skipped";
  return available.length ? "not-found" : "unreachable";
}

function progress(s: Scenario, n: number): unknown {
  const pending = s.pairs.slice(n);
  const coverage: Record<string, Record<string, number>> = {};
  let unreachable = 0;
  const statuses: string[] = [];
  for (const claim of s.claims) {
    const status = pending.some((pair) => pair.claimId === claim.id)
      ? "pending"
      : resolved(s, claim);
    const key = `tier${claim.tier}`;
    coverage[key] ??= {};
    const tier = coverage[key];
    tier[status] = (tier[status] ?? 0) + 1;
    if (status === "unreachable") unreachable++;
    for (const _ref of claim.refs) statuses.push(`${claim.id} ${status}`);
  }
  return {
    pending: pending.length,
    coverage: n === 0 ? null : coverage,
    unreachable,
    statuses: n === 0 ? null : statuses.sort(),
  };
}
async function readProgress(run: string, s: Scenario, n: number): Promise<unknown> {
  const result = cmdStatus(run);
  const data = result.envelope.data;
  const step = n === s.pairs.length ? "briefing" : "verdicts";
  const completed = step === "briefing" ? ["fetch", "verdicts"] : ["fetch"];
  const steps = data?.steps as {
    name: string;
    takeable: boolean;
    completed: boolean;
    kind: string;
  }[];
  if (
    result.code !== 0 ||
    !data ||
    data.current !== step ||
    data.topic !== topic ||
    data.created !== created ||
    !isDeepStrictEqual(data.completed, completed) ||
    !isDeepStrictEqual(
      steps.filter((item) => item.takeable).map((item) => item.name),
      [step],
    ) ||
    !isDeepStrictEqual(
      steps.filter((item) => item.completed).map((item) => item.name),
      completed,
    ) ||
    steps.find((item) => item.name === step)?.kind !== "caller" ||
    !result.human.includes(step) ||
    !result.human.includes(topic) ||
    !result.human.includes(completed.join(" -> "))
  )
    return "incorrect step";
  const citationsView = await citations(run);
  const statuses = citationsView
    ? [...citationsView.documents, ...citationsView.unfetched]
        .flatMap((group) => group.citedBy.map((row) => `${row.claimId} ${row.claimStatus}`))
        .sort()
    : null;
  if (
    step === "verdicts" &&
    !result.human.toLowerCase().includes(`pending pairs: ${s.pairs.length - n}`)
  )
    return "missing pending count";
  if (
    !Array.isArray(data.caveats) ||
    (n > 0 && !result.human.includes(`Caveats: ${data.caveats.length}`))
  )
    return "inconsistent caveats";
  if (n > 0 && !result.human.includes(JSON.stringify(data.coverage)))
    return "inconsistent coverage";
  return {
    pending: data.pendingPairs,
    coverage: n === 0 ? null : data.coverage,
    unreachable: data.unreachable,
    statuses,
  };
}
oracleProperty({
  id: "reader-progress",
  owns: [
    "src/commands/status.ts#cmdStatus",
    "src/citations.ts#renderCitations",
    "src/citations.ts#readerStatus",
  ],
  law: {
    statement:
      "For every batch report the distinct remaining pairs and distinguish pending claims from explicit outcomes in both readers.",
    authority,
    limits,
  },
  histories: { enumerated: cases, states: ["multi-pair", "multiple claims"] },
  label: (s) => s.name,
  model: (s) => stages(s, (n) => progress(s, n)),
  reached: (s) => [s.pairs.length > s.claims.length ? "multi-pair" : "multiple claims"],
  driver: (s, observe) => exercise(s, readProgress, (value) => observe("progress", value)),
  check: (_s, trace, model) =>
    differs(
      "progress",
      "reader-progress",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "report a negative before submission",
      history: { enumerated: 0 },
      law: "reader-progress",
      corrupt: (trace) => [
        ...trace.slice(0, 1),
        { checkpoint: "progress", value: "not-found" },
        ...trace.slice(2),
      ],
    },
  ],
});

// Kevin Frilot (dungle-scrubs), 2026-12-12. For every accepted batch the
// readers must agree with committed pairs, statuses, counts and exact sources.
// For every damaged ledger withhold uncertain results and retain known review.
// For every damaged required input preserve the step, name the file and repair,
// and withhold the citation export with E401. E104 is for pre-derivation only.
// For every readable supported page recheck the current quote against retained
// text. Valid reads and repairs are repeatable without changing evidence.
// The model tracks the accepted work and one substituted file, independently
// of the reader implementations. No parallel writes or semantic judgments.
const rate = "The annual rate was 5.2 percent.";
const pagePath = `fetched/${urlHash(paper)}.txt`;
const statePath = "state/state.json";
const matrixPath = "state/matrix.json";
const ledgerPath = "state/fetch-ledger.json";
const claimsPath = "steps/claims.json";
const verdictPath = "steps/verdicts.json";
type Phase = "open" | "complete" | "recovered";
interface Variation {
  readonly name: string;
  readonly file: string;
  readonly identity?: "final-url-v1";
  readonly phase: Phase;
}
const histories: Variation[] = [];
for (const phase of ["open", "complete"] as const) {
  for (const file of [matrixPath, claimsPath, ledgerPath, verdictPath]) {
    for (const name of ["missing", "truncated", "wrong shape"])
      histories.push({ file, phase, name });
  }
  for (const [file, names] of [
    [
      matrixPath,
      [
        "empty",
        "invalid timestamp",
        "missing citation",
        "bad normalized URL",
        "missing URL",
        "duplicate claim",
        "missing claim",
        "no caveats",
        "no citations",
        "wrong status",
        "wrong coverage",
        "wrong verdict",
        "wrong URL",
        "promotion",
        "false reachability",
      ],
    ],
    [
      ledgerPath,
      [
        "dropped row",
        "duplicate first",
        "duplicate last",
        "wrong hash",
        "wrong status",
        "invalid attempts",
      ],
    ],
    [
      claimsPath,
      [
        "dropped claim",
        "duplicate claim",
        "extra citation",
        "different ID",
        "changed URL",
        "different statement",
        "different locator",
      ],
    ],
    [statePath, ["conflicting batch"]],
    [verdictPath, ["different quote"]],
    [pagePath, ["missing", "empty", "rate changed", "negation added", "unrelated"]],
  ] as const)
    for (const name of names) histories.push({ file, phase, name });
  for (const [file, name] of [
    [ledgerPath, "reordered"],
    [claimsPath, "reordered"],
    [pagePath, "case spacing"],
    [pagePath, "short gap"],
  ] as const)
    histories.push({ file, phase, name });
}
for (const name of ["missing", "truncated", "dropped row", "previous ledger", "duplicate last"])
  histories.push({ phase: "recovered", name, file: ledgerPath });

for (const identity of ["final-url-v1", undefined] as const) {
  histories.push(
    { file: matrixPath, name: "no locators", phase: "complete", identity },
    { file: statePath, name: "no history", phase: "complete", identity },
  );
}
histories.push(
  { file: statePath, name: "premature completion", phase: "open" },
  { file: statePath, name: "no history", phase: "open" },
);

function readable({ name, file, phase, identity }: Variation): boolean {
  if (name === "no history" || name === "no locators") return !identity && phase === "complete";
  if (file === pagePath) return name === "case spacing" || name === "short gap";
  return (file === ledgerPath || file === claimsPath) && name === "reordered";
}

function changedBytes({ name, file }: Variation, prior: string): string | null {
  if (name === "missing") return null;
  if (name === "truncated") return "{";
  if (name === "wrong shape") return "{}";
  if (file === pagePath) {
    switch (name) {
      case "empty":
        return "";
      case "rate changed":
        return "The annual rate was 52 percent.";
      case "negation added":
        return "The annual rate was not 5.2 percent.";
      case "case spacing":
        return "THE annual   rate was 5.2 PERCENT.";
      case "short gap":
        return "The annual sample rate was 5.2 percent.";
      default:
        return "A different study.";
    }
  }
  const data = JSON.parse(prior);
  if (file === matrixPath) {
    const claim = data.claims[0],
      row = claim.citations[0];
    switch (name) {
      case "empty":
        data.claims = [];
        break;
      case "no locators":
        for (const item of data.claims) for (const source of item.citations) delete source.locator;
        break;
      case "invalid timestamp":
        data.derivedAt = "unknown";
        break;
      case "missing URL":
        delete row.url;
        break;
      case "bad normalized URL":
        row.normalized = null;
        break;
      case "duplicate claim":
        data.claims[1] = claim;
        break;
      case "missing citation":
        claim.citations = [];
        break;
      case "missing claim":
        data.claims.shift();
        break;
      case "no caveats":
        delete data.caveats;
        break;
      case "no citations":
        delete claim.citations;
        break;
      case "wrong status":
        claim.status = "not-found";
        break;
      case "wrong coverage":
        data.coverage = { tier2: { verified: 77 } };
        break;
      case "wrong verdict":
        row.verdict = "skipped";
        break;
      case "wrong URL":
        row.url = third;
        break;
      case "promotion":
        claim.status = "verified";
        data.coverage.tier2 = { verified: 1 };
        break;
      case "false reachability":
        row.reachable = false;
        break;
    }
  } else if (file === ledgerPath) {
    switch (name) {
      case "dropped row":
        data.shift();
        break;
      case "duplicate first":
        data.unshift({ ...data[0], status: "unreachable" });
        break;
      case "duplicate last":
        data.push({ ...data[0], status: "unreachable" });
        break;
      case "wrong hash":
        data[0].hash = data[1].hash;
        break;
      case "previous ledger":
      case "wrong status":
        data[0].status = "unreachable";
        break;
      case "invalid attempts":
        data[0].attempts = 0;
        break;
      case "reordered":
        data.reverse();
        break;
    }
  } else if (file === claimsPath) {
    switch (name) {
      case "duplicate claim":
        data[1].id = data[0].id;
        break;
      case "different ID":
        data[1].id = c;
        break;
      case "extra citation":
        data[0].citations.push(links.repeated);
        break;
      case "dropped claim":
        data.shift();
        break;
      case "changed URL":
        data[0].citations[0].url = summary;
        break;
      case "different statement":
        data[0].statement = "Unrelated result.";
        break;
      case "different locator":
        data[0].citations[0].locator = "Page 99";
        break;
      case "reordered":
        data.reverse();
        break;
    }
  } else if (file === statePath) {
    if (name === "no history") delete data.verdictBatches;
    else if (name === "premature completion") {
      data.step = "briefing";
      data.completed.push("verdicts");
    } else data.verdictBatches[0][0].verdict = "not-found";
  } else data[0].quote = "A different quote entirely.";
  return JSON.stringify(data);
}

function seedIntegrity(phase: Phase): string {
  const recovered = phase === "recovered";
  const run = setup({
    name: phase,
    claims: [item(a, 2, "paper"), item(b, 3, "gauge")],
    pairs: [pair(a, paper), pair(b, third)],
    offline: recovered ? [paper] : [],
  });
  const file = join(run, "batch.json");
  const submit = (entry: Pair & { quote?: string }): void => {
    writeFileSync(file, JSON.stringify([entry]));
    if (cmdFulfill({ runDir: run, step: "verdicts", file }).code !== 0)
      throw new Error("invalid fixture");
  };
  if (!recovered) writeFileSync(join(run, pagePath), rate);
  submit({ ...pair(a, paper, "supported"), ...(recovered ? {} : { quote: rate }) });
  if (phase === "complete") submit(pair(b, third));
  if (recovered) {
    const ledger = JSON.parse(readFileSync(join(run, ledgerPath), "utf8"));
    ledger[0].status = "ok";
    writeFileSync(join(run, pagePath), rate);
    writeFileSync(join(run, ledgerPath), JSON.stringify(ledger));
  }
  return run;
}
async function readIntegrity(run: string, v: Variation, changed = false): Promise<string> {
  const guard = (): string =>
    JSON.stringify([
      snapshot(run),
      existsSync(join(run, pagePath)) ? readFileSync(join(run, pagePath), "utf8") : null,
    ]);
  const before = guard();
  const step =
    v.phase === "complete" || (changed && v.name === "premature completion")
      ? "briefing"
      : "verdicts";
  const status = cmdStatus(run);
  const result = await cmdCitations(run, "json");
  const s = status.envelope.data;
  if (
    guard() !== before ||
    status.code !== 0 ||
    s?.current !== step ||
    result.envelope.step !== step ||
    !status.human.includes(step)
  )
    return "lost progress";
  const review = [{ claimId: a, url: paper }];
  if (v.phase === "recovered" && !isDeepStrictEqual(s.pendingReview, review)) return "lost review";
  if (v.phase !== "recovered" && s.pendingReview !== undefined) return "invented review";
  const exportData = result.envelope.data?.citations as CitationsExport | undefined;
  if (result.code === 4) {
    if (v.phase === "recovered" && !isDeepStrictEqual(result.envelope.data?.pendingReview, review))
      return "lost review";
    const message = result.envelope.errors.join(" ");
    const diagnostic = String(s.evidenceError);
    const matches = (text: string): boolean =>
      text.includes(v.file) && /restore/i.test(text) && !text.includes("undefined");
    return !exportData &&
      message.startsWith("E401:") &&
      matches(message) &&
      matches(result.human) &&
      matches(diagnostic) &&
      matches(status.human) &&
      s.unreachable === null &&
      s.pendingPairs === undefined &&
      isDeepStrictEqual(s.caveats, []) &&
      isDeepStrictEqual(s.coverage, { note: diagnostic }) &&
      !JSON.stringify(s.coverage).includes("tier")
      ? "withheld"
      : "bad diagnostic";
  }
  if (
    result.code !== 0 ||
    !exportData ||
    s.evidenceError ||
    !isDeepStrictEqual(s.caveats, []) ||
    !isDeepStrictEqual(JSON.parse(result.human), exportData)
  )
    return "invalid export";
  if (v.phase === "recovered")
    return s.unreachable === null &&
      String((s.coverage as { note?: string }).note).includes("dr fulfill verdicts") &&
      isDeepStrictEqual(exportData.pendingReview, review) &&
      !exportData.documents.some((d) => d.url === paper) &&
      !exportData.unfetched.some((d) => d.url === paper)
      ? "review"
      : "unconfirmed";
  const row = exportData.documents.find((d) => d.url === paper)?.citedBy[0];
  return row?.claimId === a &&
    row.claimStatus === "single-source" &&
    row.verdict === "supported" &&
    row.locator === "Page 2" &&
    isDeepStrictEqual(s.coverage, {
      tier2: { "single-source": 1 },
      tier3: v.phase === "complete" ? { "not-found": 1 } : { pending: 1 },
    })
    ? "ready"
    : "incorrect answer";
}
oracleProperty({
  id: "reader-integrity",
  owns: [
    "src/commands/status.ts#cmdStatus",
    "src/commands/citations.ts#cmdCitations",
    "src/reader-evidence.ts#inspectEvidence",
    "src/citations.ts#renderCitations",
  ],
  law: {
    statement:
      "For every accepted batch read only consistent, quote-backed evidence. Preserve progress and review on damage, identify the required repair and return the same answer after restoration.",
    authority:
      authority +
      " templates/verdict.md:32-46,57-66. Owner decision to recheck retained text on read.",
    limits: `${limits} One damaged file per history, including a recovered source with retained text.`,
  },
  histories: { enumerated: histories, states: ["open", "complete", "recovered"] },
  label: (v) => `${v.phase} ${v.file} ${v.name} ${v.identity ?? "unmarked"}`,
  model: (v) => {
    const healthy = v.phase === "recovered" ? "review" : "ready";
    return [healthy, readable(v) ? healthy : "withheld", healthy];
  },
  reached: (v) => [v.phase],
  async driver(v, observe) {
    const run = seedIntegrity(v.phase);
    try {
      if (v.identity) {
        const state = join(run, statePath);
        writeFileSync(
          state,
          JSON.stringify({
            ...JSON.parse(readFileSync(state, "utf8")),
            documentIdentity: v.identity,
          }),
        );
      }
      const path = join(run, v.file);
      const prior = readFileSync(path, "utf8");
      const replacement = changedBytes(v, prior);
      observe("reader", await readIntegrity(run, v));
      if (replacement === null) renameSync(path, join(run, "saved"));
      else writeFileSync(path, replacement);
      observe("reader", await readIntegrity(run, v, true));
      if (replacement === null) renameSync(join(run, "saved"), path);
      else writeFileSync(path, prior);
      observe("reader", await readIntegrity(run, v));
    } catch {
      observe("reader", "unexpected exception");
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  },
  check: (_v, trace, model) =>
    differs(
      "reader",
      "reader-integrity",
      trace.map((t) => t.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "trust old coverage after evidence loss",
      history: { enumerated: 0 },
      law: "reader-integrity",
      corrupt: (trace) => [
        ...trace.slice(0, 1),
        { checkpoint: "reader", value: "ready" },
        ...trace.slice(2),
      ],
    },
  ],
});
