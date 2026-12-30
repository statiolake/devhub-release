/** `terminal/tmuxServer.ts` against a real tmux. */

import { overriding } from "../../src/model/overriding.testKit";
import { aPtyId, anAgentId } from "../../src/model/ids.testKit";
import { needs } from "../../src/model/needs.testKit";
import {
  realpathSync,
  existsSync,
  symlinkSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  chmodSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { localRuntime } from "../../src/main/runtime/registry";
import { CancellationToken } from "../../src/main/terminal/ports";
import { canonicalHome } from "../../src/main/terminal/terminalRuntimes";
import { isMarked } from "../../src/main/terminal/tmuxSessions";
import {
  SLEEPER,
  stopFixtures,
  fixture,
  launchAgent,
  FIRST_PTY,
  published,
  paneWrote,
  globalEnvironment,
  serverUp,
  sessionEnvironment,
  tmuxOutside,
  tmuxRead,
  respawnAgent,
  listAgents,
  deadline,
} from "./tmuxRuntime.testKit";
import {
  lacksTmux,
  tmuxSocketFiles,
  tmuxSocketDirectory,
} from "../tmuxSockets";
import { makeSocketDir, makeTempDir } from "../../src/model/temp.testKit";

afterEach(stopFixtures);

describe(
  "the colour theme in tmux's environment",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    it("is in a new server from its first pane, and stated again when it changes", async () => {
      let theme: Record<string, string> = {
        DEVHUB_THEME: "Nord",
        DEVHUB_FZF_COLORS: "fg:#d8dee9,bg:#2e3440",
      };
      const test = fixture("theme", undefined, {
        themeEnvironment: () => theme,
      });
      await test.runtime.publishSettings();
      expect(tmuxSocketFiles()).not.toContain(test.socket);

      const out = join(test.home, "first-theme");
      await launchAgent(
        test.runtime,
        { ...FIRST_PTY, root: realpathSync(test.home) },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$DEVHUB_THEME"', out)}; exec sleep 30`],
          env: {},
        },
      );
      expect(await paneWrote(out)).toBe("Nord");
      expect(globalEnvironment(test.socket, "DEVHUB_THEME")).toBe("Nord");

      theme = { DEVHUB_THEME: "Light 2026;", DEVHUB_FZF_COLORS: "fg:#000000" };
      await test.runtime.publishSettings();
      expect(globalEnvironment(test.socket, "DEVHUB_THEME")).toBe(
        "Light 2026;",
      );
      expect(globalEnvironment(test.socket, "DEVHUB_FZF_COLORS")).toBe(
        "fg:#000000",
      );
    });
  },
);

describe(
  "the environment a server an earlier DevHub started gives a pane",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    // The server outlives DevHub, with the environment of the DevHub that
    // started it. A DevHub started again may have another (a login environment
    // fixed since), and that is what a pane it makes there has to get.
    it("is this DevHub's, told to the server before it makes or restarts a pane", async () => {
      const earlier = fixture("env-earlier", {
        DEVHUB_TEST_TOOLS: "broken",
        DEVHUB_TEST_STALE: "left over",
      });
      await serverUp(earlier);
      expect(globalEnvironment(earlier.socket, "DEVHUB_TEST_TOOLS")).toBe(
        "broken",
      );
      expect(
        sessionEnvironment(earlier.socket, PTY_SESSION, "DEVHUB_ORIGIN"),
      ).toBeUndefined();
      // As an earlier DevHub's session could have: it would shadow the server's
      // in every later pane.
      tmuxOutside(earlier.socket, [
        "set-environment",
        "-t",
        PTY_SESSION,
        "DEVHUB_TEST_TOOLS",
        "session copy",
      ]);

      const now = fixture(
        "env-now",
        { DEVHUB_TEST_TOOLS: "fixed" },
        { socket: earlier.socket },
      );
      const root = realpathSync(now.home);
      const target = {
        agentId: anAgentId("00000000-0000-4000-8000-0000000000e1"),
        workspaceId: FIRST_PTY.workspaceId,
        root,
      };
      const wrote = (out: string) => ({
        file: "/bin/sh",
        args: [
          "-c",
          `${published('"$DEVHUB_TEST_TOOLS/${DEVHUB_TEST_STALE-unset}"', out)}; exec sleep 30`,
        ],
        env: {},
      });
      const launched = join(now.home, "launched");
      await launchAgent(now.runtime, target, wrote(launched));
      expect(await paneWrote(launched)).toBe("fixed/unset");
      expect(
        globalEnvironment(now.socket, "DEVHUB_TEST_STALE"),
      ).toBeUndefined();
      expect(
        sessionEnvironment(now.socket, PTY_SESSION, "DEVHUB_TEST_TOOLS"),
      ).toBeUndefined();

      // A restart as the first pane a DevHub makes on the server.
      const later = fixture(
        "env-later",
        { DEVHUB_TEST_TOOLS: "fixed again" },
        { socket: earlier.socket },
      );
      const respawned = join(now.home, "respawned");
      await respawnAgent(later.runtime, target, wrote(respawned));
      expect(await paneWrote(respawned)).toBe("fixed again/unset");
    });
  },
);

describe(
  "the tmux runtime, for real",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    it("puts its sockets in the run's own directory, not the shared one", async () => {
      const test = fixture("isolated");
      await serverUp(test);

      // The run's own directory is under /tmp too, where a socket's path is
      // short enough; what it must not be is tmux's shared one there.
      const shared = join("/tmp", `tmux-${process.getuid?.() ?? 0}`);
      expect(tmuxSocketDirectory()).not.toBe(shared);
      expect(tmuxSocketFiles()).toContain(test.socket);
      expect(existsSync(join(shared, test.socket))).toBe(false);
    });

    /**
     * The home is a symlink, as a short alias for a deep directory or macOS's
     * `/var` is.
     */
    it("meets a second DevHub on one server when both hold the canonical home", async () => {
      const alias = (real: string) => {
        const link = `${real}-alias`;
        symlinkSync(real, link);
        return link;
      };
      const literal = fixture("aliashome", undefined, { home: alias });
      const canonical = await canonicalHome(localRuntime(), literal.home);
      expect(canonical).toBe(realpathSync(literal.home));

      const resolved = fixture("aliasok", undefined, { home: () => canonical });
      await serverUp(resolved);
      const again = fixture("aliasok2", undefined, {
        home: () => canonical,
        socket: resolved.socket,
      });
      await launchAgent(
        again.runtime,
        {
          agentId: anAgentId("00000000-0000-4000-8000-0000000000f3"),
          workspaceId: FIRST_PTY.workspaceId,
          root: canonical,
        },
        SLEEPER,
      );
      expect(
        (await listAgents(again.runtime)).map((one) => one.id).sort(),
      ).toEqual([FIRST_PTY.agentId, "00000000-0000-4000-8000-0000000000f3"]);
    });

    /** The person's tmux.conf is here where tmux would look for one. */
    it("brings an absent server up with its marker, its own config alone and the PTY session", async () => {
      const xdg = makeTempDir("tmux-xdg-");
      try {
        mkdirSync(join(xdg, "tmux"));
        writeFileSync(
          join(xdg, "tmux", "tmux.conf"),
          "set-option -g @devhub-test-user-config home\n",
        );
        const test = fixture("absent", { XDG_CONFIG_HOME: xdg });

        expect((await test.runtime.owned.preflight(test.socket)).state).toBe(
          "target_absent",
        );
        await serverUp(test);

        const preflight = await test.runtime.owned.preflight(test.socket);
        expect(preflight.state).toBe("marked_sessions");
        expect(preflight.ownedSessionCount).toBe(1);
        expect(preflight.unknownSessionCount).toBe(0);
        const { sessions } = await test.runtime.server.look(
          test.runtime.server.calls(test.socket, test.cancel),
        );
        expect(sessions.map((one) => one.name)).toEqual([PTY_SESSION]);
        expect(isMarked(sessions[0]!, test.home)).toBe(true);

        const option = async (name: string) =>
          (
            await test.runtime.client.run(
              test.socket,
              ["show-options", "-gqv", name],
              test.cancel,
              deadline(test.runtime),
            )
          ).stdout.toString("utf8");
        expect(await option("@devhub-protocol")).toBe("1\n");
        expect(await option("@devhub-test-user-config")).toBe("");
      } finally {
        rmSync(xdg, { recursive: true, force: true });
      }
    });

    it("declares RGB on the server it creates, so colour is not quantised", async () => {
      const test = fixture("truecolor");
      await serverUp(test);

      const features = await test.runtime.client.run(
        test.socket,
        ["show-options", "-gqv", "terminal-features"],
        test.cancel,
        deadline(test.runtime),
      );
      // Without it tmux asks terminfo, and a colour ramp comes out in bands.
      expect(features.stdout.toString("utf8")).toContain("*:RGB");
    });

    it("starts with set-clipboard on, and stays up with no session", async () => {
      const test = fixture("clipboard-on");
      await serverUp(test);
      const show = async (args: readonly string[]) =>
        (
          await test.runtime.client.run(
            test.socket,
            ["show-options", ...args],
            test.cancel,
            deadline(test.runtime),
          )
        ).stdout
          .toString("utf8")
          .trim();
      expect(await show(["-sqv", "set-clipboard"])).toBe("on");
      expect(await show(["-sqv", "exit-empty"])).toBe("off");
    });

    it("comes up for the one that waits though the one it began for is given up", async () => {
      const given = new CancellationToken();
      const here = localRuntime();
      const test = fixture("sharedup", undefined, {
        host: overriding(here, {
          exec: (spec) => {
            if (spec.argv.includes("start-server")) given.cancel();
            return here.exec(spec);
          },
        }),
      });
      const { server } = test.runtime;
      const first = server.ensureServer(server.calls(test.socket, given));
      const second = server.ensureServer(
        server.calls(test.socket, test.cancel),
      );
      await expect(first).rejects.toMatchObject({ code: "cancelled" });
      expect((await second).serverPid).toMatch(/^\d+$/u);
    });

    it("lets a caller that gives up leave at once, and no socket change begin until the server is up", async () => {
      const given = new CancellationToken();
      const here = localRuntime();
      let start = (): void => undefined;
      const started = new Promise<void>((resolve) => (start = resolve));
      let ask = (): void => undefined;
      const asked = new Promise<void>((resolve) => (ask = resolve));
      const test = fixture("leftup", undefined, {
        host: overriding(here, {
          exec: async (spec) => {
            if (spec.argv.includes("start-server")) {
              ask();
              await started;
            }
            return here.exec(spec);
          },
        }),
      });
      const { server } = test.runtime;
      const events: string[] = [];
      const left = server
        .operation(given, (at) => server.ensureServer(at))
        .catch((failure: unknown) => {
          events.push("left");
          throw failure;
        });
      const refused = expect(left).rejects.toMatchObject({ code: "cancelled" });
      await asked;
      given.cancel();
      const change = server.beginTransition(test.cancel).then((release) => {
        events.push("changing");
        release();
      });
      // Long enough for both, were nothing holding them.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const before = [...events];
      start();
      await refused;
      await change;
      expect(before).toEqual(["left"]);
      expect(events).toEqual(["left", "changing"]);
    });

    it("refuses a server another program started as DevHub's was to come up", async () => {
      const here = localRuntime();
      const test = fixture("overtaken", undefined, {
        host: overriding(here, {
          exec: (spec) => {
            if (spec.argv.includes("start-server"))
              tmuxOutside(test.socket, ["new-session", "-d", "-s", "x"]);
            return here.exec(spec);
          },
        }),
      });
      await expect(serverUp(test)).rejects.toMatchObject({
        code: "conflict",
        reason: {
          message: expect.stringContaining("is not DevHub's") as string,
        },
      });
    });

    it("refuses a server whose marker is not DevHub's, and leaves it alone", async () => {
      const test = fixture("wrong-marker");
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        "foreign",
        "-c",
        test.home,
      ]);
      tmuxOutside(test.socket, ["set-option", "-g", "@devhub-protocol", "999"]);

      expect((await test.runtime.owned.preflight(test.socket)).state).toBe(
        "wrong_marker",
      );
      const refusal = {
        code: "conflict",
        reason: {
          message: expect.stringMatching(
            new RegExp(
              `"${test.socket}" is not DevHub's: .* '-L' '${test.socket}' 'kill-server'`,
              "u",
            ),
          ) as string,
          shown: expect.stringContaining(
            `ソケット「${test.socket}」で動いている tmux サーバーは、DevHub が起動したものではない`,
          ) as string,
        },
      };
      await expect(serverUp(test)).rejects.toMatchObject(refusal);
      await expect(test.runtime.ptyList()).rejects.toMatchObject(refusal);
      await expect(
        test.runtime.ptyKill(aPtyId(FIRST_PTY.agentId)),
      ).rejects.toMatchObject(refusal);
      await expect(test.runtime.owned.markedSessions()).rejects.toThrowError(
        expect.objectContaining({ code: "conflict" }),
      );
      expect(
        tmuxRead(test.socket, ["list-sessions", "-F", "#{session_name}"]),
      ).toBe("foreign\n");
    });

    it("treats a live server with no marker as foreign, not as absent", async () => {
      const test = fixture("no-marker");
      tmuxOutside(test.socket, [
        "new-session",
        "-d",
        "-s",
        "foreign",
        "-c",
        test.home,
      ]);
      // Absent would mean "create a server here", and this one is already
      // somebody's.
      expect((await test.runtime.owned.preflight(test.socket)).state).toBe(
        "wrong_marker",
      );
    });

    /**
     * `<dir>/tmux-<uid>/<socket>` does not fit in a socket address. The
     * directory is made under `/tmp` and removed here, so nothing this case
     * does can reach the run's socket directory or anybody else's.
     */
    it("names a socket path too long for a socket address instead of a conflict", async () => {
      const root = makeSocketDir();
      try {
        const deep = join(root, "a".repeat(90));
        mkdirSync(deep);
        const test = fixture("toolong", { TMUX_TMPDIR: deep });
        const socketPath = join(
          realpathSync(deep),
          `tmux-${process.getuid?.() ?? 0}`,
          test.socket,
        );
        expect(Buffer.byteLength(socketPath)).toBeGreaterThan(103);
        const tooLong = expect.objectContaining({
          code: "socket_path_too_long",
          reason: expect.objectContaining({
            message: `${socketPath} is ${String(Buffer.byteLength(socketPath))} bytes; macOS allows 103 and Linux 107. Set TMUX_TMPDIR to a shorter directory.`,
          }),
        });
        await expect(test.runtime.ptyList()).rejects.toThrowError(tooLong);
        await expect(
          test.runtime.owned.preflight(test.socket),
        ).rejects.toThrowError(tooLong);
        await expect(serverUp(test)).rejects.toThrowError(tooLong);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("names a socket directory it may not create instead of a conflict", async () => {
      const root = makeSocketDir();
      const locked = join(root, "locked");
      try {
        mkdirSync(locked, { mode: 0o500 });
        const test = fixture("locked", { TMUX_TMPDIR: locked });
        const unusable = expect.objectContaining({
          code: "socket_unusable",
          reason: expect.objectContaining({
            message: `tmux could not use its socket: couldn't create directory ${join(
              realpathSync(locked),
              `tmux-${process.getuid?.() ?? 0}`,
            )} (Permission denied)`,
          }),
        });
        await expect(test.runtime.ptyList()).rejects.toThrowError(unusable);
        await expect(serverUp(test)).rejects.toThrowError(unusable);
      } finally {
        chmodSync(locked, 0o700);
        rmSync(root, { recursive: true, force: true });
      }
    });
  },
);
