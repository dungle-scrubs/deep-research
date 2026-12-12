/**
 * A worker may publish information between its assistant reply and done.
 * For every clean stream preserve the last main assistant message. A tool,
 * a child assistant or a new informational kind cannot supply a result.
 * For every missing, duplicate, malformed or contradictory ending reject
 * the artifact. Preserve questions and failure classification.
 *
 * HCN 0.10.7 docs/reference.md:426-456 and dr docs/drive.md:117-126.
 * Histories insert independent events into a known turn, and supply the
 * process exit status as an input fact.
 *
 * The model reads a complete transcript, while the driver supplies one
 * event at a time. Only the driver invokes the stream parser.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { HcnStream } from "../src/hcn.js";

type Row = string | Readonly<Record<string, unknown>>;

interface Turn {
  readonly name: string;
  readonly rows: readonly Row[];
  readonly processExit: number | null;
}
const cases: Turn[] = [];
function add(name: string, rows: readonly Row[], processExit: number | null = 0): void {
  cases.push({ name, rows, processExit });
}

const reply = { kind: "message", role: "assistant", text: "Main artifact" };
const child = { ...reply, parentCallId: "sub", text: "Other artifact" };
const done = { kind: "done", cause: "clean", exitCode: 0 };
const identity = { kind: "identity", sessionId: "fixture" };
const question = { kind: "question", question: "Where?", options: ["A", "B"] };
const pause = { ...done, cause: "awaiting-input" };
const usage = { kind: "usage", scope: "message", inputTokens: 10, outputTokens: 2 };
const result = {
  kind: "tool-result",
  callId: "c",
  result: { text: "Other output" },
  isError: true,
  exitCode: 1,
};
const info = [
  usage,
  result,
  { kind: "tool-output", callId: "c", stream: "stdout", text: "different" },
  { kind: "background", state: "started" },
  { kind: "warning", message: "advisory" },
  { kind: "future-kind", text: "unused" },
  child,
  { kind: "token", text: "token" },
  { kind: "progress", label: "working" },
  { kind: "message", role: "user", text: "different" },
];
for (const event of info) {
  const label = event === child ? "child" : event.kind;
  add(`${label} after`, [reply, event, done]);
  add(`${label} before`, [event, reply, done]);
  add(`${label} alone`, [event, done]);
  add(`${label} after done`, [reply, done, event]);
  add(`${label} during question`, [identity, question, event, pause]);
}
add("all mixed", [...info, reply, ...info, done]);
add("latest answer", [{ ...reply, text: "draft" }, reply, done]);
// A padded reply with a trailing newline must survive verbatim: any
// trimming by the pipeline shows up as a text difference here.
add("padded reply", [{ ...reply, text: "  Padded artifact \n" }, done]);
add("question", [identity, question, pause]);
const invalid: Readonly<Record<string, readonly Row[]>> = {
  missing: [reply],
  duplicate: [reply, done, done],
  malformed: [reply, "{", done],
  untagged: [reply, {}, done],
  empty: [reply, { kind: "" }, done],
  blank: [{ ...reply, text: "  " }, done],
  numeric: [{ ...reply, text: 47 }, done],
  badRole: [{ kind: "message", text: "text" }, done],
  unknown: [reply, { ...done, cause: "unknown" }],
  badExit: [reply, { ...done, exitCode: 1 }],
  noExit: [reply, { kind: "done", cause: "clean" }],
  "failed with artifact": [reply, { ...done, cause: "failed", exitCode: 1 }],
  "missing identity": [question, pause],
  "missing question": [identity, pause],
  "empty identity": [{ ...identity, sessionId: "" }, question, pause],
  "question and clean": [identity, question, reply, done],
  "question with failed exit": [identity, question, { ...pause, exitCode: 1 }],
};
for (const [name, rows] of Object.entries(invalid)) add(name, rows);
for (const code of [1, null]) {
  add(`process ${code}`, [reply, done], code);
  add(`question process ${code}`, [identity, question, pause], code);
}
const quota = { class: "quota", retryable: true, message: "busy" };
const task = { class: "task", retryable: false, message: "failed" };
const failed = { ...done, cause: "failed", exitCode: 1 };
const failureGroups = {
  unavailable: ["quota", "rate-limit", "usage-limit", "auth", "transport", "unavailable"],
  stopped: ["task", "budget", "rejected", "native", "timeout", "trust-refused"],
  internal: ["internal"],
} as const;
for (const names of Object.values(failureGroups)) {
  for (const name of names) {
    const failure = { ...task, class: name };
    const row = { kind: "failure", ...failure };
    add(`${name} explicit`, [usage, row, result, { ...failed, failure }], 1);
    add(`${name} only failure`, [row, failed], 1);
    add(`${name} terminal`, [{ ...failed, failure }], 1);
    add(`${name} contradiction`, [row, reply, done]);
  }
}
const a = { kind: "failure", ...quota },
  b = { kind: "failure", ...task };
add("conflict", [a, { ...failed, failure: task }], 1);
add("unresolved", [a, b, failed], 1);
add("reduced", [a, b, { ...failed, failure: task }], 1);
add("no failure", [failed], 1);
add("successful process", [b, failed]);
add("question and failure", [identity, question, b, failed], 1);
add("question and failure at pause", [identity, question, b, pause]);
add("preferred option", [identity, { ...question, recommended: "A" }, pause]);
for (const missing of ["class", "message", "retryable"]) {
  const bad = Object.fromEntries(Object.entries(b).filter(([key]) => key !== missing));
  add(`failure lacks ${missing}`, [bad, failed], 1);
}
add("unknown failure class", [{ ...b, class: "other" }, failed], 1);

// Decide from the complete transcript. One ending must account for all
// preceding failures. Informational rows contribute no answer.
type Event = Exclude<Row, string>;
type Reason = { readonly class: string; readonly message: string; readonly retryable: boolean };
const groups = new Map<string, string>(
  Object.entries(failureGroups).flatMap(([group, names]) =>
    names.map((name) => [name, group] as const),
  ),
);
function reason(value: unknown): Reason | undefined {
  if (!value || typeof value !== "object") return;
  const { class: category, message, retryable } = value as Event;
  if (
    typeof category === "string" &&
    groups.has(category) &&
    typeof message === "string" &&
    typeof retryable === "boolean"
  )
    return { class: category, message, retryable };
}
type Prediction =
  | "broken"
  | "internal"
  | { readonly kind: "result"; readonly text: string }
  | { readonly kind: "question"; readonly sessionId: string; readonly question: Event }
  | { readonly kind: "unavailable" | "stopped"; readonly failure: Reason };

function turnOutcome({ rows, processExit }: Turn): Prediction {
  const events = rows.filter(
    (r): r is Event => typeof r !== "string" && typeof r.kind === "string" && !!r.kind.trim(),
  );
  const end = events.at(-1);
  if (
    events.length !== rows.length ||
    end?.kind !== "done" ||
    events.filter((e) => e.kind === "done").length !== 1
  )
    return "broken";
  if (
    events.some(
      (e) => e.kind === "message" && (typeof e.role !== "string" || typeof e.text !== "string"),
    )
  )
    return "broken";
  const answers = events.filter(
    (e) => e.kind === "message" && e.role === "assistant" && e.parentCallId === undefined,
  );
  const asked = events.filter((e) => e.kind === "question").at(-1);
  const identity = events.filter((e) => e.kind === "identity").at(-1)?.sessionId;
  const reports = events.filter((e) => e.kind === "failure").map(reason);
  if (reports.some((r) => !r)) return "broken";

  if (end.cause === "failed") {
    if (processExit === 0 || asked || end.exitCode === undefined) return "broken";
    const classes = new Set(reports.map((r) => r?.class));
    const selected = end.failure === undefined ? reports[0] : reason(end.failure);
    if (
      !selected ||
      (classes.size && !classes.has(selected.class)) ||
      (classes.size > 1 && !end.failure)
    )
      return "broken";
    const kind = groups.get(selected.class);
    return kind === "unavailable" || kind === "stopped" ? { kind, failure: selected } : "internal";
  }
  if (processExit !== 0 || end.exitCode !== 0 || reports.length || end.failure) return "broken";
  if (end.cause === "awaiting-input" && asked && typeof identity === "string" && identity) {
    const { kind: _, ...question } = asked;
    return { kind: "question", sessionId: identity, question };
  }
  const text = answers.at(-1)?.text;
  return end.cause === "clean" && !asked && typeof text === "string" && text.trim()
    ? { kind: "result", text }
    : "broken";
}

oracleProperty({
  id: "worker-turn",
  owns: ["src/hcn.ts#HcnStream.line", "src/hcn.ts#HcnStream.finish"],
  law: {
    statement:
      "For every normalized turn save only the last main assistant reply on clean completion. Informational events cannot change the outcome. Reject broken streams and preserve questions and failures.",
    authority:
      "HCN 0.10.7 reference.md:426-456, docs/drive.md:117-126 and tests/drive-boundaries.test.ts:261-314. Adopted under the standing audit grant on 2026-12-12.",
    limits:
      "Offline normalized records for clean, failed and awaiting-input turns, plus malformed endings. No worker execution, registry access or transport timing.",
  },
  histories: { enumerated: cases, states: ["clean", "broken", "failure", "question"] },
  label: (t) => t.name,
  model: turnOutcome,
  reached: (_t, _trace, expected) => [
    expected === "broken"
      ? "broken"
      : expected === "internal"
        ? "failure"
        : expected.kind === "result"
          ? "clean"
          : expected.kind === "question"
            ? "question"
            : "failure",
  ],
  driver(t, observe) {
    try {
      const stream = new HcnStream();
      for (const row of t.rows) stream.line(typeof row === "string" ? row : JSON.stringify(row));
      const outcome = stream.finish(t.processExit);
      if (outcome.kind === "unavailable" || outcome.kind === "stopped") {
        const { class: category, retryable, message } = outcome.failure;
        observe("outcome", {
          kind: outcome.kind,
          failure: { class: category, retryable, message },
        });
      } else if (outcome.kind === "internal")
        observe("outcome", outcome.reason?.trim() ? "internal" : "missing reason");
      else observe("outcome", outcome);
    } catch (error) {
      observe("outcome", String(error));
    }
  },
  check: (_t, trace, model) =>
    differs("outcome", "worker-turn", trace[0]?.value, model === "broken" ? "internal" : model) ??
    pass,
  calibrations: [
    {
      name: "replace artifact with tool text",
      history: { enumerated: 0 },
      law: "worker-turn",
      corrupt: () => [{ checkpoint: "outcome", value: { kind: "result", text: "Other output" } }],
    },
  ],
});
