import { OPENING_CUT_SHORT } from "./workspaceOpeningWords.js";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codex, addRunningAgent } from "./agents.testKit.js";
import { AppModel } from "./appModel.js";
import { bothRead } from "./refusal.js";
import { AGENT_STATUSES } from "./agentStatus.js";
import type { AgentAsk } from "./agentLaunch.js";
import { type WorkspaceAsk, Workspace } from "./workspace.js";
import { AgentProfile } from "./agentProfile.js";
import { agentProfileId, workspaceId, sessionId, type AgentId } from "./ids.js";
import { containerAttachment } from "./container.js";
import { workspaceLocation } from "./location.js";
import { applySnapshot, hydrateModel } from "./stateProjection.js";
import { StateError, type Mend } from "./stateReading.js";
import {
  freshState,
  STATE_SCHEMA_VERSION,
  validateState,
} from "./stateRecord.js";
import { startState } from "./snapshotKeys.js";
import { JsonStateStore } from "../main/storage/stateStore.js";
import { oldState } from "../main/storage/written.testKit.js";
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
import { machineOfHost } from "./machineId.js";

describe("projection", () => {
  it("round-trips a populated model through records", () => {
    const model = populatedModel();
    const state = stateFromSnapshot(model.snapshot());
    const restored = hydrateModel(state, today());
    expect(restored.snapshot().workspaces.map((w) => w.root)).toEqual([
      "/dev/a",
      "/dev/b",
    ]);
    expect(restored.snapshot().workspaces[0].agents.map((a) => a.id)).toEqual([
      AG_A,
    ]);
    expect(restored.snapshot().selection).toEqual(model.snapshot().selection);
  });

  it("keeps an agent whose profile is gone, with what it was started from", () => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    const restored = hydrateModel(state, today());
    const agent = restored.snapshot().workspaces[0].agents[0];
    expect(agent.status).toBe("unknown");
    expect(agent.name).toBe("Codex");
  });

  it("writes nothing of what an Agent is doing: one restored is not read yet", () => {
    for (const read of AGENT_STATUSES) {
      const model = populatedModel();
      model.setAgentStatus(AG_A, read);
      const state = stateFromSnapshot(model.snapshot());
      expect(state.workspaces[0].agents[0]).not.toHaveProperty("status");
      const agent = hydrateModel(state, today()).agent(AG_A);
      expect(agent?.status).toBe("unknown");
      expect(agent?.notRead).toBe(true);
    }
  });

  it("round-trips why an Agent is unread", () => {
    const model = populatedModel();
    // Somewhere else, so the Agent that stops working is not being looked at.
    model.selectContext({ kind: "workspace", workspaceId: WS_B });
    model.setAgentStatus(AG_A, "working");
    model.setAgentStatus(AG_A, "idle");
    const state = stateFromSnapshot(model.snapshot());
    expect(state.workspaces[0].agents[0].unread).toBe("idle");
    const restored = hydrateModel(state, today());
    expect(restored.snapshot().workspaces[0].agents[0].unread).toBe("idle");
  });

  /**
   * Whether a person gave an Agent its name is kept, because it decides what
   * the Agent's row leads with.
   */
  it("round-trips a name a person gave an Agent as theirs", () => {
    const model = populatedModel();
    model.renameAgent(AG_A, "Investigator");
    const state = stateFromSnapshot(model.snapshot());
    expect(state.workspaces[0].agents[0]).toMatchObject({
      temporary_name: "Investigator",
    });
    const agent = hydrateModel(state, today()).snapshot().workspaces[0]
      .agents[0];
    expect(agent.name).toBe("Investigator");
    expect(agent.named).toBe(true);
  });

  // An Agent's own key/value pairs (`agentMeta.ts`) are something somebody
  // said about it, and stay said across a restart.
  it("round-trips an Agent's metadata, and leaves out a pair it cannot keep", async () => {
    const model = populatedModel();
    model.setAgentMeta(AG_A, "role", "reviewer");
    model.setAgentMeta(AG_A, "parent", "550e8400-e29b-41d4-a716-4466554400ff");
    const state = stateFromSnapshot(model.snapshot());
    expect(state.workspaces[0].agents[0].meta).toEqual({
      role: "reviewer",
      parent: "550e8400-e29b-41d4-a716-4466554400ff",
    });
    // Through the file: what is written is what is read, and a pair DevHub
    // would not have written is dropped rather than the file refused.
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const store = new JsonStateStore(path);
    await store.saveState(state);
    expect(
      hydrateModel((await store.loadState()).state, today()).snapshot()
        .workspaces[0].agents[0].meta,
    ).toEqual({
      role: "reviewer",
      parent: "550e8400-e29b-41d4-a716-4466554400ff",
    });
    const document = JSON.parse(await readFile(path, "utf8")) as {
      workspaces: { agents: Record<string, unknown>[] }[];
    };
    document.workspaces[0]!.agents[0]!["meta"] = {
      role: "reviewer",
      "9bad": "x",
      note: 7,
    };
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await store.loadState();
    expect(load.metadata.origin).toBe("primary");
    expect(
      hydrateModel(load.state, today()).snapshot().workspaces[0].agents[0].meta,
    ).toEqual({ role: "reviewer" });
    removeScratchDir(directory);
    // And none is written as nothing at all.
    expect(
      "meta" in
        stateFromSnapshot(populatedModel().snapshot()).workspaces[0].agents[0],
    ).toBe(false);
  });

  it("round-trips whether the orchestrator manages an Agent, absent as not", () => {
    const model = populatedModel();
    addRunningAgent(model, WS_A, AG_B, codex);
    expect(
      "managed" in stateFromSnapshot(model.snapshot()).workspaces[0].agents[1],
    ).toBe(false);
    model.setAgentManaged(AG_B, true);
    const state = stateFromSnapshot(model.snapshot());
    expect(state.workspaces[0].agents[1].managed).toBe(true);
    expect(
      hydrateModel(state, today()).snapshot().workspaces[0].agents[1].managed,
    ).toBe(true);
    // A terminal kept managed from before reads as kept: taking it out is
    // `OrchestratorFeed`'s, said (`releaseTerminalAgents`).
    const kept = structuredClone(state);
    kept.workspaces[0].agents[0].managed = true;
    expect(
      hydrateModel(kept, today()).snapshot().workspaces[0].agents[0].managed,
    ).toBe(true);
  });

  it("round-trips the model an Agent's start chose, apart from one its arguments name otherwise", () => {
    const claude = (chosen?: string) =>
      AgentProfile.create(
        agentProfileId("claude"),
        "Claude",
        "claude",
        "claude",
        ["--model", "haiku"],
        new Map(),
        chosen,
      );
    const model = populatedModel();
    addRunningAgent(model, WS_A, AG_B, claude("haiku"));
    const state = stateFromSnapshot(model.snapshot());
    const record = state.workspaces[0].agents.find(
      (one) => one.agent_id === AG_B,
    )!;
    expect(record.profile_chosen_model).toBe("haiku");
    expect(
      "profile_chosen_model" in
        state.workspaces[0].agents.find((one) => one.agent_id === AG_A)!,
    ).toBe(false);
    const restored = hydrateModel(state, today());
    expect(restored.agent(AG_B)?.profile.chosenModel).toBe("haiku");
    expect(restored.agent(AG_A)?.profile.chosenModel).toBeUndefined();
    // A chosen model the arguments do not start it on is not this code's.
    expect(() =>
      validateState({
        ...state,
        workspaces: state.workspaces.map((workspace) => ({
          ...workspace,
          agents: workspace.agents.map((agent) =>
            agent.agent_id === AG_B
              ? { ...agent, profile_chosen_model: "opus" }
              : agent,
          ),
        })),
      }),
    ).toThrow();
  });

  it("round-trips a bare profile's launch, absent as not bare", () => {
    const quick = AgentProfile.create(
      agentProfileId("quick"),
      "Quick",
      "claude",
      "claude",
      [],
      new Map(),
      undefined,
      new Map(),
      true,
    );
    const model = populatedModel();
    addRunningAgent(model, WS_A, AG_B, quick);
    const state = stateFromSnapshot(model.snapshot());
    const record = state.workspaces[0].agents.find(
      (one) => one.agent_id === AG_B,
    )!;
    expect(record.profile_bare).toBe(true);
    expect(
      "profile_bare" in
        state.workspaces[0].agents.find((one) => one.agent_id === AG_A)!,
    ).toBe(false);
    const restored = hydrateModel(state, today());
    expect(restored.agent(AG_B)?.profile.bare).toBe(true);
    expect(restored.agent(AG_A)?.profile.bare).toBe(false);
  });

  it("refuses a bare profile that is not a Claude or Codex one", () => {
    expect(() =>
      AgentProfile.create(
        agentProfileId("o"),
        "O",
        "opencode",
        "opencode",
        [],
        new Map(),
        undefined,
        new Map(),
        true,
      ),
    ).toThrow();
    expect(() =>
      AgentProfile.create(
        agentProfileId("t"),
        "T",
        "custom",
        "my-agent",
        [],
        new Map(),
        undefined,
        new Map(),
        true,
      ),
    ).toThrow();
  });

  it("round-trips a profile's secrets as names, absent as none", () => {
    const cursor = (secrets: ReadonlyMap<string, string>) =>
      AgentProfile.create(
        agentProfileId("cursor"),
        "Cursor",
        "cursor",
        "cursor-agent",
        [],
        new Map(),
        undefined,
        secrets,
      );
    const model = populatedModel();
    addRunningAgent(
      model,
      WS_A,
      AG_B,
      cursor(new Map([["CURSOR_API_KEY", "devhub://local/cursor-api-key"]])),
    );
    const state = stateFromSnapshot(model.snapshot());
    const record = state.workspaces[0].agents.find(
      (one) => one.agent_id === AG_B,
    )!;
    expect(record.profile_secret_env).toEqual({
      CURSOR_API_KEY: "devhub://local/cursor-api-key",
    });
    expect(
      "profile_secret_env" in
        state.workspaces[0].agents.find((one) => one.agent_id === AG_A)!,
    ).toBe(false);
    // The snapshot's, not the profile's as it is configured now.
    const restored = hydrateModel(state, today());
    expect([...restored.agent(AG_B)!.profile.secretEnv]).toEqual([
      ["CURSOR_API_KEY", "devhub://local/cursor-api-key"],
    ]);
    expect(restored.agent(AG_A)?.profile.secretEnv.size).toBe(0);
  });

  it("round-trips whether the orchestrator manages a Workspace, absent as not", () => {
    const model = populatedModel();
    expect("managed" in stateFromSnapshot(model.snapshot()).workspaces[1]).toBe(
      false,
    );
    model.setWorkspaceManaged(WS_B, true);
    const state = stateFromSnapshot(model.snapshot());
    expect(state.workspaces[1].managed).toBe(true);
    expect(
      hydrateModel(state, today())
        .snapshot()
        .workspaces.map((workspace) => workspace.managed),
    ).toEqual([false, true]);
  });

  it("drops the provenance key an earlier DevHub wrote", async () => {
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const store = new JsonStateStore(path);
    await store.saveState(stateFromSnapshot(populatedModel().snapshot()));
    const document = JSON.parse(await readFile(path, "utf8")) as {
      workspaces: Record<string, unknown>[];
    };
    document.workspaces[1]!["opened_by"] = "orchestrator";
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await store.loadState();
    expect(load.metadata.origin).toBe("primary");
    expect("opened_by" in load.state.workspaces[1]!).toBe(false);
    expect(
      hydrateModel(load.state, today())
        .snapshot()
        .workspaces.map((workspace) => workspace.managed),
    ).toEqual([false, false]);
    removeScratchDir(directory);
  });

  it("writes an Agent DevHub labelled as not named, and loads it so", () => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    expect("temporary_name" in state.workspaces[0].agents[0]).toBe(false);
    const agent = hydrateModel(state, today()).snapshot().workspaces[0]
      .agents[0];
    expect(agent.name).toBe("Codex");
    expect(agent.named).toBe(false);
  });

  it("counts DevHub's label again, so an Agent started after a restart is not a second Codex", () => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    const model = hydrateModel(state, today());
    addRunningAgent(model, WS_A, AG_B, codex);
    expect(
      model.snapshot().workspaces[0].agents.map((agent) => agent.name),
    ).toEqual(["Codex", "Codex 2"]);
  });

  it("round-trips the Agent a workspace was last in", () => {
    const model = populatedModel();
    model.selectContext({ kind: "agent", agentId: AG_A });
    // Away again, so the selection is not what puts the answer back.
    model.selectContext({ kind: "workspace", workspaceId: WS_B });
    const state = stateFromSnapshot(model.snapshot());
    expect(state.workspaces[0].last_agent_id).toBe(AG_A);
    const restored = hydrateModel(state, today());
    expect(restored.lastAgentIn(WS_A)).toBe(AG_A);
  });

  it("has nothing remembered for a workspace nobody opened an Agent in", () => {
    const model = populatedModel();
    // Adding the Agent selected it; leave, so nothing was ever asked for here.
    model.selectContext({ kind: "workspace", workspaceId: WS_B });
    const state = stateFromSnapshot(model.snapshot());
    state.workspaces[0].last_agent_id = undefined;
    expect(hydrateModel(state, today()).lastAgentIn(WS_A)).toBeUndefined();
  });

  it("forgets an Agent that did not come back", () => {
    const model = populatedModel();
    model.selectContext({ kind: "agent", agentId: AG_A });
    model.selectContext({ kind: "workspace", workspaceId: WS_B });
    const state = stateFromSnapshot(model.snapshot());
    // An Agent this workspace does not have: the same shape as an id whose
    // Agent was removed while DevHub was not running.
    state.workspaces[0].last_agent_id = AG_B;
    expect(hydrateModel(state, today()).lastAgentIn(WS_A)).toBeUndefined();
  });

  it("writes nothing down about which Issue a workspace is for", () => {
    // A record cannot follow a checkout, so there is no record: the branch that
    // is checked out is the link, read fresh on every poll. See
    // `issueFromBranch` and `RepositoryStatusWatcher`.
    const state = stateFromSnapshot(populatedModel().snapshot());
    expect(state.workspaces[0]).not.toHaveProperty("issue_url");
  });

  it("ignores the Issue an older DevHub wrote down", () => {
    // Files written before the link moved to the branch still carry the key.
    // It is not read and not validated, so it neither refuses the file nor
    // survives into the next one.
    const state = stateFromSnapshot(populatedModel().snapshot());
    (state.workspaces[0] as unknown as Record<string, unknown>)["issue_url"] =
      "https://example.com/not-an-issue";
    expect(() => {
      validateState(state);
    }).not.toThrow();
    const rewritten = stateFromSnapshot(
      hydrateModel(state, today()).snapshot(),
    );
    expect(rewritten.workspaces[0]).not.toHaveProperty("issue_url");
  });
});

describe("an Agent's close, across a restart", () => {
  // The file DevHub wrote up to version 16: the Agent's close is in it.
  it.each([
    { kind: "stopping" },
    { kind: "stop_failed", diagnostic: "cleanup_failed" },
    { kind: "running" },
  ])("starts idle, whatever a file says of it: %o", async (control_state) => {
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const agent = {
      agent_id: AG_A,
      workspace_id: WS_A,
      profile_id: "codex",
      profile_kind: "codex",
      profile_display_name: "Codex",
      profile_command: "codex",
      profile_args: [],
      profile_env: {},
      ordinal: 1,
      status: "idle",
      control_state,
    };
    const written = {
      ...oldState("fresh"),
      workspaces: [
        {
          workspace_id: WS_A,
          selected_path: "/dev/a",
          canonical_path: "/dev/a",
          lifecycle: { kind: "available" },
          agents: [agent],
        },
      ],
    };
    await writeFile(path, JSON.stringify(written), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    expect(load.metadata.corruptionDetail).toBeUndefined();
    const model = hydrateModel(load.state, today());
    // The file's word on what it was doing is not taken for a reading.
    expect(model.agent(AG_A)?.status).toBe("unknown");
    // It is given work, and it can be closed.
    expect(model.agent(AG_A)?.close).toEqual({ kind: "idle" });
    model.beginAgentClose(AG_A);
    expect(model.agent(AG_A)?.close).toEqual({ kind: "running" });
    // And what is written of one that is being closed says nothing of it.
    expect(
      stateFromSnapshot(model.snapshot()).workspaces[0].agents[0],
    ).not.toHaveProperty("control_state");
    removeScratchDir(directory);
  });
});

describe("Scratch across a restart", () => {
  it("brings yesterday's Scratch back as an ordinary row, with its Agents, and makes today's", () => {
    // A state file written yesterday: Scratch was `/dev/a` and had an Agent.
    const yesterday = populatedModel();
    yesterday.selectContext({ kind: "workspace", workspaceId: WS_A });
    const state = stateFromSnapshot(yesterday.snapshot());
    // The selection was on Scratch, so the file says so by saying nothing.
    expect(state.navigation).toEqual({});
    const model = hydrateModel(state, today("/dev/daily/20260924"));
    const snapshot = model.snapshot();
    expect(snapshot.workspaces.map((w) => [w.root, w.label])).toEqual([
      ["/dev/daily/20260924", "Scratch"],
      ["/dev/a", "a"],
      ["/dev/b", "b"],
    ]);
    expect(snapshot.workspaces[1].id).toBe(WS_A);
    expect(snapshot.workspaces[1].agents.map((a) => a.id)).toEqual([AG_A]);
    // Being on Scratch comes back as today's Scratch.
    expect(snapshot.selection.context).toEqual({
      kind: "workspace",
      workspaceId: snapshot.scratchWorkspaceId,
    });
  });

  it("makes Scratch the folder the setting it launches on gives, not the one the file was written under", () => {
    // The same day, and a file written while `daily` named another folder.
    const before = new AppModel(today("/dev/junk/20260925"));
    const state = stateFromSnapshot(before.snapshot());
    const model = hydrateModel(state, today("/dev/workspace/daily/2026/0925"));
    const snapshot = model.snapshot();
    expect(snapshot.workspaces.map((w) => [w.root, w.label])).toEqual([
      ["/dev/workspace/daily/2026/0925", "Scratch"],
      ["/dev/junk/20260925", "20260925"],
    ]);
  });

  it("keeps Scratch's id, Agents and all, on the same day", () => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    const model = hydrateModel(state, today());
    expect(model.scratchWorkspaceId).toBe(WS_A);
    expect(model.snapshot().workspaces).toHaveLength(2);
  });
});

describe("an Agent that has not started, across a restart", () => {
  const ask = {
    extraArgs: ["--verbose"],
    resume: sessionId("0b8d4a52-6b1e-4c39-9a53-5f2f9b6c1d10"),
    model: { name: "gpt-5", chosen: true },
    stays: true,
  };
  const KEY = "sk-test-start";
  /** Not in Scratch: being on it is written as nothing at all. */
  function asked(changed: Partial<AgentAsk> = {}, profile = codex) {
    const model = populatedModel();
    model.addAgent(
      WS_B,
      AG_B,
      profile,
      undefined,
      "Cart",
      undefined,
      undefined,
      {
        ...ask,
        ...changed,
      },
    );
    return model;
  }

  it("comes back in its place, not started, with what it was asked for with", async () => {
    const store = new JsonStateStore(
      join(makeScratchDir("state"), "state.json"),
    );
    // Under way, and failed for a reason of that time: neither runs.
    for (const failed of [false, true]) {
      const model = asked();
      if (failed)
        model.agentLaunchFailed(AG_B, {
          code: "machine_sign_in",
          reason: bothRead("https://login.example.com/a/1"),
        });
      const state = stateFromSnapshot(model.snapshot());
      const text = JSON.stringify(state);
      expect(text).not.toContain("login.example.com");
      await store.saveState(state);
      const back = hydrateModel((await store.loadState()).state, today());
      expect(back.selection.context).toEqual({ kind: "agent", agentId: AG_B });
      const agent = back.agent(AG_B);
      expect({
        label: back.agentLabel(AG_B),
        named: agent?.named,
        launch: agent?.launch,
        failure: agent?.failure,
        ask: agent?.ask,
      }).toEqual({
        label: "Cart",
        named: true,
        launch: { kind: "failed" },
        failure: { code: "not_started" },
        ask: { ...ask, earlierRun: true },
      });
      // And again, untouched, over the next restart.
      expect(stateFromSnapshot(back.snapshot()).workspaces).toEqual(
        state.workspaces,
      );
      back.agentLaunched(AG_B, codex);
      expect(back.agent(AG_B)?.ask).toBeUndefined();
      expect(JSON.stringify(stateFromSnapshot(back.snapshot()))).not.toContain(
        "not_started",
      );
    }
  });

  it("writes nothing of its profile but which it is, so no key it was refused for", () => {
    const refused = AgentProfile.create(
      codex.id,
      codex.displayName,
      codex.kind,
      codex.command,
      ["--api-key", KEY],
      new Map([["OPENAI_API_KEY", KEY]]),
    );
    const state = stateFromSnapshot(asked({}, refused).snapshot());
    expect(JSON.stringify(state)).not.toContain(KEY);
    // The profile may be gone from the settings by then: its row stands.
    const back = hydrateModel(state, today());
    expect(back.agent(AG_B)).toMatchObject({
      launch: { kind: "failed" },
      profile: { displayName: codex.displayName },
    });
  });

  it("is left out, with its pane and the selection on it, when it only passes", () => {
    for (const changed of [
      // A program asked, and is told how it ends.
      { stays: false },
      // No launch takes these, and no file keeps them.
      { extraArgs: ["--api-key", KEY] },
    ]) {
      const state = stateFromSnapshot(asked(changed).snapshot());
      expect(JSON.stringify(state)).not.toContain(AG_B);
      expect(state.navigation.context).toEqual({
        kind: "workspace",
        workspace_id: WS_B,
      });
    }
  });

  it("refuses a file whose ask is no ask", () => {
    const state = stateFromSnapshot(asked().snapshot());
    const written = JSON.parse(JSON.stringify(state));
    written.workspaces[1].agents[0].not_started.model = { name: "gpt-5" };
    expect(() => {
      validateState(written);
    }).toThrow(StateError);
  });
});

describe("a Workspace that is not open, across a restart", () => {
  const id = workspaceId("550e8400-e29b-41d4-a716-4466554400b7");
  const asked = (ask: WorkspaceAsk) => {
    const model = populatedModel();
    model.addWorkspace(
      new Workspace(
        id,
        workspaceLocation({
          kind: "ssh",
          host: "build.example.com",
          path: "/srv/api",
        }),
        ask,
      ),
    );
    model.selectContext({ kind: "workspace", workspaceId: id });
    return model;
  };
  const restarted = (model: AppModel) =>
    hydrateModel(
      validateState(
        JSON.parse(JSON.stringify(stateFromSnapshot(model.snapshot()))),
      ),
      today(),
    );

  it("comes back where it was, not open, with its Agents, saying why, and is asked for with the same", () => {
    const worktree = {
      clone: "/srv/clone",
      branch: "topic",
      work: { kind: "branch", create: true },
      folderName: "api",
      origin: "fetched",
    } as const;
    const model = asked({ worktree, stays: true });
    model.addAgent(id, AG_B, codex);
    model.workspaceOpeningFailed(id, "no such folder");
    const back = restarted(model);
    const row = back.workspace(id)!;
    expect(row.state).toEqual({ kind: "failed", detail: "no such folder" });
    expect(row.opened).toBe(false);
    // The fetch it began with is not the next try's.
    const { origin: _origin, ...kept } = worktree;
    expect(row.ask).toEqual({ worktree: kept, stays: true });
    expect(row.agents.map((one) => [one.id, one.launch?.kind])).toEqual([
      [AG_B, "failed"],
    ]);
    expect(back.selection.context).toEqual({ kind: "agent", agentId: AG_B });
    // Again: once open, it is as any other.
    back.workspaceOpened(id, row.location);
    expect(restarted(back).workspace(id)?.opened).toBe(true);
  });

  it("says that DevHub ended while it was being opened", () => {
    expect(restarted(asked({ stays: true })).workspace(id)?.state).toEqual({
      kind: "failed",
      detail: OPENING_CUT_SHORT,
    });
  });

  it("is not kept, nor its order, nor the selection that was in it, when a program asked, but for an Agent of the person's in it", () => {
    const model = asked({ stays: false });
    const text = () => JSON.stringify(stateFromSnapshot(model.snapshot()));
    expect(text()).not.toContain(id);
    model.addAgent(id, AG_B, codex);
    expect(text()).toContain(id);
  });
});

describe("navigation restore", () => {
  it("opens on the Orchestrator's row when it was selected, with no orchestrator there, and Back does not lead to Scratch", () => {
    const model = populatedModel();
    model.selectContext({ kind: "orchestrator" });
    const written = JSON.parse(
      JSON.stringify(stateFromSnapshot(model.snapshot())),
    );
    const restored = hydrateModel(validateState(written), today());
    expect(restored.snapshot().selection.context).toEqual({
      kind: "orchestrator",
    });
    expect(restored.canNavigate("back")).toBe(false);
  });

  it("opens on the Workspace a group chat was on screen in, and on Scratch once that Workspace is gone", () => {
    const model = populatedModel();
    model.selectContext({ kind: "workspace", workspaceId: WS_B });
    const state = stateFromSnapshot(model.snapshot());
    const opensOn = () => hydrateModel(structuredClone(state), today());
    expect(opensOn().selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_B,
    });
    state.workspaces = state.workspaces.filter(
      (one) => one.workspace_id !== WS_B,
    );
    const restored = opensOn();
    expect(restored.selection.context).toEqual({
      kind: "workspace",
      workspaceId: restored.scratchWorkspaceId,
    });
  });

  it("lands, for an Agent that does not come back, where closing it would have: the next row, else the one before", () => {
    const model = populatedModel();
    addRunningAgent(model, WS_A, AG_B, codex);
    const agents = [AG_A, AG_B] as const;
    const opensOn = (selected: AgentId, held: readonly string[]) => {
      const state = stateFromSnapshot(model.snapshot());
      state.navigation.context = { kind: "agent", agent_id: selected };
      // Held: its record has a key in it (`heldSnapshot`).
      for (const agent of state.workspaces.flatMap((one) => one.agents))
        if (held.includes(agent.agent_id))
          agent.profile_env = {
            OPENAI_API_KEY: "sk-proj-0123456789abcdefghijABCDEFGHIJ",
          };
      return hydrateModel(state, today()).selection.context;
    };
    expect(opensOn(AG_A, [AG_A])).toEqual({ kind: "agent", agentId: AG_B });
    expect(opensOn(AG_B, [AG_B])).toEqual({ kind: "agent", agentId: AG_A });
    expect(opensOn(AG_B, agents)).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });
});

describe("the state the model is written as", () => {
  it("writes no presentation: an Agent's kind says it", () => {
    const [record] = stateFromSnapshot(populatedModel().snapshot())
      .workspaces[0]!.agents;
    expect(Object.keys(record!)).not.toContain("presentation");
    expect(Object.keys(record!)).not.toContain("profile_presentation");
  });

  it("carries every field the model owns, not only the ones it used to", () => {
    // `applySnapshot` merges the live model over the stored document, and a
    // field it forgets is a setting that changes on screen and is gone at the
    // next launch — which is what happened to a divider's place once.
    const model = populatedModel();
    model.setSidebarWidth(321);
    const merged = applySnapshot(freshState(), model.snapshot());
    expect(merged.sidebar.width).toBe(321);
  });
});

/**
 * What a refusal to project a state file blames.
 *
 * Projection used to be six `try { ... } catch { return fail("STATE_INVALID") }`
 * blocks with the cause thrown away, so a record the domain refused, a value
 * that slipped past the decoder and a programming error inside `AppModel` all
 * came out identically — as "your file is corrupt", which quarantines the
 * person's session and blames the file for a bug in the code.
 */
describe("projecting a state file that will not project", () => {
  // A file that parses and that the domain refuses used to start an empty
  // model beside it: the first save wrote that model over it, after copying
  // it to `.bak`, and the second wrote it over the `.bak`.
  it.each([
    ["of this version", STATE_SCHEMA_VERSION],
    ["of an earlier one", 13],
  ])(
    "is refused before anything is written: a file %s stays byte for byte, with no backup",
    async (_what, version) => {
      const directory = makeScratchDir("state-refused");
      try {
        const path = join(directory, "state.json");
        const state = stateFromSnapshot(populatedModel().snapshot());
        // Each field reads, and no profile of this kind is bare.
        state.workspaces[0].agents[0].profile_kind = "custom";
        state.workspaces[0].agents[0].profile_bare = true;
        const text = `${JSON.stringify({ ...state, schema_version: version }, undefined, 2)}\n`;
        await writeFile(path, text, { mode: 0o600 });
        const store = new JsonStateStore(path);
        const load = await store.loadState();
        // It parses, so it is not set aside: it is the file DevHub refuses.
        expect(load.metadata.origin).toBe("primary");
        const refusal: unknown = await startState(
          store,
          load.state,
          undefined,
          (moved) => hydrateModel(moved, today()),
        ).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(StateError);
        expect((refusal as StateError).describe(path)).toContain(
          state.workspaces[0].agents[0].agent_id,
        );
        expect(await readFile(path, "utf8")).toBe(text);
        expect(await readdir(directory)).toEqual(["state.json"]);
      } finally {
        removeScratchDir(directory);
      }
    },
  );

  it("leaves out one Agent the domain refuses, keeps the file as it was, private, and starts with the rest", async () => {
    const directory = makeScratchDir("state-left-out");
    try {
      const path = join(directory, "state.json");
      const state = stateFromSnapshot(populatedModel().snapshot());
      const bad = state.workspaces[0].agents[0];
      state.workspaces[0].agents.push({ ...bad, agent_id: AG_B, ordinal: 2 });
      bad.profile_kind = "custom";
      bad.profile_bare = true;
      const text = JSON.stringify(state);
      await writeFile(path, text, { mode: 0o600 });
      const store = new JsonStateStore(path);
      const load = await store.loadState();
      expect(load.metadata.mended).toBeUndefined();
      let metadata = load.metadata;
      const { projected } = await startState(
        store,
        load.state,
        undefined,
        async (moved) => {
          const mends: Mend[] = [];
          const model = hydrateModel(moved, today(), mends);
          metadata = await store.mended(load.metadata, mends);
          return model;
        },
      );
      expect(projected.agent(AG_A)).toBeUndefined();
      expect(projected.agent(AG_B)).toBeDefined();
      const kept = `${path}.corrupt`;
      expect(metadata.setAside).toEqual([kept]);
      expect(metadata.mended?.file).toBe(kept);
      expect(metadata.mended?.mends.map((one) => one.how)).toEqual(["out"]);
      expect(metadata.mended?.mends[0]?.reason).toContain(AG_A);
      expect(await readFile(kept, "utf8")).toBe(text);
      expect((await stat(kept)).mode & 0o777).toBe(0o600);
      // What was written has the rest, and no backup was made of the other.
      const again = await new JsonStateStore(path).loadState();
      expect(
        again.state.workspaces[0].agents.map((one) => one.agent_id),
      ).toEqual([AG_B]);
      expect((await readdir(directory)).sort()).toEqual([
        "state.json",
        "state.json.corrupt",
      ]);
    } finally {
      removeScratchDir(directory);
    }
  });

  it("names the record and the reason when the document is at fault", () => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    // Valid as a document — absolute, no NUL — and not a path the domain will
    // accept, because it climbs out above the root.
    state.workspaces[0].canonical_path = "/dev/../.." as never;
    try {
      hydrateModel(state, today());
      throw new Error("the projection should have refused");
    } catch (error) {
      expect(error).toBeInstanceOf(StateError);
      const described = (error as StateError).describe("state.json");
      expect(described).toContain("workspaces[0].canonical_path");
      expect(described).toContain("INVALID_PATH");
    }
  });

  it("lets a bug in the projection itself through, uncaught", () => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    // Not a Workspace. A caller that hands this over has a bug, and a bug is a
    // crash with the cause attached — not a state file declared corrupt and
    // moved out of the way.
    const notToday = undefined as unknown as Workspace;
    expect(() => hydrateModel(state, notToday)).toThrow(TypeError);
  });
});

/**
 * A version-4 record has no `location`: every Workspace a version-4 DevHub
 * could hold was a folder on this machine (`migrateToVersion23`). A version-4
 * build reading a later file would find a `canonical_path` naming a directory
 * on a machine it has never heard of, and refuses it by its number.
 */
describe("a Workspace's place across a restart", () => {
  const WS_C = "33333333-3333-4333-8333-333333333333";

  function remoteModel(): AppModel {
    const model = new AppModel(today());
    model.addWorkspace(
      new Workspace(
        WS_B,
        workspaceLocation({
          kind: "ssh",
          host: "build.example.com",
          path: "/srv/api",
        }),
      ),
    );
    // The same path on a second machine: two Workspaces, and the file has to
    // keep them apart or one of them does not come back.
    model.addWorkspace(
      new Workspace(
        workspaceId(WS_C),
        workspaceLocation({
          kind: "ssh",
          host: "staging.example.com",
          path: "/srv/api",
        }),
      ),
    );
    return model;
  }

  it("round-trips the machine, not just the path", () => {
    const state = stateFromSnapshot(remoteModel().snapshot());
    expect(state.workspaces.map((record) => record.location)).toEqual([
      { kind: "local" },
      { kind: "ssh", host: "build.example.com" },
      { kind: "ssh", host: "staging.example.com" },
    ]);
    validateState(state);
    const restored = hydrateModel(state, today()).snapshot();
    expect(restored.workspaces.map((workspace) => workspace.key)).toEqual([
      "/dev/a",
      "ssh://build.example.com/srv/api",
      "ssh://staging.example.com/srv/api",
    ]);
  });

  it("loads a version-4 record as a folder on this machine", async () => {
    const document = oldState("fresh", 4);
    document.workspaces = [
      {
        workspace_id: WS_A,
        selected_path: "/dev/a",
        canonical_path: "/dev/a",
        lifecycle: { kind: "available" },
        agents: [],
      },
    ];
    // Written without `location` at all — the shape a version-4 DevHub wrote —
    // and read back through the store, which is the only path a real file
    // takes.
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const loaded = (await new JsonStateStore(path).loadState()).state;
    expect(loaded.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(loaded.workspaces[0]!.location).toEqual({ kind: "local" });
    expect(
      hydrateModel(loaded, today()).snapshot().workspaces[0]!.location,
    ).toEqual({
      kind: "local",
      path: "/dev/a",
    });
    removeScratchDir(directory);
  });

  /**
   * Version 6's whole story is one absent key, run the other way.
   *
   * A version-5 file has no `session_machines`, and the empty list is not a
   * gap: the sweep asks the persisted set *and* every machine a Workspace is
   * on, so a v5 file's machines are exactly the ones its Workspaces name. The
   * bump is for the other direction — a version-5 build would drop the list on
   * its next save, and the machines in it would stop being swept.
   */
  it("loads a version-5 file with no machines remembered, and writes them back", async () => {
    const document = oldState("fresh", 5);
    document.workspaces = [
      {
        workspace_id: WS_A,
        selected_path: "/srv/api",
        canonical_path: "/srv/api",
        location: { kind: "ssh", host: "build.example.com" },
        lifecycle: { kind: "available" },
        agents: [],
      },
    ];
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    delete document["session_machines"];
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });

    const store = new JsonStateStore(path);
    const load = await store.loadState();
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(load.state.session_machines).toEqual([]);

    // And the key is a plain list of machine ids once something writes one.
    load.state.session_machines = [machineOfHost("build.example.com")];
    await store.saveState(load.state);
    const again = await new JsonStateStore(path).loadState();
    expect(again.state.session_machines).toEqual(["ssh:build.example.com"]);

    // A name that spells no machine is left out and said, and the rest are kept.
    const garbled = {
      ...again.state,
      session_machines: ["not a machine", "local"],
    };
    await writeFile(path, JSON.stringify(garbled), { mode: 0o600 });
    const rest = await new JsonStateStore(path).loadState();
    expect(rest.state.session_machines).toEqual(["local"]);
    // Which one, and why, goes to the person's notice of it.
    expect(rest.metadata.mended?.mends).toEqual([
      expect.objectContaining({
        how: "out",
        what: "セッションのあるマシンの 1 件",
        reason: expect.stringContaining("not a machine") as unknown,
      }),
    ]);
    removeScratchDir(directory);
  });

  it("refuses a host that could not survive being a URI authority", () => {
    const state = freshState();
    state.workspaces = [
      {
        workspace_id: WS_A,
        canonical_path: "/srv/api",
        location: { kind: "ssh", host: "build/etc" },
        pinned: true,
        lifecycle: { kind: "available" },
        agents: [],
      },
    ];
    expect(() => {
      validateState(state);
    }).toThrow();
  });

  it("keeps two machines' identical paths as two records", () => {
    const state = stateFromSnapshot(remoteModel().snapshot());
    // The uniqueness rule is about the place, not the path: this used to be a
    // set of canonical paths, and the second remote Workspace would have been
    // refused as a duplicate of the first.
    expect(() => {
      validateState(state);
    }).not.toThrow();
  });
});

describe("a Workspace's container across a restart", () => {
  const attachments = [
    containerAttachment({ ref: { by: "name", name: "api-dev" } }),
    containerAttachment({
      ref: { by: "compose", project: "api", service: "app" },
      user: "node",
    }),
    containerAttachment({
      ref: {
        by: "devcontainer",
        configFile: "/dev/b/.devcontainer/devcontainer.json",
      },
      user: "1000:1000",
      startedId: "0123456789abcdef0123",
    }),
  ];

  it.each(attachments.map((attachment) => [attachment.ref.by, attachment]))(
    "round-trips a container attached by %s, through the file",
    async (_by, attachment) => {
      const model = populatedModel();
      expect(
        "container" in stateFromSnapshot(model.snapshot()).workspaces[1],
      ).toBe(false);
      expect(model.workspace(WS_B)?.setContainer(attachment)).toBe(true);
      expect(model.workspace(WS_B)?.setContainer(attachment)).toBe(false);
      const directory = makeScratchDir("state");
      const store = new JsonStateStore(join(directory, "state.json"));
      await store.saveState(stateFromSnapshot(model.snapshot()));
      const written = JSON.parse(
        await readFile(join(directory, "state.json"), "utf8"),
      ) as { workspaces: Record<string, unknown>[] };
      expect(written.workspaces[1]?.["container"]).toMatchObject({
        ref: { by: attachment.ref.by },
      });
      const load = await store.loadState();
      removeScratchDir(directory);
      expect(load.metadata.origin).toBe("primary");
      const restored = hydrateModel(load.state, today()).snapshot();
      expect(restored.workspaces[1]?.container).toEqual(attachment);
      expect(restored.workspaces[1]?.key).toBe("/dev/b");
      expect(restored.workspaces[0]?.container).toBeUndefined();
    },
  );

  it("spells the file's keys in snake case", () => {
    const model = populatedModel();
    model.workspace(WS_B)?.setContainer(attachments[2]);
    expect(
      stateFromSnapshot(model.snapshot()).workspaces[1]?.container,
    ).toEqual({
      ref: {
        by: "devcontainer",
        config_file: "/dev/b/.devcontainer/devcontainer.json",
      },
      user: "1000:1000",
      started_id: "0123456789abcdef0123",
    });
  });

  it("loads a version-13 file, which has no container anywhere", async () => {
    const document = oldState("populated", 13);
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    removeScratchDir(directory);
    expect(load.metadata.origin).toBe("primary");
    expect(load.metadata.migrated).toBe(true);
    expect(load.state.schema_version).toBe(STATE_SCHEMA_VERSION);
    expect(
      hydrateModel(load.state, today())
        .snapshot()
        .workspaces.map((workspace) => workspace.container),
    ).toEqual([undefined, undefined]);
  });

  it("refuses a file from a DevHub newer than this one, as newer and not corrupt", async () => {
    // What a version-13 DevHub does with this build's files, one version on.
    const document = JSON.parse(JSON.stringify(freshState())) as Record<
      string,
      unknown
    >;
    document["schema_version"] = STATE_SCHEMA_VERSION + 1;
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    await writeFile(path, JSON.stringify(document), { mode: 0o600 });
    const error = await new JsonStateStore(path).loadState().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    removeScratchDir(directory);
    expect(error).toBeInstanceOf(StateError);
    expect((error as StateError).code).toBe("STATE_NEWER_VERSION");
  });

  it.each([
    [{ ref: { by: "name", name: "-bad name" } }],
    [{ ref: { by: "devcontainer", config_file: "relative.json" } }],
    [{ ref: { by: "compose", project: "api" } }],
    [{ ref: { by: "id", id: "0123456789ab" } }],
    [{ ref: { by: "name", name: "api" }, started_id: "not-hex" }],
    [{ ref: { by: "name", name: "api" }, user: "a b" }],
  ])("refuses a container record that does not read: %j", (container) => {
    const state = stateFromSnapshot(populatedModel().snapshot());
    (state.workspaces[1] as unknown as Record<string, unknown>)["container"] =
      container;
    expect(() => hydrateModel(state, today())).toThrow(StateError);
  });
});

describe("a pinned Workspace across a restart", () => {
  it("keeps the pin through the file", async () => {
    const model = populatedModel();
    model.workspace(WS_B)?.setPinned(true);
    const directory = makeScratchDir("state");
    const store = new JsonStateStore(join(directory, "state.json"));
    await store.saveState(stateFromSnapshot(model.snapshot()));
    const load = await store.loadState();
    removeScratchDir(directory);
    expect(
      hydrateModel(load.state, today())
        .snapshot()
        .workspaces.map((workspace) => workspace.pinned),
    ).toEqual([false, true]);
  });
});

describe("what the right area left in a state file: its pages are panes of their own now", () => {
  it.each(["review", "page:alice/review-relay", "browser"])(
    "reads a Workspace's %s tab as nothing",
    async (tab) => {
      const directory = makeScratchDir("state");
      const path = join(directory, "state.json");
      const state = oldState("populated");
      state.workspaces[1]!["side_tab"] = tab;
      await writeFile(path, JSON.stringify(state), { mode: 0o600 });
      const load = await new JsonStateStore(path).loadState();
      removeScratchDir(directory);
      expect(load.state.workspaces[1]).not.toHaveProperty("side_tab");
    },
  );

  it("reads the window's dividers without the area's, and the Orchestrator board's share back", async () => {
    const directory = makeScratchDir("state");
    const path = join(directory, "state.json");
    const state = oldState("populated");
    state["split"] = {
      side_shown: true,
      side_share: 0.3,
      board_share: 0.6,
    };
    await writeFile(path, JSON.stringify(state), { mode: 0o600 });
    const load = await new JsonStateStore(path).loadState();
    removeScratchDir(directory);
    // Every divider an older file has is left unread.
    expect(load.state).not.toHaveProperty("split");
  });
});
