/**
 * The Editor's large-files bench (`docs/editor.md` "Large files"): what the
 * page costs on big files, timed in DevHub's own Electron on the page as it
 * ships. It measures and prints; it asserts nothing but that each step did
 * what it says (a step that did not is reported as failed, not timed).
 *
 * Main is the editor test's (`editor-under-electron.mjs`) as far as the page
 * needs, but its files are main's own `EditorFiles` (`main/editorHost/files.ts`)
 * on the local runtime and on a fake ssh (an `ssh` that runs the command
 * here, as `files.test.ts` has it), and its hot exit main's own
 * `EditorHotExit`, so a read, a write and a backup are the real ones.
 *
 * Files: 1, 10 and 50 MB of TypeScript, a million short lines, and a few
 * lines of several MB each. Each step is timed from the call to the frame
 * after it (`requestAnimationFrame`, then a task), so a step's paint is in it.
 */

import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { channelsOf } from "../harness/channels.mjs";

const require = createRequire(import.meta.url);
const { app, BrowserWindow, ipcMain, protocol } = require("electron");

const OUT = new URL("../../out/test-editor-bench/", import.meta.url);
const PAGE = new URL("../../out/test-editor/page/", import.meta.url);
const mod = (path) => import(new URL(`main-out/${path}`, OUT).href);
const { registerShellPageProtocol, SHELL_ORIGIN } = await mod(
  "main/shell/shellPageProtocol.js",
);
const { PROJECTION_CALLS } = await mod("ipc/appShell.js");
const { CONTEXT_MENU_CALLS } = await mod("ipc/contextMenu.js");
const { CLIPBOARD_CALLS } = await mod("ipc/clipboard.js");
const { PANE_CALLS } = await mod("ipc/panes.js");
const { WINDOW_CALLS } = await mod("ipc/window.js");
const { EDITOR_CALLS, EDITORS_CALLS } = await mod("ipc/editor.js");
const { EDITOR_FILE_CALLS } = await mod("ipc/editorFiles.js");
const { EDITOR_GIT_CALLS } = await mod("ipc/editorGit.js");
const { EDITOR_HOST_CALLS, EXTENSION_HOST_PORT_CHANNEL } = await mod(
  "ipc/extensionHostPages.js",
);
const { COMMAND_LINE_CALLS, COMMAND_RUN_CALLS } =
  await mod("ipc/commandLine.js");
const { editorTheme } = await mod("model/themes/monacoTheme.js");
const { DEVHUB_THEMES } = await mod("model/themes/devhubThemes.js");
const { editorKeybindingsWire, MainKeymap } = await mod("model/keybindings.js");
const { hostPlatform } = await mod("model/keyNotation.js");
const { EditorFiles } = await mod("main/editorHost/files.js");
const hotExitModule = await mod("main/editorHost/hotExit.js");
const { LocalRuntime } = await mod("main/runtime/local.js");
const { establishChildEnvironment } = await mod(
  "main/shell/loginEnvironment.js",
);
// As the app's start does, before anything starts a program: this process's own.
establishChildEnvironment({ kind: "disabled" });
const { SshRuntime } = await mod("main/runtime/ssh.js");
const { deliveredDirectory } = await mod("main/runtime/machineHome.js");
const { FAKE_SSH, FAKE_SSH_VERSION } = await mod(
  "main/runtime/fakeSsh.fixture.js",
);
const { answerTheTree } = await import(
  new URL("tree.mjs", import.meta.url).href
);

const scratch = process.env.BENCH_SCRATCH;
if (!scratch) throw new Error("run this through run-bench-large.sh");
app.setPath("userData", join(scratch, "profile"));
// A step that runs away fails on its own heap rather than the machine's.
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=4096");
/** Each line as it comes (`BENCH_LOG`), besides stdout. */
const log = (line) => {
  console.log(line);
  if (process.env.BENCH_LOG) appendFileSync(process.env.BENCH_LOG, `${line}\n`);
};
/** How long one step may take before the page is dropped (its file's other steps are skipped). */
const STEP_MS = 180_000;
app.on("window-all-closed", () => undefined);
protocol.registerSchemesAsPrivileged([
  {
    scheme: "devhub-app",
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
      corsEnabled: true,
      codeCache: true,
    },
  },
]);
const abort = (error) => {
  log(`bench failed: ${String(error?.stack ?? error)}`);
  app.exit(1);
};
process.on("unhandledRejection", abort);
process.on("uncaughtException", abort);
setTimeout(
  () => abort(new Error("the bench took over 30 minutes")),
  1_800_000,
).unref();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 120_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

/** The page places' tables, DevHub's defaults on this platform. */
const PLACES = editorKeybindingsWire(
  [],
  new MainKeymap([], hostPlatform()),
).places;

// ---- the files --------------------------------------------------------------

const WORK = join(scratch, "work");
mkdirSync(WORK, { recursive: true });

/** Lines of TypeScript that fold by indentation, with `needle` every 1000th block. */
function typescript(bytes) {
  const out = [];
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const block = [
      `export function step${String(i)}(input: number): number {`,
      `  const a = input * ${String(i % 97)};`,
      `  if (a > 10) {`,
      `    return a - ${i % 1000 === 500 ? "needle" : "1"};`,
      `  }`,
      `  return a;`,
      `}`,
      ``,
    ].join("\n");
    out.push(block);
    size += block.length + 1;
  }
  return out.join("\n");
}

function shortLines(count) {
  const out = new Array(count);
  for (let i = 0; i < count; i++)
    out[i] =
      `${i % 4 === 0 ? "" : "  "}${i % 1000 === 500 ? "needle" : "a"} ${String(i)}`;
  return `${out.join("\n")}\n`;
}

function longLines(lines, each) {
  const out = [];
  for (let l = 0; l < lines; l++) {
    const parts = [];
    let size = 0;
    for (let i = 0; size < each; i++) {
      const part = `{"k${String(i)}":"value ${i % 5000 === 2500 ? "needle" : "a"}"},`;
      parts.push(part);
      size += part.length;
    }
    out.push(`[${parts.join("")}{}]`);
  }
  return `${out.join("\n")}\n`;
}

const FILES = [
  { name: "1mb.ts", label: "1 MB (TS)", make: () => typescript(1 << 20) },
  { name: "10mb.ts", label: "10 MB (TS)", make: () => typescript(10 << 20) },
  { name: "50mb.ts", label: "50 MB (TS)", make: () => typescript(50 << 20) },
  {
    name: "1m-lines.ts",
    label: "1M short lines",
    make: () => shortLines(1_000_000),
  },
  {
    name: "long-lines.json",
    label: "4 lines × 3 MB",
    make: () => longLines(4, 3 << 20),
  },
];

// ---- main ---------------------------------------------------------------------

const bin = join(scratch, "bin");
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });

const local = new LocalRuntime();
const ssh = new SshRuntime({
  host: "bench.example.com",
  controlDirectory: join(scratch, "ssh"),
  sshPath: join(bin, "ssh"),
  sshVersion: FAKE_SSH_VERSION,
  localEnvironment: { ...process.env, SHELL: "/bin/sh" },
  tmux: {
    tool: "tmux",
    version: "3.7c",
    directory: deliveredDirectory("tmux"),
    tarball: () => Promise.reject(new Error("no tmux in the bench")),
  },
});
let fileEvents;
const runtimes = {
  local: new EditorFiles(() => Promise.resolve(local), {
    local: true,
    pollMs: 60_000,
    onChange: (change) => {
      if (fileEvents !== undefined && !fileEvents.isDestroyed())
        fileEvents.send(EDITOR_FILE_CALLS.onEditorFileChanged.channel, {
          file: { on: "machine", path: change.path },
          read: change.read,
        });
    },
  }),
  ssh: new EditorFiles(() => Promise.resolve(ssh), {
    local: false,
    pollMs: 60_000,
    onChange: () => undefined,
  }),
};
/** Which runtime the page's files are on now. */
let on = "local";
/** Main's own time of the last read, write and backup. */
const mainTime = { read: 0, write: 0, backup: 0 };
const hotExit = new hotExitModule.EditorHotExit(join(scratch, "profile"), 0);

function answerTheEditorPage() {
  ipcMain.on("editor-test:channels", (event) => {
    event.returnValue = {
      ...channelsOf(
        CLIPBOARD_CALLS,
        CONTEXT_MENU_CALLS,
        PROJECTION_CALLS,
        PANE_CALLS,
        WINDOW_CALLS,
        EDITORS_CALLS,
        COMMAND_LINE_CALLS,
        COMMAND_RUN_CALLS,
        EDITOR_FILE_CALLS,
        EDITOR_GIT_CALLS,
        EDITOR_HOST_CALLS,
        // Last: an Editor's own `runBoundCommand`, not the document's.
        EDITOR_CALLS,
      ),
      extensionHostPort: EXTENSION_HOST_PORT_CHANNEL,
    };
  });
  ipcMain.on("editor-test:failure", (_event, error) => {
    log(`# page failure: ${String(error?.message ?? error)}`);
  });
  ipcMain.handle(EDITOR_CALLS.getEditorStart.channel, () => ({
    root: WORK,
    home: scratch,
    options: {},
    commands: [],
  }));
  ipcMain.on(EDITORS_CALLS.onEditorTheme.channel, (event) => {
    event.sender.send(EDITORS_CALLS.onEditorTheme.channel, {
      theme: editorTheme(DEVHUB_THEMES.find((t) => t.name === "DevHub Light")),
      fontFamily: "monospace",
      fontSize: 13,
    });
  });
  ipcMain.on(EDITOR_CALLS.saveEditorSession.channel, () => undefined);
  // What the page waits for before its first step: the settings' layers, the
  // person's bindings (none) and DevHub's own commands (none).
  const settings = {
    declarations: [],
    file: { global: {}, languages: {} },
    workspaces: {},
    run: { global: {}, languages: {} },
    untrusted: {},
  };
  const publishSettings = (sender) =>
    sender.send(EDITORS_CALLS.onEditorSettings.channel, settings);
  ipcMain.on(EDITORS_CALLS.onEditorSettings.channel, (event) => {
    publishSettings(event.sender);
  });
  ipcMain.on(EDITOR_CALLS.setEditorSetting.channel, (event, key, value) => {
    settings.run.global[key] = value;
    publishSettings(event.sender);
  });
  ipcMain.on(EDITORS_CALLS.onEditorKeybindings.channel, (event) => {
    event.sender.send(EDITORS_CALLS.onEditorKeybindings.channel, {
      bindings: [],
      taken: [],
      places: PLACES,
    });
  });
  ipcMain.handle(COMMAND_LINE_CALLS.commandLineNow.channel, () => ({
    entries: [],
    extensionEditorCommands: [],
  }));
  // The files are in no checkout: git says nothing of them.
  ipcMain.on(EDITOR_GIT_CALLS.followEditorGit.channel, () => undefined);
  ipcMain.handle(CLIPBOARD_CALLS.readClipboard.channel, () => "");
  ipcMain.handle(CLIPBOARD_CALLS.writeClipboard.channel, () => undefined);
  ipcMain.handle(
    EDITOR_FILE_CALLS.readEditorFile.channel,
    async (_event, file, ...rest) => {
      const t0 = performance.now();
      const read = await runtimes[on].read(
        file.path,
        rest[0],
        rest[1] === true,
      );
      mainTime.read = performance.now() - t0;
      return read;
    },
  );
  ipcMain.handle(
    EDITOR_FILE_CALLS.writeEditorFile.channel,
    async (_event, request) => {
      const t0 = performance.now();
      const { file, ...write } = request;
      const written = await runtimes[on].write({ ...write, path: file.path });
      mainTime.write = performance.now() - t0;
      return written;
    },
  );
  ipcMain.on(EDITOR_FILE_CALLS.watchEditorFiles.channel, (event, files) => {
    fileEvents = event.sender;
    runtimes[on].watch(files.map((file) => file.path));
  });
  ipcMain.on(EDITOR_CALLS.tellEditorModified.channel, () => undefined);
  // Hot exit, a buffer at a time.
  ipcMain.on(EDITOR_CALLS.backupEditorBuffer.channel, (_event, ...given) => {
    const t0 = performance.now();
    hotExit.backup(WORK, ...EDITOR_CALLS.backupEditorBuffer.heard(given));
    mainTime.backup = performance.now() - t0;
  });
  ipcMain.on(EDITOR_CALLS.discardEditorBackup.channel, (_event, number) => {
    hotExit.discard(WORK, number);
  });
  ipcMain.handle(EDITOR_FILE_CALLS.listEditorDirectory.channel, () => ({
    kind: "entries",
    entries: [],
  }));
  ipcMain.on(EDITOR_FILE_CALLS.watchEditorDirectories.channel, () => undefined);
  ipcMain.handle(EDITOR_CALLS.askEditor.channel, () => 0);
}

// ---- the page's side ------------------------------------------------------------

/** Run in the page: `steps` is a function body with `probe`, `frame` and `timed` in scope. */
const IN_PAGE = `
  const probe = window.devhubEditorProbe;
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const timed = async (run, done) => {
    const t0 = performance.now();
    run();
    if (done) while (!done()) await new Promise((r) => setTimeout(r, 1));
    await frame();
    return performance.now() - t0;
  };
`;

/**
 * The editor test's preload, with the read's two ends stamped on the page's
 * clock (`benchTimes`): when the page asked, when the answer arrived.
 */
function benchPreload() {
  const source = readFileSync(new URL("preload.cjs", import.meta.url), "utf8");
  const read =
    /readEditorFile: \([^)]*\) =>\s*ipcRenderer\.invoke\(\s*channels\.readEditorFile[^)]*\),/u;
  if (!read.test(source))
    throw new Error("preload.cjs: no readEditorFile to time");
  const timed = source
    .replace(
      read,
      `readEditorFile: async (...args) => {
    times.asked = performance.now();
    const answer = await ipcRenderer.invoke(channels.readEditorFile, ...args);
    times.arrived = performance.now();
    return answer;
  },`,
    )
    .replace(
      'exposeInMainWorld("devhub", {',
      'exposeInMainWorld("devhub", {\n  benchTimes: () => ({ ...times }),',
    )
    .replace(
      'const channels = ipcRenderer.sendSync("editor-test:channels");',
      'const channels = ipcRenderer.sendSync("editor-test:channels");\nconst times = {};',
    );
  const path = join(scratch, "bench-preload.cjs");
  writeFileSync(path, timed);
  return path;
}

async function main() {
  registerShellPageProtocol(PAGE.pathname, () => undefined);
  answerTheEditorPage();
  const tree = await answerTheTree(ipcMain, new URL("main-out/", OUT));
  const preload = benchPreload();
  let win;
  const newWindow = () =>
    new BrowserWindow({
      width: 1000,
      height: 700,
      show: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        preload,
      },
    });
  const inPage = (body) => {
    let timer;
    return Promise.race([
      win.webContents.executeJavaScript(
        `(async () => { ${IN_PAGE} ${body} })()`,
      ),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          win.webContents.forcefullyCrashRenderer();
          reject(new Error(`over ${String(STEP_MS / 1000)} s`));
        }, STEP_MS);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  /** The page went (a step ran over, or out of memory): the file's other steps are skipped. */
  let gone = false;
  const fresh = async () => {
    win?.destroy();
    // Its Editor was the page before's.
    tree.layout = undefined;
    win = newWindow();
    await win.loadURL(`${SHELL_ORIGIN}/test/editor/page.html`);
    await until("the page", () =>
      win.webContents.executeJavaScript(`!!window.devhubEditorProbe`),
    );
    await tree.showEditor();
    await until("the editor", () =>
      win.webContents.executeJavaScript(
        `!!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`,
      ),
    );
    win.focus();
    win.webContents.focus();
    await sleep(200);
  };
  const key = (k) =>
    inPage(`return timed(() => probe.key(${JSON.stringify(k)}));`);
  const keys = async (ks) => {
    let total = 0;
    for (const k of ks) total += await key(k);
    return total;
  };
  const message = () => inPage(`return probe.message() ?? "";`);
  const written = async () => {
    if (await inPage(`return probe.buffer().modified;`))
      throw new Error(`not written: ${await message()}`);
  };

  const results = [];
  const record = (file, runtime, step, ms, note = "") => {
    results.push({ file, runtime, step, ms, note });
    log(
      `# ${file} ${runtime} ${step}: ${typeof ms === "number" ? `${ms.toFixed(1)} ms` : ms}${note ? ` (${note})` : ""}`,
    );
  };
  /**
   * `BENCH_PROFILE=<file label>:<step>` (e.g. `1 MB:open`): that step under
   * the DevTools profiler, its heaviest functions by self time logged.
   */
  const profiled = async (file, name, run) => {
    const wanted = process.env.BENCH_PROFILE;
    if (!wanted) return run();
    const cut = wanted.indexOf(":");
    const label = wanted.slice(0, cut);
    const which = wanted.slice(cut + 1);
    if (!file.startsWith(label) || name !== which) return run();
    const dbg = win.webContents.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    await dbg.sendCommand("Profiler.enable");
    await dbg.sendCommand("Profiler.setSamplingInterval", { interval: 200 });
    await dbg.sendCommand("Profiler.start");
    try {
      return await run();
    } finally {
      const { profile } = await dbg.sendCommand("Profiler.stop");
      const self = new Map();
      const dt =
        profile.timeDeltas.reduce((a, b) => a + b, 0) /
        profile.samples.length /
        1000;
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      for (const id of profile.samples) {
        const n = byId.get(id);
        const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${String(n.callFrame.lineNumber)}`;
        self.set(k, (self.get(k) ?? 0) + dt);
      }
      for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25))
        log(`#   ${ms.toFixed(0).padStart(6)} ms  ${k}`);
    }
  };
  const step = async (file, runtime, name, run) => {
    if (gone) return;
    try {
      const out = await profiled(file, name, run);
      if (typeof out === "number") record(file, runtime, name, out);
      else record(file, runtime, name, out.ms, out.note);
    } catch (error) {
      const why = String(error?.message ?? error).slice(0, 120);
      record(file, runtime, name, "failed", why);
      if (win.webContents.isCrashed() || /^over /u.test(why)) gone = true;
    }
  };

  /** Open `path`: until its text is in the model and drawn, in its parts. */
  const open = async (path, lines) => {
    const t = await inPage(`
      const t0 = performance.now();
      probe.open(${JSON.stringify(path)});
      const done = () => probe.size().lines === ${String(lines)} || /^E|refused|not opened/u.test(probe.message() ?? "");
      while (!done()) await new Promise((r) => setTimeout(r, 0));
      const text = performance.now();
      await frame();
      return { t0, text, painted: performance.now(), read: window.devhub.benchTimes() };
    `);
    const size = await inPage(`return probe.size();`);
    if (size.lines !== lines) throw new Error(`not opened: ${await message()}`);
    const ipc = t.read.arrived - t.read.asked - mainTime.read;
    return {
      ms: t.painted - t.t0,
      note: `main read ${mainTime.read.toFixed(0)}, IPC ${ipc.toFixed(0)}, model ${(t.text - t.read.arrived).toFixed(0)}, paint ${(t.painted - t.text).toFixed(0)} ms${size.tooLargeForTokenization ? "; large-file mode" : ""}`,
    };
  };

  // `BENCH_FILES=1mb.ts,50mb.ts`: only these.
  const only = process.env.BENCH_FILES?.split(",");
  for (const spec of FILES) {
    if (only && !only.includes(spec.name)) continue;
    const text = spec.make();
    const path = join(WORK, spec.name);
    writeFileSync(path, text);
    // Each ends its last line, which is no line of its own (`bufferText`).
    const lines = text.split("\n").length - 1;
    const mb = (Buffer.byteLength(text) / (1 << 20)).toFixed(1);
    const file = `${spec.label} (${mb} MiB, ${String(lines)} lines)`;
    log(`# --- ${file}`);

    for (const runtime of ["local", "ssh"]) {
      on = runtime;
      writeFileSync(path, text);
      gone = false;
      await fresh();
      let opened = false;
      await step(file, runtime, "open", async () => {
        const out = await open(path, lines);
        opened = true;
        return out;
      });
      if (!opened) continue;
      if (runtime === "ssh") {
        await key("x");
        await step(file, runtime, ":w", async () => {
          const ms = await inPage(`
            return timed(() => probe.ex("w"), () => !probe.buffer().modified || /^E/u.test(probe.message() ?? ""));
          `);
          await written();
          return { ms, note: `main ${mainTime.write.toFixed(0)} ms` };
        });
        continue;
      }
      await step(file, runtime, "G", () => key("G"));
      await step(file, runtime, "gg", () => keys(["g", "g"]));

      // An Agent changes one line in the middle: reloaded as a diff.
      await step(file, runtime, "external change reload", async () => {
        const middle = Math.floor(lines / 2);
        const all = text.split("\n");
        all[middle - 1] = `${all[middle - 1]} // changed`;
        const t0 = performance.now();
        writeFileSync(path, all.join("\n"));
        await until("the reload", () =>
          inPage(
            `return probe.line(${String(middle)}).endsWith(" // changed");`,
          ),
        );
        return { ms: performance.now() - t0, note: "incl. 100 ms settle" };
      });

      await step(file, runtime, "/needle<CR> (incsearch typed)", () =>
        inPage(`
          return timed(() => {
            probe.key("/");
            for (const n of [1, 2, 3, 4, 5, 6]) probe.previewLine("/", "needle".slice(0, n));
            probe.submitLine("needle");
          });
        `),
      );
      await step(file, runtime, "n", () => key("n"));
      await step(file, runtime, "x (hlsearch off)", () => key("x"));
      await inPage(
        `probe.ex("set editor.highlight_search true"); await frame();`,
      );
      await step(file, runtime, "x (hlsearch on: redraw)", () => key("x"));
      await step(file, runtime, "insert: type a key (mean of 20)", async () => {
        await key("i");
        let total = 0;
        for (let i = 0; i < 20; i++) total += await key("z");
        await key("<Esc>");
        return total / 20;
      });
      await inPage(
        `probe.ex("set editor.highlight_search false"); await frame();`,
      );
      await step(file, runtime, "zM (close all folds)", () => keys(["z", "M"]));
      await step(file, runtime, "zR (open all folds)", () => keys(["z", "R"]));
      await step(file, runtime, "zc", async () => {
        await keys(["g", "g", "j"]);
        return keys(["z", "c"]);
      });

      // Hot exit: the page's send, and main's write of it.
      await step(file, runtime, "hot exit backup", async () => {
        await key("x");
        const page = await inPage(`return timed(() => probe.flushSave());`);
        await sleep(300);
        return {
          ms: page,
          note: `page; main ${mainTime.backup.toFixed(0)} ms`,
        };
      });

      await step(file, runtime, ":%s/a/b/g", () =>
        inPage(`
          return timed(() => {
            probe.key(":");
            const line = "%s/a/b/g";
            for (let n = 1; n <= line.length; n++) probe.previewLine(":", line.slice(0, n));
            probe.submitLine(line);
          });
        `),
      );
      await step(file, runtime, "u", () => key("u"));

      await step(file, runtime, ":w", async () => {
        const ms = await inPage(`
          return timed(() => probe.ex("w"), () => !probe.buffer().modified || /^E/u.test(probe.message() ?? ""));
        `);
        await written();
        return { ms, note: `main ${mainTime.write.toFixed(0)} ms` };
      });
    }
  }

  win?.destroy();
  if (process.env.BENCH_JSON)
    writeFileSync(
      process.env.BENCH_JSON,
      `${JSON.stringify(results, null, 2)}\n`,
    );
  log(
    "\n| file | runtime | step | ms | note |\n| --- | --- | --- | ---: | --- |",
  );
  for (const r of results)
    log(
      `| ${r.file} | ${r.runtime} | ${r.step} | ${typeof r.ms === "number" ? r.ms.toFixed(0) : r.ms} | ${r.note} |`,
    );
  app.exit(0);
}

app.whenReady().then(main);
