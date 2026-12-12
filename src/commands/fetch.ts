import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseClaims } from "../claims.js";
import { fail, type HandlerResult, ok } from "../envelope.js";
import type { FetchTier, LedgerEntry } from "../fetch.js";
import { fetchAll, readLedger, writeLedger } from "../fetch.js";
import { type PublicationFile, publishFiles } from "../publication.js";
import { runLayout } from "../rundir.js";
import { STEPS } from "../steps.js";
import { normalizeUrl, urlHash } from "../url.js";
import { countBy, errorMessage } from "../util.js";
import { advanceState, loadStateOrFail, notTakeable } from "./shared.js";

function citedUrls(runDir: string): string[] {
  const raw = readFileSync(runLayout(runDir).step("claims.json"), "utf8");
  const { claims, issues } = parseClaims(raw);
  if (!claims) {
    throw new Error(`claims.json no longer validates: ${issues.map((i) => i.message).join("; ")}`);
  }
  return claims.flatMap((claim) => claim.citations.map((citation) => citation.url));
}

/** One invocation's selection, never persisted as run configuration. */
function fetchTier(fallback: FetchTier): FetchTier | null {
  const value = process.env.DR_FETCH_TIER ?? fallback;
  return value === "plain" || value === "scraper" ? value : null;
}

function invalidTier(runDir: string, step: Parameters<typeof fail>[2]): HandlerResult {
  return fail(1, runDir, step, ["E106: DR_FETCH_TIER must be plain or scraper"]);
}

function summarize(entries: readonly LedgerEntry[]): string {
  return [...countBy(entries, (entry) => entry.status)]
    .map(([status, n]) => `${status}: ${n}`)
    .join(", ");
}

/** Execute the fetch step (CLI step): fetch every cited URL once, record
 *  the ledger, advance to verdicts. Unreachable is an outcome, never a run
 *  failure. */
export async function cmdFetch(runDir: string, explicitTier?: FetchTier): Promise<HandlerResult> {
  const loaded = loadStateOrFail(runDir, null);
  if ("result" in loaded) return loaded.result;
  const state = loaded.state;
  if (state.step !== "fetch") return notTakeable(runDir, "fetch", state.step);
  let urls: string[];
  try {
    urls = citedUrls(runDir);
  } catch (error) {
    return fail(4, runDir, "fetch", [`E401: ${errorMessage(error)}`]);
  }
  const tier = explicitTier ?? fetchTier("plain");
  if (tier === null) return invalidTier(runDir, state.step);
  let entries: readonly LedgerEntry[];
  try {
    entries = await fetchAll({ runDir, tier, urls });
  } catch (error) {
    return fail(4, runDir, "fetch", [`E401: fetch failed: ${errorMessage(error)}`]);
  }
  try {
    advanceState(runDir, state, "fetch");
  } catch (error) {
    return fail(4, runDir, "fetch", [
      `E402: fetch recorded but state advance failed: ${errorMessage(error)}`,
    ]);
  }
  const meta = STEPS.verdicts;
  const counts = summarize(entries);
  const human =
    `Fetch complete: ${counts}\n` +
    `Ledger: ${runLayout(runDir).ledgerFile}\n` +
    `Next: verdicts (output: ${meta.output}; then dr fulfill verdicts <file>)`;
  return ok(runDir, "verdicts", human, {
    counts,
    entries,
    next: "verdicts",
  });
}

/** dr retry-fetch: re-attempt non-ok URLs via scraper; keep ok pages. */
export async function cmdRetryFetch(
  runDir: string,
  onlyUntriedScraper = false,
): Promise<HandlerResult> {
  const loaded = loadStateOrFail(runDir, null);
  if ("result" in loaded) return loaded.result;
  const state = loaded.state;
  if (state.step === "done") {
    return fail(
      2,
      runDir,
      "done",
      ["E201: run is done; a closed run can be read but not advanced"],
      "Run is done. A closed run can be read but not advanced.",
    );
  }
  if (!state.completed.includes("fetch")) {
    return fail(
      2,
      runDir,
      state.step,
      ["E202: fetch has not run yet; nothing to retry"],
      "Fetch has not run yet; nothing to retry.",
    );
  }
  if (state.step !== "verdicts") {
    return fail(2, runDir, state.step, [
      "E202: verdicts are closed; retry-fetch is only available during verdicts",
    ]);
  }
  let urls: string[];
  try {
    urls = citedUrls(runDir);
  } catch (error) {
    return fail(4, runDir, state.step, [`E401: ${errorMessage(error)}`]);
  }
  const tier = onlyUntriedScraper ? "scraper" : fetchTier("scraper");
  if (tier === null) return invalidTier(runDir, state.step);
  const previous = readLedger(runDir);
  const expected = new Set(urls.map(normalizeUrl));
  if (
    previous.length === 0 ||
    previous.length !== expected.size ||
    previous.some(
      (entry) =>
        !expected.delete(entry.normalized) ||
        entry.hash !== urlHash(entry.normalized) ||
        !Number.isSafeInteger(entry.attempts) ||
        entry.attempts < 1,
    )
  ) {
    return fail(4, runDir, state.step, [
      "E401: fetch ledger is missing, damaged or inconsistent with claims. Restore the ledger before retrying.",
    ]);
  }
  const priorAttempts = new Map(previous.map((entry) => [entry.normalized, entry.attempts]));
  const layout = runLayout(runDir);
  let staging: string | undefined;
  let entries: readonly LedgerEntry[];
  let changed: readonly LedgerEntry[];
  try {
    staging = mkdtempSync(join(runDir, ".retry-"));
    const staged = runLayout(staging);
    writeLedger(staging, previous);
    entries = await fetchAll({ retryOnly: true, onlyUntriedScraper, runDir: staging, tier, urls });
    changed = entries.filter((entry) => priorAttempts.get(entry.normalized) !== entry.attempts);
    const files: PublicationFile[] = [];
    for (const entry of changed) {
      const raw = `${entry.hash}.raw`;
      const txt = `${entry.hash}.txt`;
      const hasRaw =
        entry.status === "ok" ||
        entry.status === "paywalled" ||
        entry.status === "binary-unreadable";
      files.push(
        [join(layout.fetchedDir, raw), hasRaw ? { staged: join(staged.fetchedDir, raw) } : null],
        [
          join(layout.fetchedDir, txt),
          entry.status === "ok" ? { staged: join(staged.fetchedDir, txt) } : null,
        ],
      );
    }
    if (changed.length > 0) {
      mkdirSync(layout.fetchedDir, { recursive: true });
      files.push([layout.ledgerFile, { staged: staged.ledgerFile }]);
    }
    const failure = publishFiles(
      { runDir, step: state.step, next: state.step, operation: "retry", staging },
      files,
    );
    if (failure) return failure;
  } catch (error) {
    const errors = [`E401: retry-fetch failed: ${errorMessage(error)}`];
    if (staging) {
      try {
        rmSync(staging, { recursive: true });
      } catch (cleanup) {
        errors.push(`E401: cleanup failed: ${errorMessage(cleanup)}. Inspect ${staging}`);
      }
    }
    return fail(4, runDir, state.step, errors);
  }
  const counts = summarize(entries);
  const human = `Retry-fetch complete: ${counts}\nLedger: ${runLayout(runDir).ledgerFile}`;
  return ok(runDir, state.step, human, {
    counts,
    ledger: entries,
    entries: changed,
  });
}
