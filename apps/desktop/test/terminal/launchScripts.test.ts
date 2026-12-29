/**
 * A PTY's command as the script its pane runs (`terminal/launchScripts.ts`).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, existsSync, chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { launchScriptText } from "../../src/main/terminal/launchScripts";
import { scratchHomes } from "./scratch";

const { home, remove } = scratchHomes("tmux-unit");
afterEach(remove);

describe("a session command with no arguments", () => {
  it("is a line for the pane's shell, as tmux runs one", () => {
    const exec = (command: Parameters<typeof launchScriptText>[0]) =>
      launchScriptText(command).split("\n").at(-2);
    expect(exec({ file: "x --flag", args: [], env: {} })).toBe(
      `exec "$SHELL" -c 'x --flag'`,
    );
    expect(exec({ file: "/bin/x", args: ["a b"], env: {} })).toBe(
      `exec '/bin/x' 'a b'`,
    );
  });
});

describe("a program DevHub starts in a PTY", () => {
  it("is not told it is in tmux: TMUX and TMUX_PANE are gone", () => {
    const directory = home();
    const script = join(directory, "launch");
    writeFileSync(
      script,
      launchScriptText({
        file: "/bin/sh",
        args: ["-c", 'printf "%s|%s" "${TMUX-unset}" "${TMUX_PANE-unset}"'],
        env: {},
      }),
      { mode: 0o600 },
    );
    const printed = execFileSync("/bin/sh", [script], {
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        TMUX: "/tmp/tmux-0/devhub,1,0",
        TMUX_PANE: "%3",
      },
    }).toString("utf8");
    expect(printed).toBe("unset|unset");
  });

  it("with no command is the person's shell, as a login shell", () => {
    expect(launchScriptText(undefined).split("\n").at(-2)).toBe(
      `exec "$SHELL" -l`,
    );
  });
});

describe("a launch script that cannot remove itself", () => {
  it("says so and stops, rather than run with its argv on disk", () => {
    const directory = home();
    const script = join(directory, "launch");
    const ran = join(directory, "ran");
    writeFileSync(
      script,
      launchScriptText({
        file: "/bin/sh",
        args: ["-c", `: > '${ran}'`],
        env: {},
      }),
      { mode: 0o600 },
    );
    // No `rm` on this PATH: the removal cannot happen.
    const answer = spawnSync("/bin/sh", [script], {
      env: { PATH: join(directory, "nothing") },
      encoding: "utf8",
    });
    expect(answer.status).not.toBe(0);
    expect(answer.stderr).toContain(
      `DevHub could not remove its launch script ${script}, so it did not start the command`,
    );
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a launch script with secrets", () => {
  const VALUE = "sk-test-DEVHUB-secret-value";

  /** The script for a command that prints `$KEY_VAR`, and where it printed. */
  function launch(path: string) {
    const directory = home();
    const script = join(directory, "launch");
    const out = join(directory, "out");
    const text = launchScriptText({
      file: "/bin/sh",
      args: ["-c", `printf '%s' "$KEY_VAR" > '${out}'`],
      env: {},
      secrets: { KEY_VAR: path },
    });
    writeFileSync(script, text, { mode: 0o600 });
    return { script, out, text };
  }

  function secretFile(mode: number): string {
    const path = join(home(), "slot.KEY_VAR");
    writeFileSync(path, VALUE, { mode });
    chmodSync(path, mode);
    return path;
  }

  it("reads one from its delivery file just before the program, deletes it, and holds only where it was", () => {
    const path = secretFile(0o600);
    const { script, out, text } = launch(path);
    expect(text).not.toContain(VALUE);
    expect(text).toContain(path);
    const answer = spawnSync("/bin/sh", [script], { encoding: "utf8" });
    expect(answer.stderr).toBe("");
    expect(answer.status).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(VALUE);
    expect(existsSync(script)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a file anyone else could read, deletes it, and never starts the program", () => {
    const path = secretFile(0o644);
    const { script, out } = launch(path);
    const answer = spawnSync("/bin/sh", [script], { encoding: "utf8" });
    expect(answer.status).not.toBe(0);
    expect(answer.stderr).toContain(
      `DevHub が KEY_VAR を渡すファイル ${path} を読めなかったため (ないか、このログインが持つ 0600 か 0400 のファイルではない)、コマンドを始めませんでした`,
    );
    expect(answer.stderr).not.toContain(VALUE);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  it("refuses a secret that is not there, or is empty", () => {
    const missing = join(home(), "absent.KEY_VAR");
    for (const path of [missing, secretFile(0o600)]) {
      if (path !== missing) writeFileSync(path, "");
      const { script, out } = launch(path);
      const answer = spawnSync("/bin/sh", [script], { encoding: "utf8" });
      expect(answer.status).not.toBe(0);
      expect(answer.stderr).toContain(
        `DevHub が KEY_VAR を渡すファイル ${path} を読めなかったため`,
      );
      expect(existsSync(out)).toBe(false);
    }
  });

  it("refuses a variable name a shell cannot export", () => {
    expect(() =>
      launchScriptText({
        file: "/bin/x",
        args: [],
        env: {},
        secrets: { "A;B": "/p" },
      }),
    ).toThrow("is not a name a shell can export");
  });
});
