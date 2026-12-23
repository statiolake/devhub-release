/**
 * The tmux server survives a control client that is set aside with output
 * queued for it: the bundled tmux, which carries upstream's fix
 * (`scripts/tmux-patches/608f3078-*.patch`, `scripts/build_tmux.py`).
 *
 * tmux 3.7c, as released, exits — "fatal: not enough data" — and takes every
 * session on it, which for DevHub is every terminal and every Agent on that
 * machine. Its `control_write_output` gives a control client it has stopped
 * writing to (exiting, suspended) none of a pane's new output and moves the
 * client's read offset past all of it, but leaves the blocks already queued
 * for the client in place. The next time the client's output can be written,
 * `control_write_pending` asks the pane for those blocks' bytes, which are no
 * longer there.
 *
 * DevHub met it through a client whose input closed (its pty host ended):
 * the client is then marked exiting, and the crash needs the pane to write
 * and the client's output to drain in the same turn of the server's loop,
 * before its exit check throws the queue away — a race, two runs in 150 under
 * load. A suspended client takes the same path with no exit check behind it,
 * so here each step is one the server has finished before the next begins:
 *
 * 1. a control client that never reads has a pane's output queued;
 * 2. it is suspended (`suspend-client`);
 * 3. the pane writes, and the server reads it (the marker is on screen);
 * 4. the client's output is read, so the server writes the queue out.
 *
 * Unpatched, the server is gone after step 4, every run; its log ends with
 * the fatal, which a failure here prints.
 */

import { needs } from "../../src/model/needs.testKit";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lacksTmux, TMUX, killTmuxServer } from "../tmuxSockets";

async function until(
  test: () => boolean,
  ms: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe(
  "a control client set aside with output queued for it",
  needs(lacksTmux),
  () => {
    const socket = `queue-${String(process.pid)}`;
    let directory = "";
    const clients: ChildProcess[] = [];

    afterEach(() => {
      for (const client of clients.splice(0)) client.kill("SIGKILL");
      killTmuxServer(socket);
      rmSync(directory, { recursive: true, force: true });
    });

    const tmux = (...args: string[]): string =>
      execFileSync(TMUX as string, ["-L", socket, "-f", "/dev/null", ...args], {
        encoding: "utf8",
        env: { ...process.env, LANG: "C.UTF-8" },
        // Where `-v` writes the server's log.
        cwd: directory,
        stdio: ["ignore", "pipe", "pipe"],
      });

    const alive = (): boolean => {
      try {
        tmux("has-session", "-t", "s");
        return true;
      } catch {
        return false;
      }
    };

    /** The server's log, but for its record of the pane's output. */
    const log = (): string =>
      readdirSync(directory)
        .filter((name) => name.startsWith("tmux-server-"))
        .map((name) =>
          readFileSync(join(directory, name), "utf8")
            .split("\n")
            .filter(
              (line) => !/^\S+ (?:input_|screen_write_|grid_)/u.test(line),
            )
            .slice(-30)
            .join("\n"),
        )
        .join("\n");

    const attach = (...flags: string[]): ChildProcess => {
      const client = spawn(
        TMUX as string,
        [
          "-L",
          socket,
          "-f",
          "/dev/null",
          "-C",
          "attach-session",
          "-t",
          "s",
          ...flags,
        ],
        {
          stdio: ["pipe", "pipe", "ignore"],
          env: { ...process.env, LANG: "C.UTF-8" },
        },
      );
      clients.push(client);
      return client;
    };

    /** Run `command` in the pane and wait until the server has read all it wrote. */
    const write = async (command: string, marker: string): Promise<void> => {
      tmux("send-keys", "-t", "s", `${command}; echo ${marker}`, "Enter");
      await until(
        () =>
          !alive() ||
          tmux("capture-pane", "-p", "-t", "s").split("\n").includes(marker),
        20_000,
        `the pane's ${marker}`,
      );
    };

    it("is given none of the pane's new output, and the server goes on", async () => {
      directory = mkdtempSync(join(tmpdir(), "devhub-queue-"));
      tmux("-v", "new-session", "-d", "-s", "s", "-x", "80", "-y", "24", "sh");

      // tmux stops reading a pane while every client on it is a control
      // client with output waiting; this one asks for none, so the pane is
      // read throughout, as a person's terminal would keep it.
      const reader = attach("-f", "no-output");
      reader.stdout?.resume();
      const victim = attach();
      victim.stdout?.pause();
      await until(
        () =>
          tmux("list-clients", "-F", "#{client_control_mode}")
            .split("\n")
            .filter((l) => l === "1").length === 2,
        10_000,
        "both control clients attached",
      );
      const name = tmux("list-clients", "-F", "#{client_pid} #{client_name}")
        .split("\n")
        .find((line) => line.startsWith(`${String(victim.pid)} `))
        ?.split(" ")[1];
      expect(name).toBeDefined();

      // 1. Far more than the client's pipe and tmux's buffer for it hold.
      await write("seq 1 40000", "queued-1");
      // 2.
      tmux("suspend-client", "-t", name as string);
      // 3.
      await write("seq 1 100", "written-2");
      expect(alive()).toBe(true);
      // 4. Read until the server has nothing more to write to the client.
      let read = 0;
      victim.stdout?.on("data", (chunk: Buffer) => {
        read += chunk.length;
      });
      victim.stdout?.resume();
      let last = -1;
      await until(
        () => {
          if (!alive()) return true;
          const quiet = read === last;
          last = read;
          return quiet && read > 0;
        },
        20_000,
        "the client's queue written out",
      );

      const survived = alive();
      expect(
        survived,
        survived ? "" : `the tmux server exited; the end of its log:\n${log()}`,
      ).toBe(true);
    });
  },
);
