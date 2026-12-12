import * as fs from "node:fs";
import { claimsHash, parseClaims } from "../claims.js";
import { fail, type HandlerResult, ok } from "../envelope.js";
import { completeLedger, readLedger } from "../fetch.js";
import type { StepContext } from "../handlers.js";
import { publishFiles } from "../publication.js";
import { inspectEvidence, readAcceptedVerdicts } from "../reader-evidence.js";
import { runLayout } from "../rundir.js";
import { writeState } from "../state.js";
import { countBy, errorMessage } from "../util.js";
import { deriveMatrix, unresolvedPairs, validateVerdicts } from "../verdicts.js";

/** Persist a validated batch and advance only after every pair is resolved.
 *  Run state is the commit record. Projections are rebuilt before committing,
 *  so retrying a failed write never duplicates an unaccepted batch. */
export function fulfillVerdicts(context: StepContext): HandlerResult {
  const { runDir, state, text } = context;
  const layout = runLayout(runDir);
  try {
    const claimsRaw = fs.readFileSync(layout.step("claims.json"), "utf8");
    const { claims, issues } = parseClaims(claimsRaw);
    if (!claims) {
      return fail(2, runDir, "verdicts", [
        `E205: verdicts: steps/claims.json no longer validates: ${issues.map((issue) => issue.message).join("; ")}`,
      ]);
    }
    const batches = state.verdictBatches ?? [];
    const hasHistory =
      batches.length ||
      state.acceptedClaimsHash ||
      fs.existsSync(layout.step("verdicts.json")) ||
      fs.existsSync(layout.matrixFile);
    if (hasHistory && !readAcceptedVerdicts(runDir, state)) {
      return fail(4, runDir, "verdicts", [
        "E401: Restore state/state.json and steps/verdicts.json from the same accepted batch before submitting verdicts.",
      ]);
    }
    const batch = batches.length + 1;
    const records = readLedger(runDir);
    const ledger = new Map(records.map((row) => [row.normalized, row]));
    const validated = validateVerdicts(text, claims, runDir, batches, ledger);
    if (validated.issues.length > 0) {
      return fail(
        2,
        runDir,
        "verdicts",
        validated.issues.map((issue) => `E205: verdicts: ${issue.path}: ${issue.message}`),
      );
    }
    if (
      !completeLedger(
        records,
        claims.flatMap((c) => c.citations.map((row) => row.url)),
      )
    ) {
      return fail(4, runDir, "verdicts", [
        "E401: Restore the complete state/fetch-ledger.json before submitting verdicts.",
      ]);
    }
    const acceptedClaimsHash = claimsHash(claims);
    if (state.acceptedClaimsHash && state.acceptedClaimsHash !== acceptedClaimsHash) {
      return fail(4, runDir, "verdicts", [
        "E401: Restore steps/claims.json from the accepted verdict batch.",
      ]);
    }
    // Older incremental runs retain the accepted attribution only in the matrix.
    if (batches.length && !state.acceptedClaimsHash) {
      const prior = inspectEvidence(runDir, state);
      if (prior.kind === "damaged") return fail(4, runDir, "verdicts", [prior.error]);
    }
    const verdictBatches = [...batches, validated.entries];
    const entries = verdictBatches.flat();
    const remaining = unresolvedPairs(claims, entries);
    const matrix = deriveMatrix(
      claims,
      entries,
      runDir,
      new Date().toISOString(),
      state.documentIdentity,
      ledger,
    );
    const summary = [...countBy(matrix.claims, (claim) => claim.status)]
      .map(([status, n]) => `${status}: ${n}`)
      .join(", ");
    const step = remaining === 0 ? "briefing" : "verdicts";

    const failure = publishFiles(
      { runDir, step: "verdicts", next: step, operation: "verdicts" },
      [
        [layout.step("verdicts.json"), `${JSON.stringify(entries, null, 2)}\n`],
        [layout.matrixFile, `${JSON.stringify(matrix, null, 2)}\n`],
      ],
      () =>
        writeState(runDir, {
          ...state,
          acceptedClaimsHash,
          completed: remaining === 0 ? [...state.completed, "verdicts"] : state.completed,
          step,
          verdictBatches,
        }),
    );
    if (failure) return failure;
    return ok(
      runDir,
      step,
      `Accepted verdict batch ${batch} -> derivation: ${summary}\n` +
        `Unresolved pairs: ${remaining}\nNext takeable step: ${step}`,
      {
        batch,
        derivation: summary,
        fulfilled: "verdicts",
        output: "steps/verdicts.json",
        remaining,
      },
    );
  } catch (error) {
    return fail(4, runDir, "verdicts", [
      `E401: verdict batch not committed: ${errorMessage(error)}; retry the batch to rebuild outputs from state/state.json`,
    ]);
  }
}
