/**
 * An Agent's PTY against a real tmux: what it is started with, what is read of
 * it, and how it ends, here and on another machine.
 */

import { OWNER } from "../../src/main/terminal/tmux.testKit.js";
import { overriding } from "../../src/model/overriding.testKit.js";
import {
  anAgentId,
  aWorkspaceId,
  aPageId,
} from "../../src/model/ids.testKit.js";
import { needs } from "../../src/model/needs.testKit.js";
import { machineOfHost } from "../../src/model/machineId.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { AgentSessions } from "../../src/main/agent/sessions";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { tmuxPtyServers } from "../../src/main/pty/tmux/tmuxPtyServer";
import { localRuntime } from "../../src/main/runtime/registry";
import { ptyWindowTarget } from "../../src/main/terminal/ptyWindows";
import {
  tmuxRead,
  stopFixtures,
  type Fixture,
  fixture,
  machineNamed,
  launchAgent,
  FIRST_PTY,
  localAdapter,
  tmuxOutside,
  published,
  paneWrote,
  agentPid,
  closeAgent,
  paneId,
  respawnAgent,
  listAgents,
  launchFiles,
  untilRunning,
  untilGone,
  untilTitle,
  paneTitle,
} from "./tmuxRuntime.testKit";
import { lacksTmux } from "../tmuxSockets";
import { THIS_MACHINE } from "../../src/model/machineId";
import { pidRunning } from "../../src/main/ownedProcess.testKit.js";

afterEach(stopFixtures);

/**
 * What DevHub puts on a machine that is not the one it runs on.
 *
 * Live against the NAS, a `New Agent` on an ssh Workspace failed every time
 * with "terminal runtime conflict", and the host's tmux held exactly one
 * session: `scratch`. Two facts in one screenshot — the Agent's session was
 * never created there, and a session that belongs to the app was.
 *
 * The machine here is this one wearing an `ssh:` id, because that id is the
 * whole of what the adapter branches on. A real host would prove the same
 * thing over a slower wire.
 */
describe(
  "a machine that is not this one",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    const REMOTE = machineOfHost("build.example.com");

    function remoteFixture(label: string): Fixture {
      return fixture(label, undefined, { host: machineNamed(REMOTE) });
    }

    const sessionNames = (socket: string): readonly string[] =>
      tmuxRead(socket, ["list-sessions", "-F", "#{session_name}"])
        .split("\n")
        .filter((line) => line.length > 0);

    // Scratch is the app's own terminal and the app runs on one machine. On a
    // host it is a session nothing will ever attach to, in a directory chosen
    // here, held for the life of that server.
    // A server, here or on a host, is the PTY server: the PTY session is
    // the one session on it.
    it("brings a server up with the PTY session alone on it", async () => {
      const test = remoteFixture("remote-scratch");
      mkdirSync(join(test.home, "api"), { recursive: true });
      const root = realpathSync(join(test.home, "api"));
      await launchAgent(
        test.runtime,
        { machine: REMOTE, ...FIRST_PTY, root },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      expect(sessionNames(test.socket)).toEqual([PTY_SESSION]);
    });

    // The launch creates the PTY and the view finds it. When the launch did
    // not happen, the view is what reported the trouble — a missing PTY
    // means the Agent ended — so a create that never ran arrived as a
    // conflict on a host where nothing was in conflict.
    it("creates an Agent's PTY there, and then finds it to show", async () => {
      const test = remoteFixture("remote-agent");
      mkdirSync(join(test.home, "api"), { recursive: true });
      const root = realpathSync(join(test.home, "api"));
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-0000000000c2");
      const agentId = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaac2");
      const sessions = new AgentSessions(
        tmuxPtyServers((machine) => {
          expect(machine).toBe(REMOTE);
          return Promise.resolve(test.runtime);
        }),
      );

      await sessions.launch({
        machine: REMOTE,
        agentId,
        workspaceId,
        root,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      // The server is brought up with the PTY session alone.
      expect(sessionNames(test.socket)).toEqual([PTY_SESSION]);
      expect((await sessions.list(REMOTE)).map((one) => one.agentId)).toEqual([
        agentId,
      ]);
      // The look a view takes before it shows the Agent, which is what
      // failed live: it must find the PTY the launch made.
      expect((await test.runtime.ptyList()).map((one) => one.id)).toEqual([
        agentId,
      ]);
      expect(sessionNames(test.socket)).toEqual([PTY_SESSION]);
    });
  },
);

describe(
  "the tmux runtime, for real",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    it("lists every Agent in one process, and not one whose PTY was killed from outside", async () => {
      const test = fixture("roundcost", undefined, { counting: true });
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentIds = [
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa61",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa62",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa63",
      ];
      const workspaceId = aWorkspaceId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb61");
      for (const agentId of agentIds) {
        await sessions.launch({
          machine: THIS_MACHINE,
          agentId: anAgentId(agentId),
          workspaceId,
          root: test.home,
          command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
          runs: "cli",
        });
      }
      const live = async () => {
        const start = test.tmuxRuns();
        const round = await sessions.list(THIS_MACHINE);
        expect(test.tmuxRuns() - start).toBe(1);
        return round.map((one) => one.agentId).sort();
      };
      expect(await live()).toEqual([...agentIds].sort());

      // An Agent DevHub still knows about whose PTY is gone — a kill from
      // another terminal, a server restarted underneath it. The listing is
      // the truth about which PTYs exist, and the only thing that says this
      // Agent has ended.
      tmuxOutside(test.socket, [
        "kill-window",
        "-t",
        ptyWindowTarget(aPageId(agentIds[1] as string)),
      ]);
      expect(await live()).toEqual([agentIds[0], agentIds[2]].sort());
    });

    /**
     * An Agent belongs to a Workspace, so an Agent's pane is that Workspace's
     * window — and it is also the Agent's own pane, which is what lets an open
     * from it land *beside* the Agent. So the origin says both: the window in
     * the second field, the Agent in the third.
     */
    it("gives an Agent's PTY its Workspace's window and its own id", async () => {
      const test = fixture("origin-agent");
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-0000000000a2");
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000b2");
      const origin = join(test.home, "origin");
      // A window of the PTY session has no session environment of its own:
      // its program is given the origin, and says what it was given.
      await launchAgent(
        test.runtime,
        { agentId, workspaceId, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_ORIGIN"', origin)}; exec sleep 30`,
          ],
          env: {},
        },
      );

      expect(await paneWrote(origin)).toBe(`local\t${workspaceId}\t${agentId}`);
    });

    /**
     * The pane's process is the Agent's command itself — where a Continue in
     * GUI looks for the CLI's session — and it is read with the Agent id the
     * session carries.
     */
    it("names the pid of an Agent's command, and only for that Agent", async () => {
      const test = fixture("agent-pane-pid");
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-0000000000a4");
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000b4");
      const pidFile = join(test.home, "pid");
      await launchAgent(
        test.runtime,
        {
          machine: THIS_MACHINE,
          agentId,
          workspaceId,
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: ["-c", `echo $$ >'${pidFile}'; exec sleep 30`],
          env: {},
        },
      );
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
      };
      const pid = await agentPid(test.runtime, record);
      await expect
        .poll(() => readFileSync(pidFile, "utf8").trim())
        .toBe(String(pid));
      await expect(
        agentPid(test.runtime, {
          ...record,
          agentId: anAgentId("00000000-0000-4000-8000-0000000000b5"),
        }),
      ).rejects.toMatchObject({ code: "conflict" });
    });

    /**
     * Stop takes everything the Agent started with it. tmux's hang-up reaches
     * the pane's process group; a background process that ignores it (as a
     * tool's detached shell or an MCP server in a group of its own never even
     * gets it) outlived the Agent, re-parented to init, holding its memory
     * for as long as the machine stayed up.
     */
    it("stops what an Agent's command started along with its session, even what ignores the hang-up and SIGTERM", async () => {
      const test = fixture("agent-tree");
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-0000000000a6");
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000b6");
      const pidFile = join(test.home, "child");
      await launchAgent(
        test.runtime,
        {
          machine: THIS_MACHINE,
          agentId,
          workspaceId,
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `( trap '' HUP TERM; exec sleep 300 ) & echo $! >'${pidFile}.new'; mv '${pidFile}.new' '${pidFile}'; exec sleep 300`,
          ],
          env: {},
        },
      );
      await expect.poll(() => existsSync(pidFile)).toBe(true);
      const child = Number(readFileSync(pidFile, "utf8").trim());
      expect(pidRunning(child)).toBe(true);

      await closeAgent(test.runtime, {
        kind: "agent",
        agentId,
        workspaceId,
      });

      expect(pidRunning(child)).toBe(false);
    }, 20_000);

    /**
     * The program can end by itself while DevHub ends its PTY, and takes the
     * window with it: the close is done, and what it had started is stopped.
     */
    it.each([
      { when: "before its processes are read", at: "devhub-tree", left: true },
      { when: "once its window is to go", at: "kill-pane", left: false },
    ])(
      "closes an Agent whose program ends $when",
      async ({ at, left }) => {
        const here = localRuntime();
        let ended = false;
        const test = fixture("agent-ends", undefined, {
          host: overriding(here, {
            exec: (spec) => {
              if (!ended && spec.argv.includes(at)) {
                ended = true;
                tmuxOutside(test.socket, [
                  "kill-window",
                  "-t",
                  ptyWindowTarget(agentId),
                ]);
                const pid = Number(readFileSync(programFile, "utf8"));
                for (let tries = 0; tries < 250 && pidRunning(pid); tries += 1)
                  execFileSync("sleep", ["0.02"]);
              }
              return here.exec(spec);
            },
          }),
        });
        const workspaceId = aWorkspaceId(
          "00000000-0000-4000-8000-0000000000a6",
        );
        const agentId = anAgentId("00000000-0000-4000-8000-0000000000b6");
        const childFile = join(test.home, "child");
        const programFile = join(test.home, "program");
        await launchAgent(
          test.runtime,
          {
            machine: THIS_MACHINE,
            agentId,
            workspaceId,
            root: realpathSync(test.home),
          },
          {
            file: "/bin/sh",
            args: [
              "-c",
              `( trap '' HUP; exec sleep 30 ) & echo $! >'${childFile}'; echo $$ >'${programFile}.new'; mv '${programFile}.new' '${programFile}'; exec sleep 30`,
            ],
            env: {},
          },
        );
        await expect.poll(() => existsSync(programFile)).toBe(true);
        const child = Number(readFileSync(childFile, "utf8"));
        try {
          await closeAgent(test.runtime, {
            kind: "agent",
            agentId,
            workspaceId,
          });
          expect(ended).toBe(true);
          // Nothing leads to it once its parent ended before the reading.
          expect(pidRunning(child)).toBe(left);
        } finally {
          if (pidRunning(child)) process.kill(child, "SIGKILL");
        }
      },
      20_000,
    );

    /**
     * Restart Session for a terminal Agent: the pane's process is replaced by
     * the command given, in the same window and pane, with the profile's
     * variables — and only for the PTY that is this Agent's Workspace's.
     */
    it("respawns an Agent's command in its own pane, keeping the window", async () => {
      const test = fixture("agent-respawn");
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-0000000000a6");
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000b6");
      const pidFile = join(test.home, "pid");
      const root = realpathSync(test.home);
      const target = { machine: THIS_MACHINE, agentId, workspaceId, root };
      await launchAgent(test.runtime, target, {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      });
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
      };
      const before = await agentPid(test.runtime, record);
      const paneBefore = paneId(test.socket, ptyWindowTarget(agentId));

      await respawnAgent(test.runtime, target, {
        file: "/bin/sh",
        args: [
          "-c",
          `echo "$$ $AGENT_OWN_VARIABLE" >'${pidFile}'; exec sleep 30`,
        ],
        env: { AGENT_OWN_VARIABLE: "again" },
      });

      const after = await agentPid(test.runtime, record);
      expect(after).not.toBe(before);
      await expect
        .poll(() => readFileSync(pidFile, "utf8").trim())
        .toBe(`${String(after)} again`);
      expect(paneId(test.socket, ptyWindowTarget(agentId))).toBe(paneBefore);
      expect(
        (await listAgents(test.runtime)).filter((one) => one.id === agentId),
      ).toHaveLength(1);
      await expect(
        respawnAgent(
          test.runtime,
          {
            ...target,
            workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000a7"),
          },
          { file: "/bin/sh", args: ["-c", "exec sleep 30"], env: {} },
        ),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(await agentPid(test.runtime, record)).toBe(after);
    });

    /**
     * A second start under an id that is running is refused before anything
     * is made for it — no window, no script: DevHub never takes a PTY over
     * by its id, and the one running is left as it is.
     */
    it("calls an Agent id already running a conflict, before anything is made", async () => {
      const test = fixture("agent-taken");
      const target = {
        machine: THIS_MACHINE,
        agentId: anAgentId("00000000-0000-4000-8000-0000000000ba"),
        workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000aa"),
        root: realpathSync(test.home),
      };
      const command = {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      };
      await launchAgent(test.runtime, target, command);
      const pid = await agentPid(test.runtime, target);
      await expect(
        launchAgent(test.runtime, target, command),
      ).rejects.toMatchObject({
        code: "conflict",
        technical: expect.stringContaining("already there"),
      });
      expect(launchFiles(test.home)).toEqual([]);
      expect(await agentPid(test.runtime, target)).toBe(pid);
      expect(await listAgents(test.runtime)).toHaveLength(1);
    });

    /** An Agent profile's own variables sit beside the origin, never over it. */
    it("does not let an Agent profile's environment take the origin's name", async () => {
      const test = fixture("origin-agent-env");
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-0000000000a3");
      const agentId = anAgentId("00000000-0000-4000-8000-0000000000b3");
      const written = join(test.home, "environment");
      await launchAgent(
        test.runtime,
        { agentId, workspaceId, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_ORIGIN|$AGENT_OWN_VARIABLE"', written)}; sleep 30`,
          ],
          env: { AGENT_OWN_VARIABLE: "yes" },
        },
      );

      expect(await paneWrote(written)).toBe(
        `local\t${workspaceId}\t${agentId}|yes`,
      );
    });

    /**
     * The property this whole transport exists for: an Agent's session ends
     * exactly when its command does, and nothing has to be told about it.
     */
    it("ends an Agent session when the Agent's own command exits", async () => {
      const test = fixture("agentexit");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");
      const workspaceId = aWorkspaceId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1");

      await sessions.launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId,
        root: test.home,
        // `sleep` stands in for an agent CLI: a real command, run directly
        // as the session command, that ends on its own.
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      expect(await sessions.list(THIS_MACHINE)).toEqual([
        { agentId, workspaceId, runs: "cli", title: "" },
      ]);
      const window = (await listAgents(test.runtime)).find(
        (candidate) => candidate.id === agentId,
      );
      expect(window).toMatchObject({
        owner: OWNER,
        workspaceId,
        kind: "agent",
      });

      // Kill the Agent's process, not its window. tmux takes the window
      // with it, and the next list is the only signal the row needs. C-c
      // is a signal only once the command has the pane's terminal as its
      // own (tmux names it then): typed before, on a loaded machine, it was
      // input nobody read, and the command ran on.
      await untilRunning(test.socket, ptyWindowTarget(agentId), [
        "sh",
        "sleep",
      ]);
      tmuxOutside(test.socket, [
        "send-keys",
        "-t",
        ptyWindowTarget(agentId),
        "C-c",
      ]);
      await untilGone(sessions, agentId);
      expect(await sessions.list(THIS_MACHINE)).toEqual([]);
    });

    it("carries the profile's environment into the Agent's pane", async () => {
      const test = fixture("agentenv");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2");
      const workspaceId = aWorkspaceId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2");
      const marker = join(test.home, "agent-env.txt");

      await sessions.launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId,
        root: test.home,
        command: {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_TEST_VALUE"', marker)}; sleep 30`,
          ],
          env: { DEVHUB_TEST_VALUE: "carried" },
        },
        runs: "cli",
      });
      expect(await paneWrote(marker)).toBe("carried");

      // Terminating is the exact-record kill, and it takes the pane with it.
      await sessions.terminate({ machine: THIS_MACHINE, agentId });
      expect(await sessions.list(THIS_MACHINE)).toEqual([]);
    });

    it("reads the title an Agent's program set, and only that Agent's", async () => {
      const test = fixture("agentcap");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4");
      const other = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5");
      const workspaceId = aWorkspaceId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4");

      await sessions.launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId,
        root: test.home,
        // Set an OSC 2 title, then stay alive.
        command: {
          file: "/bin/sh",
          args: ["-c", "printf '\\033]2;a title\\007'; sleep 30"],
          env: {},
        },
        runs: "cli",
      });
      await sessions.launch({
        machine: THIS_MACHINE,
        agentId: other,
        workspaceId,
        root: test.home,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });
      await untilTitle(sessions, agentId);
      expect(
        (await sessions.list(THIS_MACHINE))
          .map((one) => [one.agentId, one.title])
          .sort(),
      ).toEqual([
        [agentId, "a title"],
        [other, ""],
      ]);
    });

    /**
     * An Agent's pane starts with nothing in its title.
     *
     * The whole of "has this Agent said anything?" rests on this: tmux gives a
     * new pane the host name, and if that were left there DevHub would have to
     * guess which titles were the Agent's own. It is blanked at creation, so
     * an empty title means silence and anything else is the Agent speaking.
     */
    it("gives an Agent a blank pane title", async () => {
      const test = fixture("panetitle");
      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      const agentId = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3");
      const workspaceId = aWorkspaceId("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3");
      await sessions.launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId,
        root: test.home,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      expect(paneTitle(test.socket, ptyWindowTarget(agentId))).toBe("");
    });
  },
);
