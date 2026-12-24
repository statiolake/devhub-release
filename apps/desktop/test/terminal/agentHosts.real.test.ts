/**
 * A GUI Agent's host in a real tmux: the program the Agent's PTY runs
 * (`agent/conversation/hostScript.ts`), started, talked to and, when a new
 * DevHub finds it, taken up again.
 */

import { anAgentId } from "../../src/model/ids.testKit.js";
import { needs } from "../../src/model/needs.testKit.js";
import {
  realpathSync,
  mkdirSync,
  existsSync,
  writeFileSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it, expect } from "vitest";
import type { ConversationFacts } from "../../src/main/agent/conversation/reading";
import { NO_GOAL_JUDGE } from "../../src/main/agent/conversation/ports.testKit.js";
import {
  agentStateDirectory,
  hostSessionCommand,
} from "../../src/main/agent/conversation/hostCommand";
import {
  HostLink,
  type JournalLine,
} from "../../src/main/agent/conversation/hostLink";
import { HostLinkFailure } from "../../src/main/agent/conversation/hostFailure";
import {
  AGENTS_OFF,
  memoryRecords,
} from "../../src/main/agent/conversation/limitResume.testKit";
import { AgentSessions } from "../../src/main/agent/sessions";
import { tmuxPtyServers } from "../../src/main/pty/tmux/tmuxPtyServer";
import { localRuntime } from "../../src/main/runtime/registry";
import type { Runtime } from "../../src/main/runtime/runtime";
import { engineOn } from "../../src/main/agentEngine/inMain.testKit.js";
import { wireAgents } from "../../src/main/shell/agentWiring";
import { CancellationToken } from "../../src/main/terminal/ports";
import type { TmuxTerminalRuntime } from "../../src/main/terminal/tmux";
import { AppModel } from "../../src/model/appModel";
import { agentId, workspaceId, agentProfileId } from "../../src/model/ids";
import { Workspace } from "../../src/model/workspace";
import { workspaceLocation } from "../../src/model/location";
import { AgentProfile } from "../../src/model/agentProfile";
import {
  stopFixtures,
  fixture,
  localAdapter,
  listAgents,
} from "./tmuxRuntime.testKit";
import { lacksTmux, killTmuxServer } from "../tmuxSockets";
import { THIS_MACHINE } from "../../src/model/machineId.js";

afterEach(stopFixtures);

/**
 * A GUI Agent's host, as the Agent session it is.
 *
 * `hostLink.test.ts` runs the host as a bare process group; this is the part
 * only tmux can show. The session *is* the host, so DevHub's Stop — the same
 * `terminate` a TUI Agent gets — has to end it without an `exit` written,
 * which is how "stopped" stays distinguishable from "ended"; and an agent that
 * exits on its own has to take the session with it and leave its status
 * behind.
 */
describe(
  "a GUI Agent's host in its tmux session",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    const FAKE_AGENT = fileURLToPath(
      new URL("../fixtures/agent-conversation/fake-agent.sh", import.meta.url),
    );

    async function launched(label: string, agentId: string) {
      const test = fixture(label);
      const root = realpathSync(test.home);
      const directory = agentStateDirectory(
        root,
        "0123456789ab",
        anAgentId(agentId),
      );
      mkdirSync(directory, { recursive: true });
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      await sessions.launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId: "00000000-0000-4000-8000-0000000000f0",
        root,
        command: hostSessionCommand(directory, {
          file: "/bin/sh",
          args: [FAKE_AGENT],
          env: {},
        }),
        runs: "host",
      });
      return {
        test,
        sessions,
        link: new HostLink(localRuntime(), directory),
        directory,
      };
    }

    async function next(
      lines: AsyncGenerator<JournalLine>,
    ): Promise<JournalLine> {
      const got = await lines.next();
      if (got.done === true) throw new Error("the journal ended");
      return got.value;
    }

    it("talks to the agent in the session, and a Stop leaves no ending written", async () => {
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000f1");
      const { test, sessions, link, directory } = await launched(
        "host-stop",
        agentId,
      );
      const lines = link.lines(0, new CancellationToken());
      expect((await next(lines)).line).toBe('{"type":"hello","argc":0}');
      await link.write('{"through":"tmux"}', 0);
      expect((await next(lines)).line).toBe('{"echo":{"through":"tmux"}}');

      await sessions.terminate(THIS_MACHINE, agentId);

      const rest: JournalLine[] = [];
      for await (const line of lines) rest.push(line);
      expect(rest).toEqual([]);
      expect(await listAgents(test.runtime)).toEqual([]);
      expect(await link.ending()).toMatchObject({ kind: "vanished" });
      expect(existsSync(join(directory, "exit"))).toBe(false);
    });

    it("gives the agent its secret through the session, read by the host where it is", async () => {
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000f3");
      const test = fixture("host-secret", undefined, { counting: true });
      const root = realpathSync(test.home);
      const directory = agentStateDirectory(root, "0123456789ab", agentId);
      mkdirSync(directory, { recursive: true });
      const value = "sk-test-DEVHUB-gui-host-secret";
      const stored = join(root, "openai-key");
      writeFileSync(stored, value, { mode: 0o600 });
      await new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      ).launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId: "00000000-0000-4000-8000-0000000000f0",
        root,
        command: hostSessionCommand(
          directory,
          {
            file: "/bin/sh",
            args: [
              "-c",
              'printf \'{"key":"%s"}\\n\' "$K"; exec cat >/dev/null',
            ],
            env: {},
          },
          { K: stored },
        ),
        runs: "host",
      });
      const lines = new HostLink(localRuntime(), directory).lines(
        0,
        new CancellationToken(),
      );
      expect((await next(lines)).line).toBe(`{"key":"${value}"}`);
      for (const argv of test.tmuxArgvs())
        expect(argv.join("\0")).not.toContain(value);
    });

    it("ends the session when the agent exits, and keeps the status and the reason", async () => {
      const agentId = "00000000-0000-4000-8000-0000000000f2";
      const { test, link } = await launched("host-exit", agentId);
      const lines = link.lines(0, new CancellationToken());
      await next(lines);
      await link.write('{"fake":"exit","code":3}', 0);

      for await (const line of lines) {
        throw new Error(`nothing more was written, and yet: ${line.line}`);
      }
      // The session goes when its command does, which is the host writing
      // its ending and returning: the reconcile round's one signal.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((await listAgents(test.runtime)).length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await listAgents(test.runtime)).toEqual([]);
      const ending = await link.ending();
      expect(ending).toMatchObject({ kind: "exited", code: 3 });
      expect(ending?.stderrTail).toContain("fake-agent: exiting with 3");
    });
  },
);

/**
 * A GUI Agent across a restart of DevHub, as the wiring lives it: launched,
 * read by the round, then DevHub gone and a new one wired up on the same
 * tmux and the same host files — which must find the conversation again from
 * the journal, by itself, with nobody attaching.
 */
describe(
  "a GUI Agent across a restart of DevHub",
  { timeout: 60_000, ...needs(lacksTmux) },
  () => {
    const FAKE_AGENT = fileURLToPath(
      new URL("../fixtures/agent-conversation/fake-agent.sh", import.meta.url),
    );
    const FIXTURE = fileURLToPath(
      new URL(
        "../../src/main/agent/conversation/fixtures/claude-permission-turn.ndjson",
        import.meta.url,
      ),
    );
    const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000f5");
    const AGENT = agentId("00000000-0000-4000-8000-0000000000f6");

    /** This machine, with its home where the fixture's is. */
    function machineAt(home: string, broken = false): Runtime {
      const local = localRuntime();
      return new Proxy(local, {
        get(target, key) {
          if (key === "home") {
            return () =>
              broken
                ? Promise.reject(
                    new Error("this machine did not say where home is"),
                  )
                : Promise.resolve(home);
          }
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }

    /** One DevHub's wiring of the Agents, over the same model, tmux and home. */
    function devhub(
      model: AppModel,
      tmux: TmuxTerminalRuntime,
      machine: Runtime,
      /** tmux refuses to respawn a pane: the reason it gives. */
      noRespawn?: string,
    ) {
      const reports: string[] = [];
      const servers = tmuxPtyServers(localAdapter(tmux));
      const wiring = wireAgents({
        ptys:
          noRespawn === undefined
            ? servers
            : async (machineId) => {
                const server = await servers(machineId);
                return new Proxy(server, {
                  get(target, key) {
                    if (key === "respawn")
                      return () => Promise.reject(new Error(noRespawn));
                    const value = Reflect.get(target, key, target) as unknown;
                    return typeof value === "function"
                      ? value.bind(target)
                      : value;
                  },
                });
              },
        model: () => model,
        machineOf: () => THIS_MACHINE,
        machineRuntime: () => machine,
        report: (said) => reports.push(said.summary),
        observed: () => undefined,
        clientVersion: "0.0.0-test",
        profileTag: "0123456789ab",
        settings: AGENTS_OFF,
        heldMessages: memoryRecords(),
        goalJudge: NO_GOAL_JUDGE,
        engine: engineOn(() => machine),
        folderTrust: {
          check: () =>
            Promise.resolve({
              servers: [],
              leftOut: [],
              programsOff: [],
              keepOut: [],
              projectRoot: "/",
            }),
        },
      });
      return { wiring, adapter: wiring.adapter, reports };
    }

    /** The session the fixture's `system/init` names. */
    const SESSION = "00000000-0000-4000-8000-000000000001";

    /**
     * Rounds until the Agent reads as `status` and `also` holds of its
     * conversation, or the reason it never did.
     */
    async function roundsUntil(
      one: ReturnType<typeof devhub>,
      status: string,
      also: (facts: ConversationFacts) => boolean = () => true,
    ) {
      let last: unknown;
      for (let round = 0; round < 60; round += 1) {
        const reconciliation = await one.adapter.reconcile(THIS_MACHINE);
        last = reconciliation.observations.find(
          (each) => each.agentId === AGENT,
        );
        if (
          (last as { status?: string } | undefined)?.status === status &&
          also((await one.wiring.conversations.of(AGENT)).facts())
        ) {
          return last;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(
        `the Agent never read as ${status} with its conversation where it was waited for: ${JSON.stringify(last)}`,
      );
    }

    /**
     * The conversation has read all the fake CLI prints before it waits for a
     * turn. `idle` alone is not that: the Agent is idle from the answer to
     * `initialize` on, and the answer to `mcp_status` and then `system/init`
     * — the line that names the session, and the last one — come after it, in
     * the journal the round may be reading while they are written.
     */
    function sessionNamed(facts: ConversationFacts): boolean {
      return facts.sessionId === SESSION;
    }

    async function launchedGui(
      label: string,
      environment: ReadonlyMap<string, string> = new Map([
        ["FAKE_AGENT_SCRIPT", FIXTURE],
      ]),
    ) {
      const test = fixture(label);
      const home = realpathSync(test.home);
      const model = new AppModel(
        new Workspace(
          WORKSPACE,
          workspaceLocation({ kind: "local", path: home }),
        ),
      );
      const profile = AgentProfile.create(
        agentProfileId("fake-claude"),
        "Fake Claude",
        "claude",
        FAKE_AGENT,
        [],
        new Map(environment),
      );
      const first = devhub(model, test.runtime, machineAt(home));
      model.addAgent(WORKSPACE, AGENT, profile);
      expect(
        await first.adapter.launch(
          WORKSPACE,
          AGENT,
          profile,
          Promise.resolve(model.workspace(WORKSPACE)!),
          { step: () => undefined, held: () => undefined },
        ),
      ).toMatchObject({ kind: "started" });
      model.agentLaunched(AGENT, profile);
      return { test, home, model, first };
    }

    it("starts a host in the pane of one an earlier DevHub left, on the same session, and says nothing", async () => {
      const RESTART = fileURLToPath(
        new URL("../fixtures/agent-conversation/", import.meta.url),
      );
      const session = "00000000-0000-4000-8000-0000000000e5";
      const { test, home, first } = await launchedGui(
        "gui-replace",
        new Map([
          ["FAKE_AGENT_SCRIPT", join(RESTART, "claude-restart.first.ndjson")],
          [
            "FAKE_AGENT_RESUME_SCRIPT",
            join(RESTART, "claude-restart.restarted.ndjson"),
          ],
          // Started again on any other session, the fake exits instead.
          ["FAKE_AGENT_RESUME_SESSION", session],
        ]),
      );
      const directory = agentStateDirectory(home, "0123456789ab", AGENT);
      const conversation = await first.wiring.conversations.of(AGENT);
      const said = async (text: string) => {
        for (let attempt = 0; attempt < 200; attempt += 1) {
          if (
            JSON.stringify((await conversation.snapshot()).transcript).includes(
              text,
            )
          )
            return;
          await first.adapter.reconcile(THIS_MACHINE);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(
          `the conversation never said ${text}: ${JSON.stringify(conversation.facts().observation)}`,
        );
      };
      const say = (text: string) => conversation.submit(text, []);
      await roundsUntil(first, "idle");
      await say("Say one");
      await said("One.");
      await roundsUntil(first, "idle", (facts) => facts.sessionId === session);

      // The host as a DevHub from before the CLI's start was recorded left
      // it: running, with nothing that says its `cli` pid is still its CLI's.
      const pidIn = (name: string) =>
        Number(readFileSync(join(directory, name), "utf8").trim());
      const oldHost = pidIn("pid");
      const oldCli = pidIn("cli");
      rmSync(join(directory, "cli.start"));
      rmSync(join(directory, "pid.start"));
      const journal = statSync(join(directory, "out")).size;
      const before = (await listAgents(test.runtime)).map((each) => each.id);

      await conversation.restart();

      // Nothing for the person: no notice, the Agent as it was.
      expect(first.reports).toEqual([]);
      expect(conversation.facts().observation.failure).toBeUndefined();
      expect(conversation.facts().sessionId).toBe(session);
      // The same session of tmux, a host of this DevHub's in it.
      expect((await listAgents(test.runtime)).map((each) => each.id)).toEqual(
        before,
      );
      expect(before).toHaveLength(1);
      expect(pidIn("pid")).not.toBe(oldHost);
      expect(await first.wiring.sessions.panePid(THIS_MACHINE, AGENT)).toBe(
        pidIn("pid"),
      );
      expect(pidIn("cli")).not.toBe(oldCli);
      expect(existsSync(join(directory, "cli.start"))).toBe(true);
      expect(existsSync(join(directory, "replacing"))).toBe(false);
      // The same journal, gone on with.
      expect(statSync(join(directory, "out")).size).toBeGreaterThan(journal);
      // The old host and its CLI are gone (a zombie has ended).
      const running = (pid: number) =>
        existsSync(`/proc/${String(pid)}/stat`) &&
        !/\) Z /u.test(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
      if (existsSync("/proc/self/stat"))
        for (const pid of [oldHost, oldCli]) expect(running(pid)).toBe(false);

      // The new CLI is on the session (the fake plays this only when it
      // was started with `--resume` of that one), and takes the next turn.
      await say("Go on");
      await said("Going on.");
      expect(first.reports).toEqual([]);

      await first.wiring.conversations.registry.close(AGENT);
      await first.wiring.sessions.terminate(THIS_MACHINE, AGENT);
    });

    it("is asleep when the tmux server it ran on is gone in the middle of its turn, and goes on with its session for the next message", async () => {
      const FIXTURES = fileURLToPath(
        new URL("../fixtures/agent-conversation/", import.meta.url),
      );
      const session = "00000000-0000-4000-8000-0000000000e5";
      const { test, home, model, first } = await launchedGui(
        "gui-serverless",
        new Map([
          ["FAKE_AGENT_SCRIPT", join(FIXTURES, "claude-restart.first.ndjson")],
          [
            "FAKE_AGENT_RESUME_SCRIPT",
            join(FIXTURES, "claude-restart.restarted.ndjson"),
          ],
          // Started on any other session, the fake exits instead.
          ["FAKE_AGENT_RESUME_SESSION", session],
        ]),
      );
      const sayTo = async (one: typeof first, text: string) => {
        await (await one.wiring.conversations.of(AGENT)).submit(text, []);
      };
      await roundsUntil(first, "idle");
      await sayTo(first, "Say one");
      await roundsUntil(first, "idle", (facts) => facts.sessionId === session);
      await sayTo(first, "Keep going");
      // Taken by the CLI: the Agent works from when the words are on their
      // way, and one whose program ends before it takes them may not have
      // them, so they stay held.
      await roundsUntil(
        first,
        "working",
        (facts) => !facts.sending && facts.lastAtRest === undefined,
      );

      // The machine restarts: DevHub and the server both go.
      await first.wiring.conversations.registry.close(AGENT);
      killTmuxServer(test.socket);
      const second = devhub(model, test.runtime, machineAt(home));
      expect(
        await roundsUntil(
          second,
          "idle",
          (facts) => facts.observation.asleep === true,
        ),
      ).toMatchObject({
        lastTurn: { outcome: "interrupted" },
        failure: undefined,
      });
      expect((await second.adapter.reconcile(THIS_MACHINE)).exited).toEqual([]);
      // Nothing was started for it.
      expect(await second.wiring.sessions.list(THIS_MACHINE)).toEqual([]);

      await sayTo(second, "Go on");
      await roundsUntil(
        second,
        "idle",
        (facts) => facts.observation.lastTurn?.outcome === "completed",
      );
      const said = JSON.stringify(
        (await (await second.wiring.conversations.of(AGENT)).snapshot())
          .transcript,
      );
      for (const words of ["One.", "Keep going", "Going on."])
        expect(said).toContain(words);
      expect(await second.wiring.sessions.list(THIS_MACHINE)).toHaveLength(1);
      expect([...first.reports, ...second.reports]).toEqual([]);

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate(THIS_MACHINE, AGENT);
    });

    it("says once, in the person's words, when no host could be started in its place, and leaves the host as it was", async () => {
      const { test, home, model, first } = await launchedGui("gui-noreplace");
      await roundsUntil(first, "idle", sessionNamed);
      await first.wiring.conversations.registry.close(AGENT);
      const second = devhub(
        model,
        test.runtime,
        machineAt(home),
        "tmux would not respawn pane %7",
      );
      await roundsUntil(second, "idle", sessionNamed);
      const directory = agentStateDirectory(home, "0123456789ab", AGENT);
      const cli = readFileSync(join(directory, "cli"), "utf8");
      rmSync(join(directory, "cli.start"));

      const failure = await (await second.wiring.conversations.of(AGENT))
        .restart()
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      const sentence = "「Fake Claude」の CLI を起動し直せませんでした。";
      expect(failure).toBeInstanceOf(HostLinkFailure);
      expect((failure as HostLinkFailure).code).toBe("not_replaced");
      // The sentence, and nothing of the program's: no path, pid or tmux text.
      expect((failure as HostLinkFailure).message).toBe(
        `${sentence}このエージェントを閉じて、新しいエージェントの「セッションを再開」から同じ会話を続けられます。`,
      );
      expect(second.reports).toEqual([sentence]);
      // The host is as it was: nothing signalled, nothing left behind.
      expect(existsSync(join(directory, "replacing"))).toBe(false);
      expect(readFileSync(join(directory, "cli"), "utf8")).toBe(cli);
      expect(await roundsUntil(second, "idle", sessionNamed)).toMatchObject({
        status: "idle",
      });

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate(THIS_MACHINE, AGENT);
    });

    it("finds its conversation again from the journal, and reads as it did", async () => {
      const { test, home, model, first } = await launchedGui("gui-restart");
      await roundsUntil(first, "idle", sessionNamed);
      const before = await (
        await first.wiring.conversations.of(AGENT)
      ).snapshot();

      // DevHub goes: its conversation stops following, the host keeps running.
      await first.wiring.conversations.registry.close(AGENT);

      // The journal holds nothing after `system/init` until a turn is sent, so
      // a conversation that has named the session has replayed all of it.
      const second = devhub(model, test.runtime, machineAt(home));
      const reading = await roundsUntil(second, "idle", sessionNamed);
      expect(reading).toMatchObject({ status: "idle", failure: undefined });
      const after = await (
        await second.wiring.conversations.of(AGENT)
      ).snapshot();
      // The same transcript; only the moment each was read differs.
      expect(after.transcript).toEqual({
        ...before.transcript,
        asOf: after.transcript.asOf,
      });
      expect(after.transcript.asOf).toBeGreaterThanOrEqual(
        before.transcript.asOf!,
      );
      // It was not greeted a second time: the greeting, and the one
      // question about its MCP servers the greeting's answer asked.
      const sent = await new HostLink(
        localRuntime(),
        agentStateDirectory(home, "0123456789ab", AGENT),
      ).sentLog();
      expect(
        sent.map(
          (each) =>
            (JSON.parse(each.line) as { request?: { subtype?: string } })
              .request?.subtype,
        ),
      ).toEqual(["initialize", "mcp_status"]);

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate(THIS_MACHINE, AGENT);
    });

    it("says on the Agent, not in a failed round, when the conversation cannot be opened", async () => {
      const { test, home, model, first } = await launchedGui("gui-unopenable");
      await roundsUntil(first, "idle", sessionNamed);
      await first.wiring.conversations.registry.close(AGENT);

      const second = devhub(model, test.runtime, machineAt(home, true));
      const reading = await roundsUntil(second, "error");
      expect(reading).toMatchObject({
        status: "error",
        failure: {
          code: "conversation_failed",
          reason: {
            message: expect.stringContaining(
              "this machine did not say where home is",
            ) as string,
          },
        },
      });

      await second.wiring.conversations.registry.close(AGENT);
      await second.wiring.sessions.terminate(THIS_MACHINE, AGENT);
    });
  },
);
