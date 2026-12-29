// @vitest-environment jsdom

/**
 * The confirmation on the modal layer, from the moment it is put there.
 *
 * The picker page is a second page with its own model client: it is created
 * when the first modal opens and its projection arrives over IPC some
 * milliseconds later. So the alert is mounted, always, before it can know
 * anything about the Agent it is asking about — and "I do not know yet" is not
 * "the Agent is gone". Reading them as the same thing is what left the layer
 * on screen with nothing drawn on it.
 */

import { confirmationId } from "../../model/intents";
import { agentProfileId } from "../../model/ids";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShellBridge } from "../../ipc/contract";
import type {
  AppSnapshotWire,
  ConfirmationPurposeWire,
} from "../../ipc/appShell";
import { PickerProvider } from "./PickerContext";
import { CloseConfirmation } from "./CloseConfirmation";
import {
  AGENT_ID,
  agentWire,
  installBridge,
  snapshotOf,
  updated,
  WORKSPACE_ID,
} from "./sheet.fixture";

const CONFIRMATION_ID = confirmationId("0d2f8f8e-1f37-4a1f-9b3d-1b0a5a5c6d7e");

const snapshotWith = (agents: boolean) =>
  snapshotOf(agents ? [agentWire()] : []);

// jsdom implements no layout, so it has no `scrollIntoView`. Keeping the
// selected row visible is the picker's job, not this file's subject.
Element.prototype.scrollIntoView = vi.fn();

const STOP_AGENT: ConfirmationPurposeWire = {
  kind: "agent_close",
  agentId: AGENT_ID,
};

/** A workspace with something open in it, which is the only case that asks. */
const CLOSE_WORKSPACE: ConfirmationPurposeWire = {
  kind: "workspace_close",
  inspection: {
    workspaceId: WORKSPACE_ID,
    workspaceLabel: "folderA",
    agents: {
      kind: "busy",
      count: 2,
      each: ["「調査」: 進行中のターン", "「質問」: 回答を待っている質問"],
    },
    terminalProcesses: { kind: "clean" },
    unsavedEditors: { kind: "unsaved", tabs: ["main.ts", "Untitled-1"] },
    looseCommits: { kind: "clean" },
    idle: { agents: 0, terminals: 0 },
  },
  worktree: "keep",
};

function closeWorkspaceWith(
  unsavedEditors: Extract<
    ConfirmationPurposeWire,
    { kind: "workspace_close" }
  >["inspection"]["unsavedEditors"],
): ConfirmationPurposeWire {
  if (CLOSE_WORKSPACE.kind !== "workspace_close") throw new Error("fixture");
  return {
    kind: "workspace_close",
    inspection: { ...CLOSE_WORKSPACE.inspection, unsavedEditors },
    worktree: CLOSE_WORKSPACE.worktree,
  };
}

function mount(
  snapshot: AppSnapshotWire,
  onDismiss: () => void,
  purpose: ConfirmationPurposeWire = STOP_AGENT,
  dispatch = vi.fn<ShellBridge["dispatch"]>(async () => updated(snapshot)),
) {
  installBridge(snapshot, { dispatch });
  render(
    <PickerProvider>
      <CloseConfirmation
        request={{
          kind: "close-confirmation",
          confirmationId: CONFIRMATION_ID,
          purpose,
        }}
        onDismiss={onDismiss}
      />
    </PickerProvider>,
  );
  return dispatch;
}

/** The rows, in the order the arrows and Return walk them. */
function rows(): string[] {
  return within(screen.getByRole("alertdialog"))
    .getAllByRole("button")
    .map((row) => row.textContent ?? "");
}

describe("stopping an Agent, asked on the modal layer", () => {
  afterEach(cleanup);

  it("asks the question instead of taking itself off screen", async () => {
    const onDismiss = vi.fn();
    mount(snapshotWith(true), onDismiss);

    await waitFor(() => {
      expect(
        screen.getByText("「claude 1」を閉じますか？"),
      ).toBeInTheDocument();
    });
    // Nothing settled it, so nothing may close it: a modal that closes itself
    // leaves the layer up with an empty page on it.
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("stops asking once the Agent it asks about is gone", async () => {
    const onDismiss = vi.fn();
    mount(snapshotWith(false), onDismiss);
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  /**
   * A confirmation is a list with as many rows as there are answers and the
   * safe one first — the rule in `Picker`'s docstring. It was two buttons with
   * the destructive one under Return, which is the opposite arrangement.
   */
  it("offers two answers, with Cancel last and therefore under Return", async () => {
    mount(snapshotWith(true), vi.fn());
    await waitFor(() => {
      expect(rows()).toEqual(["閉じる", "キャンセル"]);
    });
    expect(
      within(screen.getByRole("alertdialog")).getAllByRole("button").at(-1),
    ).toHaveAttribute("data-kind", "primary");
  });

  it("stops nothing on Return, because Cancel is the default answer", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith(true), onDismiss);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });

    expect(dispatch).not.toHaveBeenCalled();
    // Cancelling settles the confirmation, so the modal goes.
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("stops nothing on Escape, which means what Cancel means", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith(true), onDismiss);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });

    expect(dispatch).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("stops the Agent on its own answer", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith(true), onDismiss);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "confirm_close_agent",
        confirmationId: CONFIRMATION_ID,
      });
    });
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  /**
   * Main takes a confirmation once: the answer consumes it and then the act
   * runs, so an act that failed has used it up. A sheet that stood there
   * offering it again could only be refused — "The requested action is not
   * available", which is what a failed Restart Session said the second time.
   * The failure is the page root's to say; the question is over.
   */
  it("goes when the answer failed, rather than offering a used confirmation again", async () => {
    const onDismiss = vi.fn();
    const failed = vi.fn<ShellBridge["dispatch"]>(() =>
      Promise.reject(new Error("the restart failed")),
    );
    mount(snapshotWith(true), onDismiss, STOP_AGENT, failed);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));

    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("closing a workspace with things open in it", () => {
  afterEach(cleanup);

  it("names the workspace and offers the two answers", async () => {
    mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(screen.getByText("「folderA」を閉じますか？")).toBeInTheDocument();
    });
    expect(rows()).toEqual([
      "保存せずに閉じる",
      "保存して閉じる",
      "キャンセル",
    ]);
    // Agents are at work in it: Return stops none of them.
    expect(screen.getByRole("button", { name: "キャンセル" })).toHaveAttribute(
      "data-kind",
      "primary",
    );
  });

  it("saves and closes on Return where unsaved files are all there is to lose", async () => {
    const purpose = closeWorkspaceWith({ kind: "unsaved", tabs: ["main.ts"] });
    if (purpose.kind !== "workspace_close") throw new Error("fixture");
    const dispatch = mount(snapshotWith(true), vi.fn(), {
      ...purpose,
      inspection: { ...purpose.inspection, agents: { kind: "clean" } },
    });
    await waitFor(() => {
      expect(rows()).toEqual([
        "保存せずに閉じる",
        "キャンセル",
        "保存して閉じる",
      ]);
    });
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Enter" });
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "confirm_close_workspace",
        confirmationId: CONFIRMATION_ID,
        save: true,
      });
    });
  });

  it("names the buffer that has no file name, and how to keep it, instead of offering to save", async () => {
    mount(
      snapshotWith(true),
      vi.fn(),
      closeWorkspaceWith({ kind: "unsaved", tabs: ["main.ts", "[無名]"] }),
    );
    await waitFor(() => {
      expect(
        screen.getByText(/\[無名\] はファイル名がないので.*:w <ファイル名>/u),
      ).toBeInTheDocument();
    });
    expect(rows()).toEqual(["閉じる", "キャンセル"]);
  });

  /** What each fact of the question says, a line each, by its label. */
  const facts = () =>
    Object.fromEntries(
      [...document.querySelectorAll(".mac-facts > div")].map((one) => [
        one.querySelector("dt")!.textContent,
        [...one.querySelectorAll("dd > div")].map((line) => line.textContent),
      ]),
    );

  it("says all that is lost, all that stops and what else closes, each by its name", async () => {
    const purpose = closeWorkspaceWith({
      kind: "unsaved",
      tabs: ["main.ts", "b.ts"],
    });
    if (purpose.kind !== "workspace_close") throw new Error("fixture");
    mount(snapshotWith(true), vi.fn(), {
      ...purpose,
      inspection: {
        ...purpose.inspection,
        terminalProcesses: {
          kind: "busy",
          count: 1,
          each: ["「sleep · alpha」: 実行中の sleep"],
        },
        idle: { agents: 1, terminals: 2 },
      },
    });
    await screen.findByRole("alertdialog");
    expect(facts()).toEqual({
      失われるもの: [
        "「main.ts」: 保存していない変更",
        "「b.ts」: 保存していない変更",
      ],
      止まるもの: [
        "「調査」: 進行中のターン",
        "「質問」: 回答を待っている質問",
        "「sleep · alpha」: 実行中の sleep",
      ],
      ほかに閉じるもの: [
        "待機中のエージェント 1 件",
        "何も実行していないターミナル 2 件",
      ],
    });
  });

  it("does not list what there is none of", async () => {
    mount(snapshotWith(true), vi.fn(), closeWorkspaceWith({ kind: "clean" }));
    await screen.findByRole("alertdialog");
    expect(Object.keys(facts())).toEqual(["止まるもの"]);
  });

  it("counts the commits no branch has, and says nothing brings them back", async () => {
    if (CLOSE_WORKSPACE.kind !== "workspace_close") throw new Error("fixture");
    mount(snapshotWith(true), vi.fn(), {
      ...CLOSE_WORKSPACE,
      inspection: {
        ...CLOSE_WORKSPACE.inspection,
        looseCommits: { kind: "busy", count: 3 },
      },
      worktree: "remove",
    });
    await waitFor(() => {
      expect(
        screen.getByText(
          /どのブランチにもないコミットが 3 件あります。消すと元に戻せません。/u,
        ),
      ).toBeInTheDocument();
    });
    expect(facts()["失われるもの"]).toContain(
      "どのブランチにもないコミット 3 件",
    );
    expect(rows()).toEqual(["閉じる", "キャンセル"]);
  });

  it("names five tabs and counts the rest", async () => {
    mount(
      snapshotWith(true),
      vi.fn(),
      closeWorkspaceWith({
        kind: "unsaved",
        tabs: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.ts"],
      }),
    );
    await waitFor(() => {
      expect(facts()["失われるもの"]?.slice(-2)).toEqual([
        "「e.ts」: 保存していない変更",
        "ほか 2 件の保存していない変更",
      ]);
    });
  });

  /** Not being able to read the editor is not the editor being clean. */
  it("says when the unsaved files could not be read", async () => {
    mount(
      snapshotWith(true),
      vi.fn(),
      closeWorkspaceWith({
        kind: "unknown",
        diagnostic: "close_editor_unresponsive",
        reason: { message: "timed out", shown: "応答なし" },
      }),
    );
    await waitFor(() => {
      expect(facts()["失われるもの"]).toEqual([
        "未保存のファイル: エディタが応答しませんでした。 応答なし",
      ]);
    });
    expect(rows()).toEqual(["閉じる", "キャンセル"]);
  });

  for (const worktree of ["remove", "remove-anyway"] as const) {
    it(`says the folder is removed when the close is "${worktree}"`, async () => {
      mount(snapshotWith(true), vi.fn(), { ...CLOSE_WORKSPACE, worktree });
      await waitFor(() => {
        expect(facts()["失われるもの"]).toContain(
          "ワークツリーのフォルダ: ディスクから削除される",
        );
      });
      // A file written into it would go with it.
      expect(rows()).toEqual(["閉じる", "キャンセル"]);
    });
  }

  it("does not mention the folder when the worktree is kept", async () => {
    mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(facts()["失われるもの"]).toBeDefined();
    });
    expect(screen.queryByText(/ワークツリー/u)).not.toBeInTheDocument();
  });

  it("closes the workspace on its own answer", async () => {
    const dispatch = mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(rows()).toHaveLength(3);
    });

    fireEvent.click(screen.getByRole("button", { name: "保存せずに閉じる" }));

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "confirm_close_workspace",
        confirmationId: CONFIRMATION_ID,
      });
    });
  });
});

/**
 * A restart stops the Agent's CLI where it stands before it starts it again,
 * so it is asked about when the Agent is not idle, exactly as a stop is, and
 * says what stops with it and what stays.
 */
describe("restarting an Agent's session that is not idle, asked on the modal layer", () => {
  afterEach(cleanup);

  it("names the Agent, what stops, and restarts on its own answer", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith(true), onDismiss, {
      kind: "agent_restart",
      agentId: AGENT_ID,
    });
    await waitFor(() => {
      expect(
        screen.getByText("「claude 1」のセッションを再起動しますか？"),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        "このエージェントは作業中です。再起動すると、実行中のターン、回答待ちの質問、起動したサブエージェントやバックグラウンドタスクは停止します。会話は残ります。",
      ),
    ).toBeInTheDocument();
    expect(rows()).toEqual(["セッションを再起動", "キャンセル"]);
    fireEvent.click(screen.getByRole("button", { name: "セッションを再起動" }));
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "confirm_restart_agent",
        confirmationId: CONFIRMATION_ID,
      });
    });
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });
});

describe("restarting an Agent that runs the person's own command", () => {
  afterEach(cleanup);

  it("says it starts from the beginning, never that a conversation stays", async () => {
    const snapshot = snapshotWith(true);
    mount(
      {
        ...snapshot,
        workspaces: snapshot.workspaces.map((workspace) => ({
          ...workspace,
          agents: workspace.agents.map((agent) => ({
            ...agent,
            presentation: "tui" as const,
            profile: {
              id: agentProfileId("custom"),
              kind: "custom" as const,
              chosenModel: undefined,
            },
          })),
        })),
      },
      vi.fn(),
      { kind: "agent_restart", agentId: AGENT_ID },
    );
    await waitFor(() => {
      expect(
        screen.getByText(/同じコマンドを同じターミナルで始めから動かします/),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/会話は残ります/)).toBeNull();
  });
});

/**
 * A confirmation renders from its purpose and nothing else.
 *
 * The subject used to travel beside the purpose, and the page recovered it by
 * sniffing the request it had sent — `intent.type === "request_close_agent" ? … :
 * pendingConfirmation?.agentId : undefined`, a three-way chain reading the
 * state it was about to overwrite. It said nothing at all for a confirmation
 * main raised on its own, which is the one the chord and the menu produce.
 */
describe("what a confirmation knows about itself", () => {
  afterEach(cleanup);

  it("names the Agent from the purpose, with nothing beside it", async () => {
    // Nothing was dispatched from this page: the sheet is handed the purpose
    // and has to be able to draw the whole question out of it.
    mount(snapshotWith(true), vi.fn(), {
      kind: "agent_close",
      agentId: AGENT_ID,
    });
    await waitFor(() => {
      expect(
        screen.getByText("「claude 1」を閉じますか？"),
      ).toBeInTheDocument();
    });
  });

  it("names the loop and the goal that end with it, and says how they come back", async () => {
    const on = {
      ...agentWire(),
      drawn: { status: "idle" as const, unread: undefined },
      loop: "CI を見る",
    };
    mount(snapshotOf([on]), vi.fn(), STOP_AGENT);
    expect(await screen.findByText("繰り返し「CI を見る」")).toBeVisible();
    expect(
      screen.getByText(
        "会話は残り、「最近閉じた項目」から開き直せます。開き直すと、繰り返しは一時停止していて、「再開」を押すと続きます。",
      ),
    ).toBeVisible();
  });

  it("answers each purpose with that purpose's own intent", async () => {
    for (const [purpose, expected] of [
      [
        {
          kind: "agent_close",
          agentId: AGENT_ID,
        } as ConfirmationPurposeWire,
        { type: "confirm_close_agent", confirmationId: CONFIRMATION_ID },
      ],
      [
        { kind: "agent_restart", agentId: AGENT_ID } as ConfirmationPurposeWire,
        { type: "confirm_restart_agent", confirmationId: CONFIRMATION_ID },
      ],
      [
        CLOSE_WORKSPACE,
        { type: "confirm_close_workspace", confirmationId: CONFIRMATION_ID },
      ],
    ] as const) {
      const dispatch = mount(snapshotWith(true), vi.fn(), purpose);
      await waitFor(() => {
        expect(rows().length).toBeGreaterThan(1);
      });
      fireEvent.click(screen.getByRole("button", { name: rows()[0]! }));
      await waitFor(() => {
        expect(dispatch).toHaveBeenCalledWith(expected);
      });
      cleanup();
    }
  });
});

/**
 * Every confirmation this sheet asks has one Cancel. The rows are the
 * answers, so Cancel is a row, and a footer button saying Cancel again under
 * "Cancel — Leave the Agent running." was the same answer drawn twice.
 */
describe("the one Cancel a confirmation has", () => {
  afterEach(cleanup);

  for (const [name, purpose] of [
    ["a stop", STOP_AGENT],
    ["a close", CLOSE_WORKSPACE],
  ] as const) {
    it(`is its last answer, the one under Return, and nothing else, for ${name}`, async () => {
      mount(snapshotWith(true), vi.fn(), purpose);
      await waitFor(() => {
        expect(rows().length).toBeGreaterThan(1);
      });
      expect(rows().at(-1)).toBe("キャンセル");
      expect(
        screen.getAllByRole("button", { name: "キャンセル" }),
      ).toHaveLength(1);
    });
  }
});
