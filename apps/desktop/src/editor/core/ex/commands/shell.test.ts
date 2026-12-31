import { ok, refused } from "../../../../model/result.js";
import { coded } from "../../../../model/vimErrors";
import type {
  ShellOutcome,
  ShellRequest,
} from "../../../../model/shellRequest";
import { describe, expect, it } from "vitest";
import type { ShellHost } from "../../context";
import { defineEx } from "../../registry";
import { said, vim, type Vim } from "../../vim.testKit";
import {
  expandShellBang,
  expandShellPercent,
  shell,
  readFromShell,
  readShellCommand,
  writeShellCommand,
  writeToShell,
} from "./shell";

class FakeShell implements ShellHost {
  cwd = "/ws";
  file: string | undefined = "/ws/src/a.ts";
  started: {
    requests: readonly ShellRequest[];
    done: (o: ShellOutcome) => void;
  }[] = [];
  cancelled = 0;
  fileOf(): string | undefined {
    return this.file;
  }
  start(
    requests: readonly ShellRequest[],
    done: (outcome: ShellOutcome) => void,
  ) {
    this.started.push({ requests, done });
    return {
      cancel: () => {
        this.cancelled++;
      },
    };
  }
  /** Answer the last start: each request gets the output. */
  answer(...outputs: (string | { output: string; code: number })[]): void {
    const job = this.started[this.started.length - 1];
    job.done(
      ok(
        outputs.map((o) => {
          const r = typeof o === "string" ? { output: o, code: 0 } : o;
          return { output: r.output, code: r.code, signal: null };
        }),
      ),
    );
  }
}

// `:r` and `:w` are `files.ts`'s: stand-ins that route to this file's helpers.
const read = defineEx({
  name: "read",
  title: "read",
  english: "test",
  abbreviation: "r",
  range: true,
  zero: true,
  bang: true,
  machine: true,
  args: "raw",
  run(ctx, command) {
    const cmd = readShellCommand(command);
    if (cmd === undefined) throw new Error("a file read");
    readFromShell(ctx, command, cmd);
  },
});
const write = defineEx({
  name: "write",
  title: "write",
  english: "test",
  abbreviation: "w",
  range: true,
  bang: true,
  machine: true,
  args: "raw",
  run(ctx, command) {
    const cmd = writeShellCommand(command);
    if (cmd === undefined) throw new Error("a file write");
    writeToShell(ctx, command, cmd);
  },
});

function shellVim(notation: string): { v: Vim; sh: FakeShell } {
  const v = vim(notation, { entries: [shell, read, write] });
  const sh = new FakeShell();
  Object.assign(v.services as object, { shell: sh });
  return { v, sh };
}

describe("expansion", () => {
  it("! is the previous command, \\! and \\% themselves", () => {
    expect(expandShellBang("make && !", "ls")).toEqual(ok("make && ls"));
    expect(expandShellBang("echo \\! \\%", undefined)).toEqual(
      ok("echo ! \\%"),
    );
    expect(expandShellBang("!", undefined)).toEqual(
      refused(coded("E34", "以前のシェルコマンドがありません")),
    );
  });

  it("% is the file, relative to the folder, with modifiers", () => {
    const ctx = { cwd: "/ws", current: "/ws/src/a.test.ts" };
    expect(
      expandShellPercent("wc -l % %:h %:t %:r %:e %:p %:p:h \\%", ctx),
    ).toMatchObject(
      ok({
        shown:
          "wc -l src/a.test.ts src a.test.ts src/a.test ts /ws/src/a.test.ts /ws/src %",
        paths: [
          "src/a.test.ts",
          "src",
          "a.test.ts",
          "src/a.test",
          "ts",
          "/ws/src/a.test.ts",
          "/ws/src",
        ],
      }),
    );
    expect(
      expandShellPercent("cat %", { cwd: "/ws", current: "/etc/hosts" }),
    ).toEqual(
      ok({
        cmd: 'cat "${devhub_path_1}"',
        shown: "cat /etc/hosts",
        paths: ["/etc/hosts"],
      }),
    );
    expect(
      expandShellPercent("ls %:h", { cwd: "/ws", current: "/ws/a.ts" }),
    ).toMatchObject(ok({ shown: "ls .", paths: ["."] }));
    // every modifier `:e` knows; `:~` too leaves a name `sh` can open
    expect(
      expandShellPercent("ls %:. %:~ %:p:. %:h:h", {
        cwd: "/ws",
        current: "/ws/src/a.ts",
      }),
    ).toMatchObject(ok({ paths: ["src/a.ts", "src/a.ts", "src/a.ts", "."] }));
    expect(expandShellPercent("ls \\%", { cwd: "/ws" })).toEqual(
      ok({
        cmd: "ls %",
        shown: "ls %",
      }),
    );
    // No program takes it for an option.
    expect(
      expandShellPercent("rm %", { cwd: "/ws", current: "/ws/-rf" }),
    ).toMatchObject(ok({ shown: "rm ./-rf", paths: ["./-rf"] }));
    expect(expandShellPercent("cat %", { cwd: "/ws" }).kind).toBe("refused");
  });

  it("% is one word in any quotes, whatever the file is called", () => {
    const expand = (cmd: string) =>
      expandShellPercent(cmd, { cwd: "/ws", current: "/ws/$(x) y.ts" });
    const one = "${devhub_path_1}";
    expect(expand("cat %.bak")).toEqual(
      ok({
        cmd: `cat "${one}".bak`,
        shown: "cat '$(x) y.ts'.bak",
        paths: ["$(x) y.ts"],
      }),
    );
    expect(expand('cat "a%"')).toMatchObject(ok({ cmd: `cat "a${one}"` }));
    expect(expand("cat 'a%'")).toMatchObject(ok({ cmd: `cat 'a'"${one}"''` }));
    expect(expand('echo "$(cat %)"')).toMatchObject(
      ok({
        cmd: `echo "$(cat "${one}")"`,
      }),
    );
    expect(expand("echo \\' %")).toMatchObject(
      ok({ cmd: `echo \\' "${one}"` }),
    );
  });
});

describe(":machine", () => {
  it("marks the requests of :!, a filter, :r ! and :w ! as the machine's", () => {
    const { v, sh } = shellVim("|b\na");
    v.keys(":machine !ls<CR>");
    expect(sh.started[0].requests).toEqual([{ command: "ls", machine: true }]);
    sh.answer("");
    v.keys(":machine %!sort<CR>");
    expect(sh.started[1].requests).toEqual([
      { command: "sort", stdin: "b\na\n", machine: true },
    ]);
    sh.answer("a\nb\n");
    v.keys(":machine r !date<CR>");
    expect(sh.started[2].requests).toEqual([
      { command: "date", machine: true },
    ]);
    sh.answer("");
    v.keys(":machine w !wc<CR>");
    expect(sh.started[3].requests[0]).toMatchObject({
      command: "wc",
      machine: true,
    });
    sh.answer("");
  });

  it("without it a request is the toolchain's, and `:machine` is refused before another command", () => {
    const { v, sh } = shellVim("|a");
    v.keys(":!ls<CR>");
    expect(sh.started[0].requests).toEqual([{ command: "ls" }]);
    sh.answer("");
    v.keys(":machine d<CR>");
    expect(said(v)).toBe(":machine はシェルコマンドだけを受け付けます");
    v.keys(":machine<CR>");
    expect(said(v)).toBe("引数が必要です");
    expect(sh.started).toHaveLength(1);
  });

  it("refuses :machine r file and :machine w file", () => {
    const { v, sh } = shellVim("|a");
    // the stand-ins above throw on a file; the real ones say the error
    expect(() => v.keys(":machine r file<CR>")).toThrow("a file read");
    expect(sh.started).toHaveLength(0);
  });
});

describe(":!cmd", () => {
  it("runs the command and shows its output in the `:!` output buffer", () => {
    const { v, sh } = shellVim("|a\nb");
    v.keys(":!echo hi<CR>");
    expect(sh.started[0].requests).toEqual([{ command: "echo hi" }]);
    expect(v.engine.waiting).toBe(true);
    sh.answer("hi\nthere\n");
    expect(v.engine.waiting).toBe(false);
    expect(said(v)).toBe(":!echo hi\nhi\nthere");
    v.is("|a\nb");
  });

  it("says it as the `:!` command's output", () => {
    const { v, sh } = shellVim("|a");
    v.keys(":!ls<CR>");
    sh.answer("x\n");
    expect(v.engine.message).toEqual({
      text: ":!ls\nx",
      error: false,
      output: ":!",
    });
  });

  it("shows the exit code", () => {
    const { v, sh } = shellVim("|a");
    v.keys(":!false<CR>");
    sh.answer({ output: "", code: 1 });
    expect(said(v)).toBe(":!false\nシェルが終了コード 1 で終わりました");
  });

  it(":!! runs the previous command, % is the file, | is part of it", () => {
    const { v, sh } = shellVim("|a");
    v.keys(":!ls %:t | wc<CR>");
    expect(sh.started[0].requests).toEqual([
      { command: 'ls "${devhub_path_1}" | wc', paths: ["a.ts"] },
    ]);
    sh.answer("");
    expect(said(v)).toMatch(/^:!ls a\.ts \| wc/u);
    v.keys(":!!<CR>");
    expect(sh.started[1].requests).toEqual([
      { command: 'ls "${devhub_path_1}" | wc', paths: ["a.ts"] },
    ]);
  });

  it("E34 without a previous command, E471 without one", () => {
    const { v, sh } = shellVim("|a");
    v.keys(":!!<CR>");
    expect(said(v)).toBe("以前のシェルコマンドがありません");
    v.keys(":!<CR>");
    expect(said(v)).toBe("引数が必要です");
    expect(sh.started).toHaveLength(0);
  });

  it("drops keys while it runs; CTRL-C cancels and changes nothing", () => {
    const { v, sh } = shellVim("|a\nb");
    v.keys(":%!sort<CR>");
    v.keys("dd");
    v.keys("<C-c>");
    expect(sh.cancelled).toBe(1);
    expect(v.engine.waiting).toBe(false);
    expect(said(v)).toBe("割込まれました");
    // the stopped command answers late: ignored
    sh.answer("b\na\n");
    v.is("|a\nb");
  });
});

describe("filter", () => {
  it("replaces the lines with the output, one undo step", () => {
    const { v, sh } = shellVim("|c\nb\na\nz");
    v.keys(":1,3!sort<CR>");
    expect(sh.started[0].requests).toEqual([
      { command: "sort", stdin: "c\nb\na\n" },
    ]);
    sh.answer("a\nb\nc\n");
    v.is("|a\nb\nc\nz");
    v.keys("u");
    v.is("|c\nb\na\nz");
  });

  it("the last lines, the whole buffer, empty output, no extra line", () => {
    let { v, sh } = shellVim("|a\nb\nc");
    v.keys(":2,3!cmd<CR>");
    sh.answer("x\ny\nz\n");
    v.is("a\n|x\ny\nz");
    ({ v, sh } = shellVim("|a\nb\nc"));
    v.keys(":%!cmd<CR>");
    sh.answer("");
    expect(v.buffer.getValue()).toBe("");
    ({ v, sh } = shellVim("|a\nb\nc"));
    v.keys(":2,3!cmd<CR>");
    sh.answer("");
    v.is("|a");
  });

  it("a failing command changes nothing", () => {
    const { v, sh } = shellVim("|b\na");
    v.keys(":%!nope<CR>");
    sh.answer({ output: "nope: not found\n", code: 127 });
    v.is("|b\na");
    expect(said(v)).toBe(
      ":!nope\nnope: not found\nシェルが終了コード 127 で終わりました",
    );
    expect(v.engine.lastFailed).toBe(true);
  });

  it("the text changing while it runs refuses the answer", () => {
    const { v, sh } = shellVim("|b\na");
    v.keys(":%!sort<CR>");
    v.buffer.pushEditOperations(
      v.engine.cursors,
      [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1,
          },
          text: "x",
        },
      ],
      () => v.engine.cursors,
    );
    sh.answer("a\nb\n");
    expect(v.buffer.getValue()).toBe("xb\na");
  });

  it("N cursors: each cursor's line is filtered by its own process", () => {
    const { v, sh } = shellVim("|a\nb\n|c");
    v.keys(":.!tr a-z A-Z<CR>");
    expect(sh.started[0].requests).toEqual([
      { command: "tr a-z A-Z", stdin: "a\n" },
      { command: "tr a-z A-Z", stdin: "c\n" },
    ]);
    sh.answer("A\n", "C\n");
    v.is("|A\nb\n|C");
  });
});

describe(":r !cmd", () => {
  it("puts the output below the line, `:r!cmd` too, `:0r` above all", () => {
    const { v, sh } = shellVim("|a\nb");
    v.keys(":r !echo x<CR>");
    sh.answer("x\ny\n");
    v.is("a\nx\n|y\nb");
    v.keys(":r!echo z<CR>");
    sh.answer("z\n");
    v.is("a\nx\ny\n|z\nb");
    v.keys(":0r !echo top<CR>");
    sh.answer("top\n");
    v.is("|top\na\nx\ny\nz\nb");
  });

  it("below the last line", () => {
    const { v, sh } = shellVim("a\n|b");
    v.keys(":r !x<CR>");
    sh.answer("1\n2\n");
    v.is("a\nb\n1\n|2");
  });

  it("N cursors: one process, inserted at each", () => {
    const { v, sh } = shellVim("|a\nb\n|c");
    v.keys(":r !x<CR>");
    expect(sh.started[0].requests).toHaveLength(1);
    sh.answer("1\n2\n");
    v.is("a\n1\n|2\nb\nc\n1\n|2");
  });
});

describe(":w !cmd", () => {
  it("sends the whole buffer or the range, shows the output", () => {
    const { v, sh } = shellVim("|a\nb\nc");
    v.keys(":w !wc<CR>");
    expect(sh.started[0].requests).toEqual([
      { command: "wc", stdin: "a\nb\nc\n" },
    ]);
    sh.answer("3\n");
    expect(said(v)).toBe(":!wc\n3");
    v.keys(":2,3w !wc<CR>");
    expect(sh.started[1].requests[0].stdin).toBe("b\nc\n");
    sh.answer("2\n");
    v.is("|a\nb\nc");
  });

  it(":w! file is no pipe", () => {
    expect(
      writeShellCommand({
        name: "w",
        bang: true,
        args: "!x",
        spans: undefined,
      }),
    ).toBe(undefined);
    expect(
      readShellCommand({
        name: "r",
        bang: false,
        args: "file",
        spans: undefined,
      }),
    ).toBe(undefined);
  });
});
