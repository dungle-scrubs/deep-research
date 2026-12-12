import { readerStatus } from "../citations.js";
import { type HandlerResult, ok } from "../envelope.js";
import { inspectEvidence } from "../reader-evidence.js";
import { readClaimsFile } from "../report.js";
import { STEP_ORDER, STEPS, type StepName } from "../steps.js";
import { type Matrix, unresolvedPairs } from "../verdicts.js";
import { loadStateOrFail } from "./shared.js";

export function cmdStatus(runDir: string): HandlerResult {
  const loaded = loadStateOrFail(runDir, null);
  if ("result" in loaded) return loaded.result;
  const state = loaded.state;
  const steps = STEP_ORDER.map((name: StepName) => ({
    completed: state.completed.includes(name),
    kind: STEPS[name].kind,
    name,
    takeable: state.step === name,
  }));
  const open = state.step === "verdicts";
  const evidence = inspectEvidence(runDir, state);
  const pending = evidence.kind === "waiting" ? [] : evidence.pending;
  const damaged = evidence.kind === "damaged";
  let pendingPairs: number | undefined;
  if (open && !damaged) {
    try {
      const claims = evidence.kind === "ready" ? evidence.claims : readClaimsFile(runDir);
      pendingPairs = unresolvedPairs(claims, state.verdictBatches?.flat() ?? []);
    } catch {
      // A run awaiting its first batch may still be awaiting a claims repair.
    }
  } else if (!damaged && state.completed.includes("verdicts")) pendingPairs = 0;
  const matrix = evidence.kind === "ready" && !pending.length ? evidence.matrix : null;
  const note = damaged
    ? evidence.error
    : pending.length
      ? "Recheck recovered citations with dr fulfill verdicts"
      : "derives at verdicts fulfill";
  const coverage: Matrix["coverage"] = open ? {} : (matrix?.coverage ?? {});
  let unreachable = 0;
  for (const claim of matrix?.claims ?? []) {
    const status = readerStatus(claim, open);
    if (status === "unreachable") unreachable++;
    if (open) {
      const tier = `tier${claim.tier}`;
      coverage[tier] ??= {};
      coverage[tier][status] = (coverage[tier][status] ?? 0) + 1;
    }
  }
  const human =
    `Run: ${runDir}\n` +
    `Topic: ${state.topic}\n` +
    `Current step: ${state.step}\n` +
    `Completed: ${state.completed.length > 0 ? state.completed.join(" -> ") : "(none)"}\n` +
    (open && pendingPairs !== undefined ? `Pending pairs: ${pendingPairs}\n` : "") +
    (damaged || pending.length
      ? `${note}\n${pending.map((pair) => `${pair.claimId} ${pair.url}`).join("\n")}`
      : matrix
        ? `Coverage: ${JSON.stringify(coverage)}\nCaveats: ${matrix.caveats.length}\nUnreachable claims: ${unreachable}`
        : "Coverage: no matrix yet (derives at verdicts fulfill).");
  return ok(runDir, state.step, human, {
    caveats: matrix?.caveats ?? [],
    completed: [...state.completed],
    coverage: matrix ? coverage : { note },
    ...(pendingPairs !== undefined ? { pendingPairs } : {}),
    ...(pending.length ? { pendingReview: pending } : {}),
    created: state.created,
    current: state.step,
    steps,
    topic: state.topic,
    ...(damaged ? { evidenceError: evidence.error } : {}),
    unreachable: damaged || pending.length ? null : unreachable,
  });
}
