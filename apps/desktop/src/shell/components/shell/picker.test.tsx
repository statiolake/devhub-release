// @vitest-environment jsdom

/**
 * The one picker, at the three points it used to go wrong.
 *
 * 1. **Return and Command-Return are different answers.** The modifier is what
 *    a caller reads to know whether the person asked for the thing beside its
 *    editor or on its own, so a picker that dropped it would silently make one
 *    of the two impossible.
 * 2. **The list does not blank.** Filtering is local, so a keystroke narrows
 *    what is already there in the same frame; a source still answering can only
 *    add. The old picker cleared its rows and re-asked, and the list vanished
 *    for a round trip on every key.
 * 3. **The field keeps the keyboard.** Clicking a row must not move focus onto
 *    it, or the sheet stops answering Return with no way back but the mouse.
 */

import { COMMAND_HELD } from "../../../model/keyPress.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "../../../model/keyNotation";

/** The platform's chord for the alternate choice (`picker:alternate`): Command on the Mac, Control off it. */
import { SheetLeave } from "../../picker/sheetLeave";
import { Picker, type PickerItem } from "./Picker";

const ITEMS: readonly PickerItem[] = [
  { id: "claude", label: "Claude", searchText: "Claude claude" },
  { id: "codex", label: "Codex", searchText: "Codex codex" },
];

function renderPicker(overrides: Partial<React.ComponentProps<typeof Picker>>) {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  render(
    <Picker
      preview="none"
      title="新しいエージェント"
      question="Which agent profile should the new agent start from?"
      items={ITEMS}
      emptyNoMatch="No agent profiles match."
      emptyNoItems="有効なエージェントプロファイルがありません。"
      onChoose={onChoose}
      onCancel={onCancel}
      {...overrides}
    />,
  );
  return { onChoose, onCancel };
}

// jsdom implements no layout, so it has no `scrollIntoView`. Keeping the row
// in view is real behaviour of the picker and stays in the component; here it
// is the environment that is missing, and it is filled in rather than guarded
// against in the code that ships.
Element.prototype.scrollIntoView = vi.fn();

afterEach(cleanup);

it("puts a row's own text in the field at Tab, to type on from", () => {
  const onChoose = vi.fn();
  render(
    <Picker
      preview="none"
      title="Open"
      question={undefined}
      items={[
        {
          id: "a",
          label: "alpha",
          searchText: "~/w/alpha/",
          completes: "~/w/alpha/",
        },
        { id: "b", label: "beta", searchText: "~/w/beta/" },
      ]}
      onChoose={onChoose}
      onCancel={vi.fn()}
    />,
  );
  const field = screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(field, { target: { value: "~/w/al" } });
  fireEvent.keyDown(field, { key: "Tab" });
  expect(field.value).toBe("~/w/alpha/");
  fireEvent.change(field, { target: { value: "beta" } });
  fireEvent.keyDown(field, { key: "Tab" });
  expect(field.value).toBe("beta");
  expect(onChoose).not.toHaveBeenCalled();
});

describe("the picker", () => {
  it("reports a plain Return as a plain choice", () => {
    const { onChoose } = renderPicker({});
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith({
      id: "claude",
      split: false,
      alternate: false,
      query: "",
    });
  });

  it("reports the platform's Return chord as the alternate choice", () => {
    const { onChoose } = renderPicker({});
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      ...COMMAND_HELD,
    });
    expect(onChoose).toHaveBeenCalledWith({
      id: "claude",
      split: false,
      alternate: true,
      query: "",
    });
  });

  it("reports it with Shift as the split choice", () => {
    const { onChoose } = renderPicker({});
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      ...COMMAND_HELD,
      shiftKey: true,
    });
    expect(onChoose).toHaveBeenCalledWith({
      id: "claude",
      split: true,
      alternate: false,
      query: "",
    });
  });

  it("chooses nothing on Option-Return, Control-V or Control-X: they are no keys of the list", () => {
    const { onChoose } = renderPicker({});
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Enter", altKey: true });
    fireEvent.keyDown(dialog, {
      key: "Enter",
      ...(hostPlatform() === "mac" ? { ctrlKey: true } : { metaKey: true }),
    });
    fireEvent.keyDown(dialog, { key: "v", ctrlKey: true });
    fireEvent.keyDown(dialog, { key: "x", ctrlKey: true });
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("carries the chord from a click too", () => {
    const row = () => screen.getByRole("option", { name: /Codex/ });
    const { onChoose } = renderPicker({});
    fireEvent.click(row(), COMMAND_HELD);
    expect(onChoose).toHaveBeenLastCalledWith({
      id: "codex",
      split: false,
      alternate: true,
      query: "",
    });
  });

  it("carries the chord with Shift from a click", () => {
    const { onChoose } = renderPicker({});
    fireEvent.click(screen.getByRole("option", { name: /Codex/ }), {
      ...COMMAND_HELD,
      shiftKey: true,
    });
    expect(onChoose).toHaveBeenLastCalledWith({
      id: "codex",
      split: true,
      alternate: false,
      query: "",
    });
  });

  it("reads nothing from Option on a click", () => {
    const { onChoose } = renderPicker({});
    fireEvent.click(screen.getByRole("option", { name: /Codex/ }), {
      altKey: true,
    });
    expect(onChoose).toHaveBeenLastCalledWith({
      id: "codex",
      split: false,
      alternate: false,
      query: "",
    });
  });

  it("filters what it was given without asking anyone", () => {
    renderPicker({});
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "cod" },
    });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("Codex");
  });

  it("keeps the rows it has while the source is asked again", () => {
    const onQueryChange = vi.fn();
    renderPicker({ onQueryChange });
    // The first query goes out at once — the sheet is empty until it answers.
    expect(onQueryChange).toHaveBeenCalledWith("");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "c" } });
    // Both still match "c", and neither waited for the source to answer.
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("says nothing matches rather than showing an empty list", () => {
    renderPicker({});
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "zzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent(
      "No agent profiles match.",
    );
  });

  it("leaves the keyboard in the field when a row is clicked", () => {
    renderPicker({});
    const field = screen.getByRole("textbox");
    expect(document.activeElement).toBe(field);
    fireEvent.mouseDown(screen.getByRole("option", { name: /Codex/ }));
    expect(document.activeElement).toBe(field);
  });

  it("takes the keyboard back when it is typed into", () => {
    renderPicker({});
    const field = screen.getByRole("textbox");
    const thief = document.createElement("input");
    document.body.append(thief);
    thief.focus();
    expect(document.activeElement).toBe(thief);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "a" });
    expect(document.activeElement).toBe(field);
    thief.remove();
  });

  it("does not fight another window for the keyboard", () => {
    renderPicker({});
    // Focus that left the page is somewhere the person put it — DevTools, the
    // Settings window. The sheet must not snatch it back when the page is
    // focused again, or those windows cannot be used at all while it is up.
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    fireEvent.focus(window);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("puts pinned entries first while nothing is typed", () => {
    renderPicker({ pinned: [{ id: "new", label: "新しいプロジェクト…" }] });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["新しいプロジェクト…", "Claude", "Codex"],
    );
  });

  it("puts them last once something is, and keeps them there", () => {
    renderPicker({ pinned: [{ id: "new", label: "新しいプロジェクト…" }] });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "cod" } });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["Codex", "新しいプロジェクト…"],
    );
  });

  it("counts the rows in the list, the pinned ones too", () => {
    renderPicker({ pinned: [{ id: "new", label: "新しいプロジェクト…" }] });
    const count = () => document.querySelector(".picker-count")?.textContent;
    expect(count()).toBe("3 件");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "cod" } });
    expect(count()).toBe("2 件");
  });

  it("keeps a pinned entry when nothing matches at all", () => {
    // The person who typed the name of a project that does not exist yet is
    // exactly the person who wants to create it, so this is the state the
    // entry matters most in.
    renderPicker({ pinned: [{ id: "new", label: "新しいプロジェクト…" }] });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "zzz" } });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["新しいプロジェクト…"],
    );
    expect(screen.getByText("No agent profiles match.")).toBeInTheDocument();
  });

  it("reports a pinned entry by its own id", () => {
    const { onChoose } = renderPicker({
      pinned: [{ id: "new", label: "新しいプロジェクト…" }],
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith({
      id: "new",
      split: false,
      alternate: false,
      query: "",
    });
  });

  it("starts on a value the caller supplied, with the caret after it", () => {
    // A branch name that is going to begin `feature/128-` however it ends: the
    // person types the rest, and a caret at the start would have them typing
    // the prefix again in the middle of their own words.
    renderPicker({ initialQuery: "feature/128-" });
    const field = screen.getByRole("textbox") as HTMLInputElement;
    expect(field.value).toBe("feature/128-");
    expect(field.selectionStart).toBe("feature/128-".length);
  });

  it("reports what was typed along with the row", () => {
    // The whole point of a "New Branch…" row: the answer is the typing, and
    // the caller reads it from the choice rather than from a second copy of
    // the field it does not own.
    const { onChoose } = renderPicker({
      pinned: [{ id: "new", label: "New Branch…" }],
    });
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "feature/128-tidy" },
    });
    fireEvent.click(screen.getByRole("option", { name: /New Branch/ }));
    expect(onChoose).toHaveBeenCalledWith({
      id: "new",
      split: false,
      alternate: false,
      query: "feature/128-tidy",
    });
  });

  it("keeps the caller's order among rows the query cannot tell apart", () => {
    // The caller's order is an arrangement — for workspaces it is
    // `workspace_sources` read from the top — so rows the scorer gives the same
    // value to must come out in the order they went in, whatever that order was
    // and however many keystrokes have been typed over them.
    const ordered: readonly PickerItem[] = [
      { id: "daily", label: "0901", searchText: "/daily/2026/0901" },
      { id: "devhub", label: "devhub", searchText: "/code/devhub" },
      { id: "widget", label: "widget", searchText: "/code/widget" },
    ];
    renderPicker({ items: ordered });
    const shown = () =>
      screen.getAllByRole("option").map((row) => row.textContent);

    expect(shown()).toEqual(["0901", "devhub", "widget"]);

    // "d" is a subsequence of all three and in the last component of two, so
    // the scorer separates those two from the first and orders neither pair.
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "d" } });
    expect(shown()).toEqual(["devhub", "widget", "0901"]);
  });

  it("puts a repository before a worktree the query matches as well", () => {
    // The caller listed the worktree first, and the query scores both the
    // same, so the kind is what decides: the checkout a person keeps is the
    // one they usually mean.
    const rows: readonly PickerItem[] = [
      {
        id: "tidy",
        label: "widget-tidy",
        searchText: "/code/widget-tidy",
        worktree: true,
      },
      { id: "widget", label: "widget", searchText: "/code/widget" },
    ];
    renderPicker({ items: rows });
    const shown = () =>
      screen.getAllByRole("option").map((row) => row.textContent);

    expect(shown()).toEqual(["widget", "widget-tidy"]);
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "widget" },
    });
    expect(shown()).toEqual(["widget", "widget-tidy"]);
  });

  it("still puts first a worktree the query matches better", () => {
    // "tidy" is in the worktree's last component and only a scattered
    // subsequence of the repository's path, so the score decides before the
    // kind is asked.
    const rows: readonly PickerItem[] = [
      { id: "widget", label: "widget", searchText: "/t/i/d/y/widget" },
      {
        id: "tidy",
        label: "widget-tidy",
        searchText: "/code/widget-tidy",
        worktree: true,
      },
    ];
    renderPicker({ items: rows });
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "tidy" },
    });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["widget-tidy", "widget"],
    );
  });

  it("keeps the caller's order among rows of one kind the query scores the same", () => {
    // The kind orders between repositories and worktrees and nothing else:
    // two of each keep the order they were given within their kind.
    const rows: readonly PickerItem[] = [
      { id: "w2", label: "b-wt", searchText: "/code/b-wt", worktree: true },
      { id: "r2", label: "b", searchText: "/code/b" },
      { id: "w1", label: "a-wt", searchText: "/code/a-wt", worktree: true },
      { id: "r1", label: "a", searchText: "/code/a", worktree: false },
    ];
    renderPicker({ items: rows });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["b", "a", "b-wt", "a-wt"],
    );
  });

  it("holds back a pinned row that means what was typed, until something is", () => {
    // Pinned rows lead while nothing is typed, so a row meaning "use the field"
    // would otherwise be the row Return takes the instant the sheet opens —
    // ahead of every real answer, and able only to fail.
    const typed = { id: "typed", label: "Use what I typed", needsQuery: true };
    renderPicker({ pinned: [typed] });
    const shown = () =>
      screen.getAllByRole("option").map((row) => row.textContent);

    expect(shown()).toEqual(["Claude", "Codex"]);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "c" } });
    // And once there is something, it is last: the candidates are the answer
    // and this is the way out of them.
    expect(shown().at(-1)).toBe("Use what I typed");
  });

  it("lists a row that makes a branch last, however well the query matches it", () => {
    // The New Branch row is the very name typed, so the scorer ranks it above
    // every row the typing only begins — and the top row is the one Return
    // takes. It trails the candidates and the pinned rows alike.
    const branch = {
      id: "new-branch",
      label: "co",
      searchText: "co",
      creates: true,
    };
    renderPicker({
      items: [branch, ...ITEMS],
      pinned: [{ id: "new", label: "新しいプロジェクト…" }],
    });
    const shown = () =>
      screen.getAllByRole("option").map((row) => row.textContent);
    const selected = () =>
      screen
        .getAllByRole("option")
        .find((row) => row.getAttribute("aria-selected") === "true")
        ?.textContent;

    // Nothing typed: after the pinned rows and the candidates.
    expect(shown()).toEqual(["新しいプロジェクト…", "Claude", "Codex", "co"]);
    expect(selected()).toBe("新しいプロジェクト…");

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "co" } });
    expect(shown()).toEqual(["Codex", "新しいプロジェクト…", "co"]);
    expect(selected()).toBe("Codex");
  });

  it("does not open on a row that makes a branch while there is any other", () => {
    const { onChoose } = renderPicker({
      items: [{ id: "new-branch", label: "zzz", creates: true }],
      pinned: [{ id: "new", label: "新しいプロジェクト…" }],
    });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "zzz" } });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["新しいプロジェクト…", "zzz"],
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(onChoose).toHaveBeenCalledWith(
      expect.objectContaining({ id: "new" }),
    );
  });

  it("reaches a row that makes a branch by the arrows, and by Return when it is the only row", () => {
    const first = renderPicker({
      items: [
        ...ITEMS,
        { id: "new-branch", label: "新しいブランチ", creates: true },
      ],
    });
    const dialog = screen.getByRole("dialog");
    // Up from the top wraps to the last row, which is where it is.
    fireEvent.keyDown(dialog, { key: "ArrowUp" });
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(first.onChoose).toHaveBeenCalledWith(
      expect.objectContaining({ id: "new-branch" }),
    );
    cleanup();

    const only = renderPicker({
      items: [{ id: "new-branch", label: "新しいブランチ", creates: true }],
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(only.onChoose).toHaveBeenCalledWith(
      expect.objectContaining({ id: "new-branch" }),
    );
  });

  it("stops listening once a row is taken", () => {
    // A choice is not instant — the caller clones, or makes a worktree — and
    // the sheet used to stand there live for that second or two. Return twice
    // was two requests, and the arrows moved the selection out from under the
    // answer before it closed.
    const { onChoose, onCancel } = renderPicker({});
    const dialog = screen.getByRole("dialog");

    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(dialog, { key: "Enter" });
    fireEvent.keyDown(dialog, { key: "ArrowDown" });
    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onChoose).toHaveBeenCalledTimes(1);

    expect(onCancel).not.toHaveBeenCalled();

    // And the wait is attached to the row that was taken.
    expect(screen.getByRole("status", { name: "処理中" })).toBeInTheDocument();
    expect(
      screen.getAllByRole("option")[0]?.querySelector(".mac-spinner"),
    ).not.toBeNull();
  });

  it("is left by Escape or a press outside while what was taken goes on, and that is not its question's Cancel", () => {
    // A sheet's Cancel can be one question back (the clone sheet's second
    // one): taken for leaving, it would ask again what is being done.
    for (const go of [
      () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
      () =>
        fireEvent.keyDown(screen.getByRole("dialog"), {
          key: "c",
          ctrlKey: true,
        }),
      () => fireEvent.mouseDown(document.querySelector(".picker-layer")!),
    ]) {
      const left = vi.fn();
      const onCancel = vi.fn();
      const onChoose = vi.fn();
      render(
        <SheetLeave.Provider value={left}>
          <Picker
            preview="none"
            title="ワークスペースを開く"
            question={undefined}
            items={[{ id: "one", label: "one" }]}
            onChoose={onChoose}
            onCancel={onCancel}
          />
        </SheetLeave.Provider>,
      );
      // Not answered yet, it is the question's own.
      go();
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(left).not.toHaveBeenCalled();

      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
      expect(onChoose).toHaveBeenCalledTimes(1);
      go();
      expect(left).toHaveBeenCalledTimes(1);
      expect(onCancel).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it("does not take a second row that is clicked while one is running", () => {
    const { onChoose } = renderPicker({});
    fireEvent.click(screen.getByRole("option", { name: "Claude" }));
    fireEvent.click(screen.getByRole("option", { name: "Codex" }));
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose).toHaveBeenCalledWith({
      id: "claude",
      split: false,
      alternate: false,
      query: "",
    });
  });

  it("cancels on Escape", () => {
    const { onCancel } = renderPicker({});
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
  });

  it("says what it is asking, and why, above the field", () => {
    // The whole of the complaint this answers: a sheet of folders came up on
    // its own and there was nothing on it saying what it wanted. The heading
    // and the sentence under it are on screen, and they are what names the
    // dialog rather than a label only a screen reader could hear.
    renderPicker({
      title: "Clone owner/repo",
      question:
        "No clone of owner/repo was found on this machine, so it has to be cloned first.",
    });

    expect(
      screen.getByRole("heading", { name: "Clone owner/repo" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "No clone of owner/repo was found on this machine, so it has to be cloned first.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("dialog", { name: "Clone owner/repo" }),
    ).toBeVisible();
  });

  it("says nothing about an empty list when it never had one", () => {
    // The Issue URL step: the answer is typed, not chosen, so the list is
    // empty every time it is drawn. A caption under the heading saying "Paste
    // an Issue URL" was the heading again, in smaller type, for a list nobody
    // was reading. A list that can empty out still says why — that is what the
    // two messages are for — but a question that never had one says nothing.
    renderPicker({
      items: [],
      emptyNoMatch: undefined,
      emptyNoItems: undefined,
      pinned: [{ id: "use", label: "Use this Issue" }],
    });

    expect(document.querySelector(".picker-empty")).toBeNull();
    expect(
      screen.getByRole("option", { name: "Use this Issue" }),
    ).toBeVisible();
  });

  describe("the preview column is the source's declaration", () => {
    const previewed: readonly PickerItem[] = [
      { ...ITEMS[0]!, preview: { kind: "text", text: "a".repeat(400) } },
      ITEMS[1]!,
    ];
    const props = {
      title: "新しいタブ",
      question: "What opens in the new tab?",
      emptyNoMatch: "Nothing matches.",
      onChoose: vi.fn(),
      onCancel: vi.fn(),
    };
    const column = () => document.querySelector(".picker-aside");
    // What the sheet's layout could hang on: its own class and style, and
    // its layer's.
    const sheet = () => {
      const picker = document.querySelector<HTMLElement>(".picker")!;
      const layer = picker.parentElement!;
      return {
        picker: [picker.className, picker.getAttribute("style")],
        layer: [layer.className, layer.getAttribute("style")],
      };
    };

    it("a source with a preview has its column from the first frame, before any row, and keeps it as rows come and go", () => {
      const { rerender } = render(
        <Picker {...props} preview="rows" items={[]} />,
      );
      expect(document.querySelector(".picker.has-preview")).not.toBeNull();
      expect(column()).not.toBeNull();
      const opened = sheet();
      // Rows without a preview: the column stays, empty — not a collapse.
      rerender(<Picker {...props} preview="rows" items={ITEMS} />);
      expect(column()).not.toBeNull();
      expect(sheet()).toEqual(opened);
      rerender(<Picker {...props} preview="rows" items={previewed} />);
      expect(column()).toHaveTextContent("a".repeat(400));
      expect(sheet()).toEqual(opened);
      rerender(<Picker {...props} preview="rows" items={ITEMS} />);
      expect(column()).not.toBeNull();
      expect(sheet()).toEqual(opened);
    });

    it("a source that draws its own column has it before anything about a row exists", () => {
      render(
        <Picker
          {...props}
          preview={{ aside: <p>the source's own</p> }}
          items={[]}
        />,
      );
      expect(column()).toHaveTextContent("the source's own");
      expect(document.querySelector(".picker.has-preview")).not.toBeNull();
    });

    it("a source without a preview never has the column, even when a row carries one: the row's preview is not drawn", () => {
      const { rerender } = render(
        <Picker {...props} preview="none" items={[]} />,
      );
      const opened = sheet();
      rerender(<Picker {...props} preview="none" items={previewed} />);
      expect(column()).toBeNull();
      expect(document.querySelector(".picker.has-preview")).toBeNull();
      expect(screen.queryByText("a".repeat(400))).toBeNull();
      expect(sheet()).toEqual(opened);
    });
  });

  it("takes the next of its scopes by its key or a click, and the field keeps the keyboard", () => {
    const chosen = vi.fn();
    renderPicker({
      scope: {
        name: "範囲",
        options: [
          { id: "one", label: "一つ目" },
          { id: "two", label: "二つ目" },
        ],
        chosen: "two",
        onChoose: chosen,
      },
    });
    expect(screen.getByRole("radio", { name: "二つ目" })).toBeChecked();
    const key = hostPlatform() === "mac" ? { metaKey: true } : { altKey: true };
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "i",
      code: "KeyI",
      ...key,
    });
    expect(chosen).toHaveBeenLastCalledWith("one");
    const other = screen.getByRole("radio", { name: "一つ目" });
    // Its press is not one that takes the focus.
    expect(fireEvent.mouseDown(other)).toBe(false);
    fireEvent.click(other);
    expect(chosen).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("textbox")).toHaveFocus();
  });

  it("numbers a question that is one of several, and only then", () => {
    renderPicker({ step: 3 });
    expect(screen.getByText("ステップ 3")).toBeVisible();

    cleanup();
    renderPicker({});
    expect(screen.queryByText(/^Step /)).toBeNull();
  });
});

/**
 * A picker is a choice among things, where cancelling is not one of the
 * answers. (A confirmation is a dialog: `dialog.test.tsx`.)
 */
describe("a picker's Cancel", () => {
  it("is Escape or the scrim in a picker that is a choice among things, never a button", () => {
    const { onCancel } = renderPicker({});
    expect(screen.queryByRole("option", { name: /キャンセル/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "キャンセル" })).toBeNull();
    // With nothing to note, there is no footer band at all.
    expect(document.querySelector(".picker-footer")).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.mouseDown(document.querySelector(".picker-layer")!);
    expect(onCancel).toHaveBeenCalledTimes(2);
  });
});
