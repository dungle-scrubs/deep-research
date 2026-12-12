import * as fs from "node:fs";
import { z } from "zod";
import type { ClaimsFile } from "./claims.js";
import { CLAIM_ID_PATTERN } from "./claims.js";
import { documentsFor } from "./documents.js";

export { DocumentSet } from "./documents.js";

import type { FetchStatus, LedgerEntry } from "./fetch.js";
import { readLedger } from "./fetch.js";
import { runLayout } from "./rundir.js";
import type { RunState } from "./state.js";
import { normalizeUrl, urlHash } from "./url.js";
import { formatZodIssues, parseJsonText } from "./util.js";

export const verdictValueSchema = z.enum([
  "supported",
  "partial",
  "not-found",
  "contradicts",
  "skipped",
]);

export const verdictEntrySchema = z.union([
  z.object({
    claimId: z.string().regex(CLAIM_ID_PATTERN),
    note: z.string().default(""),
    // Required for supported verdicts only when fetched text is checkable.
    // That depends on the ledger, so the contextual gate owns the requirement.
    quote: z.string().optional(),
    url: z.string().url(),
    verdict: verdictValueSchema,
  }),
  z.object({
    claimId: z.string().regex(CLAIM_ID_PATTERN),
    conflict: z.literal(true),
    note: z.string().default(""),
  }),
]);

export const verdictsFileSchema = z.array(verdictEntrySchema).min(1);

export type VerdictEntry = z.infer<typeof verdictEntrySchema>;

export type ClaimStatus =
  | "verified"
  | "single-source"
  | "misrepresented"
  | "not-found"
  | "conflict"
  | "unreachable"
  | "skipped";

export interface CitationRow {
  readonly locator?: string;
  readonly claimId: string;
  readonly url: string;
  readonly normalized: string;
  readonly document: string;
  readonly verdict: z.infer<typeof verdictValueSchema> | null;
  readonly reachable: boolean;
  readonly ledgerStatus: FetchStatus | null;
}

export interface MatrixClaim {
  readonly id: string;
  readonly statement: string;
  readonly tier: 1 | 2 | 3;
  readonly status: ClaimStatus;
  readonly citations: readonly CitationRow[];
}

export interface Matrix {
  readonly version: 1;
  readonly derivedAt: string;
  readonly claims: readonly MatrixClaim[];
  readonly coverage: Record<string, Record<string, number>>;
  readonly caveats: readonly string[];
}

export interface VerdictIssue {
  readonly message: string;
  readonly path: string;
}

/** These outcomes have no checkable text. Use the same rule for the
 *  quote exemption and support counting so an exemption cannot grant support. */
function skipsQuoteCheck(status: FetchStatus | null): boolean {
  return (
    status === "unreachable" ||
    status === "robots-blocked" ||
    status === "paywalled" ||
    status === "binary-unreadable"
  );
}

function normalizeQuoteText(text: string): string {
  return (
    text
      .toLowerCase()
      // Upper/lower expansion handles sharp s and ligatures. Preserve dotless
      // i, and fold final sigma regardless of its position in the quote/page.
      .replace(/[^\u0131]+/gu, (part) => part.toUpperCase().toLowerCase())
      .replaceAll("ς", "σ")
      // Retain signed numbers and their separators while discarding prose punctuation.
      .replace(/([-+−]?[.,٫]?\p{Nd}+(?:\p{P}\p{Nd}+)*)|\p{P}/gu, "$1")
      .replace(/\s+/gu, " ")
      .trim()
  );
}

/** Highest count of page tokens a token-ordered match can cover.
 *  Bounds the gap so quotes assembled from distant sentences fail. */
const QUOTE_WINDOW_FACTOR = 3;

/** Presence only, not entailment: a contiguous substring or whole tokens
 *  in order inside a bounded window. Each occurrence can satisfy only one
 *  token, and the span from first to last matched token covers at most
 *  QUOTE_WINDOW_FACTOR times the quote token count. */
function containsQuote(page: string, quote: string): boolean {
  // Text excerpts may start inside a word, but never split a number.
  const startsNumeric = /^[-+−]?[.,٫]?\p{Nd}/u.test(quote);
  const endsNumeric = /\p{Nd}$/u.test(quote);
  for (let at = page.indexOf(quote); at !== -1; at = page.indexOf(quote, at + 1)) {
    const end = at + quote.length;
    if (startsNumeric && /[\p{Nd}\p{P}+−]$/u.test(page.slice(0, at))) continue;
    if (endsNumeric && /^[\p{Nd}\p{P}]/u.test(page.slice(end))) continue;
    return true;
  }
  const tokens = quote.split(" ");
  const pageTokens = page.split(" ");
  const limit = tokens.length * QUOTE_WINDOW_FACTOR;
  for (const [start, first] of pageTokens.entries()) {
    if (first !== tokens[0]) continue;
    let next = 0;
    const end = Math.min(start + limit, pageTokens.length);
    for (let index = start; index < end; index += 1) {
      const word = pageTokens[index];
      if (word === tokens[next]) next += 1;
      else if (word === "no" || word === "not" || word === "never") break;
      if (next === tokens.length) return true;
    }
  }
  return false;
}

/** Check one batch for quote grounding. historicalBatch is null for the
 *  incoming batch (plain index paths) and the 1-based batch number when
 *  rechecking an accepted batch after a ledger change. Each hit carries its
 *  entry so callers can match history against resubmissions without parsing. */
export function quoteIssues(
  entries: readonly VerdictEntry[],
  runDir: string,
  historicalBatch: number | null,
  ledger: ReadonlyMap<string, LedgerEntry> = new Map(
    readLedger(runDir).map((entry) => [entry.normalized, entry]),
  ),
): { readonly entry: VerdictEntry; readonly issue: VerdictIssue }[] {
  // Many claims can cite one page. Normalize and read each document only once.
  const pages = new Map<string, string | null>();
  const issues: { readonly entry: VerdictEntry; readonly issue: VerdictIssue }[] = [];
  entries.forEach((entry, index) => {
    if ("conflict" in entry || entry.verdict !== "supported") return;
    const normalized = normalizeUrl(entry.url);
    const fetched = ledger.get(normalized);
    if (skipsQuoteCheck(fetched?.status ?? null)) return;
    const reject = (message: string): void => {
      issues.push({
        entry,
        issue: {
          message: `${entry.claimId} on ${entry.url}: ${message}`,
          path:
            historicalBatch === null
              ? `${index}.quote`
              : `batch ${historicalBatch}[${index}].quote`,
        },
      });
    };
    if (entry.quote === undefined) {
      reject("supported verdict requires a quote");
      return;
    }
    const quote = normalizeQuoteText(entry.quote);
    if ([...quote].length < 16) {
      reject("quote must contain at least 16 normalized characters");
      return;
    }
    if (!fetched) {
      reject("no fetch ledger entry; cannot check quote");
      return;
    }
    if (!pages.has(normalized)) {
      try {
        // Derive the path from the URL, not a caller-editable ledger hash.
        const text = fs.readFileSync(
          runLayout(runDir).fetched(`${urlHash(normalized)}.txt`),
          "utf8",
        );
        pages.set(normalized, normalizeQuoteText(text));
      } catch {
        pages.set(normalized, null);
      }
    }
    const page = pages.get(normalized);
    if (page === null || page === undefined) {
      reject("cannot read fetched text; cannot check quote");
    } else if (!containsQuote(page, quote)) {
      reject("quote not found in normalized fetched text (substring or ordered tokens)");
    }
  });
  return issues;
}

/** Validate one batch against claims, previously accepted batches, and
 *  fetched evidence. Only incoming supported entries need quote checks. */
export function validateVerdicts(
  raw: string,
  claims: ClaimsFile,
  runDir: string,
  batches: readonly (readonly VerdictEntry[])[] = [],
  ledger: ReadonlyMap<string, LedgerEntry> = new Map(
    readLedger(runDir).map((row) => [row.normalized, row]),
  ),
): { entries: VerdictEntry[]; issues: VerdictIssue[] } {
  const { parsed, error } = parseJsonText(raw);
  if (error !== null) {
    return { entries: [], issues: [{ message: `not valid JSON: ${error}`, path: "(root)" }] };
  }
  const result = verdictsFileSchema.safeParse(parsed);
  if (!result.success) {
    return {
      entries: [],
      issues: formatZodIssues(result.error).map((line) => {
        const separator = line.indexOf(": ");
        return { message: line.slice(separator + 2), path: line.slice(0, separator) };
      }),
    };
  }
  const entries = result.data;
  const issues: VerdictIssue[] = [];
  const citationsByClaim = new Map<string, Set<string>>();
  for (const claim of claims) {
    citationsByClaim.set(
      claim.id,
      new Set(claim.citations.map((citation) => normalizeUrl(citation.url))),
    );
  }
  // Pair identity is shared by duplicate rejection, completion, and derivation.
  // Batch indexes are 1-based, including the incoming batch.
  const batchIndex = batches.length + 1;
  const seenPairs = new Map<string, number>();
  const conflictsFor = new Map<string, number>();
  // A pair whose latest accepted entry fails the live ledger check is stale:
  // retry-fetch made its document checkable after acceptance. Only a stale
  // pair can be re-fulfilled; the new entry supersedes for derivation.
  // Staleness is per pair: one stale pair does not reopen its batch mates.
  const latestAccepted = new Map<string, VerdictEntry>();
  batches.forEach((batch, index) => {
    for (const entry of batch) {
      if ("conflict" in entry) conflictsFor.set(entry.claimId, index + 1);
      else {
        const key = pairKey(entry.claimId, entry.url);
        seenPairs.set(key, index + 1);
        latestAccepted.set(key, entry);
      }
    }
  });
  const stalePairs = new Set<string>();
  for (const [key, entry] of latestAccepted) {
    if (quoteIssues([entry], runDir, null, ledger).length > 0) stalePairs.add(key);
  }
  entries.forEach((entry, index) => {
    const knownCitations = citationsByClaim.get(entry.claimId);
    if (knownCitations === undefined) {
      issues.push({ message: `unknown claimId ${entry.claimId}`, path: `${index}` });
      return;
    }
    if ("conflict" in entry) {
      const previous = conflictsFor.get(entry.claimId);
      if (previous !== undefined) {
        issues.push({
          message: `batch ${batchIndex}: duplicate conflict entry for ${entry.claimId}; first supplied in batch ${previous}`,
          path: `${index}`,
        });
      } else {
        conflictsFor.set(entry.claimId, batchIndex);
      }
      return;
    }
    const normalized = normalizeUrl(entry.url);
    if (!knownCitations.has(normalized)) {
      issues.push({
        message: `${entry.url} is not a citation of ${entry.claimId}`,
        path: `${index}.url`,
      });
    }
    const key = pairKey(entry.claimId, normalized);
    const previous = seenPairs.get(key);
    if (previous !== undefined && !stalePairs.has(key)) {
      issues.push({
        message: `batch ${batchIndex}: duplicate verdict for ${entry.claimId} on ${entry.url}; first supplied in batch ${previous}`,
        path: `${index}`,
      });
    } else {
      seenPairs.set(key, batchIndex);
      stalePairs.delete(key);
    }
  });
  // Invalid claim/citation pairs are fixed before grounding their evidence.
  // The aggregate is rechecked every batch: retry-fetch can flip a ledger
  // status between batches, and a quoteless supported entry accepted while
  // exempt must not count once its document is checkable. Historical
  // violations carry their batch index so the caller knows which pair to fix.
  if (issues.length === 0) {
    issues.push(...quoteIssues(entries, runDir, null, ledger).map((issue) => issue.issue));
    // Pairs resubmitted in this batch carry their own fix; history blocks
    // only the stale pairs the batch leaves unaddressed.
    const resubmitted = new Set<string>();
    for (const entry of entries) {
      if (!("conflict" in entry)) resubmitted.add(pairKey(entry.claimId, entry.url));
    }
    batches.forEach((prior, batch) => {
      for (const stale of quoteIssues(prior, runDir, batch + 1, ledger)) {
        if (
          !("conflict" in stale.entry) &&
          (resubmitted.has(pairKey(stale.entry.claimId, stale.entry.url)) ||
            latestAccepted.get(pairKey(stale.entry.claimId, stale.entry.url)) !== stale.entry)
        ) {
          continue;
        }
        issues.push({
          message: `${stale.issue.message} (retry-fetch changed the ledger; re-fulfill the pair with a quote)`,
          path: stale.issue.path,
        });
      }
    });
  }
  return { entries, issues };
}

export function pairKey(claimId: string, url: string): string {
  return `${claimId}|${normalizeUrl(url)}`;
}

/** Conflict markers describe a claim but cannot resolve any citation pair. */
export function unresolvedPairs(claims: ClaimsFile, entries: readonly VerdictEntry[]): number {
  const pending = new Set<string>();
  for (const claim of claims) {
    for (const citation of claim.citations) pending.add(pairKey(claim.id, citation.url));
  }
  for (const entry of entries) {
    if (!("conflict" in entry)) pending.delete(pairKey(entry.claimId, entry.url));
  }
  return pending.size;
}

/** Derive every claim status. Deterministic: same claims + verdicts +
 *  ledger always produce the same matrix. */
export function deriveMatrix(
  claims: ClaimsFile,
  entries: readonly VerdictEntry[],
  runDir: string,
  derivedAt: string,
  identity?: RunState["documentIdentity"],
  ledger: ReadonlyMap<string, LedgerEntry> = new Map(
    readLedger(runDir).map((entry) => [entry.normalized, entry]),
  ),
): Matrix {
  const documents = documentsFor(claims, { identity, ledger });
  const verdictFor = new Map<string, z.infer<typeof verdictValueSchema>>();
  const conflictClaims = new Set<string>();
  for (const entry of entries) {
    if ("conflict" in entry) conflictClaims.add(entry.claimId);
    else verdictFor.set(pairKey(entry.claimId, entry.url), entry.verdict);
  }

  const matrixClaims: MatrixClaim[] = claims.map((claim) => {
    const rows: CitationRow[] = claim.citations.map((citation) => {
      const normalized = normalizeUrl(citation.url);
      const ledgerStatus = ledger.get(normalized)?.status ?? null;
      // A quote-exempt document must never contribute unchecked support.
      const reachable = !skipsQuoteCheck(ledgerStatus);
      return {
        claimId: claim.id,
        document: documents.documentOf(citation.url),
        ledgerStatus,
        locator: citation.locator,
        normalized,
        reachable,
        url: citation.url,
        verdict: verdictFor.get(pairKey(claim.id, normalized)) ?? null,
      };
    });
    return {
      citations: rows,
      id: claim.id,
      statement: claim.statement,
      status: statusFor(rows, conflictClaims.has(claim.id)),
      tier: claim.tier,
    };
  });

  const coverage: Record<string, Record<string, number>> = {};
  for (const claim of matrixClaims) {
    const tierKey = `tier${claim.tier}`;
    coverage[tierKey] ??= {};
    coverage[tierKey][claim.status] = (coverage[tierKey][claim.status] ?? 0) + 1;
  }

  const caveats: string[] = [];
  for (const claim of matrixClaims) {
    for (const row of claim.citations) {
      if (row.verdict === "skipped") {
        caveats.push(`${claim.id}: citation ${row.url} is skipped; source-not-checked`);
      }
      if (!row.reachable) {
        caveats.push(
          `${claim.id}: citation ${row.url} is ${row.ledgerStatus ?? "not-fetched"}; source-not-checked`,
        );
      }
    }
  }

  return { caveats, claims: matrixClaims, coverage, derivedAt, version: 1 };
}

function statusFor(rows: readonly CitationRow[], conflict: boolean): ClaimStatus {
  if (conflict) return "conflict";
  const supportedDocuments = new Set<string>();
  let anyContradicts = false;
  let anyReachable = false;
  for (const row of rows) {
    if (!row.reachable) continue;
    anyReachable = true;
    if (row.verdict === "supported") supportedDocuments.add(row.document);
    if (row.verdict === "contradicts") anyContradicts = true;
  }
  if (supportedDocuments.size >= 2) return "verified";
  if (supportedDocuments.size === 1) return "single-source";
  if (anyContradicts) return "misrepresented";
  if (rows.some((row) => row.verdict === "skipped")) return "skipped";
  if (!anyReachable && rows.length > 0) return "unreachable";
  return "not-found";
}

/** Whole-claim, citation-order worklist, including stale supported pairs. */
export function unresolvedVerdictClaims(
  claims: ClaimsFile,
  entries: readonly VerdictEntry[],
  runDir: string,
): {
  readonly claim: ClaimsFile[number];
  readonly pairs: readonly { readonly claimId: string; readonly url: string }[];
  readonly accepted: readonly VerdictEntry[];
  readonly conflictAccepted: boolean;
}[] {
  const latest = new Map<string, VerdictEntry>();
  for (const entry of entries)
    if (!("conflict" in entry)) latest.set(pairKey(entry.claimId, entry.url), entry);
  return claims
    .map((claim) => {
      const seen = new Set<string>();
      const pairs = claim.citations.flatMap((citation) => {
        const key = pairKey(claim.id, citation.url);
        if (seen.has(key)) return [];
        seen.add(key);
        const prior = latest.get(key);
        if (prior && quoteIssues([prior], runDir, null).length === 0) return [];
        return [{ claimId: claim.id, url: normalizeUrl(citation.url) }];
      });
      return {
        claim,
        pairs,
        accepted: entries.filter((entry) => entry.claimId === claim.id),
        conflictAccepted: entries.some(
          (entry) => entry.claimId === claim.id && "conflict" in entry,
        ),
      };
    })
    .filter((item) => item.pairs.length > 0);
}
