import { aWorkspaceId } from "./ids.testKit.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { codex, addRunningAgent } from "./agents.testKit.js";
import { AppModel } from "./appModel.js";
import { AgentProfile } from "./agentProfile.js";
import { Workspace } from "./workspace.js";
import { workspaceLocation } from "./location.js";
import { applySnapshot, hydrateModel } from "./stateProjection.js";
import {
  freshState,
  STATE_SCHEMA_VERSION,
  validateState,
  type PersistedAppState,
} from "./stateRecord.js";
import { startState } from "./snapshotKeys.js";
import { JsonStateStore } from "../main/storage/stateStore.js";
import { oldState, type OldState } from "../main/storage/written.testKit.js";
import { makeScratchDir, removeScratchDir } from "./scratch.testKit.js";
import {
  today,
  WS_A,
  WS_B,
  AG_A,
  AG_B,
  populatedModel,
  stateFromSnapshot,
} from "./state.testKit.js";

/**
 * A close is never resumed, so a close is never in the file.
 *
 * The two variants below are what version 3 wrote. They still decode, because
 * refusing them would quarantine a session over a record this build simply has
 * no use for — and they load as a Workspace that is open, which is what it is:
 * whatever close that file named, nothing was running it by the time the file
 * was read, and the steps are idempotent, so closing again repeats them.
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

  async function loadedFrom(lifecycle: unknown): Promise<PersistedAppState> {
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    await writeFile(path, JSON.stringify(fileWithLifecycle(lifecycle)), {
      mode: 0o600,
    });
    return (await new JsonStateStore(path).loadState()).state;
  }

  it("decodes both of them rather than refusing the file", async () => {
    for (const lifecycle of [CLOSING, CLOSING_FAILED]) {
      const state = await loadedFrom(lifecycle);
      expect(state.schema_version).toBe(STATE_SCHEMA_VERSION);
      expect(state.workspaces[0]!.lifecycle).toEqual({ kind: "available" });
    }
  });

  it("loads the Workspace as open, because it was never closed", async () => {
    for (const lifecycle of [CLOSING, CLOSING_FAILED]) {
      const workspace = hydrateModel(
        await loadedFrom(lifecycle),
        today(),
      ).snapshot().workspaces[0]!;
      expect(workspace.state).toEqual({ kind: "available" });
      expect(workspace.close).toEqual({ kind: "idle" });
    }
  });

  it("writes the file back with no close in it at all", async () => {
    const written = stateFromSnapshot(
      hydrateModel(await loadedFrom(CLOSING), today()).snapshot(),
    );
    expect(written.workspaces[0]!.lifecycle).toEqual({ kind: "available" });
    // Not "the progress fields are empty": there are no such fields. A close
    // that can be resumed from a file is the thing this version removed.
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
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    await writeFile(path, JSON.stringify(file), { mode: 0o600 });
    const loaded = (await new JsonStateStore(path).loadState()).state;
    expect(loaded.schema_version).toBe(STATE_SCHEMA_VERSION);
    const record = loaded.workspaces[0]!.agents[0]!;
    expect(record.profile_secret_env).toEqual({
      CURSOR_API_KEY: "devhub://local/cursor-api-key",
    });
    expect("profile_secrets" in record).toBe(false);
  });
});

describe("an earlier DevHub's file", () => {
  let directory: string;
  let path: string;

  beforeEach(() => {
    directory = makeScratchDir("state");
    path = join(directory, "state.json");
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  it("migrates a legacy file that still spells the schema as `version`", async () => {
    await writeFile(
      path,
      JSON.stringify({ ...oldState("fresh", 1), version: 1 }),
      { mode: 0o600 },
    );
    const text = await readFile(path, "utf8");
    const store = new JsonStateStore(path);
    const load = await store.loadState();
    expect(load.metadata.migrated).toBe(true);
    // Moved forward in memory: the file is written once the run accepts it.
    expect(await readFile(path, "utf8")).toBe(text);
    await startState(store, load.state, undefined, () => undefined);
    const written: Record<string, unknown> = JSON.parse(
      await readFile(path, "utf8"),
    ) as Record<string, unknown>;
    expect(written["version"]).toBeUndefined();
    expect(written["schema_version"]).toBe(STATE_SCHEMA_VERSION);
  });

  it("takes a version-1 file, activity and all, and drops what it retired", async () => {
    const legacy = {
      ...oldState("fresh", 1),
      navigation: { context: { kind: "global" }, activity: "terminal" },
    };
    await writeFile(path, JSON.stringify(legacy), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    expect(load.metadata.migrated).toBe(true);
    // The retired field is not read — the decoder keeps what this build reads
    // and nothing else.
    expect(load.state.navigation).toEqual({});
  });

  it("reads the retired `expanded` as nothing, and writes the field there is", async () => {
    // `sidebar.expanded` is retired and `sidebar.collapsed` is what says the
    // same thing now — they are not the same field under two names, and the
    // old one is not translated. A file that carries it loads, the key is
    // ignored, and the next save writes the one this build has.
    const collapsed = {
      ...oldState("fresh"),
      sidebar: { width: 321, expanded: false },
    };
    await writeFile(path, JSON.stringify(collapsed), { mode: 0o600 });
    const store = new JsonStateStore(path);
    const load = await store.loadState();
    expect(load.state.sidebar.width).toBe(321);

    const model = hydrateModel(load.state, today());
    expect(model.snapshot().sidebar.width).toBe(321);
    expect(model.snapshot().sidebar.collapsed).toBe(false);

    await store.saveState(stateFromSnapshot(model.snapshot()));
    const written: Record<string, unknown> = JSON.parse(
      await readFile(path, "utf8"),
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
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    expect(load.metadata.migrated).toBe(true);
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.navigation).toEqual({});
    // The change was interrupted: its sessions are on the socket it left.
    expect(load.state.tmux).toEqual({ effective_socket_name: "devhub" });
    // Every Workspace and Agent it had is still there, and the selection it
    // left on Scratch comes back as today's Scratch.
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
   * A version-11 document with a container Workspace in it: `WS_B` becomes a
   * container record for `folder`, and keeps the Agent the populated model
   * gave `WS_A` as its own, so the Agent removal can be seen.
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
    await writeFile(
      path,
      JSON.stringify(
        version11WithContainer({
          folder: "/dev/c",
          configPath: "/dev/c/.devcontainer/python/devcontainer.json",
        }),
      ),
      { mode: 0o600 },
    );
    const load = await new JsonStateStore(path).loadState();
    expect(load.metadata.origin).toBe("primary");
    const record = load.state.workspaces[1]!;
    expect(record.canonical_path).toBe("/dev/c");
    expect(record.location).toEqual({ kind: "local" });
    expect(record).not.toHaveProperty("editor");
    // Its Agent ran inside the container; DevHub runs Agents where the folder
    // is now, so it is gone — and the person is told.
    expect(record.agents).toEqual([]);
    expect(load.metadata.migrationNotes.join(" ")).toMatch(
      /\/dev\/c の Dev Container の中で動いていたエージェント 1 件を削除しました。/u,
    );
    // What named that Agent names its Workspace instead, and a container is
    // no longer a machine the sweep visits.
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
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    // The folder that already was itself stays; the container record goes,
    // and everything that named it names the survivor.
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
    const document = JSON.parse(JSON.stringify(freshState())) as Record<
      string,
      unknown
    >;
    document["navigation"] = { context: { kind: "global" } };
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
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
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    return {
      load,
      agent: hydrateModel(load.state, today()).snapshot().workspaces[0]!
        .agents[0]!,
    };
  };

  /** A file with `unread` as an older DevHub wrote it, its Agent brought back. */
  const withUnread = async (unread: boolean) => {
    const state = oldState("populated");
    // Looking elsewhere, or restoring the file would put the Agent on screen
    // and reading it is exactly what that means.
    state.navigation = { context: { kind: "workspace", workspace_id: WS_B } };
    state.workspaces[0]!.agents[0]!["unread"] = unread;
    return (await restoredFrom(state)).agent;
  };

  it("reads an older DevHub's `unread: true` as the question it meant", async () => {
    // That DevHub could only become unread by entering `waiting`, so `true`
    // has exactly one reason and this is it. Nothing is lost and nothing is
    // invented.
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
      expect(load.metadata.migrationNotes).toEqual([]);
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
    expect(load.metadata.migrationNotes).toEqual([]);
  });
});

describe("the order a person put the rows in, across a restart", () => {
  /**
   * Version 7's whole story is one absent key.
   *
   * A version-6 file has no `sidebar.order`, and the empty list is not a gap:
   * it *is* the automatic order, which is what that file always meant. The
   * bump is for the other direction — a version-6 build would drop the list on
   * its next save and the sidebar would fall back to the automatic order,
   * which looks like the arrangement was never made.
   */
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
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    document["sidebar"] = { width: 260, collapsed: false };
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });

    const store = new JsonStateStore(path);
    const load = await store.loadState();
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.sidebar.order).toEqual([]);
    expect(hydrateModel(load.state, today()).workspaceOrder).toEqual([]);

    load.state.sidebar.order = [WS_A];
    await store.saveState(load.state);
    const again = await new JsonStateStore(path).loadState();
    expect(again.state.sidebar.order).toEqual([WS_A]);
    removeScratchDir(directory);
  });

  /**
   * The Agent panes' zoom survives a restart, which is the whole point of it
   * being in this file rather than in `settings.toml`.
   *
   * A version-8 file has no key and loads as `0` — the setting untouched —
   * which is what every file written before the zoom existed meant.
   */
  it("loads a version-8 file with no zoom, and writes the zoom back", async () => {
    const document = oldState("fresh", 8);
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    delete document["terminal"];
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });

    const store = new JsonStateStore(path);
    const load = await store.loadState();
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.terminal.zoom_percent).toBe(100);
    expect(hydrateModel(load.state, today()).terminalZoomPercent).toBe(100);

    const model = hydrateModel(load.state, today());
    model.zoomTerminal("in");
    model.zoomTerminal("in");
    await store.saveState(applySnapshot(load.state, model.snapshot()));

    // Across a restart, as the zoom always was.
    const again = await new JsonStateStore(path).loadState();
    expect(again.state.terminal.zoom_percent).toBe(125);
    expect(hydrateModel(again.state, today()).terminalZoomPercent).toBe(125);
    removeScratchDir(directory);
  });

  /**
   * Version 12 kept the zoom as pixels from the size; version 13 as a
   * scale. The offset becomes the step nearest the size it made at 13 px.
   */
  it("moves a version-12 pixel offset to the nearest scale", async () => {
    for (const [offset, percent] of [
      [0, 100],
      [2, 110],
      [3, 125],
      [7, 150],
      [-3, 75],
      [11, 175],
    ] as const) {
      const directory = makeScratchDir("state");
      const path = join(directory, "state.json");
      const document = oldState("fresh", 12);
      document["terminal"] = { zoom_offset: offset };
      await writeFile(path, JSON.stringify(document), { mode: 0o600 });
      const load = await new JsonStateStore(path).loadState();
      expect(load.state.terminal.zoom_percent).toBe(percent);
      expect(load.metadata.origin).toBe("primary");
      removeScratchDir(directory);
    }
  });

  it("takes no zoom where it is not one of the steps, and says so", async () => {
    for (const terminal of [
      { zoom_percent: 400 },
      { zoom_percent: 133 },
      { zoom_offset: 2 },
    ]) {
      const state = freshState();
      const directory = makeScratchDir("state");
      const path = join(directory, "state.json");
      const document = JSON.parse(JSON.stringify(state)) as Record<
        string,
        unknown
      >;
      document["terminal"] = terminal;
      await writeFile(path, JSON.stringify(document), { mode: 0o600 });

      const load = await new JsonStateStore(path).loadState();
      expect(load.state.terminal.zoom_percent).toBe(100);
      expect(load.metadata.origin).toBe("primary");
      expect(load.metadata.mended?.mends.map((one) => one.what)).toEqual([
        "エージェントの表示倍率",
      ]);
      removeScratchDir(directory);
    }
  });

  it("takes no zoom from a version-12 offset no size could be named by, and says so", async () => {
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const document = oldState("fresh", 12);
    document["terminal"] = { zoom_offset: 400 };
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    expect(load.state.terminal.zoom_percent).toBe(100);
    expect(load.metadata.origin).toBe("primary");
    expect(load.metadata.mended?.mends).toHaveLength(1);
    removeScratchDir(directory);
  });

  /**
   * Where the Smart Buttons were dragged survives a restart; a file written
   * before they could be dragged has no key and loads with them in their
   * default spot.
   */
  it("loads a file with no Smart Buttons placement, and writes one back", async () => {
    const state = freshState();
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const document = JSON.parse(JSON.stringify(state)) as Record<
      string,
      unknown
    >;
    delete document["smart_buttons"];
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });

    const store = new JsonStateStore(path);
    const load = await store.loadState();
    expect(load.metadata.origin).toBe("primary");
    expect(load.state.smart_buttons).toEqual({});

    const model = hydrateModel(load.state, today());
    model.placeSmartButtons({ right: 40, bottom: 120 });
    await store.saveState(applySnapshot(load.state, model.snapshot()));

    const again = await new JsonStateStore(path).loadState();
    expect(again.state.smart_buttons).toEqual({
      gui: { right: 40, bottom: 120 },
    });
    const restored = hydrateModel(again.state, today());
    expect(restored.snapshot().smartButtons).toEqual({
      gui: { right: 40, bottom: 120 },
    });

    // Anchored to the composer is written as such and read back as such.
    restored.placeSmartButtons({ anchored: "side", along: 8 });
    await store.saveState(applySnapshot(again.state, restored.snapshot()));
    expect(
      (await new JsonStateStore(path).loadState()).state.smart_buttons,
    ).toEqual({ gui: { anchored: "side", along: 8 } });

    // Put back is forgotten, not written as a copy of the default.
    restored.placeSmartButtons(undefined);
    await store.saveState(applySnapshot(again.state, restored.snapshot()));
    expect(
      (await new JsonStateStore(path).loadState()).state.smart_buttons,
    ).toEqual({});
    removeScratchDir(directory);
  });

  it("opens a file with places nothing reads, and says the terminal's is retired and any other unknown", async () => {
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const document = JSON.parse(JSON.stringify(freshState())) as Record<
      string,
      unknown
    >;
    document["smart_buttons"] = {
      tui: { right: 30, bottom: 40 },
      gui: { right: 5, bottom: 6 },
      gul: { right: 7, bottom: 8 },
    };
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    expect(load.metadata.origin).toBe("primary");
    expect(load.state.smart_buttons).toEqual({ gui: { right: 5, bottom: 6 } });
    const said = load.metadata.migrationNotes.join(" ");
    expect(said).toContain("Smart Buttons の位置は廃止されました");
    expect(said).toContain("知らない項目がありました: 「gul」。");
    expect(said).not.toContain("「tui」");
    removeScratchDir(directory);
  });

  it("leaves the Smart Buttons in their default spot where the placement is not a place, and says so", async () => {
    for (const smartButtons of [
      { gui: { right: -1, bottom: 0 } },
      { gui: { right: 1.5, bottom: 0 } },
      { gui: { anchored: "below", along: 0 } },
      { gui: { anchored: "top", along: 2.5 } },
    ]) {
      const directory = makeScratchDir("state");
      const path = join(directory, "state.json");
      const document = JSON.parse(JSON.stringify(freshState())) as Record<
        string,
        unknown
      >;
      document["smart_buttons"] = smartButtons;
      await writeFile(path, JSON.stringify(document), { mode: 0o600 });
      const load = await new JsonStateStore(path).loadState();
      expect(load.metadata.origin).toBe("primary");
      expect(load.metadata.mended?.mends).toHaveLength(1);
      expect(load.state.smart_buttons).toEqual({});
      removeScratchDir(directory);
    }
  });

  it("carries an arrangement from the model to the file and back", () => {
    const model = new AppModel(today());
    model.addWorkspace(
      new Workspace(
        WS_A,
        workspaceLocation({ kind: "local", path: "/srv/api" }),
      ),
    );
    model.addWorkspace(
      new Workspace(
        WS_B,
        workspaceLocation({ kind: "local", path: "/srv/web" }),
      ),
    );
    model.setWorkspaceOrder([WS_B, WS_A]);

    const state = stateFromSnapshot(model.snapshot());
    expect(state.sidebar.order).toEqual([WS_B, WS_A]);
    expect(hydrateModel(state, today()).workspaceOrder).toEqual([WS_B, WS_A]);
  });

  it("keeps an id whose workspace has closed", () => {
    // The row comes back where it was if the folder is opened again, and
    // pruning here would make closing one workspace a way of forgetting where
    // its neighbours went.
    const model = new AppModel(today());
    model.addWorkspace(
      new Workspace(
        WS_A,
        workspaceLocation({ kind: "local", path: "/srv/api" }),
      ),
    );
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
    // Agents need no key of their own: the array *is* the order, so arranging
    // them is moving them in it, and the file already says what that is.
    const model = new AppModel(today());
    model.addWorkspace(
      new Workspace(
        WS_A,
        workspaceLocation({ kind: "local", path: "/srv/api" }),
      ),
    );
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
  const directory = makeScratchDir("state");
  afterAll(() => {
    removeScratchDir(directory);
  });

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
    const path = join(directory, "state.json");
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path, profiles).loadState();
    expect(load.metadata.setAside).toEqual([]);
    notes = load.metadata.migrationNotes;
    return hydrateModel(load.state, today()).snapshot().workspaces;
  }
  /** An Agent's record with nothing in it of the profile it was launched with. */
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
