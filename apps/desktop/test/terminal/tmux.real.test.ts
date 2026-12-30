/**
 * The tmux runtime against a real tmux server: the PTYs' one session, what is
 * in front of their PATH and what they cost. Each part's own tests are beside
 * this file.
 */

import { aPtyId, anAgentId, aWorkspaceId } from "../../src/model/ids.testKit";
import { needs } from "../../src/model/needs.testKit";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { TmuxPtyServer } from "../../src/main/pty/tmux/tmuxPtyServer";
import { CLIPBOARD_TOOLS } from "../../src/main/terminal/clipboardShims";
import { lacksTmux, TMUX } from "../tmuxSockets";
import {
  SLEEPER,
  tmuxRead,
  stopFixtures,
  fixture,
  serverUp,
  tmuxOutside,
  launchAgent,
  respawnAgent,
  FIRST_PTY,
  listAgents,
  published,
  paneWrote,
  launchFiles,
  machineNamed,
  sessionEnvironment,
} from "./tmuxRuntime.testKit";
import { machineOfHost, THIS_MACHINE } from "../../src/model/machineId";

afterEach(stopFixtures);

describe(
  "the tmux runtime, for real",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    it("makes the PTY session again when it went from a server it owns", async () => {
      const test = fixture("recreate");
      await serverUp(test);
      tmuxOutside(test.socket, ["new-session", "-d", "-s", "keeps-it-up"]);
      tmuxOutside(test.socket, ["kill-session", "-t", PTY_SESSION]);
      await launchAgent(
        test.runtime,
        {
          agentId: anAgentId("00000000-0000-4000-8000-0000000000f4"),
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        SLEEPER,
      );
      const { sessions } = await test.runtime.server.look(
        test.runtime.server.calls(test.socket, test.cancel),
      );
      expect(sessions.map((one) => one.name).sort()).toEqual(
        ["keeps-it-up", PTY_SESSION].sort(),
      );
      expect((await listAgents(test.runtime)).map((one) => one.id)).toEqual([
        "00000000-0000-4000-8000-0000000000f4",
      ]);
    });

    it("makes the PTY session once when the first PTYs start at once", async () => {
      // On a server that is not there yet each finds no PTY session, and the
      // ones that lose the race to make it go on as a window of it.
      const test = fixture("racedsession");
      const ids = ["f5", "f6", "f7"].map(
        (n) => `00000000-0000-4000-8000-0000000000${n}`,
      );
      await Promise.all(
        ids.map((agentId) =>
          launchAgent(
            test.runtime,
            {
              agentId: anAgentId(agentId),
              workspaceId: FIRST_PTY.workspaceId,
              root: realpathSync(test.home),
            },
            SLEEPER,
          ),
        ),
      );
      const { sessions } = await test.runtime.server.look(
        test.runtime.server.calls(test.socket, test.cancel),
      );
      expect(sessions.map((one) => one.name)).toEqual([PTY_SESSION]);
      expect(
        (await listAgents(test.runtime)).map((one) => one.id).sort(),
      ).toEqual([...ids].sort());
    });

    it("puts the clipboard tools in the pane tools, on the Mac's socket here and the host's devhub there, and no tmux", async () => {
      let shim = "";
      const here = fixture("cliplocal", undefined, {
        paneTools: {
          get directory() {
            return shim;
          },
        },
        controlSocketPath: "/sock/control.sock",
      });
      shim = join(here.home, "shim");
      // What an older DevHub left there.
      mkdirSync(shim, { recursive: true });
      writeFileSync(join(shim, "tmux"), "#!/bin/sh\n", { mode: 0o755 });
      await here.runtime.paneTools.ensure();
      for (const tool of CLIPBOARD_TOOLS) {
        const script = readFileSync(join(shim, tool), "utf8");
        expect(script).toContain("DEVHUB_CONTROL_SOCKET='/sock/control.sock'");
        expect(script).toContain(`clipboard --as ${tool} -- "$@"`);
      }
      // A terminal's `tmux` is the person's own.
      expect(existsSync(join(shim, "tmux"))).toBe(false);

      let hostShim = "";
      const host = fixture("clipremote", undefined, {
        paneTools: {
          get directory() {
            return hostShim;
          },
        },
        paneBinDirectory: "/home/u/.devhub/terminal/bin-abc",
      });
      hostShim = join(host.home, "shim");
      await host.runtime.paneTools.ensure();
      expect(readFileSync(join(hostShim, "xclip"), "utf8")).toContain(
        `exec '/home/u/.devhub/terminal/bin-abc/devhub' clipboard --as xclip -- "$@"`,
      );
    });

    it("has the pane tools in front of the first pane's PATH, written before it starts", async () => {
      let shim = "";
      const test = fixture("clippath", undefined, {
        paneTools: {
          get directory() {
            return shim;
          },
        },
        paneBinDirectory: "/home/u/.devhub/terminal/bin-abc",
      });
      shim = join(test.home, "shim");
      const written = join(test.home, "pane-path");
      await launchAgent(
        test.runtime,
        { ...FIRST_PTY, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$PATH"', written)}; sleep 30`],
          env: {},
        },
      );
      const path = await paneWrote(written);
      expect(path.startsWith(`${shim}:/home/u/.devhub/terminal/bin-abc:`)).toBe(
        true,
      );
      expect(existsSync(join(shim, "xclip"))).toBe(true);
    });

    it("costs the same number of tmux processes whatever the PTY count", async () => {
      const test = fixture("processes", undefined, { counting: true });
      const start = async (n: number) => {
        const before = test.tmuxRuns();
        await launchAgent(
          test.runtime,
          {
            agentId: anAgentId(`00000000-0000-4000-8000-00000000005${n}`),
            workspaceId: FIRST_PTY.workspaceId,
            root: realpathSync(test.home),
          },
          SLEEPER,
        );
        return test.tmuxRuns() - before;
      };
      await serverUp(test);
      // What a start reads is the listing, in one client, whatever its length.
      const second = await start(0);
      for (let n = 1; n < 7; n += 1) await start(n);
      expect(await start(7)).toBe(second);

      // A reconcile round is the whole of what an idle DevHub spends on tmux.
      const listStart = test.tmuxRuns();
      await listAgents(test.runtime);
      expect(test.tmuxRuns() - listStart).toBe(1);
    });

    /** Each tmux client is a process here and a round trip on a host. */
    it("looks at the server once for each act on a PTY", async () => {
      const test = fixture("costs", undefined, { counting: true });
      const { runtime } = test;
      const root = realpathSync(test.home);
      const target = (n: number) => ({
        agentId: anAgentId(`00000000-0000-4000-8000-00000000006${n}`),
        workspaceId: FIRST_PTY.workspaceId,
        root,
      });
      const cost = async (act: () => Promise<unknown>) => {
        const before = test.tmuxRuns();
        await act();
        return test.tmuxRuns() - before;
      };
      const id = aPtyId(target(1).agentId);
      const first = await cost(() => launchAgent(runtime, target(0), SLEEPER));
      const costs = {
        spawn: await cost(() => launchAgent(runtime, target(1), SLEEPER)),
        list: await cost(() => runtime.ptyList()),
        text: await cost(() => runtime.ptyText(id, { kind: "screen" }, false)),
        resize: await cost(() => runtime.ptyResize(id, 90, 30)),
        respawn: await cost(() => respawnAgent(runtime, target(1), SLEEPER)),
        settings: await cost(() => runtime.publishSettings()),
        swept: await cost(() => runtime.owned.markedSessions()),
        processes: await cost(() => runtime.ptyProcesses()),
        kill: await cost(() => runtime.ptyKill(id)),
      };
      expect({ first, ...costs }).toEqual({
        // A look; the shared start: a look, the start, a look; the making.
        first: 5,
        spawn: 2,
        list: 1,
        text: 2,
        resize: 2,
        respawn: 2,
        settings: 2,
        swept: 1,
        processes: 1,
        // Looked at again once its processes were read.
        kill: 3,
      });
    });

    it("keeps a root that contains a newline whole", async () => {
      const test = fixture("newline-root");
      // The listing is delimited by DevHub's own record separator, not by
      // tmux's newline.
      mkdirSync(join(test.home, "two\nlines"), { recursive: true });
      const root = realpathSync(join(test.home, "two\nlines"));
      await launchAgent(test.runtime, { ...FIRST_PTY, root }, SLEEPER);
      const listed = await listAgents(test.runtime);
      expect(listed.map((one) => [one.id, one.cwd])).toEqual([
        [FIRST_PTY.agentId, root],
      ]);
    });

    it("says what tmux refused when the PTY session cannot be created", async () => {
      const test = fixture("agent-refused", undefined, {
        tmux: (home) => {
          const path = join(home, "refusing-tmux");
          writeFileSync(
            path,
            `#!/bin/sh\ncase " $* " in *" new-session "*) echo "command too long" >&2; exit 1 ;; esac\nexec ${JSON.stringify(TMUX)} "$@"\n`,
            { mode: 0o755 },
          );
          return path;
        },
      });
      const target = {
        machine: THIS_MACHINE,
        agentId: anAgentId("00000000-0000-4000-8000-0000000000b9"),
        workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000a9"),
        root: realpathSync(test.home),
      };
      const command = {
        file: "/bin/sh",
        args: ["-c", "exec sleep 30"],
        env: {},
      };
      await expect(
        launchAgent(test.runtime, target, command),
      ).rejects.toMatchObject({
        code: "failed",
        reason: { message: "tmux `new-session` failed: command too long" },
      });
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * The machine keeps two hosts' identical roots apart once a `devhub` on one
     * of them can ask.
     */
    it("names the machine the PTY is on, not the machine DevHub is on", async () => {
      const test = fixture("origin-remote", undefined, {
        host: machineNamed(machineOfHost("build.example.com")),
      });
      const origin = join(test.home, "origin");
      await launchAgent(
        test.runtime,
        {
          machine: machineOfHost("build.example.com"),
          ...FIRST_PTY,
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: [
            "-c",
            `${published('"$DEVHUB_ORIGIN"', origin)}; exec sleep 30`,
          ],
          env: {},
        },
      );
      expect(await paneWrote(origin)).toBe(
        `ssh:build.example.com\t${FIRST_PTY.workspaceId}\t${FIRST_PTY.agentId}`,
      );
    });

    /**
     * Read out of a pane, not with `show-environment -t`: the session's
     * environment can name the directory while `command -v devhub` in the pane
     * is empty (`tmuxClient.ts`).
     */
    it("puts DevHub's own bin directory in front of a pane's PATH, on a machine that is not this one", async () => {
      const test = fixture("pane-path", undefined, {
        host: machineNamed(machineOfHost("build.example.com")),
        paneBinDirectory: "/home/dev/.devhub/terminal/bin-abcdef",
      });
      const written = join(test.home, "pane-path");
      await launchAgent(
        test.runtime,
        {
          machine: machineOfHost("build.example.com"),
          agentId: anAgentId("00000000-0000-4000-8000-0000000000c1"),
          workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000a4"),
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$PATH"', written)}; sleep 30`],
          env: {},
        },
      );

      const path = await paneWrote(written);
      expect(path.startsWith("/home/dev/.devhub/terminal/bin-abcdef:")).toBe(
        true,
      );
      // In *front* of, and not instead of (`paneTools.ts`).
      expect(path).toContain(process.env.PATH as string);
    });

    /** Here `devhub` is whatever the person installed on their own PATH. */
    it("leaves this machine's panes' PATH exactly as the server's", async () => {
      const test = fixture("pane-path-local");
      const written = join(test.home, "pane-path");
      await launchAgent(
        test.runtime,
        {
          machine: THIS_MACHINE,
          agentId: anAgentId("00000000-0000-4000-8000-0000000000c2"),
          workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000a5"),
          root: realpathSync(test.home),
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$PATH"', written)}; sleep 30`],
          env: {},
        },
      );

      expect(await paneWrote(written)).toBe(process.env.PATH as string);
      // Stated on the session it would not reach the pane.
      expect(
        sessionEnvironment(test.socket, PTY_SESSION, "PATH"),
      ).toBeUndefined();
    });

    /** A window's size is its PTY's, whole. */
    it("turns the status bar off on the PTY session", async () => {
      const test = fixture("agentstatus");
      await serverUp(test);
      expect(sessionStatus(test.socket, PTY_SESSION)).toBe("off");
      expect(effectiveStatus(test.socket, PTY_SESSION)).toBe("off");
    });
  },
);

const showOption = (
  socket: string,
  session: string,
  args: readonly string[],
): string =>
  tmuxRead(socket, ["show-options", "-t", session, ...args, "status"]).trim();

/** Empty when DevHub declared nothing there. */
function sessionStatus(socket: string, session: string): string {
  return showOption(socket, session, ["-v"]);
}

/** Inherited values included. */
function effectiveStatus(socket: string, session: string): string {
  return showOption(socket, session, ["-A", "-v"]);
}

describe(
  "what the Task Manager reads",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    it("names every PTY's process and the server's", async () => {
      const test = fixture("procs");
      await serverUp(test);
      await launchAgent(
        test.runtime,
        {
          agentId: anAgentId("00000000-0000-4000-8000-0000000000f9"),
          workspaceId: FIRST_PTY.workspaceId,
          root: realpathSync(test.home),
        },
        SLEEPER,
      );
      const read = await new TmuxPtyServer(test.runtime).processes();
      const tmux = (args: readonly string[]) =>
        tmuxRead(test.socket, args).trim();
      expect(read.server).toBe(
        Number(tmux(["display-message", "-p", "#{pid}"])),
      );
      const ptys = tmux([
        "list-panes",
        "-s",
        "-t",
        `=${PTY_SESSION}:`,
        "-F",
        "#{window_name} #{pane_pid}",
      ])
        .split("\n")
        .map((line) => line.split(" "))
        .map(([id, pid]) => [id, Number(pid)]);
      expect(ptys.length).toBe(2);
      expect(read.ptys.map((one) => [one.id, one.pid])).toEqual(ptys);
      expect(read.clients).toEqual(
        tmux(["list-clients", "-F", "#{client_pid}"])
          .split("\n")
          .filter((line) => line !== "")
          .map(Number),
      );
    });
  },
);
