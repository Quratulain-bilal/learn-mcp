/**
 * Marks the practice answers in work/practice-answers.md against the answer
 * keys in each step README (steps 1 to 21), and writes work/practice-scores.md.
 *
 * Usage (from scorer/):  npm run score
 *   or:                  npm run score -- <answers.md> <scores.md> <repo root>
 *
 * One line per step in the answers file, for example:
 *   05: 1 B, 2 D, 3 A
 * A missing number means that question was not answered.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

/** The guide's domain weights (CCDV-F 1.1). */
export const DOMAIN_WEIGHTS: Record<number, string> = {
  1: "17%",
  2: "20%",
  3: "8%",
  4: "10%",
  5: "12%",
  6: "15%",
  7: "8%",
  8: "10%",
};

const Letter = z.enum(["A", "B", "C", "D"]);
const QuestionNumber = z.number().int().min(1).max(10);

const PairSchema = z.object({ number: QuestionNumber, letter: Letter });

const KeySchema = z.object({
  number: QuestionNumber,
  letter: Letter,
  domain: z.number().int().min(1).max(8),
  domainName: z.string().min(1),
  objective: z.string().regex(/^\d+\.\d+$/, "objective must look like 8.1"),
  bookLink: z.string().url().nullable(),
});

export type Letter = "A" | "B" | "C" | "D";
export type AnswerKey = z.infer<typeof KeySchema> & { step: number };

/** Parses one line such as "05: 1 B, 2 D, 3 A". Throws with the line number on a bad line. */
export function parseAnswerLine(line: string, lineNumber: number): { step: number; answers: Map<number, Letter> } {
  const match = /^(\d{2}):\s*(.*)$/.exec(line.trim());
  if (!match) {
    throw new Error(`Line ${lineNumber} ("${line}"): expected "NN: 1 A, 2 B", with a two-digit step number`);
  }
  const step = Number(match[1]);
  if (step < 1 || step > 21) {
    throw new Error(`Line ${lineNumber} ("${line}"): step ${step} is outside 1 to 21`);
  }
  const answers = new Map<number, Letter>();
  for (const part of match[2]!.split(",").map((p) => p.trim()).filter(Boolean)) {
    const pair = /^(\d+)\s+([A-Za-z])$/.exec(part);
    if (!pair) {
      throw new Error(`Line ${lineNumber} ("${line}"): "${part}" is not a question and a letter, like "1 B"`);
    }
    const parsed = PairSchema.safeParse({ number: Number(pair[1]), letter: pair[2]!.toUpperCase() });
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new Error(`Line ${lineNumber} ("${line}"): ${issue.path.join(".")} ${issue.message} - got "${part}"`);
    }
    if (answers.has(parsed.data.number)) {
      throw new Error(`Line ${lineNumber} ("${line}"): question ${parsed.data.number} appears twice`);
    }
    answers.set(parsed.data.number, parsed.data.letter);
  }
  return { step, answers };
}

/** Parses every line of work/practice-answers.md. Blank lines and # comments are skipped. */
export function parseAnswersFile(text: string): Map<number, Map<number, Letter>> {
  const byStep = new Map<number, Map<number, Letter>>();
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const { step, answers } = parseAnswerLine(line, i + 1);
    if (byStep.has(step)) throw new Error(`Line ${i + 1}: step ${step} appears twice`);
    byStep.set(step, answers);
  });
  return byStep;
}

/** Reads the keys from a step README's "### Answers" section (inside <details>). */
export function parseReadmeAnswers(readme: string, step: number): AnswerKey[] {
  const start = readme.indexOf("### Answers");
  if (start === -1) return [];
  const keys: AnswerKey[] = [];
  let paragraph: string[] | null = null;
  const flush = () => {
    if (!paragraph) return;
    const text = paragraph.join(" ");
    paragraph = null;
    const head = /^\*\*(\d+)\.\s*([A-D])\.\*\*/.exec(text);
    if (!head) return;
    const domain = /Domain (\d+)(?:,\s*([^(]+?))?\s*\(/.exec(text);
    const objective = /\((\d+\.\d+)[\s)]/.exec(text);
    const link = /\[[^\]]+\]\((https?:\/\/[^)\s]+)\)/.exec(text);
    const parsed = KeySchema.safeParse({
      number: Number(head[1]),
      letter: head[2],
      domain: domain ? Number(domain[1]) : undefined,
      domainName: domain?.[2]?.trim(),
      objective: objective?.[1],
      bookLink: link?.[1] ?? null,
    });
    if (!parsed.success) {
      throw new Error(`Step ${step}: answer ${head[1]} is missing its domain or objective: ${parsed.error.issues[0]!.message}`);
    }
    keys.push({ ...parsed.data, step });
  };
  for (const line of readme.slice(start).split("\n").slice(1)) {
    if (/^\*\*\d+\.\s*[A-D]\.\*\*/.test(line)) {
      flush();
      paragraph = [line.trim()];
    } else if (paragraph && line.trim()) {
      paragraph.push(line.trim());
    } else if (paragraph) {
      flush();
    }
  }
  flush();
  return keys;
}

export type Score = {
  steps: { step: number; answered: number; right: number; total: number }[];
  domains: { domain: number; name: string; answered: number; right: number; weight: string }[];
  objectives: { objective: string; answered: number; right: number }[];
  missed: { step: number; number: number; objective: string; bookLink: string | null }[];
  warnings: string[];
};

const percent = (right: number, answered: number) => (answered === 0 ? "0%" : `${Math.round((right / answered) * 100)}%`);

export function score(keys: AnswerKey[], answers: Map<number, Map<number, Letter>>): Score {
  const result: Score = { steps: [], domains: [], objectives: [], missed: [], warnings: [] };
  const domainMap = new Map<number, { name: string; answered: number; right: number }>();
  const objectiveMap = new Map<string, { answered: number; right: number }>();
  const known = new Set<number>();

  for (let step = 1; step <= 21; step++) {
    const stepKeys = keys.filter((k) => k.step === step);
    const stepAnswers = answers.get(step) ?? new Map<number, Letter>();
    let answered = 0;
    let right = 0;
    for (const key of stepKeys) {
      known.add(key.number);
      const domain = domainMap.get(key.domain) ?? { name: key.domainName, answered: 0, right: 0 };
      const objective = objectiveMap.get(key.objective) ?? { answered: 0, right: 0 };
      const mine = stepAnswers.get(key.number);
      if (mine !== undefined) {
        answered += 1;
        domain.answered += 1;
        objective.answered += 1;
        if (mine === key.letter) {
          right += 1;
          domain.right += 1;
          objective.right += 1;
        } else {
          result.missed.push({ step, number: key.number, objective: key.objective, bookLink: key.bookLink });
        }
      }
      domainMap.set(key.domain, domain);
      objectiveMap.set(key.objective, objective);
    }
    if (stepKeys.length > 0) {
      result.steps.push({ step, answered, right, total: stepKeys.length });
    }
    for (const number of stepAnswers.keys()) {
      if (!stepKeys.some((k) => k.number === number)) {
        result.warnings.push(`Step ${step}: answer ${number} has no matching question in the README`);
      }
    }
  }

  result.domains = [...domainMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([domain, d]) => ({ domain, name: d.name, answered: d.answered, right: d.right, weight: DOMAIN_WEIGHTS[domain] ?? "?" }));
  result.objectives = [...objectiveMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }))
    .map(([objective, o]) => ({ objective, answered: o.answered, right: o.right }));
  return result;
}

export function renderReport(s: Score): string {
  const lines: string[] = ["# Practice scores", "", "Marks from the answer keys in steps 1 to 21. Unanswered questions are not counted in a percent.", ""];
  lines.push("## By step", "", "| Step | Answered | Right | Percent |", "| --- | --- | --- | --- |");
  for (const r of s.steps) lines.push(`| ${String(r.step).padStart(2, "0")} | ${r.answered}/${r.total} | ${r.right} | ${percent(r.right, r.answered)} |`);
  lines.push("", "## By domain", "", "| Domain | Weight | Answered | Right | Percent |", "| --- | --- | --- | --- | --- |");
  for (const d of s.domains) lines.push(`| ${d.domain}. ${d.name} | ${d.weight} | ${d.answered} | ${d.right} | ${percent(d.right, d.answered)} |`);
  lines.push("", "## By objective", "", "| Objective | Answered | Right | Percent |", "| --- | --- | --- | --- |");
  for (const o of s.objectives) lines.push(`| ${o.objective} | ${o.answered} | ${o.right} | ${percent(o.right, o.answered)} |`);
  lines.push("", "## Missed questions", "");
  if (s.missed.length === 0) lines.push("- None.");
  for (const m of s.missed) {
    const link = m.bookLink ? `[read the book](${m.bookLink})` : "(no book link in the README)";
    lines.push(`- Step ${String(m.step).padStart(2, "0")}, question ${m.number}, objective ${m.objective} - ${link}`);
  }
  if (s.warnings.length > 0) {
    lines.push("", "## Warnings", "");
    for (const w of s.warnings) lines.push(`- ${w}`);
  }
  return lines.join("\n") + "\n";
}

/** Reads steps 1 to 21 from the repo root: each step README's answer keys. */
function readKeys(repoRoot: string): AnswerKey[] {
  const keys: AnswerKey[] = [];
  for (const entry of readdirSync(repoRoot)) {
    const match = /^step-(\d{2})-/.exec(entry);
    if (!match) continue;
    const step = Number(match[1]);
    if (step < 1 || step > 21) continue;
    const readme = join(repoRoot, entry, "README.md");
    if (!existsSync(readme)) continue;
    keys.push(...parseReadmeAnswers(readFileSync(readme, "utf8"), step));
  }
  return keys;
}

// Runs the command line only when this file is executed (tsx src/score.ts),
// never when the tests import the functions above.
if (process.argv[1]?.endsWith("score.ts")) {
  const [answersPath = "../work/practice-answers.md", outPath = "../work/practice-scores.md", repoRootArg = ".."] = process.argv.slice(2);
  if (!existsSync(answersPath)) {
    console.error(`Answers file not found: ${answersPath}. Write your answers first, one line per step ("05: 1 B, 2 D").`);
    process.exit(1);
  }
  const repoRoot = resolve(repoRootArg);
  const answers = parseAnswersFile(readFileSync(answersPath, "utf8"));
  const keys = readKeys(repoRoot);
  if (keys.length === 0) {
    console.error(`No answer keys found under ${repoRoot}. Run from scorer/ or pass the repo root as the third argument.`);
    process.exit(1);
  }
  const report = renderReport(score(keys, answers));
  writeFileSync(outPath, report);
  console.log(`Wrote ${outPath} (${keys.length} questions from ${answers.size} answered steps).`);
}
