import { parseClaims } from "./claims.js";
import { documentsFor } from "./documents.js";
import { checkBriefingCoverage, readMatrixFile } from "./report.js";
import type { RunState } from "./state.js";
import type { StepName } from "./steps.js";
import { validateProse } from "./validate.js";

/** Validation precedes publication of any step output. */
export interface StepContext {
  readonly runDir: string;
  readonly state: RunState;
  readonly text: string;
}

export interface StepHandler {
  validate(context: StepContext): readonly string[];
}

function proseValidator(step: string): (context: StepContext) => readonly string[] {
  return (context) =>
    validateProse("brief", context.text).map((v) => `E205: ${step}: ${v.replace(/^brief: /, "")}`);
}

const briefHandler: StepHandler = { validate: proseValidator("brief") };

const foundationHandler: StepHandler = {
  validate(context) {
    const violations = validateProse("foundation", context.text).map((v) => `E205: ${v}`);
    return violations;
  },
};

const gapsHandler: StepHandler = {
  validate(context) {
    return validateProse("gaps", context.text).map((v) => `E205: ${v}`);
  },
};

const followupHandler: StepHandler = {
  validate(context) {
    return validateProse("followup", context.text).map((v) => `E205: ${v}`);
  },
};

const claimsHandler: StepHandler = {
  validate(context) {
    const { claims, issues } = parseClaims(context.text);
    const violations = issues.map((issue) => `E205: claims: ${issue.path}: ${issue.message}`);
    if (!claims) return violations;
    const documents = documentsFor(claims);
    const minimum = context.state.policy?.minDistinctCitations ?? 1;
    const seen = new Set<string>();
    for (const claim of claims) {
      if (seen.has(claim.id)) violations.push(`E205: claims: ${claim.id}: duplicate claim id`);
      seen.add(claim.id);
      const count = new Set(claim.citations.map((citation) => documents.documentOf(citation.url)))
        .size;
      if (count < minimum)
        violations.push(
          `E205: claims: ${claim.id}.citations: distinct-citation-count ${count} < required ${minimum}; fix at claims: supply another distinct document or remove/narrow the unsupported claim; then dr fulfill claims <corrected-file> --root ${context.runDir}`,
        );
    }
    return violations;
  },
};

const briefingHandler: StepHandler = {
  validate(context) {
    const violations = proseValidator("briefing")(context);
    const problems = checkBriefingCoverage(context.text, readMatrixFile(context.runDir)).map(
      (problem) => `E205: ${problem}`,
    );
    return [...violations, ...problems];
  },
};

const synthesisHandler: StepHandler = { validate: proseValidator("synthesis") };

export const STEP_HANDLERS: Readonly<Partial<Record<StepName, StepHandler>>> = {
  briefing: briefingHandler,
  brief: briefHandler,
  claims: claimsHandler,
  foundation: foundationHandler,
  followup: followupHandler,
  gaps: gapsHandler,
  synthesis: synthesisHandler,
};
