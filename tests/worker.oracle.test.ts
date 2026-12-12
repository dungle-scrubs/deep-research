/**
 * A worker may publish information between its assistant reply and done.
 * For every clean stream preserve the last main assistant message. A tool,
 * a child assistant or a new informational kind cannot supply a result.
 * For every missing, duplicate, malformed or contradictory ending reject
 * the artifact. Preserve questions and failure classification.
 *
 * HCN 0.10.7 docs/reference.md:426-456 and dr docs/drive.md:117-126.
 * Histories insert independent events into a known turn. The expected
 * artifact is supplied by the test, without parsing the stream.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { HcnStream } from "../src/hcn.js";

type Row = string | Readonly<Record<string, unknown>>;
interface Turn {
  readonly name: string;
  readonly rows: readonly Row[];
  readonly expected: unknown;
  readonly code: number | null;
  readonly state: string;
}
const reply = { kind: "message", role: "assistant", text: "Main artifact" };
const child = { ...reply, parentCallId: "sub", text: "Other artifact" };
const done = { kind: "done", cause: "clean", exitCode: 0 };
const identity = { kind: "identity", sessionId: "fixture" };
const question = { kind: "question", question: "Where?", options: ["A", "B"] };
const pause = { ...done, cause: "awaiting-input" };
const answered = { kind: "result", text: reply.text };
const waiting = {
  kind: "question",
  sessionId: "fixture",
  question: { question: "Where?", options: ["A", "B"] },
};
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
const cases: Turn[] = [];
function add(
  name: string,
  rows: readonly Row[],
  expected: unknown,
  state: string,
  code: number | null = 0,
): void {
  cases.push({ name, rows, expected, state, code });
}
for (const event of info) {
  const label = event === child ? "child" : event.kind;
  add(`${label} after`, [reply, event, done], answered, "clean");
  add(`${label} before`, [event, reply, done], answered, "clean");
  add(`${label} alone`, [event, done], "internal", "broken");
  add(`${label} after done`, [reply, done, event], "internal", "broken");
  add(`${label} during question`, [identity, question, event, pause], waiting, "question");
}
add("all mixed", [...info, reply, ...info, done], answered, "clean");
add("latest answer", [{ ...reply, text: "draft" }, reply, done], answered, "clean");
add("question", [identity, question, pause], waiting, "question");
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
for (const [name, rows] of Object.entries(invalid)) add(name, rows, "internal", "broken");
for (const code of [1, null]) {
  add(`process ${code}`, [reply, done], "internal", "broken", code);
  add(`question process ${code}`, [identity, question, pause], "internal", "broken", code);
}
const quota = { class: "quota", retryable: true, message: "busy" };
const task = { class: "task", retryable: false, message: "failed" };
const failed = { ...done, cause: "failed", exitCode: 1 };
for (const [group, names] of Object.entries({
  unavailable: ["quota", "rate-limit", "usage-limit", "auth", "transport", "unavailable"],
  stopped: ["task", "budget", "rejected", "native", "timeout", "trust-refused"],
  internal: ["internal"],
})) {
  for (const name of names) {
    const failure = { ...task, class: name };
    const expected = group === "internal" ? "internal" : { kind: group, failure };
    const row = { kind: "failure", ...failure };
    add(`${name} explicit`, [usage, row, result, { ...failed, failure }], expected, "failure", 1);
    add(`${name} only failure`, [row, failed], expected, "failure", 1);
    add(`${name} terminal`, [{ ...failed, failure }], expected, "failure", 1);
    add(`${name} contradiction`, [row, reply, done], "internal", "broken");
  }
}
const a = { kind: "failure", ...quota },
  b = { kind: "failure", ...task };
add("conflict", [a, { ...failed, failure: task }], "internal", "broken", 1);
add("unresolved", [a, b, failed], "internal", "broken", 1);
add(
  "reduced",
  [a, b, { ...failed, failure: task }],
  { kind: "stopped", failure: task },
  "failure",
  1,
);
add("no failure", [failed], "internal", "broken", 1);
add("successful process", [b, failed], "internal", "broken");
add("question and failure", [identity, question, b, failed], "internal", "broken", 1);
add("question and failure at pause", [identity, question, b, pause], "internal", "broken");
add(
  "preferred option",
  [identity, { ...question, recommended: "A" }, pause],
  { ...waiting, question: { ...waiting.question, recommended: "A" } },
  "question",
);
for (const missing of ["class", "message", "retryable"]) {
  const bad = Object.fromEntries(Object.entries(b).filter(([key]) => key !== missing));
  add(`failure lacks ${missing}`, [bad, failed], "internal", "broken", 1);
}
add("unknown failure class", [{ ...b, class: "other" }, failed], "internal", "broken", 1);
oracleProperty({
  id: "worker-turn",
  owns: ["src/hcn.ts#HcnStream.line", "src/hcn.ts#HcnStream.finish"],
  law: {
    statement:
      "For every normalized turn save only the last main assistant reply on clean completion. Informational events cannot change the outcome. Reject broken streams and preserve questions and failures.",
    authority:
      "HCN 0.10.7 reference.md:426-456, docs/drive.md:117-126 and tests/drive-boundaries.test.ts:261-314. Adopted under the standing audit grant on 2026-12-12.",
    limits:
      "Offline normalized one-shot records and known failure classes. No worker execution, registry access or transport timing.",
  },
  histories: { enumerated: cases, states: ["clean", "broken", "failure", "question"] },
  label: (t) => t.name,
  model: (t) => t.expected,
  reached: (t) => [t.state],
  driver(t, observe) {
    try {
      const stream = new HcnStream();
      for (const row of t.rows) stream.line(typeof row === "string" ? row : JSON.stringify(row));
      const outcome = stream.finish(t.code);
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
  check: (_t, trace, model) => differs("outcome", "worker-turn", trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: "replace artifact with tool text",
      history: { enumerated: 0 },
      law: "worker-turn",
      corrupt: () => [{ checkpoint: "outcome", value: { kind: "result", text: "Other output" } }],
    },
  ],
});
