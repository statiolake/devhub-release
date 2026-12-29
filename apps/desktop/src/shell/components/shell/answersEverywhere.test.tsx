// @vitest-environment jsdom

/**
 * No surface lays out its own answers (`docs/design-language.md`, "The order
 * of answers"): each one that asks draws its row with `AnswerRow`, by role.
 * The source of each is checked for it, and the surfaces that take their
 * answers as data are drawn and their order read.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NoticeParts } from "../../toasts/NoticeParts";
import { ANSWER_COLUMN, ANSWER_ROW } from "./Answers";
import { Empty } from "./SurfaceState";

const SRC = join(__dirname, "..", "..", "..");
const source = (path: string) => readFileSync(join(SRC, path), "utf8");

/** Every surface that asks, and the row's class it must not draw itself. */
const ASKING: readonly (readonly [file: string, row?: string])[] = [
  ["shell/components/shell/Dialog.tsx", "mac-dialog-actions"],
  ["shell/conversation/RequestCard.tsx"],
  ["shell/conversation/Confirm.tsx"],
  ["shell/conversation/QueuedMessages.tsx", "conversation-pending-footer"],
  ["shell/agents/OrchestratorComposer.tsx", "orchestrator-options"],
  ["shell/agents/QuickReplies.tsx", "orchestrator-options"],
  ["shell/agents/OrchestratorSheet.tsx"],
  ["shell/toasts/NoticeParts.tsx", "toast-actions"],
  ["shell/components/shell/SurfaceState.tsx", "mac-empty-actions"],
  ["shell/pageHost/BrowserQuestion.tsx"],
  ["settings/Collection.tsx", "mac-empty-actions"],
  ["settings/TrustSection.tsx"],
];

afterEach(cleanup);

describe("the order of answers, everywhere DevHub asks", () => {
  it("is one order: in a row the default last and Cancel before it; in a column the default first and Cancel last", () => {
    expect(ANSWER_ROW).toEqual([
      "contribution",
      "destructive",
      "alternative",
      "cancel",
      "default",
    ]);
    expect(ANSWER_COLUMN).toEqual([
      "default",
      "alternative",
      "destructive",
      "cancel",
      "contribution",
    ]);
  });

  for (const [file, row] of ASKING)
    it(`${file} draws its answers with the one row`, () => {
      const text = source(file);
      expect(text).toMatch(/<AnswerRow\b/u);
      // Its row's class is on `AnswerRow`, never on an element of its own.
      if (row !== undefined)
        expect(text).not.toMatch(
          new RegExp(
            `<(div|span|footer)[^>]*className="[^"]*\\b${row}\\b`,
            "u",
          ),
        );
    });

  it("only `AnswerRow` draws the row's own class", () => {
    for (const [file] of ASKING)
      expect(source(file), file).not.toContain('"mac-answers');
  });

  it("a notice's own answer is last, what comes with it before", () => {
    render(
      <NoticeParts
        notice={{
          level: "error",
          summary: "保存できませんでした。",
          actions: [
            { label: "詳細をコピー", copies: true },
            { label: "再試行" },
          ],
        }}
        end={null}
        onAct={() => undefined}
      />,
    );
    expect(screen.getAllByRole("button").map((one) => one.textContent)).toEqual(
      ["詳細をコピー", "再試行"],
    );
    expect(document.querySelector(".mac-answers.toast-actions")).not.toBeNull();
  });

  it("an empty state's answers: the primary last, the one quiet one before it, nothing more", () => {
    render(
      <Empty
        title="ターミナルが終了しました"
        actions={{
          primary: { label: "再起動", run: () => undefined },
          quiet: { label: "閉じる", run: () => undefined },
        }}
      />,
    );
    expect(
      screen
        .getAllByRole("button")
        .map((one) => [one.textContent, one.dataset.kind]),
    ).toEqual([
      ["閉じる", "quiet"],
      ["再起動", "primary"],
    ]);
  });
});
