import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAnswerLine, parseAnswersFile, parseReadmeAnswers, renderReport, score } from "../src/score";

const fixture = (name: string) => readFileSync(join("test", "fixtures", name), "utf8");

describe("parseAnswerLine", () => {
  it("reads a right answer, a wrong one and a missing one", () => {
    const { step, answers } = parseAnswerLine("01: 1 B, 2 C", 1);
    expect(step).toBe(1);
    expect(answers.get(1)).toBe("B");
    expect(answers.get(2)).toBe("C");
    expect(answers.has(3)).toBe(false);
  });

  it("accepts lowercase letters and an empty line", () => {
    expect(parseAnswerLine("07: 1 a", 2).answers.get(1)).toBe("A");
    expect(parseAnswerLine("07:", 2).answers.size).toBe(0);
  });

  it("rejects a letter outside A to D, naming the line", () => {
    expect(() => parseAnswerLine("01: 1 E", 4)).toThrow(/Line 4/);
    expect(() => parseAnswerLine("01: 1 E", 4)).toThrow(/A|B|C|D|Invalid option/);
  });

  it("rejects a number outside 1 to 10, naming the line", () => {
    expect(() => parseAnswerLine("01: 11 A", 5)).toThrow(/Line 5/);
    expect(() => parseAnswerLine("01: 0 A", 5)).toThrow(/Line 5/);
  });

  it("rejects a malformed line and a repeated question", () => {
    expect(() => parseAnswerLine("just text", 6)).toThrow(/Line 6/);
    expect(() => parseAnswerLine("01: 1 B, 1 C", 7)).toThrow(/twice/);
  });
});

describe("parseAnswersFile", () => {
  it("skips blank lines and comments, and rejects a repeated step", () => {
    const map = parseAnswersFile("# answers\n\n01: 1 B\n02: 3 D\n");
    expect(map.get(1)?.get(1)).toBe("B");
    expect(map.get(2)?.get(3)).toBe("D");
    expect(() => parseAnswersFile("01: 1 B\n01: 2 C")).toThrow(/twice/);
  });
});

describe("parseReadmeAnswers", () => {
  it("reads the keys from a README's Answers section", () => {
    const keys = parseReadmeAnswers(fixture("README.md"), 1);
    expect(keys.map((k) => `${k.number}${k.letter}`)).toEqual(["1B", "2D", "3A"]);
    expect(keys[0]).toMatchObject({ domain: 8, objective: "8.1", bookLink: "https://example.test/17-3" });
    expect(keys[2]).toMatchObject({ domain: 7, domainName: "Security and Safety" });
  });

  it("returns nothing when the README has no Answers section", () => {
    expect(parseReadmeAnswers("# nothing here", 1)).toEqual([]);
  });
});

describe("score and the report", () => {
  const keys = parseReadmeAnswers(fixture("README.md"), 1);
  const answers = parseAnswersFile(fixture("practice-answers.md"));
  const result = score(keys, answers);

  it("counts right, wrong and unanswered", () => {
    expect(result.steps[0]).toEqual({ step: 1, answered: 2, right: 1, total: 3 });
    expect(result.missed).toEqual([{ step: 1, number: 2, objective: "6.3", bookLink: "https://example.test/16-4" }]);
  });

  it("groups by domain and objective", () => {
    const domain8 = result.domains.find((d) => d.domain === 8);
    expect(domain8).toMatchObject({ answered: 1, right: 1, weight: "10%" });
    const domain6 = result.domains.find((d) => d.domain === 6);
    expect(domain6).toMatchObject({ answered: 1, right: 0 });
    expect(result.objectives.find((o) => o.objective === "8.1")).toMatchObject({ answered: 1, right: 1 });
  });

  it("warns about an answer with no matching question", () => {
    const withExtra = score(keys, parseAnswersFile("01: 9 A"));
    expect(withExtra.warnings[0]).toMatch(/Step 1: answer 9/);
  });

  it("renders the tables and never the question text", () => {
    const report = renderReport(result);
    expect(report).toContain("| 01 | 2/3 | 1 | 50% |");
    expect(report).toContain("| 8. Tools and MCP | 10% | 1 | 1 | 100% |");
    expect(report).toContain("Step 01, question 2, objective 6.3");
    expect(report).not.toContain("made-up question");
  });
});
