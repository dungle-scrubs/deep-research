import * as fs from "node:fs";
import { join } from "node:path";
import { fail, type HandlerResult } from "./envelope.js";
import { runLayout } from "./rundir.js";
import type { StepName } from "./steps.js";
import { errorMessage } from "./util.js";

export type PublicationFile = readonly [
  target: string,
  content: string | { readonly staged: string } | null,
];

interface Publication {
  readonly runDir: string;
  readonly step: StepName;
  readonly next: StepName | "done";
  readonly operation: "finalize" | "verdicts" | "retry" | "gaps";
  readonly staging?: string;
}

/** Prepare backups before replacing any file. The last rename or state write
 * commits the set. This covers handled failures with one writer per run. */
export function publishFiles(
  { runDir, step, next, operation, staging }: Publication,
  files: readonly PublicationFile[],
  commit?: () => void,
): HandlerResult | undefined {
  const undo: { target: string; prior: string | null }[] = [];
  const errors: string[] = [];
  let dir = staging;
  let restoreFailed = false;
  try {
    const work = dir ?? fs.mkdtempSync(join(runDir, `.${operation}-`));
    dir = work;
    const ready = files.map(([target, content], i) => {
      const replacement = typeof content === "string" ? join(work, String(i)) : content?.staged;
      if (typeof content === "string" && replacement)
        fs.writeFileSync(replacement, content, "utf8");
      const prior = fs.existsSync(target) ? join(work, `previous-${i}`) : null;
      if (prior) fs.linkSync(target, prior);
      return { target, replacement, prior };
    });
    for (const { target, replacement, prior } of ready) {
      if (replacement) fs.renameSync(replacement, target);
      else if (prior) fs.unlinkSync(target);
      else continue;
      undo.push({ target, prior });
    }
    commit?.();
  } catch (error) {
    const detail = operation === "verdicts" ? "verdict batch not committed" : `${operation} failed`;
    errors.push(`E401: ${detail}: ${errorMessage(error)}`);
    for (const { target, prior } of undo.reverse()) {
      try {
        if (prior) fs.renameSync(prior, target);
        else fs.unlinkSync(target);
      } catch (rollback) {
        restoreFailed = true;
        errors.push(`E401: restore failed: ${errorMessage(rollback)}. Inspect ${dir}`);
        // Leave the old copy in staging and hide the uncommitted replacement.
        if (prior && fs.existsSync(target)) {
          try {
            fs.unlinkSync(target);
          } catch (remove) {
            errors.push(`E401: cannot remove ${target}: ${errorMessage(remove)}`);
          }
        }
      }
    }
  }
  const committed = errors.length === 0;
  if (dir && !restoreFailed) {
    try {
      fs.rmSync(dir, { recursive: true });
    } catch (error) {
      errors.push(
        `E401: ${committed ? "completed, " : ""}cleanup failed: ${errorMessage(error)}. Inspect ${dir}`,
      );
    }
  }
  if (errors.length === 0) return;
  return fail(4, runDir, committed ? next : step, errors, undefined, {
    committed,
    state: runLayout(runDir).stateFile,
    ...(restoreFailed ? { recovery: dir } : {}),
  });
}
