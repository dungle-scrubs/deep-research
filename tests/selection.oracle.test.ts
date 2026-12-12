/**
 * dr status --root <run> must select that run even with a nested child.
 * dr next --root <parent> may use one child. Several require an exact path.
 * For every run command select exactly one intended directory or stop without
 * touching any run. For every root prefer the flag over DR_ROOT over cwd.
 * The run marker is state/state.json. Folder names and ordering carry no intent.
 *
 * README.md:51-63, docs/drive.md:139-146 and the 2026-12-12 standing audit
 * grant. Refusing ambiguous parents is the isolated audit policy.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { locateRun } from "../src/commands/shared.js";
import type { HandlerResult } from "../src/envelope.js";
import { resolveRoot } from "../src/run.js";

const authority =
  "README.md:51-63, docs/drive.md:139-146, src/run.ts:28. Safe selection policy adopted in isolation under the 2026-12-12 audit grant.";
const limits =
  "Sequential local directories with direct child runs. Selection uses the run marker, not the contents of the state file.";

interface Layout {
  readonly name: string;
  /** Marker directories relative to the requested root; "." is the root. */
  readonly dirs: readonly string[];
  /** Whether the requested root directory exists at all. */
  readonly rootExists: boolean;
  readonly source: "flag" | "env" | "cwd";
}
const layouts: ReadonlyArray<Omit<Layout, "source">> = [
  { name: "alphabetical", dirs: ["alpha", "zebra"], rootExists: true },
  { name: "reverse", dirs: ["zebra", "alpha"], rootExists: true },
  { name: "two dates", dirs: ["2025-01-01-a", "2026-02-02-b"], rootExists: true },
  {
    name: "repeat",
    dirs: Array.from({ length: 11 }, (_, i) => (i === 0 ? "lake" : `lake-${i + 2}`)),
    rootExists: true,
  },
  { name: "exact and child", dirs: [".", "child"], rootExists: true },
  { name: "exact and two", dirs: ["a", ".", "z"], rootExists: true },
  { name: "exact", dirs: ["."], rootExists: true },
  { name: "one", dirs: ["one study"], rootExists: true },
  { name: "empty", dirs: [], rootExists: true },
  { name: "grandchild", dirs: ["group/nested"], rootExists: true },
  { name: "missing", dirs: [], rootExists: false },
];
const paths = ["flag", "env", "cwd"] as const;
const cases: readonly Layout[] = layouts.flatMap((layout) =>
  paths.map((source) => ({ ...layout, source })),
);

/** Only a marker at the root or one level below can select a run. */
function select(layout: Layout): string {
  if (!layout.rootExists) return "none";
  if (layout.dirs.includes(".")) return ".";
  const direct = layout.dirs.filter((child) => child !== "." && !child.includes("/"));
  const [sole] = direct;
  if (direct.length === 0) return "none";
  return sole !== undefined && direct.length === 1 ? sole : "ambiguous";
}

/** The driver's classification of a production response, for observation. */
function selection(value: string | HandlerResult, root: string): string {
  if (typeof value === "string") return relative(root, value) || ".";
  const { code, envelope, human } = value;
  if (
    code !== 1 ||
    envelope.ok ||
    envelope.run !== null ||
    envelope.step !== null ||
    !envelope.errors[0]?.startsWith("E102:")
  )
    return "invalid response";
  if (
    [human, ...envelope.errors].every(
      (x) => /multiple|several|ambiguous/i.test(x) && x.includes("--root"),
    )
  )
    return "ambiguous";
  return envelope.errors[0].includes("no run found") ? "none" : "no recovery";
}
function contents(dir: string): string {
  return JSON.stringify(
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .sort()
      .map((p) => (p.endsWith(".json") ? [p, readFileSync(join(dir, p), "utf8")] : p)),
  );
}
oracleProperty({
  id: "run-selection",
  work: { ratio: 1.08 },
  owns: ["src/commands/shared.ts#locateRun", "src/run.ts#resolveRoot"],
  law: {
    statement:
      "For every flag, environment root and cwd, select the exact run or its sole direct child. Decline ambiguity with an exact --root remedy. Never change files or throw.",
    authority,
    limits,
  },
  histories: { enumerated: cases, states: ["flag", "env", "cwd"] },
  label: (t) => `${t.source} ${t.name}`,
  model: (t) => [select(t), select(t)],
  reached: (t) => [t.source],
  driver(t, observe) {
    const dir = mkdtempSync(join(tmpdir(), "dr-select-"));
    try {
      const root = join(dir, "workspace");
      if (t.rootExists) {
        mkdirSync(join(root, "noise", "state"), { recursive: true });
        writeFileSync(join(root, "note"), "unrelated");
        for (const [i, child] of t.dirs.entries()) {
          const state = join(root, child, "state");
          mkdirSync(state, { recursive: true });
          writeFileSync(
            join(state, "state.json"),
            JSON.stringify({ step: i % 2 ? "done" : "brief" }),
          );
        }
      }
      const cwd = t.source === "cwd" ? root : dir;
      const rootFlag =
        t.source === "flag" ? " ./workspace " : t.source === "env" ? "  " : undefined;
      const env = {
        DR_ROOT: t.source === "env" ? " workspace " : t.source === "flag" ? "other" : "  ",
      };
      const before = contents(dir);
      for (let i = 0; i < 2; i++) {
        const resolved = resolveRoot({ rootFlag, env, cwd });
        const actual =
          resolved === root && resolveRoot({ env: {} }) === process.cwd()
            ? selection(locateRun(resolved), root)
            : "wrong root";
        observe("run", contents(dir) === before ? actual : "changed files");
      }
    } catch (error) {
      observe("run", String(error));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  check: (_t, trace, model) =>
    differs(
      "run",
      "run-selection",
      trace.map((s) => s.value),
      model,
    ) ?? pass,
  calibrations: [
    {
      name: "choose last sibling",
      history: { enumerated: 0 },
      law: "run-selection",
      corrupt: (trace) => [{ checkpoint: "run", value: "zebra" }, ...trace.slice(1)],
    },
  ],
});
