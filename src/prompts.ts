import * as fs from "node:fs";
import { runLayout } from "./rundir.js";
import { STEP_ORDER, STEPS } from "./steps.js";
import { readTemplate, readTemplates } from "./templates.js";

export const TOPIC_SLOT = "{{TOPIC}}";
export const QUESTIONS_SLOT = "{{QUESTIONS}}";

const templateNames = STEP_ORDER.flatMap((step) => {
  const file = STEPS[step].template;
  return file ? [file.replace(/\.md$/, "")] : [];
});

export function substituteTopic(template: string, topic: string): string {
  return template.replaceAll(TOPIC_SLOT, () => topic);
}

/** Fill only slots from the template. Text supplied by the caller can
 * itself contain either placeholder or a JavaScript replacement pattern. */
export function renderFollowupWithQuestions(
  runDir: string,
  topic: string,
  questions: readonly string[],
): string {
  const layout = runLayout(runDir);
  const copy = fs.readFileSync(layout.prompt("followup"), "utf8");
  const numbered = questions.map((q, i) => `${i + 1}. ${q}`).join("\n");
  if (!topic.includes(QUESTIONS_SLOT)) return copy.replaceAll(QUESTIONS_SLOT, () => numbered);

  // Older runs only have the rendered copy. Use the installed template
  // for those runs only when it reproduces the saved copy exactly.
  const original = layout.prompt("followup.template");
  const template = fs.existsSync(original)
    ? fs.readFileSync(original, "utf8")
    : readTemplate("followup");
  if (substituteTopic(template, topic) !== copy)
    throw new Error(
      "Cannot distinguish question slots in the edited followup prompt. Restore its original template and prompt copy.",
    );
  return template
    .split(QUESTIONS_SLOT)
    .map((part) => substituteTopic(part, topic))
    .join(numbered);
}

export function writePrompts(runDir: string, topic: string): void {
  const layout = runLayout(runDir);
  for (const [name, template] of readTemplates(templateNames)) {
    if (name === "followup" && topic.includes(QUESTIONS_SLOT))
      fs.writeFileSync(layout.prompt("followup.template"), template, "utf8");
    fs.writeFileSync(layout.prompt(name), substituteTopic(template, topic), "utf8");
  }
}
