// @vitest-environment jsdom

/**
 * The one trust question: every pending repository, folder and MCP server as
 * a checkbox, none checked to begin with, answered with the keyboard alone,
 * a repository or folder trusted alone or as everything under a folder above
 * it, and joined by what arrives while it stands.
 */

import { anAgentId } from "../../model/ids.testKit";
import type { AgentId } from "../../model/ids";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrustItem } from "../../model/trust";
import type { TrustReviewWire } from "../../ipc/trust";
import { TrustReview } from "./TrustReview";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId";

afterEach(cleanup);

const agent = (name: AgentId) =>
  ({ name, waits: "agent", agentId: name }) as const;

/** What the facts under `row` say, by label. */
const facts = (row: HTMLElement) =>
  Object.fromEntries(
    [...row.querySelectorAll("dt")].map((label) => [
      label.textContent,
      label.nextElementSibling?.textContent,
    ]),
  );

const REPOSITORY = "repository\0local\0/Users/me/work/app/.git";
const FOLDER = "folder\0local\0/Users/me/work/notes";
const SERVER = "server\0ssh:box\0abc";

const repository: TrustItem = {
  kind: "unit",
  key: REPOSITORY,
  unit: {
    kind: "repository",
    machine: THIS_MACHINE,
    commonDir: "/Users/me/work/app/.git",
    worktree: "/Users/me/work/app",
  },
  folder: "/Users/me/work/app-review",
  realFolder: "/Users/me/work/app-review",
  ancestors: ["/Users/me/work", "/Users/me", "/Users"],
};

const folder: TrustItem = {
  kind: "unit",
  key: FOLDER,
  unit: {
    kind: "folder",
    machine: THIS_MACHINE,
    path: "/Users/me/work/notes",
    reason: "not-a-repository",
  },
  folder: "/Users/me/work/notes",
  realFolder: "/Users/me/work/notes",
  ancestors: ["/Users/me/work", "/Users/me", "/Users"],
};

const server: TrustItem = {
  kind: "mcp-server",
  key: SERVER,
  machine: machineOfHost("box"),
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
  was: {
    transport: "stdio",
    command: "npx",
    args: ["-y", "@acme/docs", { hidden: true, hash: "h" }],
    env: [{ name: "API_KEY", value: { hidden: true, hash: "h1" } }],
    package: {
      launcher: "npx",
      ecosystem: "npm",
      spec: "@acme/docs",
      name: "@acme/docs",
      pinned: false,
      resolved: {
        kind: "resolved",
        version: "1.1.0",
        digest: "sha512-ZyXwVuTsRqPo",
        from: "npm view",
      },
    },
  },
  required: false,
};

const review: TrustReviewWire = {
  sheetId: "b1",
  entries: [
    {
      item: repository,
      requesters: [agent(anAgentId("Reviewer")), agent(anAgentId("Writer"))],
    },
    { item: server, requesters: [agent(anAgentId("Builder"))] },
  ],
};

function rows() {
  return screen.getAllByRole("checkbox");
}

describe("the trust question", () => {
  it("shows what each row is, where, on which machine, and for whom, with nothing checked", () => {
    render(<TrustReview review={review} onAnswer={vi.fn()} />);
    // The dialog itself, with nothing of the sheet's own around it.
    expect(screen.getByRole("alertdialog")).toHaveAccessibleName("信頼を確認");
    expect(rows()).toHaveLength(2);
    for (const row of rows()) expect(row).not.toBeChecked();
    const [repo, mcp] = rows();
    expect(repo).toHaveAccessibleName(
      "このマシン の リポジトリ /Users/me/work/app",
    );
    expect(facts(repo!)).toMatchObject({
      依頼元: "ReviewerWriter",
      マシン: "このマシン",
      "Git ディレクトリ": "/Users/me/work/app/.git",
      開くフォルダ: "/Users/me/work/app-review",
    });
    expect(facts(repo!)["範囲"]).toContain("フックを含む");
    expect(mcp).toHaveAccessibleName("box（SSH） の MCP サーバー docs");
    expect(facts(mcp!)).toMatchObject({
      実行: "npx -y @acme/docs ‹hidden›",
      変更あり: "前に信頼したときと違うところ: 解決先、環境",
      解決先:
        "前: 1.1.0 · sha512:ZyXwVuTsRqPo… · npm view から今: 1.2.0 · sha512:AbCdEfGhIjKl… · npm view から",
      環境: "API_KEY=‹hidden›API_KEY の値（非表示）が変わった",
      検出場所: "/srv/tool/.mcp.json",
      任意: "信頼しなければ、エージェントはこれなしで起動する。",
    });
    expect(facts(mcp!)["パッケージ"]).toMatch(/^@acme\/docs \(npm, 固定なし/u);
    // What it runs here, and that it is not what was trusted, come first and
    // on the warning's ground.
    const [first] = mcp!.querySelectorAll("dt");
    expect(first).toHaveTextContent("変更あり");
    expect(first!.closest(".mac-reach")).toHaveAttribute(
      "data-tone",
      "warning",
    );
    expect(
      screen.getByRole("button", { name: "選択したものを信頼" }),
    ).toBeDisabled();
    // The rows are one tab stop.
    expect(repo).toHaveAttribute("tabindex", "0");
    expect(mcp).toHaveAttribute("tabindex", "-1");
  });

  it.each([repository, folder])(
    "says what is used of the machine before the rest, whole ($unit.kind)",
    (item) => {
      const because = [
        {
          purpose: "ビルドする",
          reach: {
            says: "使うもの",
            facts: [
              { label: "引数", values: ["-v", "/:/host"] },
              { label: "features", values: ["one"], note: "読めません" },
            ],
            besides: "ほかは出ません。",
          },
        },
      ];
      render(
        <TrustReview
          review={{
            sheetId: "b1",
            entries: [
              {
                item: { ...item, because },
                requesters: [{ name: "ビルド", waits: "build" }],
              },
            ],
          }}
          onAnswer={vi.fn()}
        />,
      );
      const thing = screen.getByRole("group", { name: /^このマシン の/u });
      expect(
        [...thing.querySelectorAll("dt")]
          .slice(0, 3)
          .map((one) => one.textContent),
      ).toEqual(["引数", "features", "目的"]);
      expect(screen.getByText("/:/host")).toBeInTheDocument();
      expect(thing).toHaveTextContent("one読めません");
      expect(thing).toHaveTextContent("ほかは出ません。");
    },
  );

  describe("with one thing to trust", () => {
    const alone: TrustReviewWire = {
      sheetId: "b1",
      entries: [{ item: folder, requesters: [agent(anAgentId("Notes"))] }],
    };
    const button = (name: string) => screen.getByRole("button", { name });

    it("has no box: the button names it and trusts it", () => {
      const onAnswer = vi.fn(() => Promise.resolve());
      render(<TrustReview review={alone} onAnswer={onAnswer} />);
      expect(screen.queryByRole("checkbox")).toBeNull();
      fireEvent.click(button("このフォルダを信頼"));
      expect(onAnswer).toHaveBeenCalledWith([FOLDER], [{ key: FOLDER }]);
    });

    it.each([
      [repository, "このリポジトリを信頼"],
      [server, "この MCP サーバーを信頼"],
    ])("is named by what it is (%#)", (item, name) => {
      render(
        <TrustReview
          review={{
            sheetId: "b1",
            entries: [{ item, requesters: [agent(anAgentId("A"))] }],
          }}
          onAnswer={vi.fn()}
        />,
      );
      expect(button(name)).toBeEnabled();
    });

    it("says on the button that more than itself is chosen, and trusts that", () => {
      const onAnswer = vi.fn(() => Promise.resolve());
      render(<TrustReview review={alone} onAnswer={onAnswer} />);
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "/Users/me/work" },
      });
      expect(
        screen.queryByRole("button", { name: "このフォルダを信頼" }),
      ).toBeNull();
      fireEvent.click(button("選んだフォルダ以下をすべて信頼"));
      expect(onAnswer).toHaveBeenCalledWith(
        [FOLDER],
        [{ key: FOLDER, parent: "/Users/me/work" }],
      );
    });

    it("takes nothing typed without reading for an answer, and Return for Cancel once the keys are on it", () => {
      const onAnswer = vi.fn(() => Promise.resolve());
      render(<TrustReview review={alone} onAnswer={onAnswer} />);
      expect(screen.getByRole("group", { name: "信頼するもの" })).toHaveFocus();
      for (const key of [..."hello there", "Enter"])
        fireEvent.keyDown(document.activeElement!, { key });
      expect(onAnswer).not.toHaveBeenCalled();
      // The filled button is the one Return is for.
      expect(button("キャンセル")).toHaveAttribute("data-kind", "primary");
      expect(button("このフォルダを信頼")).not.toHaveAttribute("data-kind");
    });

    it("becomes boxes, none checked, when a second joins, and stays so", () => {
      const onAnswer = vi.fn(() => Promise.resolve());
      const { rerender } = render(
        <TrustReview review={alone} onAnswer={onAnswer} />,
      );
      const two = {
        ...alone,
        entries: [...alone.entries, review.entries[1]!],
      };
      rerender(<TrustReview review={two} onAnswer={onAnswer} />);
      expect(rows()).toHaveLength(2);
      for (const row of rows()) expect(row).not.toBeChecked();
      expect(button("選択したものを信頼")).toBeDisabled();
      rerender(<TrustReview review={alone} onAnswer={onAnswer} />);
      expect(rows()).toHaveLength(1);
      expect(button("選択したものを信頼")).toBeDisabled();
    });
  });

  it("says what waits now, and no more", () => {
    const { rerender } = render(
      <TrustReview
        review={{
          sheetId: "b1",
          entries: [
            { item: folder, requesters: [{ name: "x", waits: "build" }] },
          ],
        }}
        onAnswer={vi.fn()}
      />,
    );
    const note = () => screen.getByRole("status").textContent;
    expect(note()).toBe(
      "信頼すると、Dev Container をビルドするかの確認に進みます。",
    );
    rerender(<TrustReview review={review} onAnswer={vi.fn()} />);
    expect(note()).toBe(
      "信頼すると、待っているエージェントが起動します。信頼しないサーバーは、CLI が許す範囲で除外します。",
    );
    rerender(
      <TrustReview
        review={{
          sheetId: "b1",
          entries: [
            {
              item: folder,
              requesters: [
                { name: "x", waits: "editor" },
                agent(anAgentId("A")),
              ],
            },
          ],
        }}
        onAnswer={vi.fn()}
      />,
    );
    expect(note()).toBe(
      "信頼すると、待っているエージェントが起動し、言語サーバーと拡張機能がフォルダの設定で動きます。",
    );
  });

  it("starts the keyboard on no row: what is typed without reading trusts nothing", () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    render(<TrustReview review={review} onAnswer={onAnswer} />);
    const list = screen.getByRole("group", { name: "信頼するもの" });
    expect(list).toHaveFocus();
    for (const key of [..."hello there", "Enter"])
      fireEvent.keyDown(document.activeElement!, { key });
    for (const row of rows()) expect(row).not.toBeChecked();
    expect(onAnswer).not.toHaveBeenCalled();
    // An arrow, or Tab, goes to a row.
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(rows()[0]).toHaveFocus();
    list.focus();
    fireEvent.keyDown(list, { key: "Tab" });
    expect(rows()[0]).toHaveFocus();
    list.focus();
    fireEvent.keyDown(list, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveFocus();
  });

  it("is answered from the keyboard: arrows move, Space checks, Return trusts what is checked", () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    render(<TrustReview review={review} onAnswer={onAnswer} />);
    const [repo, mcp] = rows();
    // Return with nothing checked trusts nothing.
    fireEvent.keyDown(repo!, { key: "Enter" });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.keyDown(repo!, { key: "ArrowDown" });
    expect(mcp).toHaveFocus();
    fireEvent.keyDown(mcp!, { key: " " });
    expect(mcp).toBeChecked();
    fireEvent.keyDown(mcp!, { key: "ArrowUp" });
    fireEvent.keyDown(repo!, { key: " " });
    fireEvent.keyDown(repo!, { key: " " });
    expect(repo).not.toBeChecked();
    fireEvent.keyDown(repo!, { key: "Enter" });
    expect(onAnswer).toHaveBeenCalledWith(
      [REPOSITORY, SERVER],
      [{ key: SERVER }],
    );
  });

  it("trusts everything under a folder above, and shows which row that covers", () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    render(
      <TrustReview
        review={{
          sheetId: "b2",
          entries: [
            { item: repository, requesters: [agent(anAgentId("Reviewer"))] },
            { item: folder, requesters: [agent(anAgentId("Notes"))] },
          ],
        }}
        onAnswer={onAnswer}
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
    expect(onAnswer).toHaveBeenCalledWith(
      [REPOSITORY, FOLDER],
      [
        { key: REPOSITORY, parent: "/Users/me/work" },
        { key: FOLDER, parent: "/Users/me/work" },
      ],
    );
  });

  it("cancels on Escape or the Cancel button, once: no to every row on it", () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    render(<TrustReview review={review} onAnswer={onAnswer} />);
    fireEvent.keyDown(rows()[0]!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
    // Pressed again before main took the sheet down: one answer.
    expect(onAnswer.mock.calls).toEqual([[[REPOSITORY, SERVER], []]]);
  });

  it("keeps what was checked when more joins, and the new row arrives unchecked", () => {
    const onAnswer = vi.fn(() => Promise.resolve());
    const { rerender } = render(
      <TrustReview review={review} onAnswer={onAnswer} />,
    );
    fireEvent.click(rows()[0]!);
    const more = {
      ...review,
      entries: [
        ...review.entries,
        { item: folder, requesters: [agent(anAgentId("N"))] },
      ],
    };
    rerender(<TrustReview review={more} onAnswer={onAnswer} />);
    expect(rows().map((row) => row.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "選択したものを信頼" }));
    expect(onAnswer).toHaveBeenCalledWith(
      [REPOSITORY, SERVER, FOLDER],
      [{ key: REPOSITORY }],
    );
  });
});
