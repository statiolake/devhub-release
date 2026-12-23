/**
 * A PTY's command against a real tmux (`terminal/launchScripts.ts`): whatever
 * its size, run as given; its script gone whether or not the pane started; and
 * its secrets in no argv.
 */

import { needs } from "../../src/model/needs.testKit";
import {
  realpathSync,
  readFileSync,
  existsSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { charterFor } from "../../src/main/orchestrator/orchestratorCharter";
import { PTY_SESSION } from "../../src/main/pty/tmux/names";
import { localRuntime } from "../../src/main/runtime/registry";
import type { Runtime } from "../../src/main/runtime/runtime";
import { EXEC_ARGUMENT_LIMIT } from "../../src/main/terminal/launchScripts";
import {
  tmuxCommandBytes,
  TMUX_COMMAND_LIMIT,
  tmuxSubcommand,
} from "../../src/main/terminal/tmuxClient";
import {
  stopFixtures,
  fixture,
  launchAgent,
  agentPid,
  launchFiles,
  respawnAgent,
  serverUp,
  tmuxOutside,
  published,
  paneWrote,
  sessionEnvironment,
} from "./tmuxRuntime.testKit";
import { lacksTmux, TMUX } from "../tmuxSockets";
import { THIS_MACHINE } from "../../src/model/machineId";

afterEach(stopFixtures);

describe(
  "the tmux runtime, for real",
  { timeout: 30_000, ...needs(lacksTmux) },
  () => {
    /**
     * A command far over tmux's command line: a prompt over 64 KiB inline,
     * as a leader's charter was in `--append-system-prompt` (now a file), and
     * tmux takes at most `TMUX_COMMAND_LIMIT` bytes. The leader's
     * `new-session` was refused as `command too long`; the command now
     * reaches the pane as a script, byte for byte, from a launch or a
     * respawn, as the pane's own process, and leaves nothing on disk.
     */
    it("starts and restarts a command far over tmux's command limit", async () => {
      const test = fixture("agent-long", undefined, { counting: true });
      const workspaceId = "00000000-0000-4000-8000-0000000000a8";
      const agentId = "00000000-0000-4000-8000-0000000000b8";
      const root = realpathSync(test.home);
      const target = { machine: THIS_MACHINE, agentId, workspaceId, root };
      const record = {
        kind: "agent" as const,
        agentId,
        workspaceId,
      };
      const out = join(test.home, "argv");
      const guide = `指示 'quoted' "double" $HOME \\ \`tick\`\n`.repeat(1000);
      const leader = (round: string) => {
        const prompt = charterFor("fork", "devhub", guide);
        expect(Buffer.byteLength(prompt)).toBeGreaterThan(64 * 1024);
        return ["--model", round, "--append-system-prompt", prompt];
      };
      // The pane's command prints its pid and every argument it was given.
      const command = (args: readonly string[]) => ({
        file: "/bin/sh",
        args: [
          "-c",
          `printf '%s\\0' "$$" "$@" > '${out}.tmp' && mv '${out}.tmp' '${out}'; exec sleep 30`,
          "leader",
          ...args,
        ],
        env: { DEVHUB_CONTEXT: "role=router" },
      });
      const received = () => {
        const [pid, ...args] = readFileSync(out, "utf8")
          .split("\0")
          .slice(0, -1);
        return { pid: Number(pid), args };
      };
      const sent = (subcommand: string) =>
        test
          .tmuxArgvs()
          .map((argv) => argv.slice(argv.indexOf(test.socket) + 1))
          .filter((argv) => tmuxSubcommand(argv) === subcommand);

      const first = leader("first");
      await launchAgent(test.runtime, target, command(first));
      await expect.poll(() => existsSync(out)).toBe(true);
      expect(received().args).toEqual(first);
      expect(received().pid).toBe(await agentPid(test.runtime, record));
      const created = sent("new-session");
      expect(created).toHaveLength(1);
      expect(tmuxCommandBytes(created[0]!)).toBeLessThan(TMUX_COMMAND_LIMIT);
      expect(launchFiles(test.home)).toEqual([]);

      rmSync(out);
      const second = leader("second");
      await respawnAgent(test.runtime, target, command(second));
      await expect.poll(() => existsSync(out)).toBe(true);
      expect(received().args).toEqual(second);
      expect(received().pid).toBe(await agentPid(test.runtime, record));
      const respawned = sent("respawn-pane");
      expect(respawned).toHaveLength(1);
      expect(tmuxCommandBytes(respawned[0]!)).toBeLessThan(TMUX_COMMAND_LIMIT);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * A `new-session` tmux refused for anything but the name being taken is
     * tmux's refusal, in its words — not "the session DevHub needs is not the
     * one that is there" — and its script is not left behind.
     */
    /**
     * A command with no arguments is a line for the pane's shell, as tmux
     * itself runs one (`$SHELL -c`), so a profile's `command = "x --flag"`,
     * `~/bin/x` or `$HOME/bin/x` means what it always meant. The shell is the
     * server's `default-shell`, here a marker that notes how it was asked.
     */
    it("runs a command with no arguments through the pane's default-shell", async () => {
      const test = fixture("agent-shell-line");
      const asked = join(test.home, "asked");
      const shell = join(test.home, "marker-shell");
      writeFileSync(
        shell,
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${asked}'\nexec /bin/sh "$@"\n`,
        { mode: 0o755 },
      );
      mkdirSync(join(test.home, "bin"));
      writeFileSync(
        join(test.home, "bin", "tool"),
        `#!/bin/sh\nprintf '%s|' "$@" > '${test.home}/ran'\nexec sleep 30\n`,
        { mode: 0o755 },
      );
      const line = "$HOME/bin/tool --flag 'two words'";
      await serverUp(test);
      tmuxOutside(test.socket, ["set-option", "-g", "default-shell", shell]);
      await launchAgent(
        test.runtime,
        {
          machine: THIS_MACHINE,
          agentId: "00000000-0000-4000-8000-0000000000bc",
          workspaceId: "00000000-0000-4000-8000-0000000000ac",
          root: realpathSync(test.home),
        },
        { file: line, args: [], env: { HOME: realpathSync(test.home) } },
      );
      await expect.poll(() => existsSync(join(test.home, "ran"))).toBe(true);
      expect(readFileSync(join(test.home, "ran"), "utf8")).toBe(
        "--flag|two words|",
      );
      expect(readFileSync(asked, "utf8")).toBe(`-c\n${line}\n`);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * One argument past what `exec` takes (`EXEC_ARGUMENT_LIMIT`) is refused
     * before anything is written or started, by its size: in a pane it would
     * die as `Argument list too long` with nobody told.
     */
    it("refuses an argument too long to exec, before tmux", async () => {
      const test = fixture("agent-arg-long", undefined, { counting: true });
      await expect(
        launchAgent(
          test.runtime,
          {
            machine: THIS_MACHINE,
            agentId: "00000000-0000-4000-8000-0000000000bd",
            workspaceId: "00000000-0000-4000-8000-0000000000ad",
            root: realpathSync(test.home),
          },
          {
            file: "/bin/sh",
            args: [
              "-c",
              "exec sleep 30",
              "x",
              "a".repeat(EXEC_ARGUMENT_LIMIT + 1),
            ],
            env: {},
          },
        ),
      ).rejects.toMatchObject({
        code: "failed",
        technical: `An argument of the command would be ${EXEC_ARGUMENT_LIMIT + 1} bytes, over the ${EXEC_ARGUMENT_LIMIT} bytes one argument can be, so DevHub did not start it`,
      });
      expect(
        test.tmuxArgvs().some((argv) => argv.includes("new-session")),
      ).toBe(false);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /** A tmux that answers some commands itself and is tmux for the rest. */
    function scriptedTmux(cases: string): (home: string) => string {
      return (home) => {
        const path = join(home, "scripted-tmux");
        writeFileSync(
          path,
          `#!/bin/sh\nH=${JSON.stringify(home)}\n${cases}\nexec ${JSON.stringify(TMUX)} "$@"\n`,
          { mode: 0o755 },
        );
        return path;
      };
    }

    const sleeper = {
      file: "/bin/sh",
      args: ["-c", "exec sleep 30"],
      env: {},
    };

    function agentTarget(home: string, n: string) {
      return {
        machine: THIS_MACHINE,
        agentId: `00000000-0000-4000-8000-0000000000${n}`,
        workspaceId: `00000000-0000-4000-8000-0000000001${n}`,
        root: realpathSync(home),
      };
    }

    /**
     * A create that timed out after tmux made the session: the pane has the
     * script, so DevHub leaves it to the pane — which removes it and runs.
     */
    it("leaves a script to a pane that has it when a create times out", async () => {
      const test = fixture("agent-timeout", undefined, {
        timeoutMs: 2_000,
        tmux: scriptedTmux(
          `case " $* " in *" new-session "*) "${TMUX}" "$@"; s=$?; sleep 4; exit $s ;; esac`,
        ),
      });
      const out = join(test.home, "ran");
      await expect(
        launchAgent(test.runtime, agentTarget(test.home, "c1"), {
          file: "/bin/sh",
          args: ["-c", `: > '${out}'; exec sleep 30`],
          env: {},
        }),
      ).rejects.toMatchObject({ code: "timed_out" });
      await expect.poll(() => existsSync(out)).toBe(true);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * tmux refused, and DevHub cannot read back whether the session is
     * there: tmux's own words are still what it says, and the script is
     * left for the sweep rather than guessed about.
     */
    it("keeps tmux's words when the read after a refused create fails too", async () => {
      const test = fixture("agent-refused-unread", undefined, {
        tmux: scriptedTmux(
          [
            `case " $* " in *" new-session "*) : > "$H/refused"; echo "command too long" >&2; exit 1 ;; esac`,
            `case " $* " in *" list-panes "*) if [ -e "$H/refused" ]; then echo "server exploded" >&2; exit 1; fi ;; esac`,
          ].join("\n"),
        ),
      });
      await expect(
        launchAgent(test.runtime, agentTarget(test.home, "c2"), sleeper),
      ).rejects.toMatchObject({
        code: "failed",
        reason: { message: "tmux `new-session` failed: command too long" },
      });
      expect(launchFiles(test.home)).toHaveLength(1);
    });

    /** A respawn tmux refused left the pane as it was: its script goes. */
    it("removes the script of a respawn tmux refused", async () => {
      const test = fixture("agent-respawn-refused", undefined, {
        tmux: scriptedTmux(
          `case " $* " in *" respawn-pane "*) echo "no thanks" >&2; exit 1 ;; esac`,
        ),
      });
      const target = agentTarget(test.home, "c3");
      await launchAgent(test.runtime, target, sleeper);
      await expect(
        respawnAgent(test.runtime, target, sleeper),
      ).rejects.toMatchObject({
        code: "failed",
        reason: { message: "tmux `respawn-pane` failed: no thanks" },
      });
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * A crash's leftovers: this DevHub's scripts over a minute old go before
     * its first launch; a fresh one, and another DevHub's, stay.
     */
    it("sweeps its own stale launch scripts before the first launch", async () => {
      const test = fixture("agent-sweep");
      const stale = join(test.home, "devhub-launch-local-1-aaaaaaaaaaaa");
      const fresh = join(test.home, "devhub-launch-local-1-bbbbbbbbbbbb");
      const other = join(
        test.home,
        "devhub-launch-0123456789ab-1-cccccccccccc",
      );
      for (const path of [stale, fresh, other])
        writeFileSync(path, "exit 0\n", { mode: 0o600 });
      const old = new Date(Date.now() - 5 * 60_000);
      utimesSync(stale, old, old);
      utimesSync(other, old, old);
      await launchAgent(test.runtime, agentTarget(test.home, "c4"), sleeper);
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(other)).toBe(true);
    });

    /** A sweep that could not run is said, and the launch goes on. */
    it("reports a sweep it could not run", async () => {
      const reported: string[] = [];
      const here = localRuntime();
      const test = fixture("agent-sweep-fails", undefined, {
        reportAnomaly: (failure, what) =>
          reported.push(`${what}: ${String(failure)}`),
        host: new Proxy(here, {
          get(target, property) {
            const value = Reflect.get(target, property, target) as unknown;
            if (property === "exec")
              return (spec: Parameters<Runtime["exec"]>[0]) =>
                spec.argv[0] === "find"
                  ? target.exec({
                      ...spec,
                      argv: [
                        "/bin/sh",
                        "-c",
                        "echo 'find: denied' >&2; exit 1",
                      ],
                    })
                  : target.exec(spec);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }) as Runtime,
      });
      await launchAgent(test.runtime, agentTarget(test.home, "c5"), sleeper);
      expect(reported).toEqual([
        `${test.home} に残った起動用スクリプトの片付け: Error: find: denied`,
      ]);
    });

    /**
     * What `TMUX_COMMAND_LIMIT` guards: a variable of the session's too long
     * for any tmux command is refused by DevHub, by size, and tmux never
     * sees it.
     */
    it("refuses a session environment too long for tmux, before tmux", async () => {
      const test = fixture("agent-env-long", undefined, { counting: true });
      const target = {
        machine: THIS_MACHINE,
        agentId: "00000000-0000-4000-8000-0000000000bb",
        workspaceId: "00000000-0000-4000-8000-0000000000ab",
        root: realpathSync(test.home),
      };
      await expect(
        launchAgent(test.runtime, target, {
          file: "/bin/sh",
          args: ["-c", "exec sleep 30"],
          env: { LONG: "x".repeat(TMUX_COMMAND_LIMIT) },
        }),
      ).rejects.toMatchObject({
        code: "failed",
        technical: expect.stringMatching(
          new RegExp(
            `^tmux \`new-session\` would be \\d+ bytes, over the ${TMUX_COMMAND_LIMIT} bytes a tmux command can carry, so DevHub did not send it$`,
            "u",
          ),
        ),
      });
      expect(
        test.tmuxArgvs().some((argv) => argv.includes("new-session")),
      ).toBe(false);
      expect(launchFiles(test.home)).toEqual([]);
    });

    /**
     * A profile's secret reaches the program as its variable, read by the
     * launch script from where the store keeps it, and nowhere on the way:
     * not in any tmux argv, not in the session's environment, not in a file
     * DevHub leaves.
     */
    it("gives an Agent its secrets from the store, in no argv and no session variable", async () => {
      const test = fixture("agentsecret", undefined, { counting: true });
      const value = "sk-test-DEVHUB-real-tmux-secret";
      const stored = join(test.home, "secrets", "slot.CURSOR_API_KEY");
      mkdirSync(join(test.home, "secrets"), { mode: 0o700 });
      writeFileSync(stored, value, { mode: 0o600 });
      const marker = join(test.home, "agent-secret.txt");
      const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab3";

      await launchAgent(
        test.runtime,
        {
          machine: THIS_MACHINE,
          agentId,
          workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
          root: test.home,
        },
        {
          file: "/bin/sh",
          args: ["-c", `${published('"$CURSOR_API_KEY"', marker)}; sleep 30`],
          env: {},
          secrets: { CURSOR_API_KEY: stored },
        },
      );
      expect(await paneWrote(marker)).toBe(value);
      for (const argv of test.tmuxArgvs())
        expect(argv.join("\0")).not.toContain(value);
      expect(
        sessionEnvironment(test.socket, PTY_SESSION, "CURSOR_API_KEY"),
      ).toBeUndefined();
      expect(launchFiles(test.home)).toEqual([]);
    });
  },
);
