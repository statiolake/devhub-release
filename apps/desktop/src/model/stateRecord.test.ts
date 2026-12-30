import { thrownBy } from "./failure.testKit.js";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { codex, addRunningAgent } from "./agents.testKit.js";
import { AGENT_NAME_MAX } from "./agentName.js";
import { AgentProfile } from "./agentProfile.js";
import { hydrateModel } from "./stateProjection.js";
import { StateError } from "./stateReading.js";
import {
  freshState,
  validateState,
  type PersistedAppState,
} from "./stateRecord.js";
import type { LoadMetadata, StateLoad } from "../main/storage/stateStore.js";
import { scratchStateFile } from "./stateFile.testKit.js";
import {
  today,
  AG_A,
  AG_B,
  WS_A,
  WS_B,
  emptied,
  populatedModel,
  stateFromSnapshot,
} from "./state.testKit.js";
import { wrong } from "./fake.testKit.js";

describe("validation", () => {
  it("rejects two workspaces on the same canonical path", () => {
    const state = freshState();
    const record = {
      workspace_id: WS_A,
      canonical_path: "/dev/a",
      location: { kind: "local" as const },
      pinned: true,
      lifecycle: { kind: "available" as const },
      agents: [],
    };
    state.workspaces = [record, { ...record, workspace_id: WS_B }];
    expect(() => {
      validateState(state);
    }).toThrow(StateError);
  });
});

describe("decoding the state file", () => {
  const stateFile = scratchStateFile();

  async function loadWith(
    mutate: (document: Record<string, unknown>) => void,
  ): Promise<LoadMetadata & Pick<StateLoad, "state" | "sessionNames">> {
    const good = stateFromSnapshot(populatedModel().snapshot());
    const document = JSON.parse(JSON.stringify(good)) as Record<
      string,
      unknown
    >;
    mutate(document);
    const load = await stateFile.loadedFrom(document);
    return { ...load, ...load.metadata };
  }

  const whyOf = (load: LoadMetadata) =>
    (load.mended?.mends ?? []).map((one) => one.reason).join("\n");

  function firstAgent(
    document: Record<string, unknown>,
  ): Record<string, unknown> {
    const workspaces = document["workspaces"] as Record<string, unknown>[];
    return (workspaces[0]["agents"] as Record<string, unknown>[])[0];
  }

  it("reads an unread mark whose reason is not a member of its enum as none, and says which", async () => {
    const load = await loadWith((document) => {
      firstAgent(document)["unread"] = "banana";
    });
    expect(load.state.workspaces[0]!.agents[0]!.unread).toBeUndefined();
    expect(load.setAside).toEqual([]);
    const why = whyOf(load);
    expect(why).toContain("workspaces[0].agents[0].unread");
    expect(why).toContain('"banana"');
    expect(why).toContain("working");
  });

  it("takes the default for a number written as a string, before anything compares it", async () => {
    const load = await loadWith((document) => {
      document["sidebar"] = { width: "300" };
    });
    expect(load.origin).toBe("primary");
    expect(load.state.sidebar.width).toBe(freshState().sidebar.width);
    expect(load.state.workspaces).toHaveLength(2);
    expect(load.mended?.mends).toEqual([
      {
        what: "サイドバーの幅",
        reason: 'sidebar.width should be a number, and the file has "300"',
        how: "default",
      },
    ]);
  });

  it("writes and reads back whatever an Agent may be called and started with", async () => {
    const name = "\u6f22".repeat(AGENT_NAME_MAX);
    const model = populatedModel();
    model.renameAgent(AG_A, name);
    const args = [
      "--append-system-prompt",
      "x".repeat(20_000),
      ...Array.from({ length: 200 }, (_, at) => String(at)),
    ];
    const env = new Map([["LONG", "x".repeat(300_000)]]);
    addRunningAgent(
      model,
      WS_A,
      AG_B,
      AgentProfile.create(codex.id, name, "codex", "codex", args, env),
    );
    const store = stateFile.store();
    await store.saveState(stateFromSnapshot(model.snapshot()));
    const { state, metadata } = await store.loadState();
    expect(metadata.mended).toBeUndefined();
    const restored = hydrateModel(state, today());
    expect(restored.agent(AG_A)?.name).toBe(name);
    expect(restored.agent(AG_B)?.profile).toMatchObject({
      displayName: name,
      args,
      env,
    });
  });

  it("cuts a name longer than one may be, which an older DevHub took, and says so: the Agent comes back", async () => {
    const long = `${"\u{1f600}".repeat(AGENT_NAME_MAX)}end`;
    const cut = "\u{1f600}".repeat(AGENT_NAME_MAX);
    const load = await loadWith((document) => {
      const { agents } = (
        document["workspaces"] as { agents: Record<string, unknown>[] }[]
      )[0]!;
      agents[0]!["temporary_name"] = long;
      agents[0]!["profile_display_name"] = long;
      document["session_names"] = [
        { kind: "claude", session: "s1", name: long, at: 1 },
      ];
    });
    expect(load.origin).toBe("primary");
    expect(load.mended?.mends.map((one) => one.how)).toEqual([
      "cut",
      "cut",
      "cut",
    ]);
    expect(load.mended?.mends[0]?.what).toContain("\u{1f600}");
    expect(load.setAside).toEqual([]);
    expect(load.sessionNames[0]?.name).toBe(cut);
    const agent = hydrateModel(load.state, today()).agent(AG_A);
    expect(agent?.name).toBe(cut);
    expect(agent?.profile.displayName).toBe(cut);
  });

  it("takes a lifecycle that names a close and gives back an open one", async () => {
    // Version 3's two, which carried how far the close was.
    for (const lifecycle of [
      {
        kind: "closing",
        progress: {
          agents_step: { kind: "done", closed: 3 },
          terminal_closed: true,
          editor_closed: false,
        },
      },
      { kind: "closing_failed", diagnostic: "cleanup_failed", progress: {} },
      // A progress no build wrote: nothing in it is read.
      { kind: "closing", progress: { agents_step: "banana" } },
    ]) {
      const load = await loadWith((document) => {
        const workspaces = document["workspaces"] as Record<string, unknown>[];
        workspaces[0]["lifecycle"] = lifecycle;
      });
      expect(load.recoveryReason).toBeUndefined();
      expect(load.state.workspaces[0]!.lifecycle).toEqual({
        kind: "available",
      });
    }
  });

  it("takes a Workspace whose workbench would not run and gives back an open one", async () => {
    for (const reason of ["editor_restart_exhausted", "editor_unavailable"]) {
      const load = await loadWith((document) => {
        const workspaces = document["workspaces"] as Record<string, unknown>[];
        workspaces[0]["lifecycle"] = { kind: "unavailable", reason };
      });
      expect(load.recoveryReason).toBeUndefined();
      expect(load.state.workspaces[0]!.lifecycle).toEqual({
        kind: "available",
      });
    }
  });

  it("leaves out an entry a required field of which is not there, and keeps the others", async () => {
    const load = await loadWith((document) => {
      const workspaces = document["workspaces"] as Record<string, unknown>[];
      delete workspaces[0]["workspace_id"];
    });
    expect(load.state.workspaces.map((one) => one.workspace_id)).toEqual([
      WS_B,
    ]);
    expect(load.mended?.mends.map((one) => one.what)).toEqual([
      "ワークスペース「/dev/a」",
    ]);
    expect(whyOf(load)).toContain("workspaces[0].workspace_id");
    expect(whyOf(load)).toContain("nothing");
    expect(load.setAside).toEqual([`${stateFile.path}.corrupt`]);
  });

  it("decodes an optional field once, into the type the model uses", async () => {
    // Version 16's spelling of "waiting".
    const load = await loadWith((document) => {
      document["schema_version"] = 16;
      firstAgent(document)["unread"] = true;
      // Looking at an Agent is what clears its mark, so look elsewhere.
      document["navigation"] = {
        context: { kind: "workspace", workspace_id: WS_B },
      };
    });
    expect(load.recoveryReason).toBeUndefined();
    const agent = hydrateModel(load.state, today()).snapshot().workspaces[0]
      .agents[0];
    expect(agent.unread).toBe("waiting");

    const bad = await loadWith((document) => {
      firstAgent(document)["unread"] = "banana";
    });
    expect(bad.state.workspaces[0]!.agents[0]!.unread).toBeUndefined();
    expect(whyOf(bad)).toContain("workspaces[0].agents[0].unread");
  });

  it("keeps the first of two that are one, and leaves out an Agent that says it is another Workspace's", async () => {
    const load = await loadWith((document) => {
      const workspaces = document["workspaces"] as Record<string, unknown>[];
      const agent = firstAgent(document);
      workspaces[1]["agents"] = [agent, { ...agent, agent_id: AG_B }];
      workspaces.push({ ...workspaces[1], agents: [] });
    });
    expect(
      load.state.workspaces.map((one) => [
        one.workspace_id,
        one.agents.map((agent) => agent.agent_id),
      ]),
    ).toEqual([
      [WS_A, [AG_A]],
      [WS_B, []],
    ]);
    expect(whyOf(load).split("\n")).toEqual([
      `two Agents have one identity (${AG_A})`,
      `an Agent under Workspace ${WS_B} says it is another's`,
      `two Workspaces have one identity (${WS_B})`,
    ]);
  });

  it("lands the selection of an Agent it leaves out where closing it would: the next row, else the one before", async () => {
    const landsOn = async (later: readonly Record<string, unknown>[]) => {
      const load = await loadWith((document) => {
        const agent = firstAgent(document);
        const [workspace] = document["workspaces"] as Record<string, unknown>[];
        workspace!["agents"] = [
          { ...agent, profile_kind: "banana" },
          ...later.map((key) => ({ ...agent, ...key })),
        ];
        document["navigation"] = { context: { kind: "agent", agent_id: AG_A } };
      });
      return load.state.navigation.context;
    };
    expect(await landsOn([{ agent_id: AG_B }])).toEqual({
      kind: "agent",
      agent_id: AG_B,
    });
    expect(await landsOn([])).toEqual({
      kind: "workspace",
      workspace_id: WS_A,
    });
  });

  it("refuses the file where its frame is broken, and only there", async () => {
    for (const [key, value] of [
      ["workspaces", "none"],
      ["tmux", { effective_socket_name: 3 }],
      ["shutdown", []],
    ] as const) {
      const load = await loadWith((document) => {
        document[key] = value;
      });
      expect(load.recoveryReason, key).toBe("corrupt_primary");
      expect(load.corruptionDetail).toContain(key);
      expect(load.mended).toBeUndefined();
    }
    const screen = await loadWith((document) => {
      for (const key of ["sidebar", "terminal", "navigation"])
        document[key] = "wide";
      document["smart_buttons"] = [];
      document["recently_closed"] = {};
    });
    const { sidebar, terminal } = freshState();
    expect(screen.origin).toBe("primary");
    expect(screen.state).toMatchObject({ sidebar, terminal });
    expect(screen.state.workspaces).toHaveLength(2);
    expect(screen.mended?.mends).toHaveLength(5);
    expect(
      screen.mended?.mends
        .filter((one) => one.how === "out")
        .map((one) => one.what),
    ).toEqual(["最近閉じた項目"]);
    expect(screen.setAside).toEqual([screen.mended?.file]);
  });

  it("ignores keys this build has no use for, and drops them", async () => {
    const load = await loadWith((document) => {
      document["nonsense"] = 1;
      document["sidebar"] = { width: 321, expanded: false };
      const workspaces = document["workspaces"] as Record<string, unknown>[];
      workspaces[0]["issue_url"] = "https://example.invalid/1";
    });
    expect(load.recoveryReason).toBeUndefined();
    expect(load.state.sidebar).toEqual({
      width: 321,
      collapsed: false,
      order: [],
    });
    expect(load.state.workspaces[0]).not.toHaveProperty("issue_url");
  });
});

describe("what validation checks and hydration may then assume", () => {
  const stateFile = scratchStateFile();

  function refusalFrom(mutate: (state: PersistedAppState) => void): StateError {
    const state = stateFromSnapshot(populatedModel().snapshot());
    mutate(state);
    const refusal = thrownBy(() => validateState(state), Error);
    expect(refusal).toBeInstanceOf(StateError);
    expect(() => hydrateModel(state, today())).toThrow(StateError);
    expect(() => hydrateModel(state, today())).not.toThrow(TypeError);
    return refusal as StateError;
  }

  const gaps: readonly (readonly [
    string,
    string,
    (state: PersistedAppState) => void,
  ])[] = [
    [
      "an agent whose profile kind is not one",
      "workspaces[0].agents[0].profile_kind",
      (state) => {
        state.workspaces[0].agents[0].profile_kind = wrong("banana");
      },
    ],
    [
      "an agent owed a look for a reason that is not one",
      "workspaces[0].agents[0].unread",
      (state) => {
        state.workspaces[0].agents[0].unread = wrong("banana");
      },
    ],
    [
      "a workspace with no lifecycle",
      "workspaces[0].lifecycle",
      (state) => {
        Reflect.deleteProperty(state.workspaces[0], "lifecycle");
      },
    ],
    [
      "a workspace unavailable for a reason that is not one",
      "workspaces[0].lifecycle.reason",
      (state) => {
        state.workspaces[0].lifecycle = wrong({
          kind: "unavailable",
          reason: "banana",
        });
      },
    ],
    [
      "a workspace on a kind of place there is none of",
      "workspaces[0].location.kind",
      (state) => {
        state.workspaces[0].location = wrong({ kind: "banana" });
      },
    ],
    [
      "a sidebar width written as a string",
      "sidebar.width",
      (state) => {
        state.sidebar.width = wrong("300");
      },
    ],
    [
      "a sidebar collapse that is not a yes or a no",
      "sidebar.collapsed",
      (state) => {
        state.sidebar.collapsed = wrong("yes");
      },
    ],
    [
      "a selection of a kind there is none of",
      "navigation.context.kind",
      (state) => {
        state.navigation.context = wrong({ kind: "banana" });
      },
    ],
  ];

  for (const [what, path, mutate] of gaps) {
    it(`refuses ${what}, and names the field`, () => {
      const refusal = refusalFrom(mutate);
      expect(refusal.code).toBe("STATE_INVALID");
      expect(refusal.describe("state.json")).toContain(path);
    });
  }

  it("hydrates every record it accepts, whichever key is absent", () => {
    const good = stateFromSnapshot(populatedModel().snapshot());
    const paths: string[] = [
      ...Object.keys(good.workspaces[0].agents[0]).map(
        (key) => `workspaces.0.agents.0.${key}`,
      ),
      ...Object.keys(good.workspaces[0])
        .filter((key) => key !== "agents")
        .map((key) => `workspaces.0.${key}`),
      ...Object.keys(good.sidebar).map((key) => `sidebar.${key}`),
      "terminal.zoom_percent",
      "navigation.context",
    ];
    let accepted = 0;
    for (const path of paths) {
      const state = JSON.parse(JSON.stringify(good)) as PersistedAppState;
      const steps = path.split(".");
      let node: Record<string, unknown> = { ...state };
      for (const step of steps.slice(0, -1)) {
        node = node[step] as Record<string, unknown>;
      }
      delete node[steps[steps.length - 1]!];
      try {
        validateState(state);
      } catch (error) {
        expect(error, `${path} was refused by something else`).toBeInstanceOf(
          StateError,
        );
        continue;
      }
      accepted += 1;
      expect(() => hydrateModel(state, today()), path).not.toThrow();
    }
    // At zero, the loop would pass because nothing got through it.
    expect(accepted).toBeGreaterThan(0);
  });

  it("goes on from a file with a wrong value rather than the backup before it, keeps that file, and says it once", async () => {
    const store = stateFile.store();
    const good = stateFromSnapshot(populatedModel().snapshot());
    await store.saveState(emptied(good));
    await store.saveState(good);
    const document = JSON.parse(JSON.stringify(good)) as PersistedAppState;
    document.sidebar.width = wrong("wide");
    await stateFile.write(JSON.stringify(document));

    const next = stateFile.store();
    const load = await next.loadState();
    expect(load.metadata.origin).toBe("primary");
    expect(load.state).toEqual(good);
    expect(load.metadata.mended?.file).toBe(`${stateFile.path}.corrupt`);
    expect(await readFile(stateFile.path, "utf8")).toBe(
      JSON.stringify(document),
    );

    await next.saveState(load.state);
    expect(await readFile(`${stateFile.path}.corrupt`, "utf8")).toBe(
      JSON.stringify(document),
    );
    // The backup is of a file that read whole, still.
    expect(
      (
        JSON.parse(
          await readFile(`${stateFile.path}.bak`, "utf8"),
        ) as PersistedAppState
      ).workspaces,
    ).toEqual([]);
    const again = (await stateFile.store().loadState()).metadata;
    expect(again.mended).toBeUndefined();
    expect(again.setAside).toEqual([]);
  });
});
