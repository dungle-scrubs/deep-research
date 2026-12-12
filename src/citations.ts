import * as fs from "node:fs";
import type { Citation } from "./claims.js";
import { parseClaims } from "./claims.js";
import type { FetchTier, LedgerEntry } from "./fetch.js";
import { readLedger } from "./fetch.js";
import type { ReaderEvidence } from "./reader-evidence.js";
import { readMatrixFile } from "./report.js";
import { runLayout } from "./rundir.js";
import { readState } from "./state.js";
import type { ClaimStatus, Matrix, MatrixClaim } from "./verdicts.js";

/** Structured citation export: the join of claims.json, matrix.json, and
 *  the fetch ledger, grouped by document. A pure function of the run
 *  directory; nothing here re-derives statuses. */

export interface CitedBy {
  readonly url: string;
  readonly claimId: string;
  readonly statement: string;
  readonly locator: string;
  readonly verdict: string | null;
  readonly claimStatus: string;
}

export interface FetchInfo {
  readonly tier: FetchTier | null;
  readonly status: string;
  readonly finalUrl: string | null;
  readonly contentType: string | null;
  readonly fetchedAt: string;
}

export interface CitationDocument {
  readonly url: string;
  readonly normalized: string;
  readonly title: string;
  readonly tiers: readonly number[];
  readonly fetch: FetchInfo;
  readonly citedBy: readonly CitedBy[];
}

export interface UnfetchedDocument {
  readonly tier: FetchTier | null;
  readonly url: string;
  readonly reason: string;
  readonly citedBy: readonly Pick<CitedBy, "claimId" | "claimStatus" | "url" | "locator">[];
}

/** The matrix records provisional outcomes during an open batch. */
export function readerStatus(claim: MatrixClaim, open: boolean): ClaimStatus | "pending" {
  return open && claim.citations.some((row) => row.verdict === null) ? "pending" : claim.status;
}

interface PendingPair {
  readonly claimId: string;
  readonly url: string;
}

export function pendingReview(
  matrix: Matrix,
  ledger: ReadonlyMap<string, LedgerEntry>,
  recovered?: ReadonlySet<string>,
): PendingPair[] {
  return matrix.claims.flatMap((claim) =>
    claim.citations
      .filter(
        (row) =>
          !row.reachable &&
          row.ledgerStatus !== "ok" &&
          (ledger.get(row.normalized)?.status === "ok" || recovered?.has(row.normalized)),
      )
      .map((row) => ({ claimId: claim.id, url: row.url })),
  );
}

export interface CitationsExport {
  readonly pendingReview?: readonly PendingPair[];
  readonly run: string;
  readonly topic: string;
  readonly generatedAt: string;
  readonly documents: readonly CitationDocument[];
  readonly unfetched: readonly UnfetchedDocument[];
}

export class CitationsUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CitationsUnavailableError";
  }
}

/** Render the citation export for a run. Throws CitationsUnavailableError
 *  when the run has not reached derivation yet. */
function readInputs(runDir: string): ReaderEvidence {
  const layout = runLayout(runDir);
  const state = readState(runDir);
  let matrix: Matrix;
  try {
    matrix = readMatrixFile(runDir);
  } catch {
    throw new CitationsUnavailableError(
      "state/matrix.json is missing; citations exist after the verdicts step fulfills",
    );
  }
  const claimsRaw = fs.readFileSync(layout.step("claims.json"), "utf8");
  const parsed = parseClaims(claimsRaw);
  if (!parsed.claims) throw new CitationsUnavailableError("steps/claims.json does not validate");
  const claims = parsed.claims;
  const ledger = new Map(readLedger(runDir).map((entry: LedgerEntry) => [entry.normalized, entry]));

  const pending = state.step === "verdicts" ? pendingReview(matrix, ledger) : [];
  return { kind: "ready", state, matrix, claims, ledger, pending };
}

export function renderCitations(
  runDir: string,
  generatedAt: string,
  checked?: ReaderEvidence,
): CitationsExport {
  const { state, claims, matrix, ledger, pending } = checked ?? readInputs(runDir);
  const pendingKeys = new Set(pending.map((pair) => `${pair.claimId}|${pair.url}`));
  const claimById = new Map(claims.map((claim) => [claim.id, claim]));
  const fetchedGroups = new Map<string, CitationDocument>();
  const unfetchedGroups = new Map<string, UnfetchedDocument>();

  for (const matrixClaim of matrix.claims) {
    const claim = claimById.get(matrixClaim.id);
    // The same URL can occur at multiple locators. Keep its occurrences in
    // the order used to derive the matrix, even when other URLs are reordered.
    const sources = new Map<string, Citation[]>();
    for (const citation of claim?.citations ?? []) {
      const matches = sources.get(citation.url) ?? [];
      matches.push(citation);
      sources.set(citation.url, matches);
    }
    const claimStatus = readerStatus(matrixClaim, state.step === "verdicts");
    for (const row of matrixClaim.citations) {
      if (pendingKeys.has(`${matrixClaim.id}|${row.url}`)) continue;
      const meta = sources.get(row.url)?.shift();
      const entry = {
        claimId: matrixClaim.id,
        claimStatus,
        url: row.url,
        locator: meta?.locator ?? "",
      };
      if (row.reachable) {
        const citedBy: CitedBy = {
          ...entry,
          statement: matrixClaim.statement,
          verdict: row.verdict,
        };
        const ledgerEntry = ledger.get(row.normalized);
        const existing = fetchedGroups.get(row.document);
        if (existing) {
          fetchedGroups.set(row.document, {
            ...existing,
            citedBy: [...existing.citedBy, citedBy],
            tiers: [...new Set([...existing.tiers, matrixClaim.tier])].sort(),
          });
        } else {
          fetchedGroups.set(row.document, {
            citedBy: [citedBy],
            fetch: {
              contentType: ledgerEntry?.contentType ?? null,
              fetchedAt: ledgerEntry?.fetchedAt ?? "",
              finalUrl: ledgerEntry?.finalUrl ?? null,
              status: ledgerEntry?.status ?? "not-fetched",
              tier: ledgerEntry?.tier ?? null,
            },
            normalized: row.normalized,
            tiers: [matrixClaim.tier],
            title: meta?.title ?? "",
            url: row.url,
          });
        }
      } else {
        const existing = unfetchedGroups.get(row.document);
        if (existing) {
          unfetchedGroups.set(row.document, { ...existing, citedBy: [...existing.citedBy, entry] });
        } else {
          unfetchedGroups.set(row.document, {
            citedBy: [entry],
            reason: row.ledgerStatus ?? "not-fetched",
            tier: ledger.get(row.normalized)?.tier ?? null,
            url: row.url,
          });
        }
      }
    }
  }

  const byUrl = (a: { url: string }, b: { url: string }) =>
    a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
  const documents = [...fetchedGroups.values()]
    .map((doc) => ({
      ...doc,
      citedBy: [...doc.citedBy].sort((a, b) => (a.claimId < b.claimId ? -1 : 1)),
    }))
    .sort(byUrl);
  const unfetched = [...unfetchedGroups.values()].sort(byUrl);

  return {
    documents,
    generatedAt,
    run: runDir,
    topic: state.topic,
    unfetched,
    ...(pending.length ? { pendingReview: pending } : {}),
  };
}
