/**
 * What the CLI reports beside the conversation is one quiet line, by one rule
 * on the notice's level and not one per event: the page cannot lay anything
 * out in a test, so the rule is read from the stylesheet itself.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(
  fileURLToPath(new URL("./conversation.css", import.meta.url)),
  "utf8",
);

/** The declarations of the rule whose selector list starts with exactly `selector`. */
function declarations(selector: string): Readonly<Record<string, string>> {
  const rules = [...CSS.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, head]) => {
    const list = head!
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, " ")
      .trim();
    return list === selector || list.startsWith(`${selector}, `);
  });
  expect(rules, `one rule for ${selector}`).toHaveLength(1);
  return Object.fromEntries(
    rules[0]![2]!
      .split(";")
      .map((each) => each.split(":").map((part) => part.trim()))
      .filter(([property]) => property)
      .map(([property, ...value]) => [property, value.join(":")]),
  );
}

describe("an information notice", () => {
  it("is a quiet line: no box, the quiet ink, a size under a tool row", () => {
    expect(declarations('.conversation-notice[data-level="info"]')).toEqual({
      color: "var(--secondary)",
      "font-size": "var(--text-small)",
      "line-height": "var(--leading-tight)",
    });
    // A tool row's title is the row's own size: the body's.
    expect(declarations(".conversation-tool-title")).not.toHaveProperty(
      "font-size",
    );
  });

  it("sits close to what comes before it", () => {
    expect(
      declarations(
        '.conversation-entry + .conversation-entry:has(> .conversation-notice[data-level="info"])',
      ),
    ).toEqual({ "margin-top": "var(--space-1)" });
  });

  it("marks warnings and errors with their severity, and gives no notice a ground", () => {
    expect(declarations(".conversation-notice")).not.toHaveProperty(
      "background",
    );
    // The mark is the severity's own (`mac-severity`): no rule colours it.
    expect(CSS).not.toMatch(
      /\.conversation-notice\[data-level="(?:warning|error)"\]/u,
    );
  });
});
