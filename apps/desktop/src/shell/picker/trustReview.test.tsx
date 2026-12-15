// @vitest-environment jsdom

/**
 * The one trust question: every pending repository, folder and MCP server as
 * a checkbox, none checked to begin with, answered with the keyboard alone,
 * a repository or folder trusted alone or as everything under a folder above
 * it, and joined by what arrives while it stands.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrustItemWire, TrustReviewWire } from "../../ipc/trust";
import { TrustReview } from "./TrustReview";

afterEach(cleanup);

const REPOSITORY = "repository\0local\0/Users/me/work/app/.git";
const FOLDER = "folder\0local\0/Users/me/work/notes";
const SERVER = "server\0ssh:box\0abc";

const repository: TrustItemWire = {
  kind: "unit",
  key: REPOSITORY,
  unit: {
    kind: "repository",
    machine: "local",
    commonDir: "/Users/me/work/app/.git",
    worktree: "/Users/me/work/app",
  },
  folder: "/Users/me/work/app-review",
  realFolder: "/Users/me/work/app-review",
  ancestors: ["/Users/me/work", "/Users/me", "/Users"],
};

const folder: TrustItemWire = {
  kind: "unit",
  key: FOLDER,
  unit: {
    kind: "folder",
    machine: "local",
    path: "/Users/me/work/notes",
    reason: "not-a-repository",
  },
  folder: "/Users/me/work/notes",
  realFolder: "/Users/me/work/notes",
  ancestors: ["/Users/me/work", "/Users/me", "/Users"],
};

const server: TrustItemWire = {
  kind: "mcp-server",
  key: SERVER,
  machine: "ssh:box",
  folder: "/srv/tool",
  server: {
    name: "docs",
    file: "/srv/tool/.mcp.json",
    identity: {
      transport: "stdio",
      command: "npx",
      args: ["-y", "@acme/docs", { hidden: true, hash: "h" }],
      env: [{ name: "API_KEY", value: { hidden: true, hash: "h2" } }],
      package: {
        launcher: "npx",
        ecosystem: "npm",
        spec: "@acme/docs",
        name: "@acme/docs",
        pinned: false,
        resolved: {
          kind: "resolved",
          version: "1.2.0",
          digest: "sha512-AbCdEfGhIjKlMnOp",
          from: "npm view",
        },
      },
    },
  },
  changed: true,
  required: false,
};

const review: TrustReviewWire = {
  batchId: "b1",
  entries: [
    { item: repository, requesters: ["Reviewer", "Writer"] },
    { item: server, requesters: ["Builder"] },
  ],
};

function rows() {
  return screen.getAllByRole("checkbox");
}

describe("the trust question", () => {
  it("shows what each row is, where, on which machine, and for whom, with nothing checked", () => {
    render(
      <TrustReview review={review} onTrust={vi.fn()} onCancel={vi.fn()} />,
    );
    // The dialog itself, with nothing of the sheet's own around it.
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
      "起動前に信頼を確認",
    );
    expect(rows()).toHaveLength(2);
    for (const row of rows()) expect(row).not.toBeChecked();
    const [repo, mcp] = rows();
    expect(repo).toHaveAccessibleName(
      "このコンピューター の リポジトリ /Users/me/work/app",
    );
    expect(repo).toHaveTextContent("Git ディレクトリ: /Users/me/work/app/.git");
    expect(repo).toHaveTextContent("/Users/me/work/app-review で起動");
    expect(repo).toHaveTextContent("依頼元: Reviewer, Writer");
    expect(mcp).toHaveAccessibleName("box (SSH) の MCP サーバー docs");
    expect(mcp).toHaveTextContent("実行: npx -y @acme/docs ‹hidden›");
    expect(mcp).toHaveTextContent(
      "パッケージ: @acme/docs (npm, 固定なし: 現在の内容を信頼し",
    );
    expect(mcp).toHaveTextContent(
      "解決先: 1.2.0 · sha512:AbCdEfGhIjKl… · npm view から",
    );
    expect(mcp).toHaveTextContent("環境: API_KEY=‹hidden›");
    expect(mcp).toHaveTextContent("/srv/tool/.mcp.json 内");
    expect(mcp).toHaveTextContent("変更あり:");
    expect(mcp).toHaveTextContent(
      "チェックしなければ、エージェントはこれなしで起動する。",
    );
    expect(
      screen.getByRole("button", { name: "選択したものを信頼" }),
    ).toBeDisabled();
    // The first row has the keyboard; the list is one tab stop.
    expect(repo).toHaveFocus();
    expect(mcp).toHaveAttribute("tabindex", "-1");
  });

  it("is answered from the keyboard: arrows move, Space checks, Return trusts what is checked", () => {
    const onTrust = vi.fn();
    render(
      <TrustReview review={review} onTrust={onTrust} onCancel={vi.fn()} />,
    );
    const [repo, mcp] = rows();
    // Return with nothing checked trusts nothing.
    fireEvent.keyDown(repo!, { key: "Enter" });
    expect(onTrust).not.toHaveBeenCalled();
    fireEvent.keyDown(repo!, { key: "ArrowDown" });
    expect(mcp).toHaveFocus();
    fireEvent.keyDown(mcp!, { key: " " });
    expect(mcp).toBeChecked();
    fireEvent.keyDown(mcp!, { key: "ArrowUp" });
    fireEvent.keyDown(repo!, { key: " " });
    fireEvent.keyDown(repo!, { key: " " });
    expect(repo).not.toBeChecked();
    fireEvent.keyDown(repo!, { key: "Enter" });
    expect(onTrust).toHaveBeenCalledWith([{ key: SERVER }]);
  });

  it("keeps the footer's note one height whichever wording it says, so the buttons stay put", () => {
    render(
      <TrustReview review={review} onTrust={vi.fn()} onCancel={vi.fn()} />,
    );
    // The dialog's note holds it; what is said is its first wording.
    const note = screen
      .getByRole("status")
      .querySelector<HTMLElement>(".trust-review-note")!;
    const status = note.firstElementChild as HTMLElement;
    // Every wording is laid in the note's one cell, the unsaid ones hidden.
    const room = () =>
      [...note.querySelectorAll("[aria-hidden]")].map((one) => one.textContent);
    const before = room();
    expect(before).toHaveLength(2);
    expect(status).toHaveTextContent(
      /^エージェントはリポジトリかフォルダを信頼すると起動します/u,
    );
    expect(before).toContain(status.textContent);
    fireEvent.keyDown(rows()[0]!, { key: " " });
    expect(status).toHaveTextContent(/^チェックしていないサーバーは/u);
    expect(room()).toEqual(before);
    expect(note).toHaveClass("trust-review-note");
  });

  it("trusts everything under a folder above, and shows which row that covers", () => {
    const onTrust = vi.fn();
    render(
      <TrustReview
        review={{
          batchId: "b2",
          entries: [
            { item: repository, requesters: ["Reviewer"] },
            { item: folder, requesters: ["Notes"] },
          ],
        }}
        onTrust={onTrust}
        onCancel={vi.fn()}
      />,
    );
    const scope = screen.getByRole("combobox", {
      name: "/Users/me/work/app で信頼する範囲",
    });
    expect(
      [...(scope as HTMLSelectElement).options].map((option) => option.text),
    ).toEqual([
      "このリポジトリ",
      "/Users/me/work 以下をすべて",
      "/Users/me 以下をすべて",
      "/Users 以下をすべて",
    ]);
    // Keys on the popup are the popup's: Space does not toggle the row.
    fireEvent.keyDown(scope, { key: " " });
    expect(rows()[0]).not.toBeChecked();
    fireEvent.change(scope, { target: { value: "/Users/me/work" } });
    fireEvent.keyDown(rows()[0]!, { key: " " });
    expect(rows()[0]).toBeChecked();
    // The notes folder is beneath it: checked by that choice, and says so.
    expect(rows()[1]).toBeChecked();
    expect(rows()[1]).toHaveAttribute("aria-disabled", "true");
    expect(rows()[1]).toHaveTextContent(
      "「/Users/me/work 以下をすべて」に含まれる（/Users/me/work/app-review で選択）。",
    );
    fireEvent.click(screen.getByRole("button", { name: "選択したものを信頼" }));
    expect(onTrust).toHaveBeenCalledWith([
      { key: REPOSITORY, parent: "/Users/me/work" },
      { key: FOLDER, parent: "/Users/me/work" },
    ]);
  });

  it("cancels on Escape and on the Cancel button", () => {
    const onCancel = vi.fn();
    render(
      <TrustReview review={review} onTrust={vi.fn()} onCancel={onCancel} />,
    );
    fireEvent.keyDown(rows()[0]!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("keeps what was checked when more joins, and the new row arrives unchecked", () => {
    const onTrust = vi.fn();
    const first: TrustReviewWire = { ...review, entries: [review.entries[0]!] };
    const { rerender } = render(
      <TrustReview review={first} onTrust={onTrust} onCancel={vi.fn()} />,
    );
    fireEvent.click(rows()[0]!);
    rerender(
      <TrustReview review={review} onTrust={onTrust} onCancel={vi.fn()} />,
    );
    expect(rows()[0]).toBeChecked();
    expect(rows()[1]).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "選択したものを信頼" }));
    expect(onTrust).toHaveBeenCalledWith([{ key: REPOSITORY }]);
  });
});
