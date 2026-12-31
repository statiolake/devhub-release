/**
 * The sessions DevHub made on a real tmux server (`terminal/ownedSessions.ts`,
 * `terminal/olderSessions.ts`).
 */

import {
  aTmuxRuntime,
  marking,
  OWNER,
  OTHER_OWNER,
} from "../../src/main/terminal/tmux.testKit";
import { aPtyId, anAgentId, aWorkspaceId } from "../../src/model/ids.testKit";
import { needs } from "../../src/model/needs.testKit";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect, vi } from "vitest";
import { AgentSessions } from "../../src/main/agent/sessions";
import {
  workspaceDigest,
  SCRATCH_SESSION,
} from "../../src/main/pty/tmux/legacySessions";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { sendsFor } from "../../src/main/pty/tmux/input";
import { tmuxPtyServers } from "../../src/main/pty/tmux/tmuxPtyServer";
import { MachineProcesses } from "../../src/main/terminal/machineProcesses";
import { ptyWindowTarget } from "../../src/main/terminal/ptyWindows";
import { isMarked } from "../../src/main/terminal/tmuxSessions";
import {
  SLEEPER,
  stopFixtures,
  fixture,
  serverUp,
  localAdapter,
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
     * Another DevHub's PTYs are windows of the same session
     * (`shell/socketChange.ts`).
     */
    it("leaving a socket, ends its own there and no other's", async () => {
      const test = fixture("leaving");
      await serverUp(test);
      const other = aTmuxRuntime(
        { home: test.home, socket: test.socket, tmux: TMUX as string },
        { owner: OTHER_OWNER, scratchDirectory: fixture("leaving2").home },
      );
      const theirs = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaac1");
      await launchAgent(
        other,
        {
          agentId: theirs,
          workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000c1"),
          root: realpathSync(test.home),
        },
        SLEEPER,
      );
      tmuxOutside(test.socket, ["new-session", "-d", "-s", "foreign"]);

      const preflight = await test.runtime.owned.preflight(test.socket);
      expect(preflight.state).toBe("marked_sessions");
      expect(preflight.ownedSessionCount).toBe(1);
      expect(preflight.unknownSessionCount).toBe(1);

      const release = await test.runtime.owned.beginTransition();
      try {
        // Again, with nothing of its own left, is no error.
        for (let again = 0; again < 2; again += 1)
          await test.runtime.owned.transitionEndOwn(test.socket, test.cancel);
      } finally {
        release();
      }
      const { sessions, windows } = await other.server.look(
        other.server.calls(test.socket, test.cancel),
      );
      expect(sessions.map((session) => session.name).sort()).toEqual([
        PTY_SESSION,
        "foreign",
      ]);
      expect(windows.map((window) => window.id)).toEqual([theirs]);
    });

    /**
     * Coming back then finds the same shells with the same scrollback and the
     * same Agents mid-turn. That quitting never reaches the runtime is held in
     * `surfaces.test.ts`.
     */
    it("leaves its sessions on the socket for the next launch to adopt", async () => {
      const test = fixture("quitkeeps");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-000000000046");
      const agentId = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab0");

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

      // A fresh runtime on the same socket is what the next launch is.
      const relaunched = fixture("quitkeeps2");
      const adopted = aTmuxRuntime(
        { home: test.home, socket: test.socket, tmux: TMUX as string },
        { scratchDirectory: relaunched.home },
      );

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
        {
          agentId,
          ptyId: expect.any(String),
          workspaceId,
          runs: "cli",
          title: expect.any(String),
        },
      ]);
    });

    it("closes for a sweep only what it made: another DevHub's PTY on the same server stays", async () => {
      const test = fixture("owners");
      await serverUp(test);
      // A second Mac's DevHub on the same host: the same socket and home,
      // another owner id.
      const other = aTmuxRuntime(
        { home: test.home, socket: test.socket, tmux: TMUX as string },
        { owner: OTHER_OWNER, scratchDirectory: fixture("owners2").home },
      );
      const listed = await other.owned.markedSessions();
      const pty = listed.find((one) => one.record.kind === "pty");
      expect(pty?.owner).toBe(OWNER);
      await expect(
        other.owned.closeMarkedSession(pty!.record),
      ).rejects.toMatchObject({ code: "conflict" });
      // Nor does it list it, type into it or end it.
      expect(await listAgents(other)).toEqual([]);
      const id = aPtyId(FIRST_PTY.agentId);
      await expect(
        other.ptySend(id, sendsFor({ kind: "text", text: "x" }, "argv")),
      ).rejects.toMatchObject({ code: "conflict" });
      await expect(other.ptyKill(id)).rejects.toMatchObject({
        code: "conflict",
      });
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        id,
      ]);
      // The PTY session itself is the server's: no sweep closes it.
      const session = listed.find((one) => one.record.kind === "pty-session");
      await expect(
        test.runtime.owned.closeMarkedSession(session!.record),
      ).rejects.toMatchObject({ code: "conflict" });
      await test.runtime.owned.closeMarkedSession(pty!.record);
      expect(await listAgents(test.runtime)).toEqual([]);
    });

    it("does not end the pane that came under a PTY's id while its end was made ready", async () => {
      const test = fixture("sameid");
      await serverUp(test);
      const id = aPtyId(FIRST_PTY.agentId);
      const target = ptyWindowTarget(id);
      const pane = () =>
        tmuxRead(test.socket, ["display-message", "-p", "-t", target, "#D"]);
      const first = pane();
      const tree = vi
        .spyOn(MachineProcesses.prototype, "tree")
        .mockImplementationOnce(async () => {
          tmuxOutside(test.socket, [
            "split-window",
            "-t",
            target,
            "exec sleep 600",
            ";",
            "kill-pane",
            "-t",
            first.trim(),
          ]);
          return [];
        });
      try {
        await expect(test.runtime.ptyKill(id)).rejects.toMatchObject({
          code: "conflict",
        });
      } finally {
        tree.mockRestore();
      }
      expect(pane()).not.toBe(first);
    });

    it("adopts a session from before owners, and only then may close it", async () => {
      const test = fixture("adopt-owner");
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      const workspaceId = "00000000-0000-4000-8000-000000000072";
      await serverUp(test);
      // As an older DevHub left it: every marker but the owner.
      const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
      tmuxOutside(test.socket, ["new-session", "-d", "-s", name, "-c", root]);
      tmuxOutside(
        test.socket,
        marking(name, {
          context: "workspace",
          workspaceId,
          root,
          agentId: "none",
        }),
      );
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
      const workspaceId = aWorkspaceId("00000000-0000-4000-8000-000000000081");
      const strangers = "00000000-0000-4000-8000-000000000082";
      const named = anAgentId("00000000-0000-4000-8000-0000000000a1");
      const dropped = "00000000-0000-4000-8000-0000000000a2";
      const other = "00000000-0000-4000-8000-0000000000a3";
      const test = fixture("pre-owner-upgrade", undefined, {
        // One of its two Agents: the other's row was dropped by a build that
        // read it as ended.
        named: () => ({
          workspaceIds: new Set([workspaceId]),
          agentIds: new Set([named]),
        }),
      });
      mkdirSync(join(test.home, "workspace"), { recursive: true });
      const root = realpathSync(join(test.home, "workspace"));
      // As the build before owners left them: every marker but the owner.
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
        tmuxOutside(
          test.socket,
          marking(name, {
            context,
            workspaceId: workspace,
            root,
            agentId: agent,
          }),
        );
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
      // From before owners too, in a Workspace this state has not.
      const foreign = made(`ag-${other}`, "agent", strangers, other);

      const windows = await listAgents(test.runtime);
      const of = (pid: number) => windows.find((one) => one.pid === pid);
      expect(of(agent)).toMatchObject({
        owner: { kind: "agent", agentId: named },
        devhub: OWNER,
        workspaceId,
      });
      // No longer named, it runs on as a terminal of its Workspace.
      expect(of(orphan)).toMatchObject({
        owner: { kind: "terminal" },
        devhub: OWNER,
        workspaceId,
      });
      expect(of(terminal)).toMatchObject({
        owner: { kind: "terminal" },
        devhub: OWNER,
        workspaceId,
      });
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

      // A transition holds the gate.
      const release = await test.runtime.owned.beginTransition();
      try {
        await test.runtime.owned.transitionEndOwn(test.socket, test.cancel);
        test.runtime.server.setSocket(rebound);
      } finally {
        release();
      }

      // The next PTY makes the server on the new socket.
      expect((await test.runtime.owned.preflight(rebound)).state).toBe(
        "target_absent",
      );
      await launchAgent(
        test.runtime,
        {
          agentId: anAgentId("00000000-0000-4000-8000-0000000000f8"),
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        SLEEPER,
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
     * From before `@devhub-agent-id` existed. Every operation goes through
     * `ensureServer`, so a mismatch of the marker tuple there lets no Agent
     * launch and no terminal attach.
     */
    it("adopts its own sessions from before the agent-id marker existed", async () => {
      const test = fixture("premarker");
      const workspaceId = aWorkspaceId("cccccccc-cccc-4ccc-8ccc-ccccccccccc1");
      const agentId = anAgentId("dddddddd-dddd-4ddd-8ddd-ddddddddddd1");
      const digest = workspaceDigest(test.home);

      // With no agent-id option at all.
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        SCRATCH_SESSION,
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "1"]);
      tmuxOutside(
        test.socket,
        marking(SCRATCH_SESSION, {
          context: "global",
          workspaceId: "global",
          root: test.home,
        }),
      );
      const workspaceSession = `ws-${digest.slice(0, 20)}`;
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        workspaceSession,
        "-c",
        test.home,
      ]);
      tmuxOutside(
        test.socket,
        marking(workspaceSession, {
          context: "workspace",
          workspaceId,
          root: test.home,
        }),
      );

      // An absent agent-id marker reads as `none`, so the tuple matches.
      const { sessions } = await test.runtime.server.look(
        test.runtime.server.calls(test.socket, test.cancel),
      );
      for (const session of sessions) {
        expect(isMarked(session, test.home)).toBe(true);
      }

      await launchAgent(
        test.runtime,
        { machine: THIS_MACHINE, agentId, workspaceId, root: test.home },
        { file: "/bin/sh", args: ["-c", "sleep 30"], env: {} },
      );

      const live = await listAgents(test.runtime);
      expect(live.map((one) => one.id)).toContain(agentId);

      // Adopted, not replaced or renamed.
      const { sessions: after } = await test.runtime.server.look(
        test.runtime.server.calls(test.socket, test.cancel),
      );
      expect(after.map((one) => one.name)).toContain(SCRATCH_SESSION);
      expect(after.map((one) => one.name)).toContain(workspaceSession);
    });
  },
);
