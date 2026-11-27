// @vitest-environment jsdom

/**
 * The レビュー tab on the keyboard alone: a range chosen with Shift+j, a
 * comment written and sent the way the mode says, a question, the editor.
 */

import "@testing-library/jest-dom/vitest";
import {
  act as flush,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  ReviewAction,
  ReviewFileWire,
  ReviewWire,
} from "../../ipc/contract";
import { ReviewTab, type ReviewClient } from "./ReviewTab";

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const REVIEW: ReviewWire = {
  root: "/w",
  scope: "branch",
  base: "origin/main @ 1234567",
  loading: false,
  files: [{ path: "a.ts", status: "M", added: 1, deleted: 1 }],
  comments: [],
  mode: "review",
  agent: "Builder",
  generation: 1,
  recent: [],
  list: "tree",
  sinceViewed: true,
  onlyUnviewed: false,
};

const FILE: ReviewFileWire = {
  path: "a.ts",
  changed: true,
  rows: [
    { kind: " ", old: 1, new: 1, text: "a" },
    { kind: "-", old: 2, text: "b" },
    { kind: "+", new: 2, text: "B" },
  ],
  view: "full",
};

function client(review: ReviewWire = REVIEW) {
  const acts: ReviewAction[] = [];
  const failures: unknown[] = [];
  const asked: { path: string; view: string }[] = [];
  const one: ReviewClient = {
    getReview: () => Promise.resolve(review),
    onReview: () => () => undefined,
    getReviewFile: (path, view) => {
      asked.push({ path, view });
      return Promise.resolve({ ...FILE, path, view });
    },
    reviewAct: (action) => {
      acts.push(action);
      return Promise.resolve();
    },
    fail: (error) => failures.push(error),
  };
  return { one, acts, failures, asked };
}

async function shown(review?: ReviewWire) {
  const made = client(review);
  render(<ReviewTab client={made.one} />);
  await flush(async () => {
    await Promise.resolve();
  });
  await screen.findByText("B");
  return made;
}

describe("the レビュー tab", () => {
  it("adds a range comment to the review with Cmd+Enter in review mode", async () => {
    const { acts, failures } = await shown();
    const tab = screen.getByLabelText("レビュー");
    expect(tab).toHaveFocus();
    fireEvent.keyDown(tab, { key: "J" });
    fireEvent.keyDown(tab, { key: "J" });
    fireEvent.keyDown(tab, { key: "c" });
    const box = screen.getByLabelText("コメント");
    fireEvent.change(box, { target: { value: "直す" } });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    await flush(async () => {
      await Promise.resolve();
    });
    expect(failures).toEqual([]);
    expect(acts).toEqual([
      {
        kind: "comment",
        path: "a.ts",
        side: "new",
        start: 1,
        end: 2,
        quote: " a\n-b\n+B",
        body: "直す",
        comment: "comment",
        now: false,
      },
    ]);
  });

  it("sends a single comment at once with the other button's keys", async () => {
    const { acts } = await shown();
    const tab = screen.getByLabelText("レビュー");
    fireEvent.keyDown(tab, { key: "c" });
    const box = screen.getByLabelText("コメント");
    fireEvent.change(box, { target: { value: "x" } });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    expect(acts[0]).toMatchObject({ kind: "comment", now: true });
  });

  it("asks a question with ? and opens the editor with e", async () => {
    const { acts } = await shown();
    const tab = screen.getByLabelText("レビュー");
    fireEvent.keyDown(tab, { key: "j" });
    fireEvent.keyDown(tab, { key: "j" });
    fireEvent.keyDown(tab, { key: "?" });
    const box = screen.getByLabelText("質問");
    fireEvent.change(box, { target: { value: "なぜ?" } });
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    await flush(async () => {
      await Promise.resolve();
    });
    expect(acts[0]).toMatchObject({
      kind: "comment",
      comment: "question",
      now: true,
      start: 2,
      end: 2,
    });
    fireEvent.keyDown(tab, { key: "e" });
    expect(acts[1]).toEqual({ kind: "open-editor", path: "a.ts", line: 2 });
  });

  it("refuses to send with no Agent beside it", async () => {
    const { agent: _agent, ...alone } = REVIEW;
    await shown(alone);
    const tab = screen.getByLabelText("レビュー");
    fireEvent.keyDown(tab, { key: "c" });
    fireEvent.change(screen.getByLabelText("コメント"), {
      target: { value: "x" },
    });
    expect(screen.getByRole("button", { name: "単発で送る" })).toBeDisabled();
    expect(screen.getByText("送り先の Agent がいません")).toBeInTheDocument();
  });

  describe("incremental review", () => {
    const TWO: ReviewWire = {
      ...REVIEW,
      files: [
        { path: "a.ts", status: "M", added: 1, deleted: 1, blob: "1" },
        { path: "b.ts", status: "A", added: 1, deleted: 0, blob: "2" },
        {
          path: "c.ts",
          status: "M",
          added: 1,
          deleted: 0,
          blob: "3",
          viewed: "viewed",
        },
      ],
    };

    it("marks the file viewed with Space, and viewed-and-next with v", async () => {
      const { acts, asked } = await shown(TWO);
      const tab = screen.getByLabelText("レビュー");
      fireEvent.keyDown(tab, { key: " " });
      expect(acts[0]).toEqual({
        kind: "viewed",
        paths: ["a.ts"],
        viewed: true,
      });
      fireEvent.keyDown(tab, { key: "v" });
      await flush(async () => {
        await Promise.resolve();
      });
      expect(acts[1]).toEqual({
        kind: "viewed",
        paths: ["a.ts"],
        viewed: true,
      });
      // c.ts is viewed already: the next file to view is b.ts.
      expect(asked.at(-1)).toEqual({ path: "b.ts", view: "full" });
    });

    it("opens a file changed since it was viewed with only those changes, s for all", async () => {
      const changed: ReviewWire = {
        ...REVIEW,
        files: [{ ...REVIEW.files[0]!, blob: "9", viewed: "changed" }],
      };
      const { acts, asked } = await shown(changed);
      expect(asked).toEqual([{ path: "a.ts", view: "since" }]);
      expect(screen.getByText("確認した時点からの差分")).toBeInTheDocument();
      fireEvent.keyDown(screen.getByLabelText("レビュー"), { key: "s" });
      expect(acts[0]).toEqual({ kind: "since-viewed", on: false });
    });

    it("toggles the list, the filter and asks before clearing every mark", async () => {
      const { acts } = await shown(TWO);
      const tab = screen.getByLabelText("レビュー");
      expect(screen.getByText("確認済み 1/3")).toBeInTheDocument();
      fireEvent.keyDown(tab, { key: "t" });
      fireEvent.keyDown(tab, { key: "u" });
      fireEvent.keyDown(tab, { key: "X" });
      expect(acts).toEqual([
        { kind: "list", list: "flat" },
        { kind: "only-unviewed", on: true },
      ]);
      fireEvent.click(screen.getByRole("button", { name: "消去" }));
      expect(acts[2]).toEqual({ kind: "clear-viewed" });
    });

    it("leaves the cursor where it was when the mouse selects text", async () => {
      await shown();
      const row = screen.getByText("B").closest(".review-row")!;
      const selection = window.getSelection()!;
      selection.selectAllChildren(row);
      fireEvent.click(row);
      expect(row).not.toHaveAttribute("data-cursor");
      selection.removeAllRanges();
      fireEvent.click(row);
      expect(row).toHaveAttribute("data-cursor");
    });
  });
});
