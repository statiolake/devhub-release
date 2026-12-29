// @vitest-environment jsdom

/**
 * The dialog: what is asked that is not a choice from a list. Return takes
 * the default button, and where an answer destroys something the default
 * is the safe one; the default button is the last.
 */

import { COMMAND_HELD } from "../../../model/keyPress.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, type DialogProps } from "./Dialog";
import { isTestSupport } from "../../../model/testSupport.testKit";
import { Refusal } from "../../../model/refusal";
import { readSheet } from "../../../../test/sheet";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */

afterEach(() => {
  cleanup();
});

function ask(overrides: Partial<DialogProps> = {}) {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  render(
    <Dialog
      title="Stop “api”?"
      question="This stops the Agent runtime."
      answers={{ destructive: { id: "stop", label: "エージェントを閉じる" } }}
      onChoose={onChoose}
      onCancel={onCancel}
      {...overrides}
    />,
  );
  return { onChoose, onCancel };
}

const names = () => screen.getAllByRole("button").map((one) => one.textContent);

/**
 * The order of answers is the primitive's (`Answers.tsx`,
 * `docs/design-language.md`, "The order of answers"): a caller names roles,
 * and whatever order it names them in, the buttons stand the same.
 */
describe("the order of a dialog's answers, by role", () => {
  const go = { id: "go", label: "進む" };
  const other = { id: "other", label: "別の進み方" };
  const destroy = { id: "destroy", label: "削除" };
  const roles = () =>
    screen.getAllByRole("button").map((one) => one.dataset.answer);

  it("ends with the default answer, Cancel directly before it, a second answer before Cancel", () => {
    ask({ answers: { default: go } });
    expect(roles()).toEqual(["cancel", "go"]);
    cleanup();
    ask({ answers: { alternative: other, default: go } });
    expect(roles()).toEqual(["other", "cancel", "go"]);
    cleanup();
    ask({ answers: { default: go, alternative: other } });
    expect(roles()).toEqual(["other", "cancel", "go"]);
  });

  it("leads with an answer that destroys, which is never the default; with no default Cancel is last and Return's", () => {
    ask({ answers: { default: go, destructive: destroy } });
    expect(roles()).toEqual(["destroy", "cancel", "go"]);
    expect(screen.getByRole("button", { name: "進む" })).toHaveAttribute(
      "data-kind",
      "primary",
    );
    cleanup();
    const { onCancel, onChoose } = ask({
      answers: { destructive: destroy, alternative: other },
    });
    expect(roles()).toEqual(["destroy", "other", "cancel"]);
    expect(screen.getByRole("button", { name: "削除" })).toHaveAttribute(
      "data-kind",
      "destructive",
    );
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("stands in a column when the row does not fit: the default on top, Cancel last", () => {
    // jsdom lays nothing out: the widths are given.
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(200);
    const room = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(400);
    try {
      ask({ answers: { default: go, destructive: destroy } });
      expect(roles()).toEqual(["go", "destroy", "cancel"]);
      expect(document.querySelector(".mac-answers")).toHaveAttribute(
        "data-column",
      );
      cleanup();
      ask({ answers: { default: go } });
      expect(roles()).toEqual(["cancel", "go"]);
      expect(document.querySelector(".mac-answers")).not.toHaveAttribute(
        "data-column",
      );
    } finally {
      width.mockRestore();
      room.mockRestore();
    }
  });
});

describe("a dialog whose answer destroys something", () => {
  it("has Cancel as its default: the last button, with the keys, taken by Return", () => {
    const { onChoose, onCancel } = ask();
    expect(names()).toEqual(["エージェントを閉じる", "キャンセル"]);
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("draws the destroying answer in the error's colour, though it is not the default", () => {
    ask();
    expect(
      screen.getByRole("button", { name: "エージェントを閉じる" }),
    ).toHaveAttribute("data-kind", "destructive");
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveAttribute(
      "data-kind",
      "primary",
    );
  });

  it("takes the other answer only by its own button", () => {
    const { onChoose, onCancel } = ask();
    fireEvent.click(
      screen.getByRole("button", { name: "エージェントを閉じる" }),
    );
    expect(onChoose).toHaveBeenCalledWith("stop", "");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("says the one consequence in its body, and lists no answers", () => {
    ask();
    expect(screen.getByText("This stops the Agent runtime.")).toBeVisible();
    expect(document.querySelector("dl")).toBeNull();
  });

  it("goes by the question's own name for doing nothing", () => {
    ask({ cancel: { label: "この設定のままにする" } });
    expect(names()).toEqual(["エージェントを閉じる", "この設定のままにする"]);
  });
});

describe("a dialog that destroys nothing", () => {
  it("has its last answer as the default, after Cancel", () => {
    const { onChoose, onCancel } = ask({
      answers: { default: { id: "download", label: "ダウンロード" } },
    });
    expect(names()).toEqual(["キャンセル", "ダウンロード"]);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("download", "");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("is cancelled by Escape and by a press on the scrim", () => {
    const { onCancel } = ask({
      answers: { default: { id: "ok", label: "OK" } },
    });
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    const around = document.querySelector(".mac-dialog-scrim")!;
    fireEvent.mouseDown(around);
    fireEvent.click(around);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("is answered once", () => {
    const { onChoose } = ask({
      answers: { default: { id: "ok", label: "OK" } },
    });
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);
  });
});

describe("a dialog with one line of typing", () => {
  it("answers with what is in the field on Return, and has the keys in it", () => {
    const { onChoose } = ask({
      question: undefined,
      answers: { default: { id: "rename", label: "名前を変更" } },
      field: { label: "名前", initial: "api" },
    });
    const field = screen.getByRole("textbox", { name: "名前" });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "web" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("rename", "web");
  });
});

describe("a key that was pressed for something else", () => {
  it("answers nothing while it is held down", () => {
    const { onChoose, onCancel } = ask({
      answers: { default: { id: "go", label: "進む" } },
    });
    const dialog = screen.getByRole("alertdialog");
    fireEvent.keyDown(dialog, { key: "Enter", repeat: true });
    expect(onChoose).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);
  });
});

describe("the dialog's sheet", () => {
  const css = readSheet(
    resolve(process.cwd(), "src/shell/styles/macos.css"),
  ).replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (selectors!.trim() === selector) return body!.replace(/\s+/g, " ");
    throw new Error(`no rule for ${selector}`);
  };

  it("is 440 wide under the title bar, and in a short window scrolls whole", () => {
    const dialog = rule(".mac-dialog");
    expect(dialog).toContain("width: min(var(--float-width),");
    expect(dialog).toContain("margin-top: var(--panel-top)");
    expect(dialog).toContain("overflow: hidden auto");
    expect(dialog).toContain("max-height: calc(100vh -");
  });

  it("ends its buttons at the right, and stands them in a column at its width when they do not fit", () => {
    expect(rule(".mac-answers")).toContain("justify-content: flex-end");
    const column = rule(".mac-answers[data-column]");
    expect(column).toContain("flex-direction: column");
    expect(column).toContain("align-items: stretch");
  });

  it("is the only thing that dims the window: no sheet and no picker scrim", () => {
    expect(css).not.toMatch(/\.mac-sheet\b/);
    expect(css).not.toMatch(/\.mac-scrim\b/);
    expect(rule(".picker-layer")).not.toContain("background");
  });

  // The sheet host is gone: a list is a picker and a question is a dialog,
  // each in the window's float host. Nothing draws a sheet, a scrim or an
  // alert of the old kind, or asks for the old host.
  it("no module mounts a sheet", () => {
    const sources = (directory: string): string[] =>
      readdirSync(directory, { withFileTypes: true }).flatMap((each) => {
        const path = join(directory, each.name);
        if (each.isDirectory()) return sources(path);
        return /\.(?:tsx?|css)$/u.test(each.name) && !isTestSupport(each.name)
          ? [path]
          : [];
      });
    const old =
      /\bmac-(?:sheet|scrim|alert)\b|\b[sS]heetHost\b|\bis-confirmation\b/u;
    expect(
      sources("src").filter((path) => old.test(readFileSync(path, "utf8"))),
    ).toEqual([]);
  });
});

describe("a dialog's field and an answer that fails", () => {
  it("in a field of several lines Return is a newline and Cmd+Return answers, the caret at the end", () => {
    const { onChoose } = ask({
      answers: { default: { id: "send", label: "送信" } },
      field: { label: "メッセージ", initial: "one\ntwo", multiline: true },
    });
    const field = screen.getByLabelText<HTMLTextAreaElement>("メッセージ");
    expect(field.tagName).toBe("TEXTAREA");
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe(field.value.length);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(onChoose).toHaveBeenCalledWith("send", "one\ntwo");
  });

  it("in a field of one line Return answers", () => {
    const { onChoose } = ask({
      answers: { default: { id: "ok", label: "OK" } },
      field: { label: "名前", initial: "a" },
    });
    fireEvent.keyDown(screen.getByLabelText("名前"), { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith("ok", "a");
  });

  it("a required field with nothing typed is no answer", () => {
    const { onChoose } = ask({
      answers: { default: { id: "ok", label: "OK" } },
      field: { label: "名前", required: true },
    });
    expect(screen.getByRole("button", { name: "OK" })).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText("名前"), { key: "Enter" });
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "x" } });
    expect(screen.getByRole("button", { name: "OK" })).toBeEnabled();
  });

  it("says what is wrong with what was typed on the field", () => {
    ask({
      answers: { default: { id: "ok", label: "OK" } },
      field: {
        label: "名前",
        initial: "../x",
        error: "この中の名前を入力してください。",
      },
    });
    const field = screen.getByLabelText("名前");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      "この中の名前を入力してください。",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "この中の名前を入力してください。",
    );
  });

  it("an answer that fails opens it again, with what was typed and the failure said in it", async () => {
    const onChoose = vi
      .fn()
      .mockRejectedValueOnce(new Refusal("送信できませんでした。"))
      .mockResolvedValueOnce(undefined);
    ask({
      onChoose,
      note: "確認するとすぐに送信します。",
      answers: { default: { id: "send", label: "送信" } },
      field: { label: "メッセージ", initial: "hello", multiline: true },
    });
    expect(screen.getByRole("status")).toHaveTextContent("確認すると");
    const send = screen.getByRole("button", { name: "送信" });
    send.focus();
    fireEvent.click(send);
    // Busy while it is being carried out: nothing is taken twice, and the
    // keyboard stays, for Escape once it is refused.
    fireEvent.click(send);
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(send).toHaveAttribute("aria-busy", "true");
    expect(send).toHaveFocus();
    expect(screen.getByRole("button", { name: "キャンセル" })).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "送信できませんでした。",
    );
    // One line either way: the failure is in the note's place.
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText("メッセージ")).toHaveValue("hello");
    expect(screen.getByRole("button", { name: "送信" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    expect(onChoose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why it cannot be answered in the note's place", () => {
    ask({
      note: "…",
      problem: "そのエージェントは終了しました。",
      answers: { default: { id: "send", label: "送信", unavailable: "終了" } },
      field: { label: "メッセージ", initial: "hello", multiline: true },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "そのエージェントは終了しました。",
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText("メッセージ")).toHaveAttribute("readonly");
  });
});
