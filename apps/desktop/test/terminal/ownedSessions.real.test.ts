/**
 * The sessions DevHub made on a real tmux server (`terminal/ownedSessions.ts`,
 * `terminal/olderSessions.ts`): a session DevHub created is still there for
 * the next launch, one it did not create is never touched, and what an
 * earlier DevHub left is taken in with its programs running on.
 */

import { needs } from "../../src/model/needs.testKit";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { AgentSessions } from "../../src/main/agent/sessions";
import {
  workspaceDigest,
  SCRATCH_SESSION,
} from "../../src/main/pty/tmux/legacySessions";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { tmuxPtyServers } from "../../src/main/pty/tmux/tmuxPtyServer";
import { TmuxTerminalRuntime } from "../../src/main/terminal/tmux";
import { isMarked } from "../../src/main/terminal/tmuxSessions";
import {
  stopFixtures,
  fixture,
  serverUp,
  deadline,
  localAdapter,
  OWNER,
  OTHER_OWNER,
  listAgents,
  FIRST_PTY,
  tmuxOutside,
  tmuxRead,
  anotherSocket,
  launchAgent,
} from "./tmuxRuntime.testKit";
import { lacksTmux, TMUX } from "../tmuxSockets";
import { THIS_MACHINE } from "../../src/model/machineId";

afterEach(stopFixtures);

describe(
  "the tmux runtime, for real",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    /**
     * What a socket change does with the socket it leaves
     * (`shell/socketChange.ts`): it closes every session of DevHub's there —
     * the PTY session among them — and nothing else.
     */
    it("counts a foreign session, never names it, and never kills it", async () => {
      const test = fixture("foreign-count");
      await serverUp(test);
      await test.runtime.client.run(
        test.socket,
        ["new-session", "-d", "-s", "foreign", "-c", test.home],
        test.cancel,
        deadline(test.runtime),
      );

      const preflight = await test.runtime.owned.preflight(test.socket);
      expect(preflight.state).toBe("marked_sessions");
      expect(preflight.ownedSessionCount).toBe(1);
      expect(preflight.unknownSessionCount).toBe(1);

      const release = await test.runtime.owned.beginTransition();
      try {
        const inventory =
          await test.runtime.owned.transitionInspectOwnedSessions(
            test.socket,
            test.cancel,
          );
        expect(inventory.sessions).toEqual([
          { kind: "pty-session", sessionName: PTY_SESSION },
        ]);
        expect(inventory.unknownSessionCount).toBe(1);

        await test.runtime.owned.transitionCloseOwnedSession(
          test.socket,
          { kind: "pty-session", sessionName: PTY_SESSION },
          test.cancel,
        );
        const { sessions: remaining } = await test.runtime.server.look(
          test.runtime.server.calls(test.socket, test.cancel),
        );
        // The unknown session is somebody else's work. Cleaning up after
        // ourselves must never take it with us.
        expect(remaining.map((session) => session.name)).toEqual(["foreign"]);

        // Releasing an already released record is complete, not an error.
        await expect(
          test.runtime.owned.transitionCloseOwnedSession(
            test.socket,
            { kind: "pty-session", sessionName: PTY_SESSION },
            test.cancel,
          ),
        ).resolves.toBeUndefined();
      } finally {
        release();
      }
    });

    /**
     * The other half of the pair above: what a close ends, a quit keeps.
     *
     * Quitting detaches clients and kills nothing, so the sessions are still
     * on the socket afterwards and the next launch adopts them rather than
     * building new ones — which is what makes coming back find the same shells
     * with the same scrollback and the same Agents mid-turn.
     *
     * That quitting takes no other route is pinned in `surfaces.test.ts`,
     * where `detachAll` is shown never to reach the runtime at all. What is
     * proved here is the end of it that a person would notice: a second
     * runtime on the same socket finds everything, including which Agent
     * belongs to which workspace.
     */
    it("leaves its sessions on the socket for the next launch to adopt", async () => {
      const test = fixture("quitkeeps");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000046";
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab0";

      const sessions = new AgentSessions(
        tmuxPtyServers(localAdapter(test.runtime)),
      );
      await sessions.launch({
        machine: THIS_MACHINE,
        agentId,
        workspaceId,
        root,
        command: { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
        runs: "cli",
      });

      // A fresh runtime on the same socket is what the next launch is: it
      // adopts what is there rather than rebuilding it, which is only true if
      // quitting left it there.
      const relaunched = fixture("quitkeeps2");
      const adopted = new TmuxTerminalRuntime({
        owner: OWNER,
        historyLines: () => 2000,
        named: () => ({ workspaces: new Set(), agents: new Set() }),
        context: { home: test.home, environment: { ...process.env } },
        tmux: {
          kind: "resolved",
          value: { path: TMUX as string, basename: "tmux" },
        },
        shell: () => "",
        tmuxArgs: [],
        effectiveSocketName: test.socket,
        timeoutMs: 10_000,
        scratchDirectory: relaunched.home,
      });

      const { sessions: after } = await adopted.server.look(
        adopted.server.calls(test.socket, test.cancel),
      );
      expect(after.map((entry) => entry.name)).toEqual([PTY_SESSION]);
      expect(
        await new AgentSessions(tmuxPtyServers(localAdapter(adopted))).list(
          THIS_MACHINE,
        ),
      ).toEqual([
        // The title is whatever the session it was taken in from had.
        { agentId, workspaceId, runs: "cli", title: expect.any(String) },
      ]);
    });

    it("closes for a sweep only what it made: another DevHub's PTY on the same server stays", async () => {
      const test = fixture("owners");
      await serverUp(test);
      // A second Mac's DevHub on the same host: the same socket and home,
      // another owner id.
      const other = new TmuxTerminalRuntime({
        owner: OTHER_OWNER,
        historyLines: () => 2000,
        named: () => ({ workspaces: new Set(), agents: new Set() }),
        context: { home: test.home, environment: { ...process.env } },
        tmux: {
          kind: "resolved",
          value: { path: TMUX as string, basename: "tmux" },
        },
        shell: () => "",
        tmuxArgs: [],
        effectiveSocketName: test.socket,
        timeoutMs: 10_000,
        scratchDirectory: fixture("owners2").home,
      });
      const listed = await other.owned.markedSessions();
      const pty = listed.find((one) => one.record.kind === "pty");
      // Whose it is, said: the first DevHub's.
      expect(pty?.owner).toBe(OWNER);
      await expect(
        other.owned.closeMarkedSession(pty!.record),
      ).rejects.toMatchObject({ code: "conflict" });
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        FIRST_PTY.agentId,
      ]);
      // The PTY session itself is the server's: no sweep closes it.
      const session = listed.find((one) => one.record.kind === "pty-session");
      await expect(
        test.runtime.owned.closeMarkedSession(session!.record),
      ).rejects.toMatchObject({ code: "conflict" });
      // Its own DevHub closes it.
      await test.runtime.owned.closeMarkedSession(pty!.record);
      expect(await listAgents(test.runtime)).toEqual([]);
    });

    it("adopts a session from before owners, and only then may close it", async () => {
      const test = fixture("adopt-owner");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000072";
      await serverUp(test);
      // A Workspace's terminal as an older DevHub left it: every marker but
      // the owner.
      const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
      tmuxOutside(test.socket, ["new-session", "-d", "-s", name, "-c", root]);
      for (const [option, value] of [
        ["@devhub-context", "workspace"],
        ["@devhub-workspace-id", workspaceId],
        ["@devhub-root", root],
        ["@devhub-agent-id", "none"],
      ] as const)
        tmuxOutside(test.socket, ["set-option", "-t", name, option, value]);
      const before = (await test.runtime.owned.markedSessions()).find(
        (one) => one.record.sessionName === name,
      )!;
      expect(before.owner).toBeUndefined();
      await expect(
        test.runtime.owned.closeMarkedSession(before.record),
      ).rejects.toMatchObject({ code: "conflict" });
      await test.runtime.owned.adoptMarkedSession(before.record);
      const after = (await test.runtime.owned.markedSessions()).find(
        (one) => one.record.sessionName === name,
      )!;
      expect(after.owner).toBe(OWNER);
      await test.runtime.owned.closeMarkedSession(after.record);
      expect(
        (await test.runtime.owned.markedSessions()).map(
          (one) => one.record.sessionName,
        ),
      ).not.toContain(name);
    });

    it("takes in, on its first listing, what a build from before owners left in its Workspaces, programs running on", async () => {
      const workspaceId = "00000000-0000-4000-8000-000000000081";
      const strangers = "00000000-0000-4000-8000-000000000082";
      const named = "00000000-0000-4000-8000-0000000000a1";
      const dropped = "00000000-0000-4000-8000-0000000000a2";
      const other = "00000000-0000-4000-8000-0000000000a3";
      const test = fixture("pre-owner-upgrade", undefined, {
        // The state: its Workspace, and one of its two Agents (the other's
        // row was dropped by a build that read it as ended).
        named: { workspaces: new Set([workspaceId]), agents: new Set([named]) },
      });
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      // The server and the sessions exactly as the build before owners left
      // them: its marker, `ws-` and `ag-` sessions with every marker but the
      // owner, each running its program.
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        SCRATCH_SESSION,
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "1"]);
      const made = (
        name: string,
        context: string,
        workspace: string,
        agent: string,
      ) => {
        tmuxOutside(test.socket, [
          "new-session",
          "-d",
          "-s",
          name,
          "-c",
          root,
          "sleep 300",
        ]);
        for (const [option, value] of [
          ["@devhub-context", context],
          ["@devhub-workspace-id", workspace],
          ["@devhub-root", root],
          ["@devhub-agent-id", agent],
        ] as const)
          tmuxOutside(test.socket, ["set-option", "-t", name, option, value]);
        return Number(
          tmuxRead(test.socket, [
            "display-message",
            "-p",
            "-t",
            `=${name}:`,
            "#{pane_pid}",
          ]).trim(),
        );
      };
      const terminal = made(
        `ws-${workspaceDigest(root).slice(0, 20)}`,
        "workspace",
        workspaceId,
        "none",
      );
      const agent = made(`ag-${named}`, "agent", workspaceId, named);
      const orphan = made(`ag-${dropped}`, "agent", workspaceId, dropped);
      // Another DevHub's, from before owners: a Workspace this state has not.
      const foreign = made(`ag-${other}`, "agent", strangers, other);

      const windows = await listAgents(test.runtime);
      const of = (pid: number) => windows.find((one) => one.pid === pid);
      // The Agent the state names is that Agent again, this DevHub's.
      expect(of(agent)).toMatchObject({
        id: named,
        kind: "agent",
        owner: OWNER,
        workspaceId,
      });
      // The Agent it no longer names runs on as a terminal of its Workspace.
      expect(of(orphan)).toMatchObject({
        kind: "terminal",
        owner: OWNER,
        workspaceId,
      });
      expect(of(terminal)).toMatchObject({
        kind: "terminal",
        owner: OWNER,
        workspaceId,
      });
      // Another DevHub's is neither taken nor touched.
      expect(of(foreign)).toBeUndefined();
      const sessions = tmuxRead(test.socket, [
        "list-sessions",
        "-F",
        "#{session_name}",
      ]);
      expect(sessions).toContain(`ag-${other}`);
      for (const pid of [terminal, agent, orphan, foreign])
        expect(() => process.kill(pid, 0)).not.toThrow();
    });

    it("follows a socket change once the transition commits it", async () => {
      const test = fixture("rebind");
      await serverUp(test);
      const rebound = anotherSocket(test, "rebind");

      // A transition holds the gate: inventory the old socket, close what
      // is DevHub's there, then commit the effective name.
      const release = await test.runtime.owned.beginTransition();
      try {
        const inventory =
          await test.runtime.owned.transitionInspectOwnedSessions(
            test.socket,
            test.cancel,
          );
        expect(inventory.sessions).toEqual([
          { kind: "pty-session", sessionName: PTY_SESSION },
        ]);
        test.runtime.server.setSocket(rebound);
      } finally {
        release();
      }

      // Ordinary operations now go to the new socket without being told:
      // the next PTY makes the server there.
      expect((await test.runtime.owned.preflight(rebound)).state).toBe(
        "target_absent",
      );
      await launchAgent(
        test.runtime,
        {
          agentId: "00000000-0000-4000-8000-0000000000f8",
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        { file: "/bin/sh", args: ["-c", "exec sleep 600"], env: {} },
      );
      const { sessions } = await test.runtime.server.look(
        test.runtime.server.calls(rebound, test.cancel),
      );
      expect(sessions.map((one) => one.name)).toEqual([PTY_SESSION]);
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        "00000000-0000-4000-8000-0000000000f8",
      ]);
    });

    /**
     * A server left by a DevHub from before `@devhub-agent-id` existed.
     *
     * This is the shape that took the whole runtime down: `ensureScratch`
     * compares the complete marker tuple, `scratch` carried only the three
     * markers that existed when it was created, and the mismatch was a
     * conflict. Every operation goes through `ensureServer`, so no agent could
     * launch and no workbench terminal could attach — on a socket holding
     * DevHub's own sessions, with DevHub's own protocol marker on it.
     */
    it("adopts its own sessions from before the agent-id marker existed", async () => {
      const test = fixture("premarker");
      const workspaceId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
      const agentId = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
      const digest = workspaceDigest(test.home);

      // Built from outside, exactly as the older DevHub wrote it: the server
      // protocol marker, and sessions carrying context, workspace id and root
      // — and no agent-id option at all.
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        SCRATCH_SESSION,
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "1"]);
      for (const [option, value] of [
        ["@devhub-context", "global"],
        ["@devhub-workspace-id", "global"],
        ["@devhub-root", test.home],
      ]) {
        tmuxOutside(test.socket, [
          "set-option",
          "-t",
          SCRATCH_SESSION,
          option,
          value,
        ]);
      }
      const workspaceSession = `ws-${digest.slice(0, 20)}`;
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        workspaceSession,
        "-c",
        test.home,
      ]);
      for (const [option, value] of [
        ["@devhub-context", "workspace"],
        ["@devhub-workspace-id", workspaceId],
        ["@devhub-root", test.home],
      ]) {
        tmuxOutside(test.socket, [
          "set-option",
          "-t",
          workspaceSession,
          option,
          value,
        ]);
      }

      // An absent agent-id marker reads as `none`, so these are DevHub's own
      // sessions and the tuple matches.
      const { sessions } = await test.runtime.server.look(
        test.runtime.server.calls(test.socket, test.cancel),
      );
      for (const session of sessions) {
        expect(isMarked(session, test.home)).toBe(true);
      }

      // The operation the user could not perform: an Agent launching at all.
      // It goes through `ensureServer`, which is what the mismatch was
      // taking down.
      await launchAgent(
        test.runtime,
        { machine: THIS_MACHINE, agentId, workspaceId, root: test.home },
        { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
      );

      const live = await listAgents(test.runtime);
      expect(live.map((one) => one.id)).toContain(agentId);

      // The pre-existing sessions are still the ones that were there: adopting
      // them must not have replaced or renamed anything.
      const { sessions: after } = await test.runtime.server.look(
        test.runtime.server.calls(test.socket, test.cancel),
      );
      expect(after.map((one) => one.name)).toContain(SCRATCH_SESSION);
      expect(after.map((one) => one.name)).toContain(workspaceSession);
    });
  },
);
