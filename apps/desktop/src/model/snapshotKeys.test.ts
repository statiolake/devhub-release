import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addRunningAgent } from "./agents.testKit.js";
import { SECRETS_PAGE, type DevhubRef } from "./secretRef.js";
import { AppModel } from "./appModel.js";
import { AgentProfile } from "./agentProfile.js";
import { agentProfileId } from "./ids.js";
import { Workspace } from "./workspace.js";
import { workspaceLocation } from "./location.js";
import { applySnapshot, hydrateModel } from "./stateProjection.js";
import {
  freshState,
  type AgentStateRecord,
  type PersistedAppState,
} from "./stateRecord.js";
import {
  startState,
  heldAgentIds,
  heldKeyNotice,
  movedKeysNotice,
  droppedHeldAgents,
  droppedHeldNotice,
  snapshotKeysOf,
  snapshotSecretsToSweep,
  unreadKeyNotice,
  snapshotSecretName,
  type SnapshotKeyStore,
} from "./snapshotKeys.js";
import { JsonStateStore } from "../main/storage/stateStore.js";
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
import { THIS_MACHINE } from "./machineId.js";

describe("an Agent whose launch snapshot gives a key as plain text", () => {
  const KEY = "sk-test-start";
  let directory: string;
  let path: string;

  beforeEach(() => {
    directory = makeScratchDir("state-start");
    path = join(directory, "state.json");
  });

  afterEach(() => {
    removeScratchDir(directory);
  });

  /** A secret store in memory, which counts its writes and can refuse them. */
  class FakeKeys implements SnapshotKeyStore {
    readonly label = "file";
    readonly values = new Map<string, string>();
    sets = 0;
    refuse: string | undefined;
    async set(ref: DevhubRef, value: string): Promise<void> {
      this.sets += 1;
      if (this.refuse !== undefined) throw new Error(this.refuse);
      this.values.set(ref.uri, value);
    }
  }

  /** The run's acceptance of the file, where only the keys are under test. */
  const accept = () => undefined;

  /** A store of the state file that counts its saves. */
  function counted(store: JsonStateStore) {
    const counter = {
      saves: 0,
      saveState: async (state: PersistedAppState) => {
        counter.saves += 1;
        await store.saveState(state);
      },
    };
    return counter;
  }

  /** A state file, and its `.bak`, that both hold the key. */
  async function keyedFiles(
    env: ReadonlyMap<string, string> = new Map([
      ["OPENAI_API_KEY", KEY],
      ["CODEX_HOME", "/h"],
    ]),
    args: string[] = [],
    kind: "codex" | "cursor" = "codex",
  ): Promise<JsonStateStore> {
    const model = populatedModel();
    addRunningAgent(
      model,
      WS_A,
      AG_B,
      AgentProfile.create(
        agentProfileId(kind),
        kind === "codex" ? "Codex" : "Cursor",
        kind,
        kind === "codex" ? "codex" : "cursor-agent",
        args,
        env,
      ),
    );
    const store = new JsonStateStore(path);
    const state = stateFromSnapshot(model.snapshot());
    state.workspaces[0]!.last_agent_id = AG_B;
    state.navigation.context = { kind: "agent", agent_id: AG_B };
    await store.saveState(state);
    await store.saveState(state);
    const names = await readdir(directory);
    expect(names.length).toBeGreaterThan(1);
    for (const name of names)
      expect(await readFile(join(directory, name), "utf8")).toContain(KEY);
    return store;
  }

  async function filesHoldingTheKey(): Promise<string[]> {
    const holding: string[] = [];
    for (const name of await readdir(directory))
      if ((await readFile(join(directory, name), "utf8")).includes(KEY))
        holding.push(name);
    return holding;
  }

  const agentIds = (model: AppModel) =>
    model.snapshot().workspaces[0].agents.map((agent) => agent.id);

  it("has its key moved into the secret store and is brought back, naming it there", async () => {
    const store = await keyedFiles();
    const keys = new FakeKeys();
    const { state } = await store.loadState();
    const { report } = await startState(store, state, keys, accept);
    const name = `devhub://local/agent-${AG_B}.openai_api_key`;
    expect(report).toEqual({
      moved: [
        {
          agentId: AG_B,
          machine: THIS_MACHINE,
          name: "Codex 2",
          given: ["env OPENAI_API_KEY"],
          names: [name],
          unread: [],
        },
      ],
      held: [],
    });
    expect([...keys.values]).toEqual([[name, KEY]]);

    const { state: saved } = await store.loadState();
    const restored = hydrateModel(saved, today());
    expect(agentIds(restored)).toEqual([AG_A, AG_B]);
    const agent = restored.snapshot().workspaces[0].agents[1]!;
    expect([...agent.profile.secretEnv]).toEqual([["OPENAI_API_KEY", name]]);
    expect([...agent.profile.env]).toEqual([["CODEX_HOME", "/h"]]);
    // Where the person was is where they are.
    expect(restored.selection.context).toEqual({
      kind: "agent",
      agentId: AG_B,
    });
  });

  it("leaves neither the file nor its backup holding the key, and says it without the key", async () => {
    const store = await keyedFiles();
    const { state } = await store.loadState();
    const { report } = await startState(store, state, new FakeKeys(), accept);
    expect(await filesHoldingTheKey()).toEqual([]);
    const notice = movedKeysNotice(report.moved, "Keychain")!;
    expect(notice).toContain("env OPENAI_API_KEY");
    expect(notice).toContain(
      `Keychain: devhub://local/agent-${AG_B}.openai_api_key`,
    );
    expect(notice).toContain("状態ファイルとそのバックアップから取り除き");
    for (const text of [notice, JSON.stringify(report)])
      expect(text).not.toContain(KEY);
  });

  it("is a no-op the second time: no write to the store, one save", async () => {
    const store = await keyedFiles();
    const first = await store.loadState();
    await startState(store, first.state, new FakeKeys(), accept);
    const keys = new FakeKeys();
    const saving = counted(store);
    const { state } = await store.loadState();
    const before = JSON.stringify(state.workspaces);
    expect((await startState(saving, state, keys, accept)).report).toEqual({
      moved: [],
      held: [],
    });
    expect(keys.sets).toBe(0);
    expect(saving.saves).toBe(1);
    expect(JSON.stringify(state.workspaces)).toBe(before);
  });

  it("is held when the store refuses the key: not brought back, the key kept, and said why", async () => {
    const store = await keyedFiles();
    const keys = new FakeKeys();
    keys.refuse = "the Keychain refused to keep it";
    const { state } = await store.loadState();
    const { report } = await startState(store, state, keys, accept);
    expect(report.moved).toEqual([]);
    expect(report.held).toEqual([
      {
        agentId: AG_B,
        machine: THIS_MACHINE,
        name: "Codex 2",
        given: ["env OPENAI_API_KEY"],
        reason: "the Keychain refused to keep it",
      },
    ]);
    // Its record is as it was, key and all, in the file.
    expect(await filesHoldingTheKey()).not.toEqual([]);
    const { state: saved } = await store.loadState();
    expect(heldAgentIds(saved)).toEqual([AG_B]);
    const restored = hydrateModel(saved, today());
    expect(agentIds(restored)).toEqual([AG_A]);
    // Not there to open: the row a close of it lands on.
    expect(restored.selection.context).toEqual({
      kind: "agent",
      agentId: AG_A,
    });

    // The saves of the run keep it: the model has no row to write it from.
    await store.saveState(applySnapshot(saved, restored.snapshot()));
    expect(heldAgentIds((await store.loadState()).state)).toEqual([AG_B]);
    // Once only, when the model has a row of that id after all.
    const withRow = populatedModel();
    addRunningAgent(
      withRow,
      WS_A,
      AG_B,
      AgentProfile.create(
        agentProfileId("codex"),
        "Codex",
        "codex",
        "codex",
        [],
        new Map([["OPENAI_API_KEY", KEY]]),
      ),
    );
    const twice = applySnapshot(saved, withRow.snapshot());
    expect(
      twice.workspaces[0]!.agents.filter((agent) => agent.agent_id === AG_B),
    ).toHaveLength(1);

    const notice = heldKeyNotice(report.held[0]!, `devhub-pty:${AG_B}`);
    expect(notice).toContain("the Keychain refused to keep it");
    expect(notice).toContain("エージェントは戻さず");
    expect(notice).toContain(
      `動いているプログラム（このマシンの devhub-pty:${AG_B}）を DevHub の掃除が終わらせることはありませんが、ターミナルのソケットを変えると終わります`,
    );
    expect(notice).toContain(
      "ワークスペースを閉じると、このエージェントとキーの記録は破棄されます。",
    );
    for (const text of [notice, JSON.stringify(report)])
      expect(text).not.toContain(KEY);

    // A later start whose store takes it moves it and brings it back.
    const later = await store.loadState();
    const { report: moved } = await startState(
      store,
      later.state,
      new FakeKeys(),
      accept,
    );
    expect(moved.moved.map((agent) => agent.agentId)).toEqual([AG_B]);
    expect(await filesHoldingTheKey()).toEqual([]);
  });

  it("moves a key Cursor's --api-key gave to CURSOR_API_KEY, which a restart reads", async () => {
    const store = await keyedFiles(
      new Map([["NO_COLOR", "1"]]),
      ["--api-key", KEY, "-e", "x"],
      "cursor",
    );
    const keys = new FakeKeys();
    const { state } = await store.loadState();
    const { report } = await startState(store, state, keys, accept);
    const name = `devhub://local/agent-${AG_B}.cursor_api_key`;
    expect(report.moved[0]!.names).toEqual([name]);
    expect(report.moved[0]!.unread).toEqual([]);
    expect([...keys.values]).toEqual([[name, KEY]]);
    const record = state.workspaces[0]!.agents[1]!;
    expect(record.profile_args).toEqual(["-e", "x"]);
    expect(record.profile_secret_env).toEqual({ CURSOR_API_KEY: name });
    expect(await filesHoldingTheKey()).toEqual([]);
  });

  it("keeps a key an argument gave that no variable takes, under arg-, and says nothing reads it", async () => {
    // Codex documents no variable for --token; and Cursor's own variable
    // already set in the snapshot is not taken over.
    for (const [args, env, kind, flag] of [
      [["--token", KEY], new Map(), "codex", "token"],
      [
        ["--api-key", KEY],
        new Map([["CURSOR_API_KEY", ""]]),
        "cursor",
        "api-key",
      ],
    ] as const) {
      removeScratchDir(directory);
      directory = makeScratchDir("state-start");
      path = join(directory, "state.json");
      const store = await keyedFiles(env, [...args], kind);
      const keys = new FakeKeys();
      const { state } = await store.loadState();
      const { report } = await startState(store, state, keys, accept);
      const name = `devhub://local/agent-${AG_B}.arg-${flag}`;
      expect(report.moved[0]!.unread).toEqual([name]);
      expect([...keys.values]).toEqual([[name, KEY]]);
      const record = state.workspaces[0]!.agents[1]!;
      expect(record.profile_args).toEqual([]);
      expect(record.profile_secret_env).toBeUndefined();
      expect(movedKeysNotice(report.moved, "file")).toContain(
        `${name} を読むものはないので、このエージェントを再起動すると、そのキーなしで始まります`,
      );
      expect(await filesHoldingTheKey()).toEqual([]);
    }
  });

  it("says every Agent it moved, in one notice", async () => {
    const one = {
      agentId: AG_A,
      name: "Codex",
      machine: THIS_MACHINE,
      given: ["env OPENAI_API_KEY"],
      names: [`devhub://local/agent-${AG_A}.openai_api_key`],
      unread: [],
    };
    const two = {
      ...one,
      agentId: AG_B,
      name: "Cursor",
      given: ["引数 --api-key"],
      names: [`devhub://local/agent-${AG_B}.cursor_api_key`],
    };
    const text = movedKeysNotice([one, two], "file")!;
    expect(text).toContain("エージェント Codex は");
    expect(text).toContain("エージェント Cursor は");
    expect(text).toContain(`devhub://local/agent-${AG_B}.cursor_api_key`);
    expect(movedKeysNotice([], "file")).toBeUndefined();
  });

  it("leaves an empty value under a key's name, or none, alone: neither is a key", async () => {
    const model = populatedModel();
    addRunningAgent(
      model,
      WS_A,
      AG_B,
      AgentProfile.create(
        agentProfileId("codex"),
        "Codex",
        "codex",
        "codex",
        [],
        new Map([
          ["OPENAI_API_KEY", ""],
          ["PAD_TOKEN", "<pad>"],
        ]),
      ),
    );
    const state = stateFromSnapshot(model.snapshot());
    const before = JSON.stringify(state.workspaces);
    const keys = new FakeKeys();
    expect(
      (
        await startState(
          { saveState: async () => undefined },
          state,
          keys,
          accept,
        )
      ).report,
    ).toEqual({ moved: [], held: [] });
    expect(keys.sets).toBe(0);
    expect(JSON.stringify(state.workspaces)).toBe(before);
  });

  it("says a held Agent whose record went with its Workspace", async () => {
    const store = await keyedFiles();
    const keys = new FakeKeys();
    keys.refuse = "no";
    const { state } = await store.loadState();
    await startState(store, state, keys, accept);
    // The person closes the Workspace: the next save has neither.
    const without = applySnapshot(
      state,
      new AppModel(
        new Workspace(
          WS_B,
          workspaceLocation({ kind: "local", path: "/dev/b" }),
        ),
      ).snapshot(),
    );
    expect(droppedHeldAgents(state, without)).toEqual([AG_B]);
    expect(droppedHeldAgents(state, state)).toEqual([]);
    expect(droppedHeldNotice([AG_B])).toContain(
      `エージェント ${AG_B} は、ワークスペースとともに`,
    );
  });

  it("sweeps the store's snapshot names nothing names, and keeps an argument's nothing reads", () => {
    const state = freshState();
    const record = (id: string, extra: Partial<AgentStateRecord>) =>
      ({
        ...stateFromSnapshot(populatedModel().snapshot()).workspaces[0]!
          .agents[0]!,
        agent_id: id,
        ...extra,
      }) as AgentStateRecord;
    const kept = "550e8400-e29b-41d4-a716-4466554400c0";
    const held = "550e8400-e29b-41d4-a716-4466554400c1";
    const gone = "550e8400-e29b-41d4-a716-4466554400c2";
    state.workspaces = [
      {
        ...stateFromSnapshot(populatedModel().snapshot()).workspaces[0]!,
        agents: [
          record(kept, {
            profile_env: {},
            profile_secret_env: {
              OPENAI_API_KEY: `devhub://local/agent-${kept}.openai_api_key`,
            },
          }),
          record(held, { profile_env: { OPENAI_API_KEY: KEY } }),
        ],
      },
    ];
    const names = [
      "devhub://local/anthropic-api-key",
      `devhub://local/agent-${kept}.openai_api_key`,
      // A held Agent's first key, written before the store refused the
      // next: removed, and written again by the next start's try.
      `devhub://local/agent-${held}.openai_api_key`,
      `devhub://local/agent-${held}.arg-token`,
      `devhub://local/agent-${gone}.openai_api_key`,
      `devhub://local/agent-${gone}.arg-token`,
      // Named in a profile of the settings.
      `devhub://local/agent-${gone}.anthropic_api_key`,
    ];
    expect(
      snapshotSecretsToSweep(names, snapshotKeysOf(state), [
        `devhub://local/agent-${gone}.anthropic_api_key`,
      ]),
    ).toEqual({
      remove: [
        `devhub://local/agent-${held}.openai_api_key`,
        `devhub://local/agent-${gone}.openai_api_key`,
      ],
      unread: [`devhub://local/agent-${gone}.arg-token`],
    });
    // Both ways out, for the person who reads it: use it, or delete it.
    const notice = unreadKeyNotice(`devhub://local/agent-${gone}.arg-token`);
    expect(notice).toContain(
      `secret_env = { <変数名> = "devhub://local/agent-${gone}.arg-token" }`,
    );
    expect(notice).toContain(`${SECRETS_PAGE}で削除してください`);
  });

  it("is kept under a name the store takes, however long the variable", () => {
    const short = snapshotSecretName(AG_B, "OPENAI_API_KEY");
    expect(short).toBe(`devhub://local/agent-${AG_B}.openai_api_key`);
    const long = snapshotSecretName(AG_B, "AWS_BEARER_TOKEN_BEDROCK");
    expect(long).toMatch(
      /^devhub:\/\/local\/agent-[0-9a-f-]{36}\.[0-9a-f]{16}$/u,
    );
    expect(long.slice("devhub://local/".length).length).toBeLessThanOrEqual(64);
  });
});
