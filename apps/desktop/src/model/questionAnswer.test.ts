import { ok, refused } from "./result.js";
import { aQuestion } from "./conversation.testKit.js";
import { describe, expect, it } from "vitest";
import type { Question } from "./conversation.js";
import { givenTo, questionsAnswer } from "./questionAnswer.js";

const one: Question = aQuestion({
  id: "db",
  header: "Database",
  text: "Which database?",
  options: ["SQLite", "Postgres"].map((label) => ({
    label,
    description: "",
    preview: undefined,
  })),
  allowsOther: true,
});
const many: Question = { ...one, id: "features", multiSelect: true };
const closed: Question = { ...one, id: "ci", allowsOther: false };

describe("the answer to questions", () => {
  it("has no entry for a question left unanswered, nor for blank words or nothing ticked", () => {
    const made = questionsAnswer(
      [one, many, closed],
      {
        db: { chosen: [], written: "  " },
        features: { chosen: [], written: undefined },
        ci: { chosen: ["SQLite"], written: undefined },
      },
      "by Coordinator",
    );
    expect(made).toEqual(
      ok({
        answer: {
          kind: "answers",
          values: { ci: "SQLite" },
          notes: { ci: "by Coordinator" },
        },
        unanswered: [one, many],
      }),
    );
  });

  it("puts the options first and the words after them where several are taken", () => {
    expect(
      questionsAnswer([many], {
        features: { chosen: ["Postgres", "SQLite", "Postgres"], written: "x " },
      }),
    ).toMatchObject(
      ok({ answer: { values: { features: ["Postgres", "SQLite", "x"] } } }),
    );
  });

  it("says which pick is no answer, and why", () => {
    expect(
      questionsAnswer([one], { db: { chosen: ["SQLite"], written: "x" } }),
    ).toEqual(refused({ question: one, problem: "several" }));
    expect(
      questionsAnswer([closed], { ci: { chosen: [], written: "x" } }),
    ).toEqual(refused({ question: closed, problem: "words" }));
  });

  it("is read back as a list, empty for one unanswered", () => {
    expect(givenTo("db", { db: "x" })).toEqual(["x"]);
    expect(givenTo("db", { db: ["x", "y"] })).toEqual(["x", "y"]);
    expect(givenTo("db", {})).toEqual([]);
  });
});
