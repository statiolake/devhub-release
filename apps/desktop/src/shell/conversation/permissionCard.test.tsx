// @vitest-environment jsdom

/**
 * A permission request on the card: a known tool says what the call is for
 * and exactly what it acts on, an unknown one shows its input, and one
 * answer — the first — is the filled primary.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  requestId,
  type ConversationEvent,
  type JsonValue,
} from "../../model/conversation";
import { draw, installResizeObserver } from "./surfaceTestKit";
import {
  ALLOW_DENY,
  opened,
  toolRequest,
  transcriptOf,
} from "./transcriptFixtures";
import { knownToolRequest } from "./toolRequest";
import { submitKeys } from "../../editor/page/personKeymap";
import { hostPlatform } from "../../model/keyNotation";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

beforeAll(installResizeObserver);

afterEach(cleanup);

function asking(tool: string, input: JsonValue, title = `${tool}: x`) {
  return transcriptOf([
    opened({
      id: requestId("p1"),
      entry: undefined,
      subject: { kind: "tool", tool, title, input, reason: undefined },
      choices: ALLOW_DENY,
    }),
  ]);
}

function card(): HTMLElement {
  return screen.getByRole("group", {
    name: "エージェントが回答を待っている",
  });
}

describe("a known tool's request", () => {
  it("is headed by the call's description, the command once in a block, and no JSON", () => {
    draw(
      asking("Bash", {
        command: "rm -rf build && pnpm run migrate --env staging",
        description: "Clean the build and run the staging migration",
      }),
    );
    expect(
      card().querySelector(".conversation-request-heading"),
    ).toHaveTextContent("Clean the build and run the staging migration");
    const blocks = card().querySelectorAll(".conversation-request-command");
    expect([...blocks].map((block) => block.textContent)).toEqual([
      "rm -rf build && pnpm run migrate --env staging",
    ]);
    expect(card().querySelector(".conversation-json")).toBeNull();
    expect(card().querySelector(".conversation-request-title")).toBeNull();
  });

  it.each([
    ["Bash", { command: "ls" }, "コマンドを実行", "ls"],
    ["Read", { file_path: "/w/a.ts" }, "ファイルを読む", "/w/a.ts"],
    [
      "Edit",
      { file_path: "/w/a.ts", old_string: "a", new_string: "b" },
      "ファイルを編集",
      "/w/a.ts",
    ],
    [
      "Write",
      { file_path: "/w/b.ts", content: "x" },
      "ファイルを書き込む",
      "/w/b.ts",
    ],
    [
      "WebFetch",
      { url: "https://example.com", prompt: "the title" },
      "Web ページを取得",
      "https://example.com",
    ],
    ["WebSearch", { query: "devhub" }, "Web を検索", "devhub"],
    ["Glob", { pattern: "**/*.ts" }, "ファイルを探す", "**/*.ts"],
    ["Grep", { pattern: "TODO", path: "src" }, "ファイルの内容を検索", "TODO"],
  ] as const)(
    "reads %s as what it does and its target",
    (tool, input, heading, target) => {
      expect(knownToolRequest(tool, input)).toMatchObject({ heading, target });
    },
  );

  it("says what else changes the call, a line each", () => {
    expect(
      knownToolRequest("Read", { file_path: "/a", offset: 10, limit: 5 })
        ?.notes,
    ).toEqual([{ text: "10–14 行目" }]);
    expect(
      knownToolRequest("Bash", {
        command: "make",
        dangerouslyDisableSandbox: true,
      })?.notes,
    ).toEqual([{ text: "サンドボックスの外", warning: true }]);
    expect(
      knownToolRequest("Grep", { pattern: "x", path: "src" })?.notes,
    ).toEqual([{ text: "場所: src" }]);
  });

  it("is drawn as its input when the shape is not the known one", () => {
    // A key the tool is not known to take: nothing the call carries is hidden.
    expect(
      knownToolRequest("Bash", { command: "ls", surprise: true }),
    ).toBeUndefined();
    // The target missing, or not text.
    expect(knownToolRequest("Read", { path: "/a" })).toBeUndefined();
    expect(knownToolRequest("Bash", { command: ["ls"] })).toBeUndefined();
    // A tool DevHub does not know, and a name that only looks like a key.
    expect(knownToolRequest("mcp__x__y", { command: "ls" })).toBeUndefined();
    expect(knownToolRequest("toString", { command: "ls" })).toBeUndefined();
  });
});

describe("a file tool's request", () => {
  const rows = () =>
    [...card().querySelectorAll(".conversation-diff-line")].map((row) => [
      row.getAttribute("data-line"),
      row.querySelector(".conversation-diff-text")?.textContent,
    ]);

  it("draws an Edit as the lines it changes, with their context, not as JSON", () => {
    draw(
      asking("Edit", {
        file_path: "/w/calc.py",
        old_string: "def add(",
        new_string: "def mul(a, b):\n    return a * b\n\ndef add(",
      }),
    );
    expect(card().querySelector(".conversation-json")).toBeNull();
    expect(card().querySelector(".conversation-diff-path")).toHaveTextContent(
      "calc.py",
    );
    expect(rows()).toEqual([
      ["add", "+def mul(a, b):"],
      ["add", "+    return a * b"],
      ["add", "+"],
      ["context", " def add("],
    ]);
  });

  it("draws a Write as its content, a final line end starting no line", () => {
    draw(asking("Write", { file_path: "/w/t.py", content: "a\nb\n" }));
    expect(rows()).toEqual([
      ["add", "+a"],
      ["add", "+b"],
    ]);
  });

  it("draws each of a MultiEdit's changes", () => {
    draw(
      asking("MultiEdit", {
        file_path: "/w/y.ts",
        edits: [
          { old_string: "one", new_string: "1" },
          { old_string: "two", new_string: "2" },
        ],
      }),
    );
    expect(rows().map(([, text]) => text)).toEqual([
      "-one",
      "+1",
      "",
      "-two",
      "+2",
    ]);
  });
});

describe("an unknown tool's request", () => {
  it("shows its title and its input as JSON", () => {
    draw(asking("mcp__db__query", { sql: "select 1" }, "db · query: select 1"));
    expect(
      card().querySelector(".conversation-request-title"),
    ).toHaveTextContent("db · query: select 1");
    expect(card().querySelector(".conversation-json")).toHaveTextContent(
      "select 1",
    );
  });
});

describe("the answers", () => {
  it("fill only the first, the one Return presses", async () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    const buttons = [
      ...card().querySelectorAll<HTMLButtonElement>(
        ".conversation-request-choice",
      ),
    ];
    expect(
      buttons.map((button) => button.getAttribute("data-kind") === "primary"),
    ).toEqual([true, false, false]);
    fireEvent.keyDown(card(), { key: "Enter" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "allow-once",
        text: undefined,
      }),
    );
  });

  it("still answer by number", async () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    fireEvent.keyDown(card(), { key: "2" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "always",
        text: undefined,
      }),
    );
  });
});

describe("the keyboard after an answer", () => {
  const closed = (id: string): ConversationEvent => ({
    type: "request-closed",
    request: requestId(id),
  });
  const cardOf = (id: string) =>
    document.querySelector<HTMLElement>(`[data-request-id="${id}"]`);

  it("goes to the next card waiting, so 1 answers it too", async () => {
    const one = opened(toolRequest("p1", undefined));
    const two = opened(toolRequest("p2", undefined));
    const { actions, redraw } = draw(transcriptOf([one, two]));
    cardOf("p1")?.focus();
    redraw(transcriptOf([one, two, closed("p1")]));
    expect(document.activeElement).toBe(cardOf("p2"));
    fireEvent.keyDown(document.activeElement!, { key: "1" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p2", {
        kind: "choice",
        choiceId: "allow-once",
        text: undefined,
      }),
    );
  });

  it("goes to the next card drawn when none was waiting, unless it was put elsewhere", () => {
    const one = opened(toolRequest("p1", undefined));
    const { redraw } = draw(transcriptOf([one]));
    cardOf("p1")?.focus();
    redraw(transcriptOf([one, closed("p1")]));
    const two = opened(toolRequest("p2", undefined));
    redraw(transcriptOf([one, closed("p1"), two]));
    expect(document.activeElement).toBe(cardOf("p2"));

    cardOf("p2")?.focus();
    redraw(transcriptOf([one, closed("p1"), two, closed("p2")]));
    screen.getByRole("textbox", { name: /メッセージ/u }).focus();
    const three = opened(toolRequest("p3", undefined));
    redraw(transcriptOf([one, closed("p1"), two, closed("p2"), three]));
    expect(document.activeElement).not.toBe(cardOf("p3"));
  });

  it("is not taken by a card when no card had it", () => {
    const { redraw } = draw(transcriptOf([]));
    redraw(transcriptOf([opened(toolRequest("p1", undefined))]));
    expect(document.activeElement).not.toBe(cardOf("p1"));
  });

  it("answers a Deny reason with ⌘Return, Return being a new line", async () => {
    const { actions } = draw(asking("Bash", { command: "ls" }));
    fireEvent.click(screen.getByRole("button", { name: /Deny/u }));
    const reason = screen.getByRole("textbox", { name: "Deny" });
    fireEvent.change(reason, { target: { value: "not now" } });
    fireEvent.keyDown(reason, { key: "Enter" });
    expect(actions.answer).not.toHaveBeenCalled();
    // The key that answers is in the button's tooltip, not on its face.
    const answer = card().querySelector('[aria-keyshortcuts="Meta+Enter"]')!;
    expect(answer).toHaveTextContent(/^Deny$/u);
    expect(answer).toHaveAttribute("title", `Deny (${submitKeys()})`);
    fireEvent.keyDown(reason, { key: "Enter", ...SUBMIT });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("p1", {
        kind: "choice",
        choiceId: "deny",
        text: "not now",
      }),
    );
  });
});
