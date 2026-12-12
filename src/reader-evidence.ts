import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pendingReview } from "./citations.js";
import { type ClaimsFile, claimsHash, parseClaims } from "./claims.js";
import { completeLedger, type LedgerEntry, readLedger } from "./fetch.js";
import { runLayout } from "./rundir.js";
import type { RunState } from "./state.js";
import { normalizeUrl, urlHash } from "./url.js";
import {
  deriveMatrix,
  type Matrix,
  pairKey,
  quoteIssues,
  unresolvedPairs,
  type VerdictEntry,
  verdictsFileSchema,
} from "./verdicts.js";

interface ReviewPair {
  readonly claimId: string;
  readonly url: string;
}
export interface ReaderEvidence {
  readonly kind: "ready";
  readonly state: RunState;
  readonly claims: ClaimsFile;
  readonly matrix: Matrix;
  readonly ledger: ReadonlyMap<string, LedgerEntry>;
  readonly pending: readonly ReviewPair[];
}
type Inspection =
  | ReaderEvidence
  | { readonly kind: "waiting" }
  | {
      readonly kind: "damaged";
      readonly error: string;
      readonly pending: readonly ReviewPair[];
    };

const matrixFile = "state/matrix.json";
const ledgerFile = "state/fetch-ledger.json";
const claimsFile = "steps/claims.json";
const verdictFile = "steps/verdicts.json";
const stateFile = "state/state.json";

/** A stale state file must not replace more recent accepted decisions.
 * Only completed legacy runs may rely on the verdict file alone. */
export function readAcceptedVerdicts(
  runDir: string,
  state: RunState,
): readonly VerdictEntry[] | null {
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(runLayout(runDir).step("verdicts.json"), "utf8"));
  } catch {
    return null;
  }
  const parsed = verdictsFileSchema.safeParse(saved);
  if (!parsed.success) return null;
  const accepted = state.verdictBatches?.flat();
  if (!accepted) return state.step !== "verdicts" && !state.documentIdentity ? parsed.data : null;
  return isDeepStrictEqual(accepted, parsed.data) ? accepted : null;
}

/** Compare the saved projection to the accepted batches. During a retry the
 * matrix still describes the old page, until a new batch revalidates it. */
export function inspectEvidence(runDir: string, state: RunState): Inspection {
  const layout = runLayout(runDir);
  const open = state.step === "verdicts";
  if (
    !state.completed.includes("verdicts") &&
    !state.verdictBatches?.length &&
    (!open || (!existsSync(layout.matrixFile) && !existsSync(layout.step("verdicts.json"))))
  )
    return { kind: "waiting" };
  const pending: ReviewPair[] = [];
  let file = matrixFile;
  const damaged = (path: string, reason: string): Inspection => ({
    kind: "damaged",
    pending,
    error: `E401: ${path}: ${reason}. Restore the affected files from the same accepted batch and rerun the command.`,
  });
  try {
    const matrix: Matrix = JSON.parse(readFileSync(layout.matrixFile, "utf8"));
    if (
      !Array.isArray(matrix?.claims) ||
      !matrix.claims.length ||
      !Array.isArray(matrix.caveats) ||
      !Number.isFinite(Date.parse(matrix.derivedAt))
    )
      return damaged(file, "invalid matrix");
    const rows = matrix.claims.flatMap((claim) => claim.citations);
    if (
      !rows.length ||
      rows.some((row) => !row || typeof row.url !== "string" || typeof row.normalized !== "string")
    )
      return damaged(file, "invalid citation rows");
    const entries = readLedger(runDir);
    const ledger = new Map(entries.map((entry) => [entry.normalized, entry]));
    const acceptedLedger = new Map(ledger);
    const recovered = new Set<string>();
    let inconsistent = false;
    for (const row of rows) {
      const entry = ledger.get(row.normalized);
      if (open && !row.reachable && row.ledgerStatus && row.ledgerStatus !== "ok") {
        const text = existsSync(layout.fetched(`${urlHash(row.normalized)}.txt`));
        if (text) recovered.add(row.normalized);
        if (text !== (entry?.status === "ok")) inconsistent = true;
        // A failed retry may change the failure reason too.
        if (entry) acceptedLedger.set(row.normalized, { ...entry, status: row.ledgerStatus });
      } else if (entry?.status !== row.ledgerStatus) inconsistent = true;
    }
    if (open) pending.push(...pendingReview(matrix, ledger, recovered));
    file = ledgerFile;
    if (
      inconsistent ||
      !completeLedger(
        entries,
        rows.map((row) => row.url),
      )
    )
      return damaged(
        `${ledgerFile} / ${matrixFile}`,
        "missing, duplicate or inconsistent fetch records",
      );

    file = claimsFile;
    const rawClaims = readFileSync(layout.step("claims.json"), "utf8");
    const { claims } = parseClaims(rawClaims);
    if (!claims)
      return damaged(
        file,
        Array.isArray(JSON.parse(rawClaims))
          ? "invalid claim records"
          : "claims.json is not an array",
      );
    const byId = new Map(claims.map((claim) => [claim.id, claim]));
    const mismatch = `${claimsFile} / ${matrixFile}`;
    if (state.acceptedClaimsHash && state.acceptedClaimsHash !== claimsHash(claims))
      return damaged(mismatch, "claims differ from the accepted batch");
    if (byId.size !== claims.length || claims.length !== matrix.claims.length)
      return damaged(mismatch, "claim count differs");
    const ordered: ClaimsFile = [];
    for (const stored of matrix.claims) {
      const claim = byId.get(stored.id);
      if (!claim || claim.citations.length !== stored.citations.length)
        return damaged(mismatch, "claim or citation missing");
      byId.delete(stored.id);
      const remaining = [...claim.citations];
      const citations = [];
      for (const row of stored.citations) {
        const index = remaining.findIndex(
          (c) => c.url === row.url && (row.locator === undefined || row.locator === c.locator),
        );
        if (index < 0) return damaged(mismatch, `unmatched source for ${claim.id}`);
        citations.push(...remaining.splice(index, 1));
      }
      ordered.push({ ...claim, citations });
    }

    const verdicts = readAcceptedVerdicts(runDir, state);
    if (!verdicts) return damaged(`${stateFile} / ${verdictFile}`, "verdict history disagrees");
    if (!open && unresolvedPairs(claims, verdicts) > 0)
      return damaged(`${stateFile} / ${verdictFile}`, "run advanced with unresolved verdicts");
    file = matrixFile;
    const derived = deriveMatrix(
      ordered,
      verdicts,
      runDir,
      matrix.derivedAt,
      state.documentIdentity,
      acceptedLedger,
    );
    // Earlier matrices did not retain locator text.
    const comparable =
      !state.documentIdentity && rows.every((row) => row.locator === undefined)
        ? {
            ...derived,
            claims: derived.claims.map((claim) => ({
              ...claim,
              citations: claim.citations.map(({ locator: _, ...row }) => row),
            })),
          }
        : derived;
    if (!isDeepStrictEqual(matrix, comparable))
      return damaged(
        mismatch,
        "saved statuses, coverage or sources disagree with accepted verdicts",
      );

    const latest = new Map<string, VerdictEntry>();
    for (const entry of verdicts)
      if (!("conflict" in entry)) latest.set(pairKey(entry.claimId, entry.url), entry);
    for (const pair of pending) latest.delete(pairKey(pair.claimId, pair.url));
    const issue = quoteIssues([...latest.values()], runDir, null, ledger)[0];
    if (issue && "url" in issue.entry) {
      const path = `fetched/${urlHash(normalizeUrl(issue.entry.url))}.txt`;
      return damaged(path, issue.issue.message);
    }
    return { kind: "ready", state, claims: ordered, matrix, ledger, pending };
  } catch {
    return damaged(file, "missing, unreadable or malformed evidence");
  }
}
