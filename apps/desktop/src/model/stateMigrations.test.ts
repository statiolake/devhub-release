import { aWorkspaceId } from "./ids.testKit.js";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { codex, addRunningAgent } from "./agents.testKit.js";
import { AppModel } from "./appModel.js";
import { AgentProfile } from "./agentProfile.js";
import { applySnapshot, hydrateModel } from "./stateProjection.js";
import {
  freshState,
  STATE_SCHEMA_VERSION,
  validateState,
} from "./stateRecord.js";
import { startState } from "./snapshotKeys.js";
import { oldState, type OldState } from "../main/storage/written.testKit.js";
import { scratchStateFile } from "./stateFile.testKit.js";
import {
  today,
  WS_A,
  WS_B,
  AG_A,
  AG_B,
  populatedModel,
  stateFromSnapshot,
  freshDocument,
} from "./state.testKit.js";
import { localWorkspace } from "./workspaces.testKit.js";

const stateFile = scratchStateFile();

/**
 * What version 3 wrote. Refusing it would quarantine a session over a record
 * this build has no use for, and the Workspace is open: whatever close that
 * file named, nothing was running it by the time the file was read, and the
 * steps are idempotent, so closing again repeats them.
 */
describe("a version-3 file with a close in it", () => {
  function fileWithLifecycle(lifecycle: unknown): OldState {
    return {
      ...oldState("fresh", 3),
      workspaces: [
        {
          workspace_id: WS_A,
          selected_path: "/dev/a",
          canonical_path: "/dev/a",
          location: { kind: "local" },
          lifecycle,
          agents: [],
        },
      ],
    };
  }

  const CLOSING = {
    kind: "closing",
    progress: {
      agents_step: { kind: "done", closed: 2 },
      terminal_closed: true,
      editor_closed: false,
    },
  };
  const CLOSING_FAILED = {
    kind: "closing_failed",
    diagnostic: "cleanup_failed",
    progress: {
      agents_step: { kind: "pending" },
      terminal_closed: false,
      editor_closed: false,
    },
  };

  const stateOf = async (lifecycle: unknown) =>
    (await stateFile.loadedFrom(fileWithLifecycle(lifecycle))).state;

  it("decodes both of them rather than refusing the file", async () => {
    for (const lifecycle of [CLOSING, CLOSING_FAILED]) {
      const state = await stateOf(lifecycle);
      expect(state.schema_version).toBe(STATE_SCHEMA_VERSION);
      expect(state.workspaces[0]!.lifecycle).toEqual({ kind: "available" });
    }
  });

  it("loads the Workspace as open, because it was never closed", async () => {
    for (const lifecycle of [CLOSING, CLOSING_FAILED]) {
      const workspace = hydrateModel(
        await stateOf(lifecycle),
        today(),
      ).snapshot().workspaces[0]!;
      expect(workspace.state).toEqual({ kind: "available" });
      expect(workspace.close).toEqual({ kind: "idle" });
    }
  });

  it("writes the file back with no close in it at all", async () => {
    const written = stateFromSnapshot(
      hydrateModel(await stateOf(CLOSING), today()).snapshot(),
    );
    expect(written.workspaces[0]!.lifecycle).toEqual({ kind: "available" });
    expect(JSON.stringify(written)).not.toContain("agents_step");
    expect(JSON.stringify(written)).not.toContain("progress");
  });
});

describe("a version-14 file whose Agent keeps keys by store name", () => {
  it("loads them as references in devhub://local/, under profile_secret_env", async () => {
    const file = oldState("populated", 14);
    const agent = file.workspaces[0]!.agents[0]!;
    delete agent["profile_secret_env"];
    agent["profile_secrets"] = { CURSOR_API_KEY: "cursor-api-key" };
    const loaded = (await stateFile.loadedFrom(file)).state;
    expect(loaded.schema_version).toBe(STATE_SCHEMA_VERSION);
    const record = loaded.workspaces[0]!.agents[0]!;
    expect(record.profile_secret_env).toEqual({
      CURSOR_API_KEY: "devhub://local/cursor-api-key",
    });
    expect("profile_secrets" in record).toBe(false);
  });
});

describe("an earlier DevHub's file", () => {
  it("migrates a legacy file that still spells the schema as `version`", async () => {
    await stateFile.write(
      JSON.stringify({ ...oldState("fresh", 1), version: 1 }),
    );
    const text = await readFile(stateFile.path, "utf8");
    const store = stateFile.store();
    const load = await store.loadState();
    expect(load.metadata.migrated).toBe(true);
    // Moved forward in memory: the file is written once the run accepts it.
    expect(await readFile(stateFile.path, "utf8")).toBe(text);
    await startState(store, load.state, undefined, () => undefined);
    const written: Record<string, unknown> = JSON.parse(
      await readFile(stateFile.path, "utf8"),
    ) as Record<string, unknown>;
    expect(written["version"]).toBeUndefined();
    expect(written["schema_version"]).toBe(STATE_SCHEMA_VERSION);
  });

  it("takes a version-1 file, activity and all, and drops what it retired", async () => {
    const legacy = {
      ...oldState("fresh", 1),
      navigation: { context: { kind: "global" }, activity: "terminal" },
    };
    const load = await stateFile.loadedFrom(legacy);
    expect(load.metadata.migrated).toBe(true);
    expect(load.state.navigation).toEqual({});
  });

  it("reads the retired `expanded` as nothing, and writes the field there is", async () => {
    // `sidebar.expanded` and `sidebar.collapsed` are not one field under two
    // names: the old one is not translated.
    const collapsed = {
      ...oldState("fresh"),
      sidebar: { width: 321, expanded: false },
    };
    const store = stateFile.store();
    const load = await stateFile.loadedFrom(collapsed);
    expect(load.state.sidebar.width).toBe(321);

    const model = hydrateModel(load.state, today());
    expect(model.snapshot().sidebar.width).toBe(321);
    expect(model.snapshot().sidebar.collapsed).toBe(false);

    await store.saveState(stateFromSnapshot(model.snapshot()));
    const written: Record<string, unknown> = JSON.parse(
      await readFile(stateFile.path, "utf8"),
    ) as Record<string, unknown>;
    expect(written["sidebar"]).toEqual({
      width: 321,
      collapsed: false,
      order: [],
    });
  });

  it("migrates a version-9 file's Scratch: Global becomes absent, the scratch session goes", async () => {
    // What a version-9 DevHub wrote while on Scratch in the middle of a socket
    // change: the folderless context, and the `scratch` session in every list.
    const document = oldState("populated", 9);
    document["navigation"] = { context: { kind: "global" } };
    document["tmux"] = {
      effective_socket_name: "devhub",
      transition: {
        kind: "cleaning_old",
        old_socket_name: "devhub",
        requested_socket_name: "devhub-next",
        target_preflight: "target_absent",
        required: [
          { kind: "scratch", session_name: "scratch" },
          {
            kind: "workspace",
            workspace_id: WS_A,
            session_name: "ws-0123456789abcdef0123",
          },
          {
            kind: "workspace",
            workspace_id: WS_B,
            session_name: "ws-fedcba9876543210fedc",
          },
        ],
        sessions: [
          {
            session: { kind: "scratch", session_name: "scratch" },
            status: "completed",
          },
        ],
      },
    };
    const load = await stateFile.loadedFrom(document);
    expect(load.metadata.migrated).toBe(true);
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.navigation).toEqual({});
    // The change was interrupted: its sessions are on the socket it left.
    expect(load.state.tmux).toEqual({ effective_socket_name: "devhub" });
    const model = hydrateModel(load.state, today("/srv/daily/20260923"));
    const snapshot = model.snapshot();
    expect(snapshot.workspaces.map((w) => w.root)).toEqual([
      "/srv/daily/20260923",
      "/dev/a",
      "/dev/b",
    ]);
    expect(snapshot.workspaces[1].agents.map((a) => a.id)).toEqual([AG_A]);
    expect(snapshot.selection.context).toEqual({
      kind: "workspace",
      workspaceId: snapshot.scratchWorkspaceId,
    });
  });

  /**
   * `WS_B` is a container record for `folder`, and has the Agent the populated
   * model gave `WS_A`.
   */
  function version11WithContainer(options: {
    readonly folder: string;
    readonly configPath?: string;
  }): OldState {
    const document = oldState("populated", 11);
    const container = document.workspaces[1]!;
    container["selected_path"] = "/workspaces/inside";
    container["canonical_path"] = "/workspaces/inside";
    container["location"] = {
      kind: "container",
      workspace_folder: options.folder,
      ...(options.configPath === undefined
        ? {}
        : { config_path: options.configPath }),
    };
    container.agents = document.workspaces[0]!.agents.map((agent) => ({
      ...agent,
      workspace_id: WS_B,
    }));
    document.workspaces[0]!.agents = [];
    document["session_machines"] = ["local", `container:${options.folder}`];
    document.navigation = { context: { kind: "agent", agent_id: AG_A } };
    return document;
  }

  it("turns a version-11 container Workspace into its folder", async () => {
    const load = await stateFile.loadedFrom(
      version11WithContainer({
        folder: "/dev/c",
        configPath: "/dev/c/.devcontainer/python/devcontainer.json",
      }),
    );
    expect(load.metadata.origin).toBe("primary");
    const record = load.state.workspaces[1]!;
    expect(record.canonical_path).toBe("/dev/c");
    expect(record.location).toEqual({ kind: "local" });
    expect(record).not.toHaveProperty("editor");
    expect(record.agents).toEqual([]);
    expect(load.metadata.migrationNotes.join(" ")).toMatch(
      /\/dev\/c の Dev Container の中で動いていたエージェント 1 件を削除しました。/u,
    );
    expect(load.state.navigation.context).toEqual({
      kind: "workspace",
      workspace_id: WS_B,
    });
    expect(load.state.session_machines).toEqual(["local"]);
    const workspace = hydrateModel(load.state, today())
      .snapshot()
      .workspaces.find((candidate) => candidate.id === WS_B)!;
    expect(workspace.location).toEqual({ kind: "local", path: "/dev/c" });
  });

  it("makes one Workspace of a folder that was open both itself and in its container", async () => {
    const document = version11WithContainer({
      folder: "/dev/a",
      configPath: "/dev/a/.devcontainer/devcontainer.json",
    });
    document["navigation"] = {
      context: { kind: "workspace", workspace_id: WS_B },
    };
    document.sidebar["order"] = [WS_B, WS_A];
    const load = await stateFile.loadedFrom(document);
    expect(load.state.workspaces.map((record) => record.workspace_id)).toEqual([
      WS_A,
    ]);
    expect(load.state.navigation.context).toEqual({
      kind: "workspace",
      workspace_id: WS_A,
    });
    expect(load.state.sidebar.order).toEqual([WS_A]);
    expect(load.metadata.migrationNotes.join(" ")).toMatch(
      /\/dev\/a はこのマシンと Dev Container の両方で開いていたため、1 つのワークスペースにまとめました。/u,
    );
  });

  it("reads a version-10 file that still names Global as nothing selected", async () => {
    const document = freshDocument();
    document["navigation"] = { context: { kind: "global" } };
    const load = await stateFile.loadedFrom(document);
    expect(load.state.navigation.context).toBeUndefined();
    expect(load.metadata.mended?.mends[0]?.reason).toContain(
      "navigation.context.kind",
    );
  });

  /** `populatedModel`'s document as a version-15 DevHub wrote it. */
  const versionFifteen = (agent: Record<string, unknown>) => {
    const document = oldState("populated", 15);
    Object.assign(document.workspaces[0]!.agents[0]!, agent);
    return document;
  };
  const restoredFrom = async (document: unknown) => {
    const load = await stateFile.loadedFrom(document);
    return {
      load,
      agent: hydrateModel(load.state, today()).snapshot().workspaces[0]!
        .agents[0]!,
    };
  };

  /** A file with `unread` as an older DevHub wrote it, its Agent brought back. */
  const withUnread = async (unread: boolean) => {
    const state = oldState("populated");
    // Selected, the Agent would be read by restoring the file.
    state.navigation = { context: { kind: "workspace", workspace_id: WS_B } };
    state.workspaces[0]!.agents[0]!["unread"] = unread;
    return (await restoredFrom(state)).agent;
  };

  it("reads an older DevHub's `unread: true` as the question it meant", async () => {
    expect((await withUnread(true)).unread).toBe("waiting");
  });

  it("reads an older DevHub's `unread: false` as read", async () => {
    expect((await withUnread(false)).unread).toBeUndefined();
  });

  it("brings a version-15 file's terminal Agent back as a conversation, and says so", async () => {
    const { load, agent } = await restoredFrom(
      versionFifteen({ presentation: "tui", profile_presentation: "tui" }),
    );
    expect(load.metadata.corruptionDetail).toBeUndefined();
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(agent.presentation).toBe("gui");
    expect(agent.profile.presentation).toBe("gui");
    expect(agent.profile.args).toEqual([]);
    expect(load.metadata.migrationNotes.join(" ")).toMatch(
      /ターミナルだった「Codex」は会話の表示になります/u,
    );
  });

  it("starts with a terminal Agent's record whatever its presentation says", async () => {
    for (const presentation of [undefined, "web", 7, null]) {
      const { load, agent } = await restoredFrom(
        versionFifteen({ presentation, profile_presentation: presentation }),
      );
      expect(load.metadata.corruptionDetail).toBeUndefined();
      expect(load.metadata.migrationNotes).toEqual([
        expect.stringContaining("ペーンの並びは"),
      ]);
      expect(agent.presentation).toBe("gui");
    }
  });

  it("keeps the person's own command a terminal, and says nothing of it", async () => {
    const { load, agent } = await restoredFrom(
      versionFifteen({
        profile_kind: "custom",
        presentation: "tui",
        profile_presentation: "tui",
      }),
    );
    expect(agent.presentation).toBe("tui");
    expect(load.metadata.migrationNotes).toEqual([
      expect.stringContaining("ペーンの並びは"),
    ]);
  });
});

describe("the order a person put the rows in, across a restart", () => {
  it("loads a version-6 file as the automatic order, and writes one back", async () => {
    const document = oldState("fresh", 6);
    document.workspaces = [
      {
        workspace_id: WS_A,
        selected_path: "/srv/api",
        canonical_path: "/srv/api",
        location: { kind: "local" },
        lifecycle: { kind: "available" },
        agents: [],
      },
    ];
    document["sidebar"] = { width: 260, collapsed: false };
    const store = stateFile.store();
    const load = await stateFile.loadedFrom(document);
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.sidebar.order).toEqual([]);
    expect(hydrateModel(load.state, today()).workspaceOrder).toEqual([]);

    load.state.sidebar.order = [WS_A];
    await store.saveState(load.state);
    const again = await stateFile.store().loadState();
    expect(again.state.sidebar.order).toEqual([WS_A]);
  });

  it("loads a version-8 file with no zoom, and writes the zoom back", async () => {
    const document = oldState("fresh", 8);
    delete document["terminal"];
    const store = stateFile.store();
    const load = await stateFile.loadedFrom(document);
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.terminal.zoom_percent).toBe(100);
    expect(hydrateModel(load.state, today()).terminalZoomPercent).toBe(100);

    const model = hydrateModel(load.state, today());
    model.zoomTerminal("in");
    model.zoomTerminal("in");
    await store.saveState(applySnapshot(load.state, model.snapshot()));

    const again = await stateFile.store().loadState();
    expect(again.state.terminal.zoom_percent).toBe(125);
    expect(hydrateModel(again.state, today()).terminalZoomPercent).toBe(125);
  });

  it("moves a version-12 pixel offset to the nearest scale", async () => {
    for (const [offset, percent] of [
      [0, 100],
      [2, 110],
      [3, 125],
      [7, 150],
      [-3, 75],
      [11, 175],
    ] as const) {
      const document = oldState("fresh", 12);
      document["terminal"] = { zoom_offset: offset };
      const load = await stateFile.loadedFrom(document);
      expect(load.state.terminal.zoom_percent).toBe(percent);
      expect(load.metadata.origin).toBe("primary");
    }
  });

  it("takes no zoom where it is not one of the steps, and says so", async () => {
    for (const terminal of [
      { zoom_percent: 400 },
      { zoom_percent: 133 },
      { zoom_offset: 2 },
    ]) {
      const document = freshDocument();
      document["terminal"] = terminal;
      const load = await stateFile.loadedFrom(document);
      expect(load.state.terminal.zoom_percent).toBe(100);
      expect(load.metadata.origin).toBe("primary");
      expect(load.metadata.mended?.mends.map((one) => one.what)).toEqual([
        "エージェントの表示倍率",
      ]);
    }
  });

  it("takes no zoom from a version-12 offset no size could be named by, and says so", async () => {
    const document = oldState("fresh", 12);
    document["terminal"] = { zoom_offset: 400 };
    const load = await stateFile.loadedFrom(document);
    expect(load.state.terminal.zoom_percent).toBe(100);
    expect(load.metadata.origin).toBe("primary");
    expect(load.metadata.mended?.mends).toHaveLength(1);
  });

  it("loads a file with no Smart Buttons placement, and writes one back", async () => {
    const document = freshDocument();
    delete document["smart_buttons"];
    const store = stateFile.store();
    const load = await stateFile.loadedFrom(document);
    expect(load.metadata.origin).toBe("primary");
    expect(load.state.smart_buttons).toEqual({});

    const model = hydrateModel(load.state, today());
    model.placeSmartButtons({ kind: "free", right: 40, bottom: 120 });
    await store.saveState(applySnapshot(load.state, model.snapshot()));

    const again = await stateFile.store().loadState();
    expect(again.state.smart_buttons).toEqual({
      gui: { kind: "free", right: 40, bottom: 120 },
    });
    const restored = hydrateModel(again.state, today());
    expect(restored.snapshot().smartButtons).toEqual({
      gui: { kind: "free", right: 40, bottom: 120 },
    });

    restored.placeSmartButtons({ kind: "anchored", edge: "side", along: 8 });
    await store.saveState(applySnapshot(again.state, restored.snapshot()));
    expect((await stateFile.store().loadState()).state.smart_buttons).toEqual({
      gui: { kind: "anchored", edge: "side", along: 8 },
    });

    restored.placeSmartButtons(undefined);
    await store.saveState(applySnapshot(again.state, restored.snapshot()));
    expect((await stateFile.store().loadState()).state.smart_buttons).toEqual(
      {},
    );
  });

  it("opens a file with places nothing reads, and says the terminal's is retired and any other unknown", async () => {
    const document = freshDocument();
    document["smart_buttons"] = {
      tui: { kind: "free", right: 30, bottom: 40 },
      gui: { kind: "free", right: 5, bottom: 6 },
      gul: { kind: "free", right: 7, bottom: 8 },
    };
    const load = await stateFile.loadedFrom(document);
    expect(load.metadata.origin).toBe("primary");
    expect(load.state.smart_buttons).toEqual({
      gui: { kind: "free", right: 5, bottom: 6 },
    });
    const said = load.metadata.migrationNotes.join(" ");
    expect(said).toContain("Smart Buttons の位置は廃止されました");
    expect(said).toContain("知らない項目がありました: 「gul」。");
    expect(said).not.toContain("「tui」");
  });

  it("leaves the Smart Buttons in their default spot where the placement is not a place, and says so", async () => {
    for (const smartButtons of [
      { gui: { kind: "free", right: -1, bottom: 0 } },
      { gui: { kind: "free", right: 1.5, bottom: 0 } },
      { gui: { kind: "anchored", edge: "below", along: 0 } },
      { gui: { kind: "anchored", edge: "top", along: 2.5 } },
    ]) {
      const document = freshDocument();
      document["smart_buttons"] = smartButtons;
      const load = await stateFile.loadedFrom(document);
      expect(load.metadata.origin).toBe("primary");
      expect(load.metadata.mended?.mends).toHaveLength(1);
      expect(load.state.smart_buttons).toEqual({});
    }
  });

  it("carries an arrangement from the model to the file and back", () => {
    const model = new AppModel(today());
    model.addWorkspace(localWorkspace("/srv/api", WS_A));
    model.addWorkspace(localWorkspace("/srv/web", WS_B));
    model.setWorkspaceOrder([WS_B, WS_A]);

    const state = stateFromSnapshot(model.snapshot());
    expect(state.sidebar.order).toEqual([WS_B, WS_A]);
    expect(hydrateModel(state, today()).workspaceOrder).toEqual([WS_B, WS_A]);
  });

  it("keeps an id whose workspace has closed", () => {
    const model = new AppModel(today());
    model.addWorkspace(localWorkspace("/srv/api", WS_A));
    model.setWorkspaceOrder([WS_B, WS_A]);
    const state = stateFromSnapshot(model.snapshot());
    expect(state.sidebar.order).toEqual([WS_B, WS_A]);
    expect(hydrateModel(state, today()).workspaceOrder).toEqual([WS_B, WS_A]);
  });

  it("refuses an order entry that is not an identity", () => {
    const state = freshState();
    state.sidebar.order = [aWorkspaceId("not-a-uuid")];
    expect(() => {
      validateState(state);
    }).toThrow();
  });

  it("writes an Agent's place out as the place it is in the list", () => {
    const model = new AppModel(today());
    model.addWorkspace(localWorkspace("/srv/api", WS_A));
    addRunningAgent(model, WS_A, AG_A, codex);
    addRunningAgent(model, WS_A, AG_B, codex);
    model.setAgentOrder(WS_A, [AG_B, AG_A]);

    const state = stateFromSnapshot(model.snapshot());
    // After Scratch, which is always the model's first Workspace.
    expect(state.workspaces[1].agents.map((agent) => agent.agent_id)).toEqual([
      AG_B,
      AG_A,
    ]);
    expect(
      hydrateModel(state, today())
        .snapshot()
        .workspaces[1].agents.map((agent) => agent.id),
    ).toEqual([AG_B, AG_A]);
  });
});

describe("what a file of version 16 left to be inferred", () => {
  let notes: readonly string[] = [];

  /** `populatedModel`'s file as a version-16 DevHub wrote it, then `older`. */
  async function readBack(
    older: (
      workspaces: Record<string, unknown>[],
      document: Record<string, unknown>,
    ) => void,
    profiles: readonly AgentProfile[] = [],
  ) {
    const model = populatedModel();
    addRunningAgent(model, WS_B, AG_B, codex);
    const document = JSON.parse(
      JSON.stringify(stateFromSnapshot(model.snapshot())),
    ) as Record<string, unknown> & { workspaces: Record<string, unknown>[] };
    document["schema_version"] = 16;
    for (const workspace of document.workspaces)
      for (const agent of workspace["agents"] as Record<string, unknown>[])
        agent["temporary_name"] = "Codex";
    older(document.workspaces, document);
    const load = await stateFile.loadedFrom(document, profiles);
    expect(load.metadata.setAside).toEqual([]);
    notes = load.metadata.migrationNotes;
    return hydrateModel(load.state, today()).snapshot().workspaces;
  }
  /** But for `keep`. */
  const withoutProfile = (record: Record<string, unknown>, keep = {}) => {
    for (const key of Object.keys(record))
      if (key.startsWith("profile_") && key !== "profile_id")
        delete record[key];
    Object.assign(record, keep);
  };
  const agentOf = (workspace: Record<string, unknown> | undefined) =>
    (workspace!["agents"] as Record<string, unknown>[])[0]!;

  it("takes a name that is only DevHub's label for nobody's, and any other for a person's", async () => {
    const named = async (key: Record<string, unknown>) => {
      const [workspace] = await readBack(([first]) => {
        Object.assign(agentOf(first), key);
      });
      const agent = workspace!.agents[0]!;
      return [agent.name, agent.named];
    };
    expect(await named({})).toEqual(["Codex", false]);
    expect(await named({ named: true })).toEqual(["Codex", true]);
    expect(await named({ temporary_name: "Codex 1" })).toEqual([
      "Codex",
      false,
    ]);
    expect(await named({ temporary_name: "Investigator" })).toEqual([
      "Investigator",
      true,
    ]);
  });

  it("reads a Workspace with a managed Agent as the orchestrator's only, and any other as the person's", async () => {
    const [plain, managed] = await readBack((workspaces) => {
      for (const workspace of workspaces) {
        delete workspace["managed"];
        delete workspace["pinned"];
      }
      agentOf(workspaces[1])["managed"] = true;
    });
    expect([plain!.managed, plain!.pinned]).toEqual([false, true]);
    expect([managed!.managed, managed!.pinned]).toEqual([true, false]);
  });

  it("takes what an Agent's record lacks of its profile from the settings', else from its program or session", async () => {
    const session = "550e8400-e29b-41d4-a716-446655449999";
    const configured = AgentProfile.create(
      codex.id,
      "Codex",
      "codex",
      "/opt/codex",
      ["--example"],
      new Map([["EXAMPLE", "1"]]),
      undefined,
      new Map([["EXAMPLE_KEY", "devhub://local/example"]]),
    );
    const read = async (
      keep: Record<string, unknown>,
      profiles?: readonly AgentProfile[],
    ) => {
      const [workspace] = await readBack(([first], document) => {
        withoutProfile(agentOf(first), keep);
        document["session_names"] = [
          { kind: "claude", session, name: "Example", at: 1 },
        ];
      }, profiles);
      expect(notes).toEqual([]);
      return workspace!.agents[0]!;
    };
    expect((await read({}, [configured])).profile.equals(configured)).toBe(
      true,
    );
    const told = await read({ profile_command: "claude" });
    expect([told.profile.kind, told.launch]).toEqual(["claude", undefined]);
    const resumed = await read({ not_started: { resume: session } });
    expect([resumed.profile.kind, resumed.ask?.resume]).toEqual([
      "claude",
      session,
    ]);
  });

  it("keeps an Agent whose CLI nothing tells, as one that has not started, and says so", async () => {
    const [workspace] = await readBack(([first]) => {
      withoutProfile(agentOf(first), { profile_bare: true });
    });
    const agent = workspace!.agents[0]!;
    expect([agent.id, agent.name]).toEqual([AG_A, "Codex"]);
    expect(agent.launch?.kind).toBe("failed");
    expect(notes).toEqual([expect.stringContaining("「Codex」")]);
  });
});
