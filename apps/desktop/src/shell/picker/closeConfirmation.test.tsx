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

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentProfiles,
  AppAppearance,
  AppOutcome,
  AppSnapshot,
  ConfirmationPurposeWire,
} from "../../ipc/appShell";
import { PickerProvider } from "./PickerContext";
import type { PickerBridge } from "../../ipc/contract";
import { CloseConfirmationSheet } from "./CloseConfirmationSheet";
import {
  SCRATCH_ID,
  scratchWorkspace,
} from "../components/sidebar/scratchFixture";

const AGENT_ID = "5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d";
const WORKSPACE_ID = "63752e9f-c93d-4d49-87f0-70f352eea8b0";
const CONFIRMATION_ID = "0d2f8f8e-1f37-4a1f-9b3d-1b0a5a5c6d7e";

function snapshotWith(agents: boolean): AppSnapshot {
  return {
    schemaVersion: 1,
    revision: 7,
    readiness: "ready",
    editorHost: { status: "ready", host: "local" } as AppSnapshot["editorHost"],
    layout: {
      kind: "split",
      editorKey: `workspace-editor:${WORKSPACE_ID}`,
      agentKey: `agent:${AGENT_ID}`,
    },
    selection: {
      context: { kind: "agent", agentId: AGENT_ID },
    } as AppSnapshot["selection"],
    sidebar: { width: 240 } as AppSnapshot["sidebar"],
    splitRatio: 0.55,
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [
      scratchWorkspace(),
      {
        id: WORKSPACE_ID,
        label: "folderA",
        location: { kind: "local" },
        root: "/tmp/folderA",
        displayRoot: "/tmp/folderA",
        key: "/tmp/folderA",
        groupKey: "/tmp/folderA",
        selectedPath: "/tmp/folderA",
        state: { kind: "available" } as never,
        close: { kind: "idle" } as never,
        canCreateAgent: true,
        agents: agents
          ? [
              {
                id: AGENT_ID,
                workspaceId: WORKSPACE_ID,
                displayName: "claude 1",
                profileId: "claude",
                ordinal: 1,
                status: "working",
                unread: undefined,
                activity: undefined,
                injection: {
                  queued: 0,
                  waitingFor: "nothing_queued",
                  lastResult: undefined,
                },
                controlState: { kind: "running" } as never,
                runtimeHealth: { kind: "healthy" } as never,
              },
            ]
          : [],
      },
    ],
  } as AppSnapshot;
}

const APPEARANCE = {
  sequence: 1,
  colorScheme: "light",
  sidebarDensity: "comfortable",
  terminalFontFamily: "monospace",
  terminalFontSize: 12,
  terminalLineHeight: 1.2,
  terminalMargin: 8,
  terminalTheme: { background: "#fff", foreground: "#000" },
} as unknown as AppAppearance;

const PROFILES: AgentProfiles = {
  sequence: 2,
  availability: "available",
  profiles: [],
} as unknown as AgentProfiles;

/**
 * A transport whose projections arrive after the first render, which is the
 * only way they ever arrive on the picker page.
 */
function client(
  snapshot: AppSnapshot,
  dispatch: (action: unknown) => Promise<AppOutcome | undefined>,
): PickerBridge {
  const later = <T,>(value: T) =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value), 0));
  return {
    getSnapshot: () => later(snapshot),
    getAppearance: () => later(APPEARANCE),
    getAgentProfiles: () => later(PROFILES),
    replay: () => later({ cursor: 0, events: [], snapshot }),
    dispatch,
    onSnapshot: () => () => undefined,
    onTheme: () => () => undefined,
    onAppearance: () => () => undefined,
    getWindowTitle: async () => "DevHub",
    onWindowTitle: () => () => undefined,
    onAgentProfiles: () => () => undefined,
    onAppCondition: () => () => undefined,
    onNativeError: () => () => undefined,
    onWorkspacePicker: () => () => undefined,
    getRepositoryStatus: () => later({ sequence: 0, workspaces: [] }),
    onRepositoryStatus: () => () => undefined,
    startWorkspacePicker: async () => "",
    cancelWorkspacePicker: async () => undefined,
    selectWorkspacePicker: async () => ({}) as never,
    chooseWorkspaceFolder: async () => undefined,
    openSettings: async () => undefined,
    openLink: async () => undefined,
    openModal: async () => "",
    closeModal: async () => undefined,
    raiseFailure: () => undefined,
  } as unknown as PickerBridge;
}

// jsdom implements no layout, so it has no `scrollIntoView`. Keeping the
// selected row visible is the picker's job, not this file's subject.
Element.prototype.scrollIntoView = vi.fn();

const STOP_AGENT: ConfirmationPurposeWire = {
  kind: "agent_stop",
  agentId: AGENT_ID,
};

/** A workspace with something open in it, which is the only case that asks. */
const CLOSE_WORKSPACE: ConfirmationPurposeWire = {
  kind: "workspace_close",
  inspection: {
    workspaceId: WORKSPACE_ID,
    workspaceLabel: "folderA",
    agents: { kind: "busy", count: 2 },
    terminalPanes: { kind: "clean" },
    terminalProcesses: { kind: "clean" },
    terminalWindows: { kind: "clean" },
    unsavedEditors: { kind: "unsaved", tabs: ["main.ts", "Untitled-1"] },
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
  snapshot: AppSnapshot,
  onDismiss: () => void,
  purpose: ConfirmationPurposeWire = STOP_AGENT,
  dispatch = vi.fn(
    async (): Promise<AppOutcome | undefined> =>
      ({ kind: "applied", snapshot }) as never,
  ),
) {
  // The bridge is what a page has, so the fake is installed the way the
  // preload installs the real one.
  window.devhub = client(snapshot, dispatch);
  render(
    <PickerProvider>
      <CloseConfirmationSheet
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
  return screen
    .getAllByRole("option")
    .map((row) => row.querySelector(".mac-list-title")?.textContent ?? "");
}

describe("stopping an Agent, asked on the modal layer", () => {
  afterEach(cleanup);

  it("asks the question instead of taking itself off screen", async () => {
    const onDismiss = vi.fn();
    mount(snapshotWith(true), onDismiss);

    await waitFor(() => {
      expect(
        screen.getByText("「claude 1」を停止しますか？"),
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
  it("offers two rows, with Cancel first and therefore under Return", async () => {
    mount(snapshotWith(true), vi.fn());
    await waitFor(() => {
      expect(rows()).toEqual(["キャンセル", "エージェントを停止"]);
    });
    expect(screen.getAllByRole("option")[0]).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("stops nothing on Return, because Cancel is the row it lands on", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith(true), onDismiss);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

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

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(dispatch).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("stops the Agent on the second row", async () => {
    const onDismiss = vi.fn();
    const dispatch = mount(snapshotWith(true), onDismiss);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.click(screen.getByText("エージェントを停止"));

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "confirm_stop_agent",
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
    const failed = vi.fn(
      async (): Promise<AppOutcome | undefined> => undefined,
    );
    mount(snapshotWith(true), onDismiss, STOP_AGENT, failed);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.click(screen.getByText("エージェントを停止"));

    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

/**
 * A continue stops the Agent it replaces once the new one runs, so it is asked
 * about when that Agent is not idle, exactly as a stop is — and says what
 * stops with it, which is the one thing a person deciding needs to know.
 */
describe("continuing an Agent that is not idle, asked on the modal layer", () => {
  afterEach(cleanup);

  for (const [presentation, where, row] of [
    ["tui", "ターミナル", "ターミナルで続ける"],
    ["gui", "GUI", "GUI で続ける"],
  ] as const) {
    const purpose: ConfirmationPurposeWire = {
      kind: "agent_continue",
      agentId: AGENT_ID,
      presentation,
    };

    it(`names the Agent and where it goes on (${presentation}), and what stops`, async () => {
      mount(snapshotWith(true), vi.fn(), purpose);
      await waitFor(() => {
        expect(
          screen.getByText(`「claude 1」を${where}で続けますか？`),
        ).toBeInTheDocument();
      });
      expect(
        screen.getByText(
          "待機中ではありません。CLI を停止し、新しいエージェントでセッションを再開します: 実行中のターン、回答待ちの質問、起動したサブエージェントやバックグラウンドタスクも一緒に停止します。",
        ),
      ).toBeInTheDocument();
      expect(rows()).toEqual(["キャンセル", row]);
    });

    it(`continues on the second row (${presentation})`, async () => {
      const onDismiss = vi.fn();
      const dispatch = mount(snapshotWith(true), onDismiss, purpose);
      await waitFor(() => {
        expect(rows()).toHaveLength(2);
      });
      fireEvent.click(screen.getByText(row));
      await waitFor(() => {
        expect(dispatch).toHaveBeenCalledWith({
          type: "confirm_continue_agent",
          confirmationId: CONFIRMATION_ID,
        });
      });
      await waitFor(() => {
        expect(onDismiss).toHaveBeenCalled();
      });
    });
  }

  it("stops asking once the Agent it asks about is gone", async () => {
    const onDismiss = vi.fn();
    mount(snapshotWith(false), onDismiss, {
      kind: "agent_continue",
      agentId: AGENT_ID,
      presentation: "tui",
    });
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalled();
    });
  });

  it("goes when the answer failed, as every confirmation does", async () => {
    const onDismiss = vi.fn();
    const failed = vi.fn(
      async (): Promise<AppOutcome | undefined> => undefined,
    );
    mount(
      snapshotWith(true),
      onDismiss,
      { kind: "agent_continue", agentId: AGENT_ID, presentation: "gui" },
      failed,
    );
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });
    fireEvent.click(screen.getByText("GUI で続ける"));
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
    expect(rows()).toEqual(["キャンセル", "ワークスペースを閉じる"]);
  });

  /**
   * What is open is the whole reason a person hesitates over this question, so
   * it stays on the sheet — under the list, where a picker says things about
   * itself, rather than in a table under a message.
   */
  it("keeps the diagnostics, and only the ones that are not clean", async () => {
    mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(screen.getByText("エージェント")).toBeInTheDocument();
    });
    expect(screen.getByText("2 件処理中")).toBeInTheDocument();
    expect(screen.getByText("未保存のファイル")).toBeInTheDocument();
    expect(screen.getByText("main.ts, Untitled-1")).toBeInTheDocument();
    // A clean resource is not news, and listing it would bury the ones that are.
    expect(
      screen.queryByText("分割したターミナルペイン"),
    ).not.toBeInTheDocument();
  });

  it("says that closing discards the unsaved files", async () => {
    mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(
        screen.getByText(
          "以下のものもすべて閉じます。未保存の変更は破棄されます。",
        ),
      ).toBeInTheDocument();
    });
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
      expect(
        screen.getByText("a.ts, b.ts, c.ts, d.ts, e.ts、ほか 2 件"),
      ).toBeInTheDocument();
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
        reason: "timed out",
      }),
    );
    await waitFor(() => {
      expect(
        screen.getByText(
          "未保存のファイルの有無を読み取れない: 確認できない: エディタが応答しない — timed out",
        ),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        "以下のものもすべて閉じます。未保存の変更は破棄されます。",
      ),
    ).toBeInTheDocument();
  });

  it("does not mention discarding when nothing is unsaved", async () => {
    mount(snapshotWith(true), vi.fn(), closeWorkspaceWith({ kind: "clean" }));
    await waitFor(() => {
      expect(
        screen.getByText("以下のものもすべて閉じます。"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("未保存のファイル")).not.toBeInTheDocument();
  });

  for (const worktree of ["remove", "remove-anyway"] as const) {
    it(`says the folder is removed when the close is "${worktree}"`, async () => {
      mount(snapshotWith(true), vi.fn(), { ...CLOSE_WORKSPACE, worktree });
      await waitFor(() => {
        expect(screen.getByText("ワークツリー")).toBeInTheDocument();
      });
      expect(
        screen.getByText("フォルダはディスクから削除される"),
      ).toBeInTheDocument();
    });
  }

  it("does not mention the folder when the worktree is kept", async () => {
    mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(screen.getByText("未保存のファイル")).toBeInTheDocument();
    });
    expect(screen.queryByText("ワークツリー")).not.toBeInTheDocument();
  });

  it("closes the workspace on the second row", async () => {
    const dispatch = mount(snapshotWith(true), vi.fn(), CLOSE_WORKSPACE);
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
    });

    fireEvent.click(screen.getByText("ワークスペースを閉じる"));

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "confirm_close_workspace",
        confirmationId: CONFIRMATION_ID,
      });
    });
  });
});

/**
 * A confirmation renders from its purpose and nothing else.
 *
 * The subject used to travel beside the purpose, and the page recovered it by
 * sniffing the request it had sent — `intent.type === "stop_agent" ? … :
 * pendingConfirmation?.agentId : undefined`, a three-way chain reading the
 * state it was about to overwrite. It said nothing at all for a confirmation
 * main raised on its own, which is the one the chord and the menu produce.
 */
/**
 * A restart stops the Agent's CLI where it stands before it starts it again,
 * so it is asked about when the Agent is not idle, exactly as a stop is, and
 * says what stops with it and what stays.
 */
describe("restarting an Agent's session that is not idle, asked on the modal layer", () => {
  afterEach(cleanup);

  it("names the Agent, what stops, and restarts on the second row", async () => {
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
        "待機中ではありません。CLI を停止し、同じセッションで再起動します: 実行中のターン、回答待ちの質問、起動したサブエージェントやバックグラウンドタスクも一緒に停止します。",
      ),
    ).toBeInTheDocument();
    expect(rows()).toEqual(["キャンセル", "セッションを再起動"]);
    fireEvent.click(screen.getByText("セッションを再起動"));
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

describe("what a confirmation knows about itself", () => {
  afterEach(cleanup);

  it("names the Agent from the purpose, with nothing beside it", async () => {
    // Nothing was dispatched from this page: the sheet is handed the purpose
    // and has to be able to draw the whole question out of it.
    mount(snapshotWith(true), vi.fn(), {
      kind: "agent_stop",
      agentId: AGENT_ID,
    });
    await waitFor(() => {
      expect(
        screen.getByText("「claude 1」を停止しますか？"),
      ).toBeInTheDocument();
    });
  });

  it("answers each purpose with that purpose's own intent", async () => {
    for (const [purpose, expected] of [
      [
        {
          kind: "agent_stop",
          agentId: AGENT_ID,
        } as ConfirmationPurposeWire,
        { type: "confirm_stop_agent", confirmationId: CONFIRMATION_ID },
      ],
      [
        {
          kind: "agent_continue",
          agentId: AGENT_ID,
          presentation: "tui",
        } as ConfirmationPurposeWire,
        { type: "confirm_continue_agent", confirmationId: CONFIRMATION_ID },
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
        expect(rows()).toHaveLength(2);
      });
      fireEvent.click(screen.getByText(rows()[1]!));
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
    [
      "a continue",
      { kind: "agent_continue", agentId: AGENT_ID, presentation: "tui" },
    ],
    ["a close", CLOSE_WORKSPACE],
  ] as const) {
    it(`is its first row, and nothing else, for ${name}`, async () => {
      mount(snapshotWith(true), vi.fn(), purpose);
      await waitFor(() => {
        expect(rows()).toHaveLength(2);
      });
      expect(rows()[0]).toBe("キャンセル");
      expect(screen.getAllByText("キャンセル")).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "キャンセル" })).toBeNull();
    });
  }
});
