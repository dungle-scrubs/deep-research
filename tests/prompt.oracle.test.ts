/**
 * dr new -> dr next -> fulfill brief, foundation and gaps -> dr next.
 * For every topic and ordered question list, the caller's text is literal
 * both in the initial prompt copies and after filling the question list.
 * For every new run the printed next command must target that exact run.
 * A failure publishing gaps must leave the previous pair intact, so a
 * corrected retry fills the prompt only with the newly accepted questions.
 * The model joins original template fragments without interpreting input
 * as replacement instructions. Stored follow-up copies survive changes
 * to installed templates. A legacy template must still match before use.
 * Check the new run identity, invalid inputs and terminal diagnostics too.
 * Fulfillment must distinguish gate failures, ordinary writes that reach
 * disk before state fails, and cleanup after a committed pair.
 *
 * templates/brief.md:1, templates/followup.md:1-9, tests/cli.test.ts:65-84
 * and the 2026-12-12 standing audit grant for exact recovery hints.
 *
 * Models (ORC-002, ORC-003): every plan states input facts only - the
 * command, the request's invalidity, the fault phase, the step - never an
 * expected answer. run-lifecycle and fulfillment-result derive their
 * expected diagnostics from those facts through independent rule tables
 * in the order the contract owes an answer; they never read what the
 * driver observed. The drivers run the real commands and record the
 * public responses at the result and submission checkpoints.
 */
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { cmdFulfill } from "../src/commands/fulfill.js";
import { cmdNext, promptForStep } from "../src/commands/next.js";
import { cmdNew } from "../src/commands/shared.js";
import { createRunDir } from "../src/run.js";

// A mutant can drop the root flag or ignore DR_ROOT. Contain either fallback.
function isolateRoots(root: string): void {
  vi.stubEnv("DR_ROOT", join(root, "fallback"));
  vi.spyOn(process, "cwd").mockReturnValue(join(root, "fallback-cwd"));
}

const cases = [
  "What is entropy?",
  "What happened in 1918?",
  "How to order a list?",
  "Hydrology",
  "Why does fog form?",
  "Which route should I use?",
  "$&",
  "$$",
  "$'",
  "$`",
  "$1",
  "$<key>",
  "{{TOPIC}}",
  "{{QUESTIONS}}",
  "Text {{TOPIC}}",
  "Text {{QUESTIONS}}",
  "{{QUESTIONS}} and {{TOPIC}}",
  "ราคา $& 5.2%",
  "A\nB",
  "Café 🐝",
].flatMap((value, i) => [
  { name: `topic ${i}`, topic: value, questions: ["One?", "Two?"] },
  { name: `question ${i}`, topic: "A study", questions: [value, "Another question?", value] },
]);
function template(name: string): string {
  return readFileSync(join(__dirname, "../templates", `${name}.md`), "utf8");
}
oracleProperty({
  id: "literal-prompts",
  owns: [
    "src/prompts.ts#substituteTopic",
    "src/prompts.ts#writePrompts",
    "src/prompts.ts#renderFollowupWithQuestions",
  ],
  law: {
    statement:
      "For every accepted topic and question list fill each slot once, verbatim and in order.",
    authority:
      "templates/brief.md:1, templates/followup.md:1-9, tests/cli.test.ts:65-84 and the 2026-12-12 standing audit grant.",
    limits: "Shipped templates, synthetic nonempty strings and local runs.",
  },
  histories: { enumerated: cases, states: ["topic", "question"] },
  label: (t) => t.name,
  reached: (t) => [t.name.split(" ")[0] ?? ""],
  model: (t) => {
    const parts = template("followup")
      .split("{{QUESTIONS}}")
      .map((part) => part.split("{{TOPIC}}").join(t.topic));
    return [
      template("brief").split("{{TOPIC}}").join(t.topic),
      parts.join("{{QUESTIONS}}"),
      parts.join(t.questions.map((q, i) => [String(i + 1), q].join(". ")).join("\n")),
    ];
  },
  driver(t, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr prompts "));
    try {
      isolateRoots(root);
      const created = cmdNew({ rootFlag: root, topic: t.topic });
      const run = created.envelope.run;
      if (!run || !created.envelope.ok) throw new Error("new failed");
      const next = cmdNext(run);
      observe("brief", next.envelope.data?.prompt);
      observe("initial", readFileSync(join(run, "prompts/followup.md"), "utf8"));
      const file = join(root, "input");
      for (const [step, body] of [
        ["brief", "# Brief"],
        ["foundation", "https://example.org/q"],
        ["gaps", ["```json", JSON.stringify(t.questions), "```"].join("\n")],
      ] as const) {
        writeFileSync(file, body);
        const accepted = cmdFulfill({ runDir: run, step, file });
        if (!accepted.envelope.ok) throw new Error(accepted.envelope.errors.join(" "));
      }
      const completed = JSON.parse(readFileSync(join(run, "state/state.json"), "utf8")).completed;
      if (completed.join(",") !== "brief,foundation,gaps") throw new Error("missing steps");
      observe("followup", cmdNext(run).envelope.data?.prompt);
    } catch (error) {
      observe("failure", String(error));
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs(
      "followup",
      "literal-prompts",
      trace.map((s) => s.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "lose the topic",
      history: { enumerated: 0 },
      law: "literal-prompts",
      corrupt: (trace) => [{ checkpoint: "brief", value: "{{TOPIC}}" }, ...trace.slice(1)],
    },
  ],
});

oracleProperty({
  id: "exact-instructions",
  owns: ["src/commands/shared.ts#cmdNew", "src/commands/next.ts#cmdNext"],
  law: {
    statement: "For every new run name its exact --root in the next and fulfill instructions.",
    authority:
      "docs/drive.md:139-146 and the 2026-12-12 audit decision to disambiguate manual commands.",
    limits: "Successful manual creation and brief hints in local workspaces.",
  },
  histories: { enumerated: ["Zebra", "Alpha", "Lake levels"], states: ["single", "repeat"] },
  label: (t) => t,
  model: () => [true, true],
  reached: (t) => [t === "Zebra" ? "single" : "repeat"],
  driver(topic, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr prompts "));
    try {
      isolateRoots(root);
      if (topic !== "Zebra") cmdNew({ rootFlag: root, topic });
      const created = cmdNew({ rootFlag: root, topic });
      const run = created.envelope.run;
      if (!run || !created.envelope.ok) throw new Error("new failed");
      const next = cmdNext(run);
      if (
        dirname(run) !== root ||
        created.envelope.data?.dir !== run ||
        created.envelope.data.topic !== topic ||
        next.envelope.data?.kind !== "caller" ||
        next.envelope.data.output !== "steps/brief.md" ||
        !next.envelope.data.summary ||
        !next.human
          .split("\n")
          .some(
            (line) =>
              line.includes("dr help brief") && line.includes("--root") && line.includes(run),
          )
      )
        throw new Error("wrong run or instructions");
      observe(
        "next hint",
        created.human
          .split("\n")
          .some(
            (line) => line.includes("dr next") && line.includes("--root") && line.includes(run),
          ),
      );
      observe(
        "fulfill hint",
        next.human
          .split("\n")
          .some(
            (line) =>
              line.includes("dr fulfill brief") && line.includes("--root") && line.includes(run),
          ),
      );
    } catch (error) {
      observe("failure", String(error));
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs(
      "next hint",
      "exact-instructions",
      trace.map((s) => s.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "leave root implicit",
      history: { enumerated: 0 },
      law: "exact-instructions",
      corrupt: (trace) => [{ checkpoint: "next hint", value: false }, ...trace.slice(1)],
    },
  ],
});

const failures = ["state/state.json", "steps/gaps.md", "prompts/followup.md"];
const retries = ["Ordinary topic", "Literal {{QUESTIONS}}"].flatMap((topic) =>
  failures.flatMap((file) => [false, true].map((prior) => ({ topic, file, prior }))),
);
oracleProperty({
  id: "gaps-retry",
  owns: ["src/prompts.ts#renderFollowupWithQuestions", "src/commands/fulfill.ts#cmdFulfill"],
  law: {
    statement:
      "For every handled gaps write failure, retain the prior questions file, prompt and step. A successful corrected retry must supply exactly the accepted questions to dr next.",
    authority:
      "src/commands/fulfill.ts:17-19, skills/deep-research/SKILL.md:41-48 and the standing audit grant dated 2026-12-12.",
    limits:
      "One local writer, one simulated failure at file replacement or step commit, no crash or second fault.",
  },
  histories: { enumerated: retries, states: failures },
  label: (t) => [t.topic, t.file, t.prior ? "prior" : "absent"].join(" "),
  reached: (t) => [t.file],
  model: () => ["restored", "corrected"],
  driver(t, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr-gap-retry-"));
    try {
      isolateRoots(root);
      const run = cmdNew({ rootFlag: root, topic: t.topic }).envelope.run;
      if (!run) throw new Error("new failed");
      const file = join(root, "input");
      const send = (step: "brief" | "foundation" | "gaps", text: string): number => {
        writeFileSync(file, text);
        return cmdFulfill({ runDir: run, step, file }).code;
      };
      if (send("brief", "Question?") || send("foundation", "https://example.org/paper"))
        throw new Error("setup failed");
      const prompt = join(run, "prompts/followup.md"),
        gaps = join(run, "steps/gaps.md"),
        state = join(run, "state/state.json");
      if (t.prior) writeFileSync(gaps, "earlier draft");
      const saved = (): string =>
        JSON.stringify([
          readFileSync(state, "utf8"),
          readFileSync(prompt, "utf8"),
          existsSync(gaps) ? readFileSync(gaps, "utf8") : null,
        ]);
      const before = saved();
      const target = join(run, t.file);
      let injected = false;
      const fail = (dest: unknown): void => {
        if (dest === target && !injected) {
          injected = true;
          throw new Error("synthetic write failure");
        }
      };
      const move = fs.renameSync,
        write = fs.writeFileSync;
      vi.spyOn(fs, "renameSync").mockImplementation((src, dest) => {
        fail(dest);
        move(src, dest);
      });
      vi.spyOn(fs, "writeFileSync").mockImplementation((dest, data, options) => {
        fail(dest);
        write(dest, data, options);
      });
      syncBuiltinESMExports();
      const body = (q: string): string => ["```json", JSON.stringify([q]), "```"].join("\n");
      writeFileSync(file, body("First question?"));
      const response = cmdFulfill({ runDir: run, step: "gaps", file });
      const result =
        response.envelope.step === "gaps" &&
        response.envelope.errors[0]?.startsWith("E401: gaps failed")
          ? response.code
          : null;
      observe("save", injected && result === 4 && saved() === before ? "restored" : "partial");
      const corrected = body("Better question?");
      const second = send("gaps", corrected);
      const next = cmdNext(run).envelope;
      const expected = template("followup")
        .split("{{QUESTIONS}}")
        .map((part) => part.split("{{TOPIC}}").join(t.topic))
        .join("1. Better question?");
      observe(
        "retry",
        second === 0 &&
          next.step === "followup" &&
          next.data?.prompt === expected &&
          readFileSync(gaps, "utf8") === corrected
          ? "corrected"
          : "stale",
      );
    } catch (error) {
      observe("failure", String(error));
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs(
      "save",
      "gaps-retry",
      trace.map((s) => s.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "leave first prompt",
      history: { enumerated: 0 },
      law: "gaps-retry",
      corrupt: (trace) => [...trace.slice(0, 1), { checkpoint: "retry", value: "stale" }],
    },
  ],
});

interface LifecycleCase {
  readonly name: string;
  readonly command: "create" | "new" | "next" | "fulfill" | "prompt";
  readonly invalid?: "blank topic" | "policy floor" | "occupied root";
  readonly fault?: "storage device" | "creation callback" | "prompt copy";
  /** The state file's shape before the command runs. */
  readonly state?: "broken";
  /** The step recorded in state before the command runs. */
  readonly step?: "brief" | "done";
  /** The step the caller asks fulfill to run. */
  readonly requested?: "brief" | "foundation";
  readonly naming?: "topic slug" | "unsluggable topic" | "content free";
}
const storage: readonly LifecycleCase[] = [
  { name: "empty topic", command: "new", invalid: "blank topic" },
  { name: "bad policy", command: "new", invalid: "policy floor" },
  { name: "unusable root", command: "new", invalid: "occupied root" },
  { name: "interrupted creation", command: "new", fault: "creation callback" },
  { name: "bad state", command: "next", state: "broken" },
  { name: "missing prompt", command: "next", fault: "prompt copy" },
  { name: "closed", command: "next", step: "done" },
  { name: "wrong step", command: "fulfill", step: "brief", requested: "foundation" },
  { name: "storage error", command: "create", fault: "storage device" },
  { name: "date", command: "create", naming: "topic slug" },
  { name: "fallback name", command: "create", naming: "unsluggable topic" },
  { name: "policy", command: "new" },
  { name: "generic name", command: "new", naming: "content free" },
  { name: "automatic", command: "prompt" },
];

/** Command and fault phase determine which refusal the caller sees. */
function lifecycleExpected(t: LifecycleCase): string {
  if (t.invalid === "policy floor") return "E106";
  if (t.invalid === "blank topic" || t.invalid === "occupied root") return "E101";
  if (t.fault === "storage device") return "rejected";
  if (t.fault === "creation callback") return "E401";
  if (t.state === "broken") return "E401";
  if (t.step === "done") return "E301";
  if (t.fault === "prompt copy") return "E401";
  if (t.requested !== undefined && t.requested !== t.step) return "E202";
  return t.command === "prompt" ? "no prompt" : "created";
}

oracleProperty({
  id: "run-lifecycle",
  owns: [
    "src/commands/shared.ts#cmdNew",
    "src/commands/next.ts#cmdNext",
    "src/run.ts#createRunDir",
  ],
  law: {
    statement:
      "For every new run use a unique owner-only dated directory under the requested root and retain its policy. Retry only an existing name. Report invalid requests, missing copies and closed steps without issuing instructions for a different run.",
    authority:
      "README.md:51-63, tests/cli.test.ts:65-112, docs/drive.md:48-58 and the standing audit grant.",
    limits: "Local synthetic inputs. One direct failure at creation or command admission.",
  },
  histories: { enumerated: storage, states: ["success", "refusal"] },
  label: (t) => t.name,
  model: lifecycleExpected,
  reached: (_t, _trace, expected) => [expected.startsWith("E") ? "refusal" : "success"],
  driver(t, observe) {
    const dir = mkdtempSync(join(tmpdir(), "dr-new-"));
    const root = join(dir, "runs");
    try {
      isolateRoots(dir);
      if (t.command === "create") {
        if (t.fault === "storage device") {
          const fault = Object.assign(new Error("synthetic storage failure"), { code: "EIO" });
          const put = vi.spyOn(fs, "mkdirSync").mockImplementationOnce(() => {
            throw fault;
          });
          syncBuiltinESMExports();
          try {
            createRunDir(dir, "Study");
            observe("result", "retried");
          } catch (cause) {
            observe(
              "result",
              cause === fault && put.mock.calls.length === 1 ? "rejected" : "wrong error",
            );
          } finally {
            put.mockRestore();
            syncBuiltinESMExports();
          }
          return;
        }
        const topic = t.naming === "topic slug" ? "Lake and ice" : "!!!";
        const date = new Date(2024, 1, 9, 12);
        const first = createRunDir(dir, topic, date),
          second = createRunDir(dir, topic, date);
        const base = t.naming === "topic slug" ? "2024-02-09-lake-and-ice" : "2024-02-09-run";
        observe(
          "result",
          basename(first) === base &&
            dirname(first) === dir &&
            second !== first &&
            basename(second).startsWith(`${base}-`) &&
            fs.statSync(first).isDirectory() &&
            (fs.statSync(first).mode & 0o077) === 0 &&
            fs.statSync(second).isDirectory()
            ? "created"
            : "wrong directory",
        );
        return;
      }
      if (t.invalid === "occupied root") writeFileSync(root, "occupied");
      let notified: string | undefined;
      const result = cmdNew(
        {
          rootFlag: root,
          topic: t.invalid === "blank topic" ? "  " : "Lake",
          policy: {
            minDistinctCitations: t.invalid === "policy floor" ? 0 : 2,
          },
          nameTopic: t.naming !== "content free",
        },
        (run) => {
          notified = run;
          if (t.fault === "creation callback") throw new Error("stop at creation");
        },
      );
      const diagnostic = (r: typeof result): string => {
        const code = r.envelope.errors[0]?.slice(0, 4);
        const expected = code === "E401" ? 4 : code === "E301" ? 3 : code === "E202" ? 2 : 1;
        return !r.envelope.ok && code && r.code === expected && !r.human.includes("undefined")
          ? code
          : "bad response";
      };
      if (!result.envelope.ok) {
        observe("result", diagnostic(result));
        return;
      }
      const run = result.envelope.run;
      if (!run || run !== notified || dirname(run) !== root) throw new Error("wrong run");
      const file = join(run, "state/state.json");
      const state = JSON.parse(readFileSync(file, "utf8"));
      if (
        state.policy?.minDistinctCitations !== 2 ||
        state.topic !== "Lake" ||
        !basename(run).endsWith(t.naming === "content free" ? "-run" : "-lake")
      )
        throw new Error("wrong metadata");
      if (t.command === "new") observe("result", "created");
      else if (t.command === "prompt")
        observe("result", promptForStep(run, "fetch") === "" ? "no prompt" : "unexpected prompt");
      else if (t.command === "fulfill")
        observe(
          "result",
          diagnostic(cmdFulfill({ runDir: run, step: t.requested ?? "brief", file })),
        );
      else {
        if (t.step === "done") writeFileSync(file, JSON.stringify({ ...state, step: "done" }));
        if (t.state === "broken") writeFileSync(file, "{");
        if (t.fault === "prompt copy")
          fs.renameSync(join(run, "prompts/brief.md"), join(dir, "saved"));
        observe("result", diagnostic(cmdNext(run)));
      }
    } catch (e) {
      observe("result", String(e));
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) => differs("result", "run-lifecycle", trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: "accept blank topic",
      history: { enumerated: 0 },
      law: "run-lifecycle",
      corrupt: () => [{ checkpoint: "result", value: "created" }],
    },
  ],
});

const copies = ["saved", "legacy", "edited", "ordinary"] as const;
oracleProperty({
  id: "prompt-copy",
  owns: ["src/prompts.ts#writePrompts", "src/prompts.ts#renderFollowupWithQuestions"],
  law: {
    statement:
      "For every run use its stored follow-up template when filling gaps. For a legacy topic containing a question slot require the original template to reproduce the saved copy before substitution.",
    authority:
      "tests/cli.test.ts:65-84, templates/followup.md:1-9 and the 2026-12-12 audit decision on literal input.",
    limits:
      "Stored copies and matching or missing installed templates, using the ordinary local workflow.",
  },
  histories: { enumerated: [...copies], states: ["saved", "legacy", "edited", "ordinary"] },
  label: (t) => t,
  model: (t) => (t === "edited" ? "preserved" : "filled"),
  reached: (t) => [t],
  driver(mode, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr-copies-"));
    try {
      const topic = mode === "ordinary" ? "Gauge" : "Study {{QUESTIONS}}";
      isolateRoots(root);
      const run = cmdNew({ rootFlag: root, topic }).envelope.run;
      if (!run) throw new Error("setup failed");
      const copy = join(run, "prompts/followup.md"),
        original = join(run, "prompts/followup.template.md");
      if (mode === "legacy" || mode === "edited") fs.renameSync(original, join(root, "saved"));
      if (mode === "edited") writeFileSync(copy, "Original {{QUESTIONS}} draft");
      if (mode === "saved" || mode === "ordinary") vi.stubEnv("DR_TEMPLATES", join(root, "absent"));
      const before = readFileSync(copy, "utf8");
      const file = join(root, "input");
      for (const [step, text] of [
        ["brief", "Study"],
        ["foundation", "https://example.org/study"],
        ["gaps", ["```json", '["Which year?"]', "```"].join("\n")],
      ] as const) {
        writeFileSync(file, text);
        const result = cmdFulfill({ runDir: run, step, file });
        if (!result.envelope.ok) {
          const restored =
            !result.human.includes("undefined") &&
            result.code === 4 &&
            step === "gaps" &&
            result.envelope.errors[0]?.startsWith("E401:") &&
            readFileSync(copy, "utf8") === before &&
            cmdNext(run).envelope.step === "gaps";
          observe("copy", restored ? "preserved" : "unexpected failure");
          return;
        }
      }
      const expected = template("followup")
        .split("{{QUESTIONS}}")
        .map((part) => part.split("{{TOPIC}}").join(topic))
        .join("1. Which year?");
      observe("copy", readFileSync(copy, "utf8") === expected ? "filled" : "wrong questions");
    } catch (e) {
      observe("copy", String(e));
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) => differs("copy", "prompt-copy", trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: "use changed template",
      history: { enumerated: 0 },
      law: "prompt-copy",
      corrupt: () => [{ checkpoint: "copy", value: "wrong questions" }],
    },
  ],
});

interface SubmissionCase {
  readonly name: string;
  readonly step: "brief" | "gaps" | "claims" | "verdicts" | "fetch";
  /** The run's recorded step, when it is not the submitted one. */
  readonly runStep?: "done";
  readonly state?: "broken";
  readonly input: "plain" | "blank" | "under-cited claims" | "gaps list" | "missing";
  /** The accepted claims file's shape for verdict submissions. */
  readonly claimsFile?: "broken";
  readonly steps?: "absent";
  readonly fault?: "output write" | "state commit" | "staging cleanup";
}
const submissions: readonly SubmissionCase[] = [
  { name: "broken state", step: "brief", state: "broken", input: "plain" },
  { name: "closed", step: "brief", runStep: "done", input: "plain" },
  { name: "automatic", step: "fetch", input: "plain" },
  { name: "missing input", step: "brief", input: "missing" },
  { name: "invalid input", step: "brief", input: "blank" },
  { name: "citation minimum", step: "claims", input: "under-cited claims" },
  { name: "invalid verdicts", step: "verdicts", claimsFile: "broken", input: "plain" },
  { name: "write failure", step: "brief", input: "plain", fault: "output write" },
  { name: "state failure", step: "brief", input: "plain", fault: "state commit" },
  { name: "recreate steps", step: "brief", input: "plain", steps: "absent" },
  { name: "cleanup failure", step: "gaps", input: "gaps list", fault: "staging cleanup" },
];

/** The submitted file's content for each input kind; missing has none. */
function inputText(input: SubmissionCase["input"]): string | undefined {
  switch (input) {
    case "plain":
      return "A test question?";
    case "blank":
      return " ";
    case "gaps list":
      return ["```json", '["Which year?"]', "```"].join("\n");
    case "under-cited claims":
      return JSON.stringify([
        {
          id: "c001",
          statement: "Test fact",
          tier: 3,
          citations: [{ url: "https://example.org/paper", title: "Study", locator: "p1" }],
        },
      ]);
    case "missing":
      return undefined;
  }
}

/** A failed commit leaves saved input. Cleanup can fail after the step advances. */
function submissionExpected(t: SubmissionCase): string {
  if (t.state === "broken") return "E401";
  if (t.runStep === "done") return "E201";
  if (t.step === "fetch") return "E203";
  if (t.input === "missing") return "E204";
  if (t.input === "blank" || t.input === "under-cited claims" || t.claimsFile === "broken")
    return "E205";
  if (t.fault === "output write") return "E401";
  if (t.fault === "staging cleanup") return "committed";
  if (t.fault === "state commit") return "E402";
  return "accepted";
}

oracleProperty({
  id: "fulfillment-result",
  owns: ["src/commands/fulfill.ts#cmdFulfill"],
  law: {
    statement:
      "For every submission distinguish invalid data, incomplete writes and completed work. Report the correct step and keep saved text consistent with that result.",
    authority:
      "src/commands/fulfill.ts:18-20, docs/drive.md:87-92,137 and the standing audit grant.",
    limits: "Single synthetic failure in the local handler. No crash or concurrent writer.",
  },
  histories: { enumerated: submissions, states: ["success", "failure"] },
  label: (t) => t.name,
  model: submissionExpected,
  reached: (_t, _trace, expected) => [expected === "accepted" ? "success" : "failure"],
  driver(t, observe) {
    const root = mkdtempSync(join(tmpdir(), "dr-submit-"));
    try {
      isolateRoots(root);
      const run = cmdNew({ rootFlag: root, topic: "Example", policy: { minDistinctCitations: 2 } })
        .envelope.run;
      if (!run) throw new Error("new failed");
      const state = join(run, "state/state.json"),
        input = join(root, "candidate");
      const saved = join(run, "steps", t.step === "claims" ? "claims.json" : `${t.step}.md`);
      const prior = {
        ...JSON.parse(readFileSync(state, "utf8")),
        step: t.runStep === "done" ? "done" : t.step,
      };
      const raw = t.state === "broken" ? "{" : JSON.stringify(prior);
      writeFileSync(state, raw);
      const text = inputText(t.input);
      if (text !== undefined) writeFileSync(input, text);
      if (t.claimsFile === "broken") writeFileSync(join(run, "steps/claims.json"), "{");
      if (t.fault === "output write") fs.mkdirSync(saved);
      if (t.steps === "absent") fs.renameSync(join(run, "steps"), join(root, "prior"));
      // The state commit fails at its destination rename, not at any
      // private temporary name: the state file must stay untouched.
      if (t.fault === "state commit") {
        const move = fs.renameSync;
        vi.spyOn(fs, "renameSync").mockImplementation((src, dest) => {
          if (dest === state) throw new Error("synthetic state rename failure");
          move(src, dest);
        });
        syncBuiltinESMExports();
      }
      if (t.fault === "staging cleanup") {
        const remove = fs.rmSync;
        vi.spyOn(fs, "rmSync").mockImplementation((file, opts) => {
          if (String(file).startsWith(join(run, ".gaps-")))
            throw new Error("simulated cleanup failure");
          remove(file, opts);
        });
        syncBuiltinESMExports();
      }
      const { code, envelope, human } = cmdFulfill({ runDir: run, step: t.step, file: input });
      const now = readFileSync(state, "utf8");
      const stored =
        existsSync(saved) && fs.statSync(saved).isFile() ? readFileSync(saved, "utf8") : null;
      if (envelope.run !== run || human.includes("undefined")) throw new Error("invalid response");
      if (code === 0) {
        const correct =
          stored === text &&
          envelope.ok &&
          envelope.data?.fulfilled === "brief" &&
          envelope.data.output === "steps/brief.md" &&
          envelope.step === "foundation" &&
          JSON.parse(now).step === "foundation" &&
          human.includes("next takeable step: foundation") &&
          human.includes("steps/foundation.md");
        observe("submission", correct ? "accepted" : "inconsistent success");
      } else if (t.fault === "staging cleanup") {
        const valid =
          code === 4 &&
          envelope.step === "followup" &&
          envelope.data?.committed === true &&
          JSON.parse(now).step === "followup" &&
          stored === text &&
          human.includes("cleanup failed") &&
          cmdNext(run).human.includes("1. Which year?");
        observe("submission", valid ? "committed" : "lost commit");
      } else {
        const reason = envelope.errors[0]?.slice(0, 4);
        const consistent =
          !envelope.ok &&
          now === raw &&
          (t.input !== "under-cited claims" ||
            human.includes("distinct-citation-count 1 < required 2")) &&
          code === (reason?.startsWith("E4") ? 4 : 2) &&
          stored === (reason === "E402" ? text : null) &&
          (reason === "E201"
            ? envelope.step === "done" && human.includes("closed run")
            : reason === "E203"
              ? envelope.step === "fetch" && human.includes("dr next")
              : human.includes(reason ?? "unknown"));
        observe("submission", consistent ? reason : "inconsistent rejection");
      }
    } catch (e) {
      observe("submission", String(e));
    } finally {
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs("submission", "fulfillment-result", trace[0]?.value, model) ?? pass,
  calibrations: [
    {
      name: "advance without state",
      history: { enumerated: 0 },
      law: "fulfillment-result",
      corrupt: () => [{ checkpoint: "submission", value: "accepted" }],
    },
  ],
});
