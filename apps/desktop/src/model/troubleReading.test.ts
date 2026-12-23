import { afterEach, describe, expect, it } from "vitest";
import { applyInjectedTexts } from "./injectedTexts.js";
import {
  READING_HEADING,
  READING_REPLY_CHARS,
  READING_REPORT_CHARS,
  readingIn,
  troubleReadingOf,
  troubleReadingPrompt,
  troubleReadingSection,
} from "./troubleReading.js";

afterEach(() => applyInjectedTexts({}));

describe("the reading of a report DevHub raised", () => {
  it("asks with the report's title and body, cut to its bound, no secret", () => {
    const prompt = troubleReadingPrompt({
      title: "DevHub の不具合",
      markdown: `token=ghp_${"a".repeat(30)} が出た\n${"x".repeat(READING_REPORT_CHARS)}`,
    });
    expect(prompt).toContain("# DevHub の不具合");
    expect(prompt).toContain("ツールは使わないでください");
    expect(prompt).not.toContain("ghp_");
    expect(prompt).toContain("[redacted]");
    expect(prompt.length).toBeLessThan(READING_REPORT_CHARS + 1_000);
  });

  it("takes the person's own question by its name (trouble_reading)", () => {
    applyInjectedTexts({ trouble_reading: "読んで: {REPORT}" });
    expect(troubleReadingPrompt({ title: "t", markdown: "m" })).toBe(
      "読んで: # t\n\nm",
    );
  });

  it("keeps an answer trimmed and cut; an empty one is none", () => {
    expect(troubleReadingOf("  \n ")).toBeUndefined();
    expect(troubleReadingOf(" 理由です。 ")).toBe("理由です。");
    expect(
      troubleReadingOf("あ".repeat(READING_REPLY_CHARS + 10)),
    ).toHaveLength(READING_REPLY_CHARS + 1);
  });

  it("adds the reading quoted, under a heading that names it a guess", () => {
    const section = troubleReadingSection("一行目\n\n二行目");
    expect(section).toContain(READING_HEADING);
    expect(section).toContain("確かめた事実ではありません");
    expect(section).toContain("> 一行目\n>\n> 二行目");
  });

  it("is found again in the report it was added to, and is nothing in one without it", () => {
    const section = troubleReadingSection("一行目");
    const report = `## 問題\nx${section}`;
    expect(report.endsWith(readingIn(report))).toBe(true);
    expect(readingIn(report)).toContain("> 一行目");
    expect(readingIn("## 問題\nx")).toBe("");
  });
});
