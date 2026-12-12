import * as fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { type CitationsExport, renderCitations } from "../citations.js";
import { fail, type HandlerResult, ok } from "../envelope.js";
import { publishFiles } from "../publication.js";
import { inspectEvidence, type ReaderEvidence } from "../reader-evidence.js";
import { gateReport, generateSources } from "../report.js";
import { runLayout } from "../rundir.js";
import type { RunState } from "../state.js";
import { errorMessage } from "../util.js";
import type { Matrix } from "../verdicts.js";
import { advanceState, loadStateOrFail, notTakeable } from "./shared.js";

/** Validate evidence before diagnosing the report. Publish the checked
 * snapshot so the saved exports and returned coverage describe the same run. */
export function cmdFinalize(runDir: string): HandlerResult {
  const loaded = loadStateOrFail(runDir, null);
  if ("result" in loaded) return loaded.result;
  const state = loaded.state;
  if (state.step !== "finalize") return notTakeable(runDir, "finalize", state.step);
  const evidence = inspectEvidence(runDir, state);
  if (evidence.kind === "damaged") return fail(4, runDir, "finalize", [evidence.error]);
  if (evidence.kind === "waiting")
    return fail(4, runDir, "finalize", [
      "E401: state/state.json has no completed verdicts. Restore the accepted run state and rerun dr next.",
    ]);
  const { claims, matrix } = evidence;
  let report: string;
  try {
    report = fs.readFileSync(runLayout(runDir).reportFile, "utf8");
  } catch (error) {
    return fail(
      2,
      runDir,
      "finalize",
      [
        `E207: report.md is missing or unreadable: ${errorMessage(error)}; ` +
          `edit report.md in place, then run dr next`,
      ],
      `report.md is missing or unreadable (${errorMessage(error)}). Edit report.md in place, then run dr next.`,
      finalizeRecovery(runDir),
    );
  }
  const violations = gateReport(report, matrix);
  if (violations.length > 0) {
    const errors = violations.map(
      (violation) => `E207: ${violation.message} (edit report.md in place; then dr next)`,
    );
    return fail(
      2,
      runDir,
      "finalize",
      errors,
      `Final gate failed:\n${violations.map((v) => `- ${v.message}`).join("\n")}\nEdit report.md in place, then run dr next. Run does not advance.`,
      finalizeRecovery(runDir),
    );
  }
  const layout = runLayout(runDir);
  try {
    const exports = [
      [layout.sourcesFile, generateSources(claims)],
      [
        layout.citationsFile,
        `${JSON.stringify(renderCitations(runDir, new Date().toISOString(), evidence), null, 2)}\n`,
      ],
    ] as const;
    const failure = publishFiles(
      { runDir, step: "finalize", next: "done", operation: "finalize" },
      exports,
      () => advanceState(runDir, state, "finalize"),
    );
    if (failure) return failure;
  } catch (error) {
    return fail(4, runDir, "finalize", [`E401: finalize failed: ${errorMessage(error)}`]);
  }
  const human =
    `Final gate passed. Run done.\n` +
    `Report: ${layout.reportFile}\n` +
    `Sources: ${layout.sourcesFile}`;
  return publishedResult(runDir, human, matrix.coverage);
}

const generation = z.object({ generatedAt: z.iso.datetime({ offset: true }) });

function sourceLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);
}

/** Version 0.2.1 omitted per-reference URLs and kept the last locator and
 * title for a repeated claim and URL. Compare that exact shape without
 * rewriting the saved export or relaxing checks for current runs. */
function matchesLegacyExport(
  saved: unknown,
  expected: CitationsExport,
  evidence: ReaderEvidence,
): boolean {
  if (
    evidence.state.documentIdentity ||
    evidence.matrix.claims.some((claim) => claim.citations.some((row) => row.locator !== undefined))
  )
    return false;
  const byClaim = new Map(
    evidence.claims.map((claim) => [
      claim.id,
      new Map(claim.citations.map((source) => [source.url, source])),
    ]),
  );
  const documents = expected.documents.map((doc) => {
    const first = evidence.matrix.claims.find((claim) =>
      claim.citations.some((row) => row.url === doc.url && row.reachable),
    );
    return {
      ...doc,
      title: first ? byClaim.get(first.id)?.get(doc.url)?.title : doc.title,
      citedBy: doc.citedBy.map(({ url, ...row }) => ({
        ...row,
        locator: byClaim.get(row.claimId)?.get(url)?.locator,
      })),
    };
  });
  const unfetched = expected.unfetched.map((doc) => ({
    ...doc,
    citedBy: doc.citedBy.map(({ claimId, claimStatus }) => ({ claimId, claimStatus })),
  }));
  return isDeepStrictEqual(saved, { ...expected, documents, unfetched });
}

/** A completed drive stays closed. Recheck its saved outputs without regenerating files. */
export function doneResult(runDir: string, state: RunState): HandlerResult {
  const evidence = inspectEvidence(runDir, state);
  if (evidence.kind === "damaged") return fail(4, runDir, "done", [evidence.error]);
  const invalid = (file: string, reason: string): HandlerResult =>
    fail(4, runDir, "done", [
      `E401: ${file}: ${reason}. Restore the matching file from this completed run and retry dr drive --resume.`,
    ]);
  if (evidence.kind === "waiting") return invalid("state/state.json", "missing completed verdicts");
  const layout = runLayout(runDir);
  let file = "report.md";
  try {
    const violations = gateReport(fs.readFileSync(layout.reportFile, "utf8"), evidence.matrix);
    if (violations.length)
      return invalid(file, "report no longer passes the evidence table or structure checks");
    file = "sources.md";
    const sources = fs.readFileSync(layout.sourcesFile, "utf8");
    if (!isDeepStrictEqual(sourceLines(sources), sourceLines(generateSources(evidence.claims))))
      return invalid(file, "source list differs from the accepted claims");
    file = "citations.json";
    const saved: unknown = JSON.parse(fs.readFileSync(layout.citationsFile, "utf8"));
    const time = generation.safeParse(saved);
    if (!time.success) return invalid(file, "missing or invalid generation timestamp");
    const expected = renderCitations(runDir, time.data.generatedAt, evidence);
    if (!isDeepStrictEqual(saved, expected) && !matchesLegacyExport(saved, expected, evidence))
      return invalid(file, "citations differ from the accepted evidence or the current run path");
  } catch {
    return invalid(file, "missing, unreadable or malformed output");
  }
  return publishedResult(runDir, "Run done.", evidence.matrix.coverage);
}

function publishedResult(
  runDir: string,
  human: string,
  coverage: Matrix["coverage"],
): HandlerResult {
  const layout = runLayout(runDir);
  return ok(runDir, "done", human, {
    gate: "passed",
    report: layout.reportFile,
    coverage,
    citations: layout.citationsFile,
    sources: "sources.md",
  });
}

function finalizeRecovery(runDir: string): Record<string, unknown> {
  return {
    artifact: runLayout(runDir).reportFile,
    state: runLayout(runDir).stateFile,
    repair: `dr next --root ${JSON.stringify(runDir)} --json`,
  };
}
