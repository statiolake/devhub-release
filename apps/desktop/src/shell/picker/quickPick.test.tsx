// @vitest-environment jsdom

/**
 * A program's question in the quick pick: the heading band is the question
 * itself, an input is the field alone, and nothing under the list but what
 * the keyboard already does.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { QuickPick } from "./QuickPick";

beforeAll(() => {
  // jsdom lays nothing out; keeping a row in view is not this file's subject.
  Element.prototype.scrollIntoView = () => {};
});

afterEach(cleanup);

function sheet() {
  return screen.getByRole("dialog");
}

describe("a choice", () => {
  it("is headed by its question, not by who asks, with no button under the list", () => {
    const onDismiss = vi.fn();
    render(
      <QuickPick
        request={{
          title: "Editor",
          question: "ブランチを選ぶ",
          rows: [{ label: "main" }, { label: "release/2.4" }],
        }}
        onDismiss={onDismiss}
      />,
    );
    expect(sheet()).toHaveAccessibleName("ブランチを選ぶ");
    expect(screen.getByRole("heading")).toHaveTextContent("ブランチを選ぶ");
    expect(screen.queryByText("Editor")).toBeNull();
    expect(document.querySelector(".picker-question")).toBeNull();
    expect(document.querySelector(".picker-footer")).toBeNull();
    expect(screen.queryByRole("button", { name: "キャンセル" })).toBeNull();
    fireEvent.keyDown(sheet(), { key: "ArrowDown" });
    fireEvent.keyDown(sheet(), { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it("is headed by its first line, with the later lines whole under the heading", () => {
    render(
      <QuickPick
        request={{
          title: "Scratch: 分割",
          question:
            "「zsh · w」の下に開くもの\n閉じると、このペーンのプログラムは終了します。",
          rows: [{ label: "ターミナル" }],
        }}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("heading")).toHaveTextContent(
      /^「zsh · w」の下に開くもの$/,
    );
    expect(document.querySelector(".picker-question")).toHaveTextContent(
      "閉じると、このペーンのプログラムは終了します。",
    );
    expect(sheet()).toHaveAccessibleDescription(
      "閉じると、このペーンのプログラムは終了します。",
    );
  });

  it("is headed by who asks only when the program asked nothing in words", () => {
    render(
      <QuickPick
        request={{ title: "Editor", question: "", rows: [{ label: "a" }] }}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("heading")).toHaveTextContent("Editor");
  });
});

describe("a line to type", () => {
  it("is the field alone, and Return answers with what is in it", () => {
    const onDismiss = vi.fn();
    render(
      <QuickPick
        request={{
          title: "Editor",
          question: "新しい名前",
          rows: [],
          input: { default: "describe" },
        }}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.queryByText("Use what is typed")).toBeNull();
    const field = screen.getByRole("textbox", { name: "新しい名前" });
    expect(field).toHaveValue("describe");
    fireEvent.change(field, { target: { value: "describe2" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledWith("describe2");
    // Answered: a second Return asks nothing more.
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("is cancelled by Escape, with nothing", () => {
    const onDismiss = vi.fn();
    render(
      <QuickPick
        request={{
          title: "Editor",
          question: "Name",
          rows: [],
          input: { default: "" },
        }}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledWith();
  });
});

describe("its preview column (#320)", () => {
  const session = {
    place: { kind: "local" as const, path: "/w/api" },
    profileId: "claude",
    cli: "Claude",
    session: "s-1",
    cwd: "/w/api",
  };

  it("is there from the first frame where the asker declares it, before any row with a session has come", () => {
    render(
      <QuickPick
        request={{
          title: "Scratch: 分割",
          question: "開くもの",
          rows: [{ label: "新しいターミナル" }],
          sessionPreview: true,
        }}
        onDismiss={() => {}}
      />,
    );
    expect(document.querySelector(".picker.has-preview")).not.toBeNull();
    expect(document.querySelector(".picker-aside")).not.toBeNull();
  });

  it("is never there where the asker does not declare it, even for a row that carries a session", () => {
    render(
      <QuickPick
        request={{
          title: "Scratch: 分割",
          question: "開くもの",
          rows: [{ label: "エージェントを再開", session }],
        }}
        onDismiss={() => {}}
      />,
    );
    expect(document.querySelector(".picker.has-preview")).toBeNull();
    expect(document.querySelector(".picker-aside")).toBeNull();
  });
});
