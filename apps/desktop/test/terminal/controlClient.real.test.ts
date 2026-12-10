import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { TMUX, killTmuxServer } from "../tmuxSockets";
import { LibGhosttyVt } from "../../src/main/ptyHost/vt/libghosttyVt";
import { hostKeyTrace } from "../../src/main/ptyHost/keyTrace";
import {
  ACK_STALL_MS,
  ControlClient,
  type ControlProcess,
  type ControlToPage,
} from "../../src/main/ptyHost/control/controlClient";
import { TEST_BASH } from "../../src/main/runtime/testBash";
import { paneTmuxScript } from "../../src/main/terminal/paneTools";
import type { PopupPty } from "../../src/main/ptyHost/control/popup";
import { printfEscaped } from "../../src/main/ptyHost/control/tmuxCommand";
import {
  applyControl,
  gridOf,
  newControlView,
  type ControlView,
} from "../../src/shell/terminal/control/paneGrids";
import { copySelectionSpans } from "../../src/ipc/terminalControl";

const WASM = fileURLToPath(
  new URL("../../vendor/libghostty-vt/ghostty-vt.wasm", import.meta.url),
);

let lib: LibGhosttyVt;
beforeAll(async () => {
  lib = await LibGhosttyVt.load(readFileSync(WASM));
});

/** The person's prefix, and bindings tmux does not draw for a control client. */
const CONF = join(mkdtempSync(join(tmpdir(), "devhub-control-")), "tmux.conf");
writeFileSync(
  CONF,
  [
    "unbind C-b",
    "set -g prefix C-q",
    "bind C-q send-prefix",
    'bind m display-popup -E "sleep 30"',
    'bind W confirm-before -p "kill? (y/n)" kill-session',
    "bind y copy-mode \\; send-keys -X cancel",
    "set -g mode-keys vi",
    "set -s set-clipboard on",
    "",
  ].join("\n"),
);

const sockets: string[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) killTmuxServer(socket);
});

function tmux(socket: string, ...args: string[]): string {
  return execFileSync(TMUX ?? "tmux", ["-L", socket, "-f", CONF, ...args], {
    encoding: "utf8",
    env: { ...process.env, LANG: "C.UTF-8" },
  });
}

function controlProcess(socket: string, session: string): ControlProcess {
  const child = spawn(
    TMUX ?? "tmux",
    ["-L", socket, "-f", "/dev/null", "-C", "attach-session", "-t", session],
    {
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, LANG: "C.UTF-8" },
    },
  );
  return {
    write: (text) => child.stdin.write(text),
    onData: (listener) =>
      child.stdout.on("data", (chunk: Buffer) =>
        listener(new Uint8Array(chunk)),
      ),
    onExit: (listener) =>
      child.on("exit", (code) => listener(code ?? undefined)),
    kill: () => child.kill(),
  };
}

/**
 * The page's view: the last layout and each pane's rows as text.
 *
 * It acks each pane frame once it has it, as the pane page does once it has
 * painted one (`ControlTerminalSurface`): the client keeps at most four
 * frames unacked in flight and posts none after that, so a page that never
 * acked saw the first four frames of a case and nothing more. A shell whose
 * output came in three frames rather than one, as it does on a loaded
 * machine, left the case no frame for the copy mode it then drew.
 */
function page() {
  let painter: ControlClient | undefined;
  const screens = new Map<number, string[]>();
  let layout: Extract<ControlToPage, { kind: "layout" }> | undefined;
  let ended: string | undefined;
  /** What tmux said, drawn along the terminal's bottom. */
  const notices: string[] = [];
  /** DevHub's own failures, which the page hands to main's notices. */
  const failures: string[] = [];
  let prompt: Extract<ControlToPage, { kind: "prompt" }> | undefined;
  let menu: Extract<ControlToPage, { kind: "menu" }> | undefined;
  let chooser: Extract<ControlToPage, { kind: "chooser" }> | undefined;
  let copy: Extract<ControlToPage, { kind: "copy-mode" }> | undefined;
  let closed: Extract<ControlToPage, { kind: "copy-mode-closed" }> | undefined;
  /** Every copy-mode state's `scroll`, in order. */
  const scrolls: number[] = [];
  const clipboard: string[] = [];
  /** Pane frames since the last copy-mode state: its rows come in the next. */
  let framesSinceCopy = 0;
  let numbers: Extract<ControlToPage, { kind: "display-panes" }> | undefined;
  /** Every `history` and `wheel-done`, in order. */
  const histories: Extract<ControlToPage, { kind: "history" }>[] = [];
  const wheelDone: number[] = [];
  const post = (message: ControlToPage) => {
    if (message.kind === "history") histories.push(message);
    else if (message.kind === "wheel-done") wheelDone.push(message.wheel);
    else if (message.kind === "layout") layout = message;
    else if (message.kind === "prompt") prompt = message;
    else if (message.kind === "prompt-closed") prompt = undefined;
    else if (message.kind === "menu") menu = message;
    else if (message.kind === "menu-closed") menu = undefined;
    else if (message.kind === "chooser") chooser = message;
    else if (message.kind === "copy-mode") {
      copy = message;
      scrolls.push(message.scroll);
      framesSinceCopy = 0;
    } else if (message.kind === "copy-mode-closed") {
      copy = undefined;
      closed = message;
    } else if (message.kind === "clipboard") clipboard.push(message.text);
    else if (message.kind === "chooser-closed") chooser = undefined;
    else if (message.kind === "display-panes") numbers = message;
    else if (message.kind === "display-panes-closed") numbers = undefined;
    else if (message.kind === "ended") ended = message.reason;
    else if (message.kind === "notice") notices.push(message.text);
    else if (message.kind === "failure") failures.push(message.summary);
    else if (message.kind === "pane") {
      const seq = message.seq;
      queueMicrotask(() => painter?.receive({ kind: "ack", seq }));
      framesSinceCopy += 1;
      const rows = screens.get(message.pane) ?? [];
      for (const row of message.frame.dirty)
        rows[row.y] = row.cells.join("").trimEnd();
      rows.length = message.frame.rows;
      screens.set(message.pane, rows);
    }
  };
  return {
    post,
    /** The client whose frames this page acks. */
    paints(client: ControlClient) {
      painter = client;
    },
    screens,
    notices,
    failures,
    get layout() {
      return layout;
    },
    get ended() {
      return ended;
    },
    get prompt() {
      return prompt;
    },
    get menu() {
      return menu;
    },
    get chooser() {
      return chooser;
    },
    get copy() {
      return copy;
    },
    get framesSinceCopy() {
      return framesSinceCopy;
    },
    clipboard,
    scrolls,
    histories,
    wheelDone,
    get closed() {
      return closed;
    },
    get numbers() {
      return numbers;
    },
  };
}

async function until<T>(
  what: string,
  check: () => T | undefined | false,
  ms = 5000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// A test waits on a real tmux in steps of up to 5 s each (`until`), so its own
// budget is longer: a step that times out says which, rather than the whole
// test being stopped first with nothing but "timed out".
describe.skipIf(TMUX === undefined)(
  "a tmux control client",
  { timeout: 20_000 },
  () => {
    it("shows the session's panes, takes keys, follows splits, resizes and detaches", async () => {
      const socket = `devhub-control-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "s1",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(
        socket,
        "send-keys",
        "-t",
        "s1",
        "PS1='$ '; clear; echo before-attach",
        "Enter",
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "s1"),
        vt: lib,
        cols: 100,
        rows: 30,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      // What was on screen before the client attached is read by capture-pane.
      const first = await until(
        "the first pane",
        () => view.layout?.panes[0]?.pane,
      );
      await until("the captured screen", () =>
        view.screens.get(first)?.some((row) => row === "before-attach"),
      );
      expect(view.layout).toMatchObject({ cols: 100, rows: 30, session: "s1" });

      // Keys go through the client's key tables; the echo comes back as output.
      client.receive({
        kind: "bytes",
        bytes: new TextEncoder().encode("echo 日本👍🏽\r"),
      });
      await until("the echo", () =>
        view.screens.get(first)?.some((row) => row === "日本👍🏽"),
      );

      // A split is a new pane, read and shown; both rectangles are tmux's.
      tmux(socket, "split-window", "-h", "-t", "s1", "sh");
      await until("two panes", () => view.layout?.panes.length === 2);
      const [left, right] = view.layout?.panes ?? [];
      expect(left.x).toBe(0);
      expect(right.x).toBe(left.width + 1);
      expect(left.width + 1 + right.width).toBe(100);

      // The client's size is the window's.
      client.receive({ kind: "resize", cols: 60, rows: 20 });
      await until(
        "the new size",
        () =>
          view.layout?.cols === 60 &&
          view.layout.panes.reduce((w, p) => w + p.width, 0) === 59,
      );

      // Prefix and a binding, through send-keys -K: C-q z zooms the pane.
      client.receive({ kind: "keys", keys: ["C-q", "z"] });
      await until(
        "the zoom",
        () => view.layout?.panes.length === 1 && view.layout.windows[0]?.zoomed,
      );

      client.stop();
      await until("the end", () => view.ended);
    });
    // A picture taller than its rectangle is drawn over the boundary and the
    // pane under it (project-items#51).
    it("keeps each pane's picture at its rectangle while the layout changes", async () => {
      const socket = `devhub-control-sizes-${String(process.pid)}`;
      sockets.push(socket);
      tmux(socket, "new-session", "-d", "-s", "s1", "sh");
      tmux(socket, "split-window", "-v", "-t", "s1", "sh");
      const view = page();
      const drawn = newControlView({
        foreground: 0,
        background: 0xffffff,
        selection: 0,
      } as Parameters<typeof newControlView>[0]);
      const client = new ControlClient({
        process: controlProcess(socket, "s1"),
        vt: lib,
        cols: 80,
        rows: 30,
        post: (message) => {
          applyControl(drawn, message);
          view.post(message);
        },
        ended: () => undefined,
      });
      view.paints(client);
      await until("two panes", () => view.layout?.panes.length === 2);
      const sizes = () =>
        view.layout?.panes.map((p) => {
          const grid = drawn.state.grids.get(gridOf(p.pane));
          return `${String(grid?.width)}x${String(grid?.height)}`;
        });
      const rectangles = () =>
        view.layout?.panes.map((p) => `${String(p.width)}x${String(p.height)}`);
      // tmux's own panes, as shown: only the zoomed one while zoomed.
      const tmuxPanes = () =>
        tmux(
          socket,
          "list-panes",
          "-t",
          "s1",
          "-F",
          "#{?#{||:#{!=:#{window_zoomed_flag},1},#{pane_active}},#{pane_width}x#{pane_height},}",
        )
          .split("\n")
          .filter((line) => line !== "");
      // Settled is the page's layout at tmux's panes and each picture at
      // its rectangle, however long a loaded machine takes to get there. A
      // layout that stops short of tmux's (a listing read before tmux's
      // last notice, taken over it) never gets there.
      const settled = async (what: string) => {
        try {
          await until(what, () => {
            const shown = JSON.stringify(rectangles());
            return (
              JSON.stringify(sizes()) === shown &&
              JSON.stringify(tmuxPanes()) === shown
            );
          });
        } catch {
          expect({ pictures: sizes(), tmux: tmuxPanes() }, what).toEqual({
            pictures: rectangles(),
            tmux: rectangles(),
          });
        }
      };

      // Resizes arriving while the panes are still being read again.
      for (let round = 0; round < 5; round += 1) {
        for (let rows = 30; rows > 18; rows -= 1) {
          client.receive({ kind: "resize", cols: 80, rows });
          await new Promise((resolve) => setTimeout(resolve, round));
        }
        await settled(`shrunk, round ${String(round)}`);
        client.receive({ kind: "resize", cols: 80, rows: 30 });
        await settled(`grown, round ${String(round)}`);
      }

      tmux(socket, "resize-pane", "-Z", "-t", "s1");
      await until("the zoom", () => view.layout?.panes.length === 1);
      await settled("zoomed");
      client.stop();
      await until("the end", () => view.ended);
    });

    it("reads a pane again when its size changes while it is being read", async () => {
      const socket = `devhub-control-reread-${String(process.pid)}`;
      sockets.push(socket);
      tmux(socket, "new-session", "-d", "-s", "s1", "sh");
      tmux(socket, "split-window", "-v", "-t", "s1", "sh");
      const view = page();
      const drawn = newControlView({
        foreground: 0,
        background: 0xffffff,
        selection: 0,
      } as Parameters<typeof newControlView>[0]);
      const child = controlProcess(socket, "s1");
      // The top pane shrinks between its size being read and its capture.
      let shrink = false;
      const client = new ControlClient({
        process: {
          ...child,
          write: (text) => {
            if (shrink && text.startsWith("capture-pane")) {
              shrink = false;
              tmux(socket, "resize-pane", "-t", "s1:0.0", "-y", "5");
            }
            child.write(text);
          },
        },
        vt: lib,
        cols: 80,
        rows: 30,
        post: (message) => {
          applyControl(drawn, message);
          view.post(message);
        },
        ended: () => undefined,
      });
      view.paints(client);
      await until("two panes", () => view.layout?.panes.length === 2);
      // Both panes read and drawn: the capture the shrink lands in is the
      // resize's own, not the attach's.
      await until("both panes drawn", () =>
        view.layout?.panes.every(
          (p) => drawn.state.grids.get(gridOf(p.pane))?.height === p.height,
        ),
      );

      shrink = true;
      tmux(socket, "resize-pane", "-t", "s1:0.0", "-y", "10");
      await until("the shrink", () => view.layout?.panes[0]?.height === 5);
      const top = view.layout?.panes[0]?.pane ?? -1;
      await until(
        "the pane read again at its new height",
        () => drawn.state.grids.get(gridOf(top))?.height === 5,
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    it("sends on to a page that stopped acknowledging, after ACK_STALL_MS", async () => {
      // A page that lost count of the frames (a reattach that kept the last
      // client's count) acknowledges none: the client must not wait on it
      // for ever, or the terminal shows nothing new while its keys still
      // reach tmux.
      const socket = `devhub-control-stall-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "s1",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(socket, "send-keys", "-t", "s1", "PS1='$ '; clear", "Enter");
      await new Promise((resolve) => setTimeout(resolve, 200));
      const view = page();
      const since = Date.now();
      const stalled = () =>
        hostKeyTrace
          .entries()
          .some(
            (e) => e.t >= since && e.text.includes("acknowledged no frame"),
          );
      // What reached the page before the client gave up waiting: however
      // slowly a loaded machine runs the echoes, that is the frames in
      // flight and no more.
      let held = 0;
      let shownWhileHeld = false;
      const client = new ControlClient({
        process: controlProcess(socket, "s1"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: (message) => {
          view.post(message);
          if (message.kind !== "pane" || stalled()) return;
          held += 1;
          if (view.screens.get(message.pane)?.includes("stall-8"))
            shownWhileHeld = true;
        },
        ended: () => undefined,
      });
      // `view.paints` is never called: nothing is acknowledged.
      const first = await until(
        "the first pane",
        () => view.layout?.panes[0]?.pane,
      );
      for (let i = 1; i <= 8; i++) {
        client.receive({
          kind: "bytes",
          bytes: new TextEncoder().encode(`echo stall-${String(i)}\r`),
        });
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await until(
        "the rows after the stall",
        () => view.screens.get(first)?.includes("stall-8"),
        ACK_STALL_MS + 5000,
      );
      // Held at the frames in flight until the stall was said; then sent on.
      expect(stalled()).toBe(true);
      expect(held).toBeLessThanOrEqual(4);
      expect(shownWhileHeld).toBe(false);
      client.stop();
    });

    it("asks a command-prompt and a confirm-before, and tmux runs the answer", async () => {
      const socket = `devhub-prompt-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "p",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(socket, "rename-window", "-t", "p", "before");
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "p"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      await until("the pane", () => view.layout?.panes[0]?.pane);
      // tmux's own `,`: the input is the window's name, expanded by tmux.
      client.receive({ kind: "keys", keys: ["C-q", ","] });
      const asked = await until("the prompt", () => view.prompt);
      expect(asked.input).toBe("before");
      expect(asked.prompt).toContain("rename-window");
      client.receive({
        kind: "keys",
        keys: ["C-u", "a", "#", "b", "Space", "%", "d", "Enter"],
      });
      await until("the rename", () =>
        view.layout?.windows[0]?.name === "a#b %d" ? true : undefined,
      );
      expect(view.prompt).toBeUndefined();
      // tmux kept it in its history, as typed.
      expect(tmux(socket, "show-prompt-history", "-T", "command")).toContain(
        "a#b %d",
      );
      // A confirm declined runs nothing; the keys are the pane's again.
      client.receive({ kind: "keys", keys: ["C-q", "W"] });
      expect((await until("the confirm", () => view.prompt)).prompt).toBe(
        "kill? (y/n) ",
      );
      client.receive({ kind: "keys", keys: ["n"] });
      await until("the confirm closed", () => view.prompt === undefined);
      // The bare `:` prompt runs what is typed.
      client.receive({ kind: "keys", keys: ["C-q", ":"] });
      await until("the command prompt", () => view.prompt?.prompt === ":");
      client.receive({
        kind: "bytes",
        bytes: new TextEncoder().encode("rename-window typed"),
      });
      client.receive({ kind: "keys", keys: ["Enter"] });
      await until("the typed command", () =>
        view.layout?.windows[0]?.name === "typed" ? true : undefined,
      );
      // An error is said, as tmux says it in the status line.
      client.receive({ kind: "keys", keys: ["C-q", ":"] });
      await until("the command prompt", () => view.prompt?.prompt === ":");
      client.receive({
        kind: "bytes",
        bytes: new TextEncoder().encode("no-such-command"),
      });
      client.receive({ kind: "keys", keys: ["Enter"] });
      await until("the error", () =>
        view.notices.find((n) => n.includes("no-such-command")),
      );
      expect(
        tmux(socket, "list-sessions", "-F", "#{session_name}").trim(),
      ).toBe("p");
      client.stop();
      await until("the end", () => view.ended);
    });

    it("draws a popup and a prompt a pane's shell asks for, and the shell waits as tmux would", async () => {
      const socket = `devhub-shell-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "h",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(socket, "rename-window", "-t", "h", "before");
      // A popup's pty, which the test ends.
      const ptys: { input: string; exit: (code?: number) => void }[] = [];
      const popup = (): PopupPty => {
        const pty = { input: "", exit: (_code?: number) => {} };
        ptys.push(pty);
        return {
          write: (bytes) => {
            pty.input += new TextDecoder().decode(bytes);
          },
          onData: () => {},
          onExit: (listener) => {
            pty.exit = listener;
          },
          kill: () => pty.exit(0),
        };
      };
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "h"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
        popup,
      });
      view.paints(client);
      const first = await until("the pane", () => view.layout?.panes[0]?.pane);
      // A pane's `tmux` (`paneTmuxScript`), run as the pane's shell runs it.
      const bin = mkdtempSync(join(tmpdir(), "devhub-pane-tmux-"));
      const shim = join(bin, "tmux");
      writeFileSync(shim, paneTmuxScript(TMUX ?? "tmux"), { mode: 0o755 });
      const socketPath = tmux(socket, "display", "-p", "#{socket_path}").trim();
      const run = (...args: string[]) => {
        const child = spawn("/bin/sh", [shim, ...args], {
          stdio: "ignore",
          env: {
            ...process.env,
            LANG: "C.UTF-8",
            TMUX: `${socketPath},0,0`,
            TMUX_PANE: `%${String(first)}`,
          },
        });
        let code: number | null | undefined;
        child.on("exit", (status) => {
          code = status;
        });
        return { exited: () => code };
      };

      // A popup: opened on the pane it was asked from, with its words as
      // they were; the shell waits until it has closed.
      const opened = run("display-popup", "-E", "echo 'it''s'; printf %s 50%");
      const pty = await until("the popup's pty", () => ptys[0]);
      expect(pty.input).toContain(printfEscaped("echo 'it''s'; printf %s 50%"));
      expect(pty.input).toContain(`%${String(first)}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(opened.exited()).toBeUndefined();
      pty.exit(0);
      expect(
        await until("the shell going on", () => opened.exited() ?? false),
      ).toBe(0);

      // A prompt: drawn, and what is typed is tmux's to run.
      const asked = run("command-prompt", "-p", "name:", "rename-window '%%'");
      expect((await until("the prompt", () => view.prompt)).prompt).toBe(
        "name: ",
      );
      await until("the shell going on", () => asked.exited() ?? false);
      client.receive({
        kind: "bytes",
        bytes: new TextEncoder().encode("from the shell"),
      });
      client.receive({ kind: "keys", keys: ["Enter"] });
      await until("the rename", () =>
        view.layout?.windows[0]?.name === "from the shell" ? true : undefined,
      );

      // Anything else is tmux's own.
      expect(
        await until("list-windows", () => {
          try {
            return execFileSync("/bin/sh", [shim, "list-windows", "-F", "#W"], {
              encoding: "utf8",
              env: { ...process.env, TMUX: `${socketPath},0,0` },
            }).trim();
          } catch {
            return undefined;
          }
        }),
      ).toBe("from the shell");
      client.stop();
      await until("the end", () => view.ended);
    });

    it("asks tmux's menus, by key and by a right-click, and runs the item as tmux would", async () => {
      const socket = `devhub-menu-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "m",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(socket, "split-window", "-t", "m", "sh");
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "m"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      await until("two panes", () => view.layout?.panes.length === 2);
      const [top, bottom] = view.layout?.panes ?? [];
      expect(bottom.active).toBe(true);
      // tmux's own `>`: the pane menu, its title expanded by tmux.
      client.receive({ kind: "keys", keys: ["C-q", ">"] });
      const menu = await until("the menu", () => view.menu);
      expect(menu.title).toBe(`1 (%${String(bottom.pane)})`);
      expect(menu.items.find((i) => i.key === "z")?.name).toBe("Zoom");
      client.receive({ kind: "keys", keys: ["Escape"] });
      await until("the menu closed", () => view.menu === undefined);
      // A right-click on the other pane: its menu, and its Zoom zooms it.
      client.receive({
        kind: "mouse",
        key: "MouseDown3Pane",
        pane: top.pane,
        x: 3,
        y: 2,
      });
      expect((await until("the pane's menu", () => view.menu)).title).toBe(
        `0 (%${String(top.pane)})`,
      );
      client.receive({ kind: "keys", keys: ["z"] });
      await until("the zoom", () =>
        view.layout?.windows[0]?.zoomed === true &&
        view.layout.panes[0]?.pane === top.pane
          ? true
          : undefined,
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    it("draws choose-tree and display-panes, and tmux runs the choice", async () => {
      const socket = `devhub-choose-${String(process.pid)}`;
      sockets.push(socket);
      // A pane's row names the program it runs, and a program called `sh`
      // is not named so everywhere: macOS's `/bin/sh` runs bash, which tmux
      // calls `bash`. `sleep` is `sleep` on every machine.
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "c",
        "-x",
        "80",
        "-y",
        "24",
        "sleep 600",
      );
      tmux(socket, "split-window", "-t", "c", "sleep 600");
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "c"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      await until("two panes", () => view.layout?.panes.length === 2);
      const [top] = view.layout?.panes ?? [];
      client.receive({ kind: "keys", keys: ["C-q", "w"] });
      const picker = await until("the picker", () => view.chooser);
      // The client's own pane, the second, is where the keys start.
      expect(picker.rows[picker.choice]?.text).toMatch(/^1: sleep\*/);
      client.receive({ kind: "keys", keys: ["Up", "Enter"] });
      await until("the first pane chosen", () =>
        view.layout?.panes.find((p) => p.active)?.pane === top.pane
          ? true
          : undefined,
      );
      expect(view.chooser).toBeUndefined();
      client.receive({ kind: "keys", keys: ["C-q", "q"] });
      expect(
        (await until("the numbers", () => view.numbers)).panes,
      ).toHaveLength(2);
      client.receive({ kind: "keys", keys: ["1"] });
      await until("the second pane chosen", () =>
        view.layout?.panes.find((p) => p.active)?.pane !== top.pane
          ? true
          : undefined,
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    it("draws copy mode as tmux keeps it, and a copy reaches the clipboard", async () => {
      const socket = `devhub-copy-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "y",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(
        socket,
        "send-keys",
        "-t",
        "y",
        "PS1='$ '; clear; seq 1 60",
        "Enter",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "y"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      await until("the output", () =>
        view.screens.get(pane)?.some((row) => row === "60"),
      );
      client.receive({ kind: "keys", keys: ["C-q", "["] });
      expect((await until("copy mode", () => view.copy)).badge).toMatch(
        /\[0\/\d+\]/,
      );
      // The person's copy-mode-vi table, as tmux runs it: up 30, select a line.
      // The mode's state is posted at once, the rows it shows in the next frame.
      client.receive({ kind: "keys", keys: ["3", "0", "k", "V"] });
      await until("the selection, drawn", () =>
        view.copy?.selection !== undefined &&
        view.copy.selection.start.y === view.copy.selection.end.y &&
        view.copy.scroll > 0 &&
        view.framesSinceCopy > 0
          ? true
          : undefined,
      );
      // The rows shown are the mode's: the line the cursor is on is in them.
      const copied = view.copy;
      const row =
        copied?.selection === undefined
          ? -1
          : copied.selection.start.y - (copied.history - copied.scroll);
      const text = view.screens.get(pane)?.[row];
      expect(Number(text)).toBeGreaterThan(0);
      client.receive({ kind: "keys", keys: ["Enter"] });
      await until("the clipboard", () =>
        view.clipboard.length > 0 ? true : undefined,
      );
      expect(view.clipboard[0]?.trim()).toBe(text);
      await until("copy mode closed", () => view.copy === undefined);
      client.stop();
      await until("the end", () => view.ended);
    });

    /**
     * A program's OSC 52 — a script's printf, Neovim's own
     * `vim.ui.clipboard.osc52` — reaches the clipboard: tmux makes a buffer of
     * it with set-clipboard on (DevHub's server's default, `bootstrapConfig`),
     * and the buffer is posted.
     */
    it("takes a program's OSC 52 to the clipboard", async () => {
      const socket = `devhub-osc52-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "o",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "o"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      await until("the pane", () => view.layout?.panes[0]?.pane);
      tmux(
        socket,
        "send-keys",
        "-t",
        "o",
        `printf '\\033]52;c;%s\\007' "$(printf 'from printf' | base64)"`,
        "Enter",
      );
      await until("printf's copy", () =>
        view.clipboard.includes("from printf") ? true : undefined,
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    /**
     * An editor's tmux clipboard provider (Vim's, Neovim's) pastes with
     * `tmux refresh-client -l && tmux save-buffer -`: the pane's tmux answers the first with the Mac's
     * clipboard (its `pbpaste`), as a terminal would.
     */
    it("answers a pane's refresh-client -l with the Mac's clipboard", async () => {
      const socket = `devhub-refresh-${String(process.pid)}`;
      sockets.push(socket);
      const bin = mkdtempSync(join(tmpdir(), "devhub-refresh-"));
      writeFileSync(join(bin, "pbpaste"), "#!/bin/sh\nprintf 'from the Mac'\n");
      chmodSync(join(bin, "pbpaste"), 0o755);
      writeFileSync(
        join(bin, "tmux"),
        paneTmuxScript(TMUX ?? "tmux", join(bin, "pbpaste")),
      );
      chmodSync(join(bin, "tmux"), 0o755);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "r",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "r"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      tmux(
        socket,
        "send-keys",
        "-t",
        "r",
        `PS1='$ '; clear; PATH=${bin}:$PATH; tmux refresh-client -l && sleep 0.05 && echo "[$(tmux save-buffer -)]"`,
        "Enter",
      );
      await until("the paste", () =>
        view.screens.get(pane)?.some((row) => row === "[from the Mac]"),
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    it("scrolls a shell's history from the first wheel tick, a line a tick", async () => {
      const socket = `devhub-wheel-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "w",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      // The usual wheel bindings: into copy mode by an if-shell arm aimed at
      // the mouse's pane, a line a turn in it.
      tmux(
        socket,
        "bind-key",
        "-T",
        "root",
        "WheelUpPane",
        "if",
        "-F",
        "-t",
        "=",
        "#{?pane_in_mode,1,#{alternate_on}}",
        "send-keys -M",
        "copy-mode -et=",
      );
      tmux(
        socket,
        "bind-key",
        "-T",
        "copy-mode-vi",
        "WheelUpPane",
        "send-keys",
        "-X",
        "-N",
        "1",
        "scroll-up",
      );
      tmux(
        socket,
        "send-keys",
        "-t",
        "w",
        "PS1='$ '; clear; seq 1 100",
        "Enter",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "w"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      await until("the output", () =>
        view.screens.get(pane)?.some((row) => row === "100"),
      );
      // The client has read the bindings (the prefix is said with them).
      await until("the bindings", () => view.layout?.prefixes.includes("C-q"));
      const wheel = () =>
        client.receive({ kind: "mouse", key: "WheelUpPane", pane, x: 5, y: 5 });
      // The tick that enters copy mode scrolls too.
      wheel();
      await until("a line up", () =>
        view.copy?.scroll === 1 ? true : undefined,
      );
      // Ticks that come while one is scrolled are each a line still.
      for (let i = 0; i < 5; i += 1) wheel();
      await until("six lines up", () =>
        view.copy?.scroll === 6 ? true : undefined,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(view.copy?.scroll).toBe(6);
      client.stop();
      await until("the end", () => view.ended);
    });

    /**
     * One wheel event's lines are one scroll: tmux is asked once for all
     * of them, so the page is told of one view and glides once. Sent a
     * message a line, the first line was scrolled on its own turn and the
     * rest merged after it; when the mode was read between the two, the
     * pane glided a line, all but stopped, and glided again.
     */
    it("scrolls a wheel event's lines in one turn, from the live screen and in the mode", async () => {
      const socket = `devhub-wheel-lines-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "w",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(
        socket,
        "bind-key",
        "-T",
        "root",
        "WheelUpPane",
        "if",
        "-F",
        "-t",
        "=",
        "#{?pane_in_mode,1,#{alternate_on}}",
        "send-keys -M",
        "copy-mode -et=",
      );
      for (const [key, way] of [
        ["WheelUpPane", "scroll-up"],
        ["WheelDownPane", "scroll-down"],
      ])
        tmux(
          socket,
          "bind-key",
          "-T",
          "copy-mode-vi",
          key,
          "send-keys",
          "-X",
          "-N",
          "1",
          way,
        );
      tmux(
        socket,
        "send-keys",
        "-t",
        "w",
        "PS1='$ '; clear; seq 1 100",
        "Enter",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "w"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      await until("the output", () =>
        view.screens.get(pane)?.some((row) => row === "100"),
      );
      await until("the bindings", () => view.layout?.prefixes.includes("C-q"));
      const wheel = (key: string, lines: number) =>
        client.receive({ kind: "mouse", key, pane, x: 5, y: 5, lines });
      // From the live screen: into copy mode (read at its foot, 0) and
      // eight lines up, never a view between.
      wheel("WheelUpPane", 8);
      await until("eight lines up", () =>
        view.copy?.scroll === 8 ? true : undefined,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(view.scrolls.filter((s) => s !== 0 && s !== 8)).toEqual([]);
      // In the mode: one event of five lines down, one of seven up.
      const before = view.scrolls.length;
      wheel("WheelDownPane", 5);
      await until("three", () => (view.copy?.scroll === 3 ? true : undefined));
      wheel("WheelUpPane", 7);
      await until("ten", () => (view.copy?.scroll === 10 ? true : undefined));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(
        view.scrolls.slice(before).filter((s) => s !== 3 && s !== 10),
      ).toEqual([]);
      // Output while the mode is open grows the live history, not the
      // mode's; leaving it says the live one, which the screen is at the
      // foot of.
      const frozen = view.copy?.history ?? -1;
      const tty = tmux(
        socket,
        "display",
        "-p",
        "-t",
        "w",
        "#{pane_tty}",
      ).trim();
      writeFileSync(tty, "a\nb\nc\nd\ne\n");
      const liveHistory = () =>
        Number(
          tmux(socket, "display", "-p", "-t", "w", "#{history_size}").trim(),
        );
      // tmux has taken the five lines into the live history.
      await until(
        "the output under the mode",
        () => liveHistory() === frozen + 5,
      );
      wheel("WheelDownPane", 12);
      const closed = await until("the mode closed", () => view.closed);
      expect(closed.history).toBe(liveHistory());
      expect(liveHistory()).toBe(frozen + 5);
      client.stop();
      await until("the end", () => view.ended);
    });

    it("sends the lines above a live screen and around copy mode's view, and says which wheel turns tmux has", async () => {
      const socket = `devhub-wheel-ahead-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "w",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(
        socket,
        "send-keys",
        "-t",
        "w",
        "PS1='$ '; clear; seq 1 200",
        "Enter",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "w"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      await until("the bindings", () => view.layout?.mouse?.wheel);
      // tmux's own wheel bindings: drawn ahead.
      expect(view.layout?.mouse?.wheel).toEqual({
        up: 5,
        down: 5,
        enter: true,
      });
      const text = (frame: { dirty: readonly { cells: string[] }[] }) =>
        frame.dirty.map((row) => row.cells.join("").trimEnd());
      const above = (size: number) =>
        tmux(
          socket,
          "capture-pane",
          "-p",
          "-t",
          "w",
          "-S",
          String(-size),
          "-E",
          "-1",
        )
          .split("\n")
          .slice(0, size);
      const history = () =>
        Number(
          tmux(socket, "display", "-p", "-t", "w", "#{history_size}").trim(),
        );
      // Once the screen stands still: two of its heights above it.
      const first = await until("the lines above", () =>
        view.histories.at(-1)?.lines === undefined
          ? undefined
          : view.histories.at(-1),
      );
      expect(first.history).toBe(history());
      expect(first.lines?.first).toBe(history() - 48);
      expect(text(first.lines?.frame ?? { dirty: [] })).toEqual(above(48));
      // Output that scrolls the screen: they are not above it now, and are
      // read again once it stands still.
      const count = view.histories.length;
      tmux(socket, "send-keys", "-t", "w", "seq 201 230", "Enter");
      const after = await until("the lines above again", () =>
        view.histories.length > count + 1 &&
        view.histories.at(-1)?.lines !== undefined
          ? view.histories.slice(count)
          : undefined,
      );
      expect(after[0]?.lines).toBe(undefined);
      expect(after.at(-1)?.history).toBe(history());
      // A turn the page numbered: copy mode's state says when tmux has it,
      // with the mode's lines around its view, and then wheel-done.
      client.receive({
        kind: "mouse",
        key: "WheelUpPane",
        pane,
        x: 5,
        y: 5,
        lines: 2,
        wheel: 1,
      });
      const copy = await until("the turn in copy mode", () =>
        view.copy?.wheel === 1 ? view.copy : undefined,
      );
      expect(copy.scroll).toBe(10);
      const top = copy.history - copy.scroll;
      expect(copy.lines?.first).toBe(top - 48);
      expect(text(copy.lines?.frame ?? { dirty: [] })).toEqual(
        tmux(
          socket,
          "capture-pane",
          "-M",
          "-p",
          "-t",
          "w",
          "-S",
          String(-copy.scroll - 48),
          "-E",
          String(23 - copy.scroll + 48),
        )
          .split("\n")
          .slice(0, 48 + 24 + 10),
      );
      await until("wheel-done", () => view.wheelDone.includes(1));
      // A turn of a binding that does not scroll: wheel-done says tmux is
      // done with it, where no copy-mode state will.
      tmux(socket, "send-keys", "-t", "w", "-X", "cancel");
      await until("the mode closed", () => view.closed);
      tmux(
        socket,
        "bind-key",
        "-T",
        "root",
        "WheelUpPane",
        "display-message",
        "hi",
      );
      client.receive({
        kind: "mouse",
        key: "WheelUpPane",
        pane,
        x: 5,
        y: 5,
        wheel: 2,
      });
      await until("wheel-done 2", () => view.wheelDone.includes(2));
      client.stop();
      await until("the end", () => view.ended);
    });

    it("scrolls copy mode by tmux's own wheel binding, `select-pane \\;` and all", async () => {
      const socket = `devhub-wheel-default-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "w",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      // tmux's defaults, untouched: copy mode's WheelUpPane is
      // `select-pane \; send-keys -X -N 5 scroll-up`, which list-keys writes
      // with the `\;` a string tmux parses would take as an argument.
      tmux(
        socket,
        "send-keys",
        "-t",
        "w",
        "PS1='$ '; clear; seq 1 100",
        "Enter",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "w"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      await until("the output", () =>
        view.screens.get(pane)?.some((row) => row === "100"),
      );
      await until("the bindings", () =>
        (view.layout?.prefixes.length ?? 0) > 0 ? true : undefined,
      );
      const wheel = () =>
        client.receive({ kind: "mouse", key: "WheelUpPane", pane, x: 5, y: 5 });
      wheel();
      await until("five lines up", () =>
        view.copy?.scroll === 5 ? true : undefined,
      );
      wheel();
      await until("ten lines up", () =>
        view.copy?.scroll === 10 ? true : undefined,
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    /**
     * Copy mode's selection stays on its text as the mode scrolls, whatever
     * the page has painted: the page here is the pane page's own view
     * (`paneGrids.ts`), and it holds its acks, as a busy page does, so the
     * states come while the frames of their views wait (four in flight, then
     * none until `ACK_STALL_MS`). After every message, each row the page
     * shows that is a line of the mode's history has exactly the cells
     * tmux's selection has on that line drawn selected.
     */
    it("keeps copy mode's selection on its text while it scrolls, the frames held", async () => {
      const socket = `devhub-copy-scroll-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "c",
        "-x",
        "40",
        "-y",
        "12",
        "sh",
      );
      tmux(
        socket,
        "send-keys",
        "-t",
        "c",
        "PS1='$ '; clear; seq 1 300",
        "Enter",
      );
      const view: ControlView = newControlView({
        foreground: 0xffffff,
        background: 0,
      });
      let layout: Extract<ControlToPage, { kind: "layout" }> | undefined;
      let copy: Extract<ControlToPage, { kind: "copy-mode" }> | undefined;
      let ended: string | undefined;
      let hold = false;
      const held: number[] = [];
      /** The mode's history, line by line (its frozen copy), once in it. */
      const lineOf = new Map<string, number>();
      const failures: string[] = [];
      let checked = 0;
      /** States checked against a picture of another view than theirs. */
      let againstOlder = 0;
      const check = () => {
        const pane = layout?.panes[0]?.pane;
        if (pane === undefined || copy === undefined || lineOf.size === 0)
          return;
        const grid = view.state.grids.get(gridOf(pane));
        const top = view.copyTops.get(pane);
        if (grid === undefined || top === undefined) return;
        if (top !== copy.history - copy.scroll) againstOlder += 1;
        checked += 1;
        for (let y = 0; y < grid.height; y++) {
          const cells = grid.chars.slice(y * grid.width, (y + 1) * grid.width);
          const line = lineOf.get(cells.join("").trimEnd());
          if (line === undefined) continue;
          const want = new Set<number>();
          if (copy.selection !== undefined)
            for (const span of copySelectionSpans(
              copy.selection,
              line,
              1,
              grid.width,
            ))
              for (let x = span.x0; x <= span.x1; x++) want.add(x);
          const drawn = new Set<number>();
          for (let x = 0; x < grid.width; x++)
            if (
              view.state.hl.get(grid.hls[y * grid.width + x])?.background ===
              view.selection
            )
              drawn.add(x);
          const a = [...want].sort((p, q) => p - q).join(",");
          const b = [...drawn].sort((p, q) => p - q).join(",");
          if (a !== b)
            failures.push(
              `row ${String(y)} (${cells.join("").trimEnd()}): drawn [${b}], tmux's [${a}] (picture ${String(top)}, state ${String(copy.history - copy.scroll)})`,
            );
        }
      };
      const post = (message: ControlToPage) => {
        applyControl(view, message);
        if (message.kind === "layout") layout = message;
        else if (message.kind === "copy-mode") copy = message;
        else if (message.kind === "copy-mode-closed") copy = undefined;
        else if (message.kind === "ended") ended = message.reason;
        else if (message.kind === "pane") {
          const seq = message.seq;
          if (hold) held.push(seq);
          else queueMicrotask(() => client.receive({ kind: "ack", seq }));
        }
        check();
      };
      const client = new ControlClient({
        process: controlProcess(socket, "c"),
        vt: lib,
        cols: 40,
        rows: 12,
        post,
        ended: () => undefined,
      });
      const pane = await until("the pane", () => layout?.panes[0]?.pane);
      await until("the bindings", () => layout?.prefixes.includes("C-q"));
      await until("the output", () => {
        const grid = view.state.grids.get(gridOf(pane));
        return grid?.chars.slice(0, 40).join("").trim() !== "" &&
          grid?.chars.join("").includes("300")
          ? true
          : undefined;
      });
      client.receive({ kind: "keys", keys: ["C-q", "["] });
      await until("copy mode", () => copy);
      // The mode's frozen copy, whole: line `n` of it is history line `n`.
      tmux(socket, "capture-pane", "-M", "-p", "-t", "c", "-S", "-", "-E", "-")
        .split("\n")
        .forEach((text, n) => {
          const t = text.trimEnd();
          // Only lines that say which they are: the numbers, once each.
          if (/^\d+$/.test(t)) lineOf.set(t, n);
        });
      const settle = () => new Promise((resolve) => setTimeout(resolve, 120));
      const keys = async (...k: string[]) => {
        client.receive({ kind: "keys", keys: k });
        await settle();
      };
      // Up 20, a line selection, two lines more: three lines selected.
      await keys("2", "0", "k", "V", "k", "k");
      await until("the selection", () =>
        copy?.selection !== undefined &&
        Math.abs(copy.selection.start.y - copy.selection.end.y) === 2
          ? true
          : undefined,
      );
      // (a) The frames held from here: C-y, C-e, C-u, C-d, and the wheel.
      hold = true;
      for (const k of ["C-y", "C-y", "C-y", "C-e", "C-u", "C-y", "C-d", "C-e"])
        await keys(k);
      const wheel = async (key: string) => {
        client.receive({ kind: "mouse", key, pane, x: 3, y: 3 });
        await settle();
      };
      for (const key of ["WheelUpPane", "WheelUpPane", "WheelDownPane"])
        await wheel(key);
      // (d) Output while the mode is open: the history grows under it.
      const tty = tmux(
        socket,
        "display",
        "-p",
        "-t",
        "c",
        "#{pane_tty}",
      ).trim();
      writeFileSync(tty, "1001\n1002\n1003\n");
      await settle();
      await keys("C-y", "C-e");
      // (c) A drag of tmux's from a cell, held past the top: a line every
      // 50 ms, the selection growing with the view.
      client.receive({
        kind: "mouse",
        key: "MouseDrag1Pane",
        pane,
        x: 4,
        y: 6,
        from: { x: 4, y: 6 },
      });
      await settle();
      for (let i = 0; i < 8; i += 1) {
        client.receive({
          kind: "mouse",
          key: "MouseDrag1Pane",
          pane,
          x: 4,
          y: 0,
          edge: "up",
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await settle();
      // The page catches up: every frame acknowledged, the last view drawn.
      hold = false;
      for (const seq of held.splice(0)) client.receive({ kind: "ack", seq });
      await until("the last view", () =>
        copy !== undefined &&
        view.copyTops.get(pane) === copy.history - copy.scroll
          ? true
          : undefined,
      );
      check();
      expect(failures).toEqual([]);
      expect(checked).toBeGreaterThan(10);
      // The case it is about: states drawn before their view's picture.
      expect(againstOlder).toBeGreaterThan(0);
      client.stop();
      await until("the end", () => ended);
    }, 30000);

    it("says a new window is current only with its place among the windows", async () => {
      const socket = `devhub-neww-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "n",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      const layouts: Extract<ControlToPage, { kind: "layout" }>[] = [];
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "n"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: (message) => {
          if (message.kind === "layout") layouts.push(message);
          view.post(message);
        },
        ended: () => undefined,
      });
      view.paints(client);
      const home = await until("the window", () => view.layout?.window);
      // Before the current one (renumbering it), then after it.
      tmux(socket, "new-window", "-b", "-t", "n:", "sh");
      const left = await until("the new window", () =>
        view.layout !== undefined && view.layout.window !== home
          ? view.layout.window
          : undefined,
      );
      tmux(socket, "select-window", "-t", `@${String(home)}`);
      await until("back", () => view.layout?.window === home || undefined);
      tmux(socket, "new-window", "-a", "-t", `@${String(home)}`, "sh");
      const right = await until("the other new window", () =>
        view.layout !== undefined &&
        view.layout.window !== home &&
        view.layout.window !== left
          ? view.layout.window
          : undefined,
      );
      for (const layout of layouts)
        expect(layout.windows.map((w) => w.id)).toContain(layout.window);
      expect(view.layout?.windows.map((w) => w.id)).toEqual([
        left,
        home,
        right,
      ]);
      client.stop();
      await until("the end", () => view.ended);
    });

    it("refuses the bindings that would wait on it, and is never held by them", async () => {
      const socket = `devhub-guard-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "g",
        "-x",
        "80",
        "-y",
        "24",
        "sh",
      );
      tmux(socket, "send-keys", "-t", "g", "PS1='$ '; clear", "Enter");
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "g"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      // A buffer chooser is said, not run, and so is a popup with no pty to
      // run it in (`ControlClientOptions.popup`): the client answers on.
      // DevHub's own failures, not tmux's words: main's notices say them.
      client.receive({ kind: "keys", keys: ["C-q", "m", "C-q", "="] });
      await until("two failures", () => view.failures.length === 2);
      expect(view.failures[0]).toContain("display-popup");
      expect(view.failures[1]).toContain("choose-buffer");
      expect(view.notices).toEqual([]);
      client.receive({
        kind: "bytes",
        bytes: new TextEncoder().encode("echo still-here\r"),
      });
      await until("the client still answering", () =>
        view.screens.get(pane)?.some((row) => row === "still-here"),
      );
      // A binding that enters copy mode and leaves it is left alone.
      client.receive({ kind: "keys", keys: ["C-q", "y"] });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(view.failures).toHaveLength(2);
      expect(view.notices).toEqual([]);
      client.stop();
      await until("the end", () => view.ended);
    });

    // The page names a typed character as its key (`controlKeys.ts`), and
    // each is a word of `send-keys -K -- <key>`. tmux's parser expands `$NAME`
    // in an unquoted word and refuses a lone `$`, so `$` (and `M-$`, Option as
    // Meta) never reached the pane; the shell's other specials are read by the
    // same parser.
    it("types $ and the shell's other special characters as keys", async () => {
      const socket = `devhub-specials-${String(process.pid)}`;
      sockets.push(socket);
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "k",
        "-x",
        "80",
        "-y",
        "24",
        "cat",
      );
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "k"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      const pane = await until("the pane", () => view.layout?.panes[0]?.pane);
      const typed = "$ `\"'\\#{};~%$HOME ${HOME} a$b";
      // One keydown, one message, a moment apart, as a person types: each
      // key its own command line, which a `$` ended — where tmux refused it
      // (queued together, the next key's ` ; ` hid it).
      const key = async (name: string) => {
        client.receive({ kind: "keys", keys: [name] });
        await new Promise((resolve) => setTimeout(resolve, 25));
      };
      for (const name of [...typed, "Enter"]) await key(name);
      // The tty's echo, then cat's copy: the line twice, exactly as typed.
      await until(
        "the characters as typed",
        () =>
          view.screens.get(pane)?.filter((row) => row === typed).length === 2,
      );
      // Option as Meta: ESC then `$`, which the tty echoes as `^[$`.
      await key("M-$");
      await key("Enter");
      await until("M-$", () =>
        view.screens.get(pane)?.some((row) => row === "^[$"),
      );
      client.stop();
      await until("the end", () => view.ended);
    });

    // A TUI (Vim's, Neovim's) asks for modifyOtherKeys (`CSI > 4 ; 2 m`),
    // and tmux drops an unmodified key it gets with `send-keys -K` while
    // that is on and `extended-keys` is (the person's tmux.conf): only C-c
    // and the like got through, so a TUI in a pane took no keys
    // (`KeyRoute.pane`).
    it("gives a TUI that asks for modifyOtherKeys its keys with extended-keys on", async () => {
      const socket = `devhub-tui-${String(process.pid)}`;
      sockets.push(socket);
      const dir = mkdtempSync(join(tmpdir(), "devhub-tui-"));
      const file = join(dir, "got");
      writeFileSync(file, "");
      // A TUI's start: the alternate screen and modifyOtherKeys, raw input.
      // It stays after its three keys: a pane that ended would take the
      // session and the server with it, and the client's detach would
      // write to a pipe nobody reads.
      const program = `printf '\\033[?1049h\\033[>4;2m'; stty raw -echo; dd bs=1 count=3 of='${file}' 2>/dev/null; exec sleep 60`;
      tmux(
        socket,
        "new-session",
        "-d",
        "-s",
        "t",
        "-x",
        "80",
        "-y",
        "24",
        program,
      );
      tmux(socket, "set-option", "-s", "extended-keys", "on");
      tmux(socket, "set-option", "-s", "extended-keys-format", "csi-u");
      const view = page();
      const client = new ControlClient({
        process: controlProcess(socket, "t"),
        vt: lib,
        cols: 80,
        rows: 24,
        post: view.post,
        ended: () => undefined,
      });
      view.paints(client);
      await until("the pane", () => view.layout?.panes[0]?.pane);
      await until(
        "the TUI",
        () =>
          tmux(
            socket,
            "display-message",
            "-p",
            "-t",
            "t",
            "#{alternate_on}",
          ) === "1\n",
      );
      client.receive({ kind: "keys", keys: ["h", "i", "!"] });
      await until("the keys typed", () =>
        readFileSync(file, "utf8") === "hi!" ? true : undefined,
      );
      client.stop();
      await until("the end", () => view.ended);
    }, 20000);

    describe("a paste, as a terminal pastes (paste-buffer -p -d)", () => {
      /** A pane whose program writes what it reads to a file; `bracketed` asks for 2004. */
      async function catPane(name: string, bracketed: boolean) {
        const socket = `devhub-paste-${name}-${String(process.pid)}`;
        sockets.push(socket);
        const dir = mkdtempSync(join(tmpdir(), "devhub-paste-"));
        const file = join(dir, "got");
        writeFileSync(file, "");
        const program = `stty raw -echo; ${bracketed ? "printf '\\033[?2004h'; " : ""}exec cat > '${file}'`;
        tmux(
          socket,
          "new-session",
          "-d",
          "-s",
          "p",
          "-x",
          "80",
          "-y",
          "24",
          program,
        );
        const view = page();
        const client = new ControlClient({
          process: controlProcess(socket, "p"),
          vt: lib,
          cols: 80,
          rows: 24,
          post: view.post,
          ended: () => undefined,
        });
        view.paints(client);
        await until("the pane", () => view.layout?.panes[0]?.pane);
        // The program has asked for bracketed paste (or not) before the
        // paste: it is `cat` once it has.
        await until(
          "the program",
          () =>
            tmux(
              socket,
              "display-message",
              "-p",
              "-t",
              "p",
              "#{pane_current_command}",
            ) === "cat\n",
        );
        const got = () => readFileSync(file, "latin1");
        return { socket, client, view, got };
      }

      it("is bracketed for a program that asked (DECSET 2004), line feeds as CRs, the buffer gone after", async () => {
        const { socket, client, got } = await catPane("on", true);
        client.receive({ kind: "paste", text: "echo one\necho two\r\n\tlast" });
        // A key typed after the paste reaches the pane after it.
        client.receive({ kind: "bytes", bytes: new TextEncoder().encode("Z") });
        await until("the paste", () => got().endsWith("Z"));
        expect(got()).toBe("\x1b[200~echo one\recho two\r\tlast\x1b[201~Z");
        expect(tmux(socket, "list-buffers")).toBe("");
        client.stop();
      });

      it("is plain text for a program that did not ask", async () => {
        const { socket, client, got } = await catPane("off", false);
        client.receive({ kind: "paste", text: 'a\nb $HOME "q" \\ \x1b[A' });
        await until("the paste", () => got().endsWith("[A"));
        // tmux (3.5 on) shows a pasted control character as `^X`, tab and
        // line breaks aside: a pasted ESC drives nothing, nor ends a bracket.
        expect(got()).toBe('a\rb $HOME "q" \\ ^[[A');
        expect(tmux(socket, "list-buffers")).toBe("");
        client.stop();
      });

      it("takes 1 MB in chunks without stalling the client, in one bracket", async () => {
        const { socket, client, view, got } = await catPane("large", true);
        const line = "0123456789".repeat(10);
        const text = Array.from({ length: 10_000 }, () => line).join("\n");
        const started = Date.now();
        client.receive({ kind: "paste", text });
        // The client answers the page meanwhile: a resize is still drawn.
        client.receive({ kind: "resize", cols: 70, rows: 20 });
        await until("the resize", () => view.layout?.cols === 70, 10_000);
        await until("the paste", () => got().endsWith("\x1b[201~"), 15_000);
        expect(Date.now() - started).toBeLessThan(15_000);
        const body = got();
        expect(body.startsWith("\x1b[200~")).toBe(true);
        expect(body.split("\x1b[200~").length).toBe(2);
        expect(body.slice(6, -6)).toBe(text.replace(/\n/g, "\r"));
        expect(tmux(socket, "list-buffers")).toBe("");
        client.stop();
      }, 30_000);

      it.skipIf(TEST_BASH === undefined)(
        "does not run a shell's lines early when it brackets pastes",
        async () => {
          const socket = `devhub-paste-bash-${String(process.pid)}`;
          sockets.push(socket);
          tmux(
            socket,
            "new-session",
            "-d",
            "-s",
            "b",
            "-x",
            "80",
            "-y",
            "24",
            `'${TEST_BASH ?? ""}' --norc --noprofile -i`,
          );
          tmux(
            socket,
            "send-keys",
            "-t",
            "b",
            "PS1='$ '; bind 'set enable-bracketed-paste on'; clear",
            "Enter",
          );
          await new Promise((resolve) => setTimeout(resolve, 300));
          const view = page();
          const client = new ControlClient({
            process: controlProcess(socket, "b"),
            vt: lib,
            cols: 80,
            rows: 24,
            post: view.post,
            ended: () => undefined,
          });
          view.paints(client);
          const pane = await until(
            "the pane",
            () => view.layout?.panes[0]?.pane,
          );
          await until("the prompt", () => view.screens.get(pane)?.[0] === "$");
          client.receive({
            kind: "paste",
            text: "echo run-$((1+1))\necho run-$((2+2))\n",
          });
          await until("the pasted lines", () =>
            view.screens
              .get(pane)
              ?.some((row) => row.includes("echo run-$((2+2))")),
          );
          await new Promise((resolve) => setTimeout(resolve, 300));
          const rows = () => view.screens.get(pane) ?? [];
          expect(rows().some((row) => row === "run-2" || row === "run-4")).toBe(
            false,
          );
          // Return runs them, both.
          client.receive({ kind: "keys", keys: ["Enter"] });
          await until(
            "both lines run",
            () => rows().includes("run-2") && rows().includes("run-4"),
          );
          client.stop();
        },
      );

      it("goes to each pane of a window with synchronize-panes, as typing does", async () => {
        const { socket, client, view, got } = await catPane("sync", false);
        const other = join(mkdtempSync(join(tmpdir(), "devhub-paste-")), "got");
        writeFileSync(other, "");
        tmux(
          socket,
          "split-window",
          "-t",
          "p",
          `stty raw -echo; exec cat > '${other}'`,
        );
        tmux(socket, "set", "-w", "-t", "p", "synchronize-panes", "on");
        await until("two panes", () => view.layout?.panes.length === 2);
        // The new pane is raw once it runs `cat`: pasted into while still
        // cooked, its CR came out a line feed.
        await until(
          "both programs",
          () =>
            tmux(
              socket,
              "list-panes",
              "-t",
              "p",
              "-F",
              "#{pane_current_command}",
            ) === "cat\ncat\n",
        );
        await until("both synchronized", () =>
          view.layout?.panes.every((pane) => pane.synchronized),
        );
        client.receive({ kind: "paste", text: "x\ny" });
        await until(
          "both pastes",
          () => got() === "x\ry" && readFileSync(other, "latin1") === "x\ry",
        );
        expect(tmux(socket, "list-buffers")).toBe("");
        client.stop();
      });

      it("goes to a tmux prompt open over a bracketing pane as its text", async () => {
        const { client, view } = await catPane("prompt", true);
        client.receive({ kind: "keys", keys: ["C-q", ":"] });
        await until("the command prompt", () => view.prompt?.prompt === ":");
        client.receive({
          kind: "paste",
          text: "rename-window pasted\nsecond line",
        });
        client.receive({ kind: "keys", keys: ["Enter"] });
        await until(
          "the rename",
          () => view.layout?.windows[0]?.name === "pasted",
        );
        client.stop();
      });
    });
  },
);
