// @vitest-environment jsdom

/**
 * DevHub's own question about a secret, as a card in the asking Agent's
 * conversation: its rows are the answers, what is typed goes with the
 * answer and nowhere else, and a refusal takes nothing typed.
 */

import type { CredentialAnswer } from "../../ipc/secretQuestions";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CredentialQuestionWire } from "../../ipc/appShell";
import {
  FocusComposerProvider,
  RequestHandoverProvider,
} from "./ConversationContext";
import {
  CredentialQuestionList,
  CredentialQuestions,
} from "./CredentialQuestionCard";

afterEach(cleanup);

function draw(questions: readonly CredentialQuestionWire[]) {
  const answers: [string, CredentialAnswer][] = [];
  const focusComposer = vi.fn();
  const write = vi.fn(() => true);
  render(
    <FocusComposerProvider value={focusComposer}>
      <RequestHandoverProvider
        value={{
          surface: () => null,
          letGo: () => undefined,
          take: () => false,
          early: () => false,
          release: () => undefined,
          has: (card) => card.contains(document.activeElement),
          pointed: () => false,
          write,
        }}
      >
        <CredentialQuestions.Provider
          value={{
            questions,
            answer: (id, answer) => {
              answers.push([id, answer]);
              return Promise.resolve();
            },
            reportFailure: () => undefined,
          }}
        >
          <CredentialQuestionList />
        </CredentialQuestions.Provider>
      </RequestHandoverProvider>
    </FocusComposerProvider>,
  );
  return { answers, focusComposer, write };
}

const APPROVE: CredentialQuestionWire = {
  id: "q1",
  title: "SSH の鍵での署名",
  question:
    "alice の ssh が鍵を使おうとしています。\nホスト: build.example.com",
  rows: [
    { word: "1", label: "今回だけ使わせる" },
    { word: "2", label: "DevHub を終えるまで使わせる" },
    { word: "deny", label: "使わせない", refuses: true },
  ],
};

const PASSWORD: CredentialQuestionWire = {
  id: "q2",
  title: "SSH のパスワード",
  question: "build.example.com がパスワードを求めています。",
  rows: [
    { word: "1", label: "送る" },
    { word: "deny", label: "やめる", refuses: true },
  ],
  input: { row: "1", label: "パスワード", remember: "DevHub に覚えさせる" },
};

describe("a question about a secret, in the conversation", () => {
  it("draws nothing when none stands", () => {
    draw([]);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("is answered by a row's button, or its number, each card its own", () => {
    const { answers } = draw([APPROVE, { ...APPROVE, id: "l3" }]);
    const cards = screen.getAllByRole("group", {
      name: "DevHub が回答を待っている",
    });
    expect(cards).toHaveLength(2);
    fireEvent.click(cards[0]!.querySelector('[data-digit="3"]') as HTMLElement);
    fireEvent.keyDown(cards[1]!, { key: "2" });
    expect(answers).toEqual([
      ["q1", { word: "deny" }],
      ["l3", { word: "2" }],
    ]);
  });

  it("leaves the keyboard it had with the composer once answered", () => {
    const { write } = draw([APPROVE]);
    const button = screen.getByRole("button", { name: "使わせない" });
    button.focus();
    fireEvent.click(button);
    expect(write).toHaveBeenCalledOnce();
  });

  it("takes what is typed with the first answer, masked, and never with the refusal", () => {
    const { answers } = draw([PASSWORD]);
    const field = screen.getByLabelText("パスワード");
    expect(field).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "送る" })).toBeDisabled();
    fireEvent.change(field, { target: { value: "typed-for-tests" } });
    // A number typed in the field is the password's, not an answer.
    fireEvent.keyDown(field, { key: "1" });
    expect(answers).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(answers).toEqual([["q2", { word: "deny" }]]);
    expect(document.body.textContent).not.toContain("typed-for-tests");
  });

  it("answers with Return in the field, with the checkbox's choice", () => {
    const { answers } = draw([PASSWORD]);
    const field = screen.getByLabelText("パスワード");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(answers).toEqual([]);
    fireEvent.change(field, { target: { value: "typed-for-tests" } });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "DevHub に覚えさせる" }),
    );
    fireEvent.keyDown(field, { key: "Enter" });
    expect(answers).toEqual([
      ["q2", { word: "1", text: "typed-for-tests", remember: true }],
    ]);
  });

  it("gives the keyboard back to the composer on Escape", () => {
    const { focusComposer } = draw([APPROVE]);
    fireEvent.keyDown(screen.getByRole("group"), { key: "Escape" });
    expect(focusComposer).toHaveBeenCalledTimes(1);
  });
});
