// @vitest-environment jsdom

/**
 * A program's question in the quick pick: the heading band is the question
 * itself, an input is the field alone, and nothing under the list but what
 * the keyboard already does.
 */

import { aWorkspaceId, anAgentProfileId } from "../../model/ids.testKit";
import { sessionId } from "../../model/ids";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PAGE_KINDS } from "../../model/pageKinds";
import { QuickPick } from "./QuickPick";
import type { EditorSearchEventWire } from "../../ipc/editorFiles";
import type { ShellBridge } from "../../ipc/contract";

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

  it("draws each kind of row with a glyph of its own", () => {
    const looks = [...PAGE_KINDS, "fileTree"] as const;
    render(
      <QuickPick
        request={{
          title: "Editor",
          question: "",
          rows: looks.map((of) => ({ of, label: of })),
        }}
        onDismiss={() => {}}
      />,
    );
    const drawn = screen
      .getAllByRole("option")
      .map((row) => row.querySelector("svg")?.innerHTML);
    expect(drawn).not.toContain(undefined);
    expect(new Set(drawn).size).toBe(looks.length);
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

describe("a confirmation", () => {
  const closing = {
    title: "alpha: ペーンを閉じる",
    question: "「%2」を閉じますか？",
    facts: {
      more: [{ label: "止まるもの", values: ["「%2」: 実行中の vim"] }],
    },
    rows: [
      { label: "閉じる", english: "Close", destroys: true as const },
      { label: "キャンセル", english: "Cancel", refuses: true as const },
    ],
  };

  it("is a dialog: no list, no filter, no English line, the refusing row its Cancel", () => {
    render(<QuickPick request={closing} onDismiss={vi.fn()} />);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveAccessibleName("「%2」を閉じますか？");
    expect(dialog).toHaveTextContent("「%2」: 実行中の vim");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/Close|Cancel/u)).toBeNull();
    expect(screen.getByRole("button", { name: "閉じる" })).toBeVisible();
    expect(screen.getByRole("button", { name: "キャンセル" })).toBeVisible();
  });

  it("answers with the refusing row on Return, where the answer destroys, and on Escape", () => {
    for (const key of ["Enter", "Escape"]) {
      const onDismiss = vi.fn();
      const view = render(
        <QuickPick request={closing} onDismiss={onDismiss} />,
      );
      fireEvent.keyDown(screen.getByRole("alertdialog"), { key });
      expect(onDismiss).toHaveBeenCalledWith(1);
      view.unmount();
    }
  });

  it("answers with the other row when its button is pressed, whichever row comes first", () => {
    const onDismiss = vi.fn();
    render(
      <QuickPick
        request={{ ...closing, rows: [closing.rows[1]!, closing.rows[0]!] }}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onDismiss).toHaveBeenCalledWith(1);
  });

  it("with a second way on: Return refuses, and its own button takes it", () => {
    const beside = {
      ...closing,
      rows: [
        { label: "保存して閉じる", alternative: true as const },
        ...closing.rows,
      ],
    };
    const onDismiss = vi.fn();
    render(<QuickPick request={beside} onDismiss={onDismiss} />);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledWith(2);
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveAttribute(
      "data-kind",
      "primary",
    );
  });

  it("with a way on that keeps everything: Return takes it, Escape none", () => {
    const three = {
      ...closing,
      rows: [
        { label: "保存して閉じる", english: "Save and Close" },
        ...closing.rows,
      ],
    };
    for (const [key, row] of [
      ["Enter", 0],
      ["Escape", 2],
    ] as const) {
      const onDismiss = vi.fn();
      const view = render(<QuickPick request={three} onDismiss={onDismiss} />);
      expect(
        screen.getAllByRole("button").map((one) => one.textContent),
      ).toEqual(["閉じる", "キャンセル", "保存して閉じる"]);
      fireEvent.keyDown(screen.getByRole("alertdialog"), { key });
      expect(onDismiss).toHaveBeenCalledWith(row);
      view.unmount();
    }
  });

  it("takes Return for an answer that destroys nothing", () => {
    const onDismiss = vi.fn();
    render(
      <QuickPick
        request={{
          title: "Editor",
          question: "開きますか",
          rows: [{ label: "開く" }, { label: "開かない", refuses: true }],
        }}
        onDismiss={onDismiss}
      />,
    );
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledWith(0);
  });

  it("stays a list with three rows, or with none that refuses", () => {
    render(
      <QuickPick
        request={{
          title: "t",
          question: "q",
          rows: [{ label: "a" }, { label: "b" }, { label: "c", refuses: true }],
        }}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole("listbox")).toBeVisible();
  });
});

describe("its preview column", () => {
  const session = {
    place: { kind: "local" as const, path: "/w/api" },
    profileId: anAgentProfileId("claude"),
    cli: "Claude",
    session: sessionId("s-1"),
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

  it("has what a row says on its one line, with no English drawn, so the list keeps its rows' height", () => {
    render(
      <QuickPick
        request={{
          title: "t",
          question: "q",
          rows: [
            { label: "新しいターミナル", english: "New Terminal" },
            {
              label: "直す",
              detail: "Claude · main",
              session: { ...session, updatedAt: Date.now() },
            },
            { label: "新しいエージェント: Codex", detail: "見つからない" },
            { label: "以前のセッション", unavailable: "読み込めませんでした" },
          ],
          sessionPreview: true,
        }}
        onDismiss={() => {}}
      />,
    );
    // Only why a row cannot be chosen is under it, and only its row grows.
    expect(
      screen
        .getAllByRole("option")
        .map((row) => row.hasAttribute("data-lines")),
    ).toEqual([false, false, false, true]);
    expect(screen.queryByText("New Terminal")).toBeNull();
    expect(document.querySelector(".picker-description")).toHaveTextContent(
      "Claude · main",
    );
    expect(document.querySelector(".mac-list-accessory")).not.toBeNull();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "termi" },
    });
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("lists a session that is found by what is said beside its name too", () => {
    render(
      <QuickPick
        request={{
          title: "t",
          question: "q",
          rows: [
            { label: "新しいターミナル", detail: "zsh" },
            { label: "Claude 2", detail: "直す · Claude · main", session },
          ],
        }}
        onDismiss={() => {}}
      />,
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "直す" },
    });
    expect(screen.getByRole("option")).toHaveTextContent("Claude 2");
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

describe("a question that offers a Workspace's files", () => {
  it("lists them beneath its rows once a letter is typed, and answers with the path taken", async () => {
    let tell: (event: EditorSearchEventWire) => void = () => undefined;
    const listWorkspaceFiles = vi.fn((_workspaceId: string, _id: number) =>
      Promise.resolve(),
    );
    const stopWorkspaceFiles = vi.fn(() => Promise.resolve());
    const bridge: Partial<ShellBridge> = {
      listWorkspaceFiles,
      stopWorkspaceFiles,
      onWorkspaceFiles: (listener) => {
        tell = listener;
        return () => undefined;
      },
    };
    window.devhub = bridge;
    const onDismiss = vi.fn();
    const { unmount } = render(
      <QuickPick
        request={{
          title: "t",
          question: "q",
          rows: [{ label: "新しいターミナル", english: "New Terminal" }],
          files: { workspaceId: aWorkspaceId("w1") },
        }}
        onDismiss={onDismiss}
      />,
    );
    const type = (value: string) =>
      fireEvent.change(screen.getByRole("textbox"), { target: { value } });
    const shown = () =>
      screen.queryAllByRole("option").map((row) => row.dataset.id);
    expect(listWorkspaceFiles).not.toHaveBeenCalled();
    type("term");
    await waitFor(() => {
      expect(listWorkspaceFiles).toHaveBeenCalledTimes(1);
    });
    const [workspaceId, id] = listWorkspaceFiles.mock.calls[0]!;
    expect(workspaceId).toBe("w1");
    act(() => {
      tell({ id, kind: "files", paths: ["src/term.ts", "README.md"] });
      tell({ id, kind: "done", count: 2, capped: false });
    });
    expect(shown()).toEqual(["0", "f:src/term.ts"]);
    type("");
    expect(shown()).toEqual(["0"]);
    type("term.ts");
    fireEvent.keyDown(sheet(), { key: "Enter" });
    expect(onDismiss).toHaveBeenCalledWith("src/term.ts");
    expect(listWorkspaceFiles).toHaveBeenCalledTimes(1);
    unmount();
    expect(stopWorkspaceFiles).toHaveBeenCalledWith(id);
  });
});
