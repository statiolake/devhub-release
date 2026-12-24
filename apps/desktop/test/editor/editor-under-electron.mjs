/**
 * The Editor page in DevHub's own Electron: what vitest cannot hold,
 * because it needs Monaco's real DOM, a real worker, real keys, the mouse
 * and an IME.
 *
 * - The page is the Vite build of `page.html` (the Editor mounted alone, as
 *   an Editor region of the window's document mounts it), served from
 *   `devhub-app:` by main's own `shellPageProtocol.ts`, under the window's
 *   document's CSP. Nothing is
 *   refused and nothing is logged as an error. The editor worker answers.
 *   No frame is drawn in Monaco's default theme.
 * - The input is `textarea.inputarea`, readonly outside insert mode.
 * - Keys go to the real engine through the adapter (`monaco/input.ts`) and
 *   never reach Monaco: no event at its textarea, no change to the model
 *   but the engine's, no find widget, no palette. These are invariants, not
 *   texts, so they hold whatever the registry binds. The control: with the
 *   listener removed the same key does reach Monaco.
 * - Insert mode types by the design's path at three cursors, with Monaco's
 *   auto-indent; `.` replays it while the input is readonly; every insert
 *   primitive edits.
 * - An IME composition (Chromium's own, through the DevTools protocol) is
 *   typed once by Monaco and heard once by the engine; outside insert mode
 *   it never changes the text.
 * - paste, copy and cut never reach Monaco.
 * - The mouse: a click is clamped, a drag enters visual mode, Alt+click adds
 *   a cursor; outside insert mode the carets are DevHub's blocks.
 * - Outside insert mode no other caret is drawn (Monaco's, the input's),
 *   after `<Esc>`, a click, a window or tab page switch, the picker: in the
 *   DOM and in the pixels around the block.
 * - Hot exit: modified buffers (a file, a file changed on disk meanwhile,
 *   an untitled one) survive a reload of the page (`:restart`).
 * - The `View` geometry with a proportional font: wrapped rows, `j` keeping
 *   a pixel x across `iiii` and `WWWW`, `gj` across rows, `positionAtX`
 *   round trips, on rows on screen and off it.
 * - Scrolls animate: frames between for `CTRL-D`, the caret block on its
 *   text in every one; quick and held `CTRL-D` land exactly, never queued;
 *   `:set editor.scroll_animation false` jumps.
 * - Monaco's features the extension design uses: the suggest widget, ghost text, semantic
 *   tokens and markers, fed by fake providers and driven only by commands,
 *   against the key path, the IME, `readOnly`, the carets, N cursors, undo,
 *   the mouse and the theme.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  chmodSync,
  cpSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
import { channelsOf } from "../harness/channels.mjs";

const require = createRequire(import.meta.url);
const {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  MessageChannelMain,
  protocol,
} = require("electron");

const OUT = new URL("../../out/test-editor/", import.meta.url);
const { registerShellPageProtocol, SHELL_ORIGIN } = await import(
  new URL("main-out/main/shell/shellPageProtocol.js", OUT).href
);
const { PROJECTION_CALLS } = await import(
  new URL("main-out/ipc/appShell.js", OUT).href
);
const { CONTEXT_MENU_CALLS } = await import(
  new URL("main-out/ipc/contextMenu.js", OUT).href
);
const { CLIPBOARD_CALLS } = await import(
  new URL("main-out/ipc/clipboard.js", OUT).href
);
const { PANE_CALLS } = await import(new URL("main-out/ipc/panes.js", OUT).href);
const { WINDOW_CALLS } = await import(
  new URL("main-out/ipc/window.js", OUT).href
);
const { EDITOR_CALLS, EDITORS_CALLS } = await import(
  new URL("main-out/ipc/editor.js", OUT).href
);
const { EDITOR_GIT_CALLS } = await import(
  new URL("main-out/ipc/editorGit.js", OUT).href
);
const { EDITOR_FILE_CALLS } = await import(
  new URL("main-out/ipc/editorFiles.js", OUT).href
);
const { EDITOR_HOST_CALLS, EXTENSION_HOST_PORT_CHANNEL } = await import(
  new URL("main-out/ipc/extensionHostPages.js", OUT).href
);
const { COMMAND_LINE_CALLS, COMMAND_RUN_CALLS } = await import(
  new URL("main-out/ipc/commandLine.js", OUT).href
);
const { RpcPeer, channelOfPort } = await import(
  new URL("main-out/ipc/extensionHost.js", OUT).href
);
const { editorTheme } = await import(
  new URL("main-out/model/themes/monacoTheme.js", OUT).href
);
const { DEVHUB_THEMES } = await import(
  new URL("main-out/model/themes/devhubThemes.js", OUT).href
);
const { shellPaletteOfTheme } = await import(
  new URL("main-out/model/themes/theme.js", OUT).href
);
const { editorKeybindingsWire, MainKeymap } = await import(
  new URL("main-out/model/keybindings.js", OUT).href
);
const { parseKeys } = await import(
  new URL("main-out/model/vimKeys.js", OUT).href
);
const { hostPlatform } = await import(
  new URL("main-out/model/keyNotation.js", OUT).href
);
const { answerTheTree } = await import(
  new URL("tree.mjs", import.meta.url).href
);
/** How long a write takes (a slow disk or SSH): the quit after it waits. */
let writeDelay = 0;

/** Screenshots of the page into this directory (`EDITOR_SHOTS`), at 2x. */
const SHOTS = process.env.EDITOR_SHOTS;
if (SHOTS) app.commandLine.appendSwitch("force-device-scale-factor", "2");

// Made, and removed once Electron has gone, by run-under-electron.sh.
const scratch = process.env.DEVHUB_TEST_SCRATCH;
if (!scratch) {
  throw new Error(
    "DEVHUB_TEST_SCRATCH is unset: run this through run-under-electron.sh",
  );
}
app.setPath("userData", join(scratch, "profile"));
app.on("window-all-closed", () => undefined);

// As main.ts registers it (step 4 there).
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

// A failure outside a test (the page never loading) ends the run, rather than
// leaving Electron up with no window to close.
const abort = (error) => {
  console.log(`not ok - the run\n  ${String(error?.stack ?? error)}`);
  app.exit(1);
};
process.on("unhandledRejection", abort);
process.on("uncaughtException", abort);
/**
 * What runs outside a case (the page loading, the steps between two cases)
 * has three minutes each time; a case has its own half minute (`test`). One
 * bound over the whole run was the sum of every case's time, which grew
 * with the suite to within seconds of it.
 */
let outside;
function outsideACase() {
  outside = setTimeout(
    () => abort(new Error("3 minutes passed outside a case")),
    180_000,
  ).unref();
}
outsideACase();

/** The page's text (`src/editor/page/main.tsx`). */
const TEXT = [
  "function greet(name: string) {",
  "  const a = 1;",
  "  const b = 2;",
  "  const c = 3;",
  "  return name;",
  "}",
  "",
].join("\n");

const REACHED_NONE = { keydown: 0, keypress: 0, beforeinput: 0, input: 0 };

const MAC = process.platform === "darwin";
const MOD = MAC ? "meta" : "control";
/**
 * The pickers' openers in normal mode (`core/actions/pickers.ts`): `<D-e>`
 * `<D-f>` `<D-t>` `<D-s>` on the Mac, Control and Shift off it (Control's
 * letters are Vim's there).
 */
const PICKER = MAC ? ["meta"] : ["control", "shift"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failed = 0;
/**
 * The tests to run, when not all (`DEVHUB_EDITOR_TESTS`): parts of their
 * names, separated by `|`, as the browser suite's `DEVHUB_BROWSER_TESTS`.
 * A test left out may leave out what a later one starts from.
 */
const NAMED = process.env.DEVHUB_EDITOR_TESTS?.split("|").filter(Boolean);
// Set but empty names no test: that is every test, not none.
const ONLY = NAMED === undefined || NAMED.length === 0 ? undefined : NAMED;
async function test(name, run) {
  if (ONLY !== undefined && !ONLY.some((part) => name.includes(part))) return;
  let timer;
  const started = Date.now();
  clearTimeout(outside);
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timed out after 30s")),
          30_000,
        );
      }),
    ]);
    console.log(`ok - ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed += 1;
    console.log(
      `not ok - ${name}\n  ${String(error?.stack ?? error).replaceAll("\n", "\n  ")}`,
    );
  } finally {
    clearTimeout(timer);
    outsideACase();
  }
}

async function until(what, check, ms = 10_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// Not `await app.whenReady()` at the top: Electron emits `ready` only once
// the entry module has finished, and a top-level wait for it never would.
// A failure outside a case (the set-up, the teardown) ends the run: left
// unhandled, Electron ran on with nothing to do and the stage never ended.
app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });

/** The Editor page's main, as `main/editorHost/editorHost.ts` answers it. */
const failures = [];
/**
 * The notices the page raised (`reportEditorNotice`), every one in order,
 * and the facts among them still open, by key (`resolveEditorNotice`
 * closes one), as main's notice board keeps them.
 */
const notices = [];
/**
 * The files main wrote for the page (`writeEditorFile`), each as it
 * answered: a write is not said to the person, so a test waits on this.
 */
const writes = [];
const openNotices = new Map();
/** The right-click menus the page asked for, and the id the test "chooses". */
const menus = [];
let menuAnswer;
/** The page that raised the notices: a button pressed is sent back to it. */
let noticePage;
/** Press button `index` of `notice`, as the toast's button does. */
const pressNotice = (notice, index) => {
  noticePage.send(EDITOR_CALLS.onEditorNoticeAction.channel, {
    handle: notice.handle,
    index,
  });
};
/** The links the page asked main to open (`openEditorLink`). */
const openedLinks = [];
const sessions = [];
let worn = DEVHUB_THEMES.find((theme) => theme.name === "DevHub Light");
const themeWire = () => ({
  theme: editorTheme(worn),
  fontFamily: "monospace",
  fontSize: 13,
});
/**
 * The page's extension host, faked: one `machine+toolchain` end per
 * `startExtensionHosts`, a newer generation each time, whose servers the
 * test sets. It keeps each document as the page sent it, and says a server
 * provides `hover` for each one it is given.
 */
const fakeHost = {
  generation: 0,
  servers: [],
  /**
   * What the page told it of the LSP trace (`lsp/trace/level`), in order,
   * each with whether it came before the end's `lsp/servers`.
   */
  traceLevels: [],
  /** What `lsp/trace/read` answers, and how often it was cleared. */
  traceStreams: [],
  traceCleared: 0,
  rpc: undefined,
  starts: 0,
  docs: new Map(),
  log: [],
  /** What its server provides for each document (completion among them). */
  provides: { name: "fake-ls", features: ["hover"] },
  /** The completion requests, as asked (`at`). */
  completions: [],
  /** The semantic tokens it answers, in DevHub's legend, and how often they were asked. */
  tokens: [],
  tokenRequests: 0,
  /** The `resultId` each answer had, and the one each request named (`previousResultId`). */
  tokenIds: 0,
  tokenNamed: [],
  /** The inline completion requests (`at`), what it answers, the events and commands it was told. */
  inline: [],
  inlineText: "42;",
  inlineSlow: false,
  inlineEvents: [],
  commands: [],
  cancels: [],
  /** What `lsp/allDiagnostics` answers (`:diagnostics`). */
  allDiagnostics: [],
  /** The resolved items (`completionResolve`, `at.item`), and a hold on the answers while set. */
  resolves: [],
  resolveHeld: undefined,
  /** What keeps servers away (`LspServers.problems`), with its servers. */
  problems: [],
  /**
   * How a server stands for each document it is sent (`lsp/standing`), by
   * name; one not named here is running (`failed` with its message).
   */
  standings: {},
};
/** The fake host's `lsp/standing` for document `doc` of `language`. */
function fakeStanding(doc, language) {
  return {
    doc,
    servers: fakeHost.servers
      .filter((one) =>
        one.languages.some((taken) => taken === "*" || taken === language),
      )
      .map(
        (one) =>
          fakeHost.standings[one.name] ??
          (one.state === "failed"
            ? { name: one.name, state: "failed", reason: one.message }
            : {
                name: one.name,
                state: "running",
                root: "/w",
                pid: 4242,
                documents: 1,
                restarts: 0,
              }),
      ),
  };
}
/** The fake server's completion items: no range, as pyright gives them. */
const FAKE_ITEMS = ["foo", "fooBar", "food"].map((label) => ({
  label,
  kind: "function",
  detail: `${label}()`,
  insertText: label,
  source: { label },
}));
/** An item resolved: its documentation and an import at the top. */
const resolvedItem = (source) => ({
  ...FAKE_ITEMS.find((one) => one.label === source.label),
  documentation: `The docs of ${source.label}.`,
  additionalTextEdits: [
    {
      range: {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
      text: `use ${source.label};\n`,
    },
  ],
});
function startFakeHost(contents) {
  fakeHost.starts += 1;
  fakeHost.generation += 1;
  fakeHost.rpc?.close();
  fakeHost.docs.clear();
  const { port1, port2 } = new MessageChannelMain();
  const rpc = new RpcPeer(channelOfPort(port2), {
    name: "the Editor page",
    anomaly: (text) => failures.push(`fake host: ${text}`),
  });
  fakeHost.rpc = rpc;
  // The LSP trace's level, sent first on each end (`PageHosts.connect`).
  let askedServers = false;
  rpc.on("lsp/trace/level", (level) =>
    fakeHost.traceLevels.push({ ...level, beforeServers: !askedServers }),
  );
  rpc.handle("lsp/trace/read", () => ({ streams: fakeHost.traceStreams }));
  rpc.on("lsp/trace/clear", () => {
    fakeHost.traceStreams = [];
    fakeHost.traceCleared += 1;
  });
  rpc.handle("lsp/servers", () => {
    askedServers = true;
    return {
      servers: fakeHost.servers,
      ...(fakeHost.problems.length === 0
        ? {}
        : { problems: fakeHost.problems }),
    };
  });
  rpc.on("doc/open", (open) => {
    fakeHost.docs.set(open.doc, { ...open });
    fakeHost.log.push(`open ${open.file.path} ${open.language}`);
    rpc.notify("lsp/standing", fakeStanding(open.doc, open.language));
    rpc.notify("lsp/provides", {
      doc: open.doc,
      servers: [fakeHost.provides],
    });
  });
  rpc.on("lsp/inline", (event) => fakeHost.inlineEvents.push(event));
  rpc.on("lsp/cancel", ({ token }) => fakeHost.cancels.push(token));
  rpc.handle("lsp/allDiagnostics", () => ({ files: fakeHost.allDiagnostics }));
  rpc.handle("lsp/request", ({ feature, at }) => {
    if (feature === "completionResolve") {
      fakeHost.resolves.push(at.item.label);
      const held = fakeHost.resolveHeld;
      return held === undefined
        ? resolvedItem(at.item)
        : new Promise((resolve) =>
            held.push(() => resolve(resolvedItem(at.item))),
          );
    }
    if (feature === "inlineCompletion") {
      fakeHost.inline.push(at);
      const answer = {
        items: [
          {
            insertText: fakeHost.inlineText,
            command: { title: "", command: "fake.accepted", arguments: [1] },
            source: {
              insertText: fakeHost.inlineText,
              id: fakeHost.inline.length,
            },
          },
        ],
      };
      return fakeHost.inlineSlow ? new Promise(() => undefined) : answer;
    }
    if (feature === "executeCommand") {
      fakeHost.commands.push(at);
      return null;
    }
    if (feature === "completion") {
      fakeHost.completions.push(at);
      return { items: FAKE_ITEMS, incomplete: false };
    }
    if (feature === "semanticTokens") {
      fakeHost.tokenRequests += 1;
      fakeHost.tokenNamed.push(at.previousResultId);
      // As the host's store: the page naming the last id is sent the edits
      // from it (here none: the tokens did not move), else the whole.
      const last = String(fakeHost.tokenIds);
      fakeHost.tokenIds += 1;
      const resultId = String(fakeHost.tokenIds);
      return at.previousResultId === last
        ? { resultId, edits: [] }
        : { resultId, data: fakeHost.tokens };
    }
    if (feature !== "hover") throw new Error(`fake host: ${feature}`);
    return { markdown: "hover from the fake server" };
  });
  rpc.on("doc/change", ({ doc, version, changes }) => {
    const kept = fakeHost.docs.get(doc);
    kept.version = version;
    kept.changes = (kept.changes ?? 0) + changes.length;
  });
  rpc.on("doc/save", ({ doc }) => fakeHost.log.push(`save ${String(doc)}`));
  rpc.on("doc/withheld", ({ doc, withheld }) => {
    const kept = fakeHost.docs.get(doc);
    if (kept !== undefined) kept.withheld = withheld;
    fakeHost.log.push(`withheld ${String(doc)} [${withheld.join(",")}]`);
  });
  rpc.on("doc/close", ({ doc }) => {
    fakeHost.docs.delete(doc);
    fakeHost.log.push(`close ${String(doc)}`);
  });
  contents.postMessage(
    EXTENSION_HOST_PORT_CHANNEL,
    {
      generation: fakeHost.generation,
      peer: { kind: "host", roles: ["machine", "toolchain"] },
    },
    [port1],
  );
  contents.send(EDITOR_HOST_CALLS.onExtensionHostState.channel, {
    roles: ["machine", "toolchain"],
    state: "running",
  });
}
/**
 * The UI host's broker for the Editor, faked: `ext/info` names one
 * extension, `pager`; `ext/activate` (an activation event,
 * `language:<id>`) is kept as the page sent it. The Editor opens no page:
 * a page is a pane of its own.
 */
const fakeUi = {
  generation: 0,
  rpc: undefined,
  activated: [],
};
function startFakeUi(contents) {
  fakeUi.generation += 1;
  fakeUi.rpc?.close();
  const { port1, port2 } = new MessageChannelMain();
  const rpc = new RpcPeer(channelOfPort(port2), {
    name: "the Editor page",
    anomaly: (text) => failures.push(`fake UI host: ${text}`),
  });
  fakeUi.rpc = rpc;
  rpc.on("lsp/trace/level", () => undefined);
  rpc.handle("lsp/trace/read", () => ({ streams: [] }));
  rpc.on("lsp/trace/clear", () => undefined);
  rpc.handle("lsp/servers", () => ({ servers: [] }));
  rpc.handle("lsp/allDiagnostics", () => ({ files: [] }));
  rpc.handle("ext/info", ({ name }) => {
    if (name !== "pager") throw new Error(`no extension named ${name}`);
    return {
      repository: "me/pager",
      name: "pager",
      title: "Pager",
      version: "1.0.0",
      tag: "v1.0.0",
      bundled: false,
      page: { title: "Pager" },
      parts: [],
      grants: [],
    };
  });
  const generation = fakeUi.generation;
  rpc.handle("ext/activate", ({ event }) => {
    fakeUi.activated.push({ generation, event });
    return { activated: [] };
  });
  rpc.on("ui/active", () => undefined);
  // The broker hears every change the hosts are sent (`editor.onDidChange`).
  rpc.on("editor/changed", () => undefined);
  contents.postMessage(
    EXTENSION_HOST_PORT_CHANNEL,
    { generation: fakeUi.generation, peer: { kind: "ui" } },
    [port1],
  );
}
function answerTheEditorPage() {
  ipcMain.on(EDITOR_HOST_CALLS.startExtensionHosts.channel, (event) => {
    startFakeHost(event.sender);
    startFakeUi(event.sender);
  });
  ipcMain.on(EDITOR_HOST_CALLS.reconnectExtensionHosts.channel, (event) => {
    startFakeHost(event.sender);
  });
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
    failures.push(error);
  });
  ipcMain.on(EDITOR_CALLS.reportEditorNotice.channel, (event, notice) => {
    noticePage = event.sender;
    notices.push(notice);
    if (notice.key !== undefined) openNotices.set(notice.key, notice);
  });
  ipcMain.on(EDITOR_CALLS.resolveEditorNotice.channel, (_event, key) => {
    openNotices.delete(key);
  });
  // After a restart (the hot exit test's reload), the page gets back the
  // session and the modified buffers it last sent, as main keeps them.
  ipcMain.handle(EDITOR_CALLS.getEditorStart.channel, () =>
    restarting
      ? {
          root: "/work",
          commands: [],
          session: sessions.at(-1),
          hotExit: keptBuffers(),
          ...takeViews(),
        }
      : { root: "/work", commands: [] },
  );
  // The global layers of the Editor's settings, as main keeps them
  // (`main/shell/editorSettings.ts`): published to
  // the page whenever one changes.
  // Each layer global and per language (`EditorSettingsWire`); the
  // extensions' settings are declared as main declares them from the
  // manifests (`editorSettings.declarations`, set by a case).
  const editorSettings = {
    declarations: [],
    file: { global: {}, languages: {} },
    workspaces: {},
    run: { global: {}, languages: {} },
    untrusted: {},
  };
  const wire = () => structuredClone(editorSettings);
  const publishSettings = (sender) =>
    sender.send(EDITORS_CALLS.onEditorSettings.channel, wire());
  editorSettingsTo = publishSettings;
  const write = (layer, key, value, language) => {
    const values =
      language === null || language === undefined
        ? layer.global
        : (layer.languages[language] ??= {});
    if (value === null) delete values[key];
    else values[key] = value;
  };
  // What stands, told a page that begins to listen as it is told a change.
  ipcMain.on(EDITORS_CALLS.onEditorSettings.channel, (event) => {
    publishSettings(event.sender);
  });
  ipcMain.on(EDITORS_CALLS.onEditorKeybindings.channel, (event) => {
    event.sender.send(
      EDITORS_CALLS.onEditorKeybindings.channel,
      personBindings,
    );
  });
  ipcMain.on(
    EDITOR_CALLS.setEditorSetting.channel,
    (event, key, value, language) => {
      write(editorSettings.run, key, value, language);
      publishSettings(event.sender);
    },
  );
  ipcMain.handle(
    EDITOR_CALLS.persistEditorSetting.channel,
    (event, key, value, language) => {
      write(editorSettings.file, key, value, language);
      persistedSettings.push([key, value, language ?? null]);
      publishSettings(event.sender);
    },
  );
  editorSettingsHeld = editorSettings;
  // A flush (quitting, or the page about to be discarded) says where each
  // window was: kept for the page made again, as `EditorHost` keeps them.
  ipcMain.on(
    EDITOR_CALLS.editorFlushed.channel,
    (_event, views, settings, fileTree) => {
      flushedViews = views;
      flushedSettings = settings;
      flushedTree = fileTree;
      for (const done of flushWaiters.splice(0)) done();
    },
  );
  // Hot exit's backups, one per buffer, as `main/editorHost/hotExit.ts`
  // keeps them (each kept as it came: its text in chunks).
  ipcMain.on(EDITOR_CALLS.backupEditorBuffer.channel, (_event, backup) => {
    backups.set(backup.number, backup);
    backupsSent.set(backup.number, (backupsSent.get(backup.number) ?? 0) + 1);
  });
  ipcMain.on(EDITOR_CALLS.discardEditorBackup.channel, (_event, number) => {
    backups.delete(number);
  });
  ipcMain.on(EDITORS_CALLS.onEditorTheme.channel, (event) => {
    event.sender.send(EDITORS_CALLS.onEditorTheme.channel, themeWire());
  });
  // No DevHub stands behind this Editor: its command line names only the
  // Editor's commands, and a DevHub line never reaches here.
  ipcMain.handle(COMMAND_LINE_CALLS.commandLineNow.channel, () => ({
    entries: [],
    extensionEditorCommands: [],
  }));
  ipcMain.handle(COMMAND_RUN_CALLS.runCommandLine.channel, (_event, line) => {
    throw new Error(`no DevHub in this test to run ${line}`);
  });
  // A bound command (a key's, a status bar word's): kept, as main would run it.
  ipcMain.handle(
    EDITOR_CALLS.runBoundCommand.channel,
    (_event, command, args) => {
      boundCommandsRun.push([command, args]);
    },
  );
  ipcMain.on(EDITOR_CALLS.saveEditorSession.channel, (_event, session) => {
    sessions.push(session);
  });
  ipcMain.handle(CLIPBOARD_CALLS.readClipboard.channel, () =>
    clipboard.readText(),
  );
  // A right-click's menu: what the page asked for, and the id "chosen".
  ipcMain.handle(
    CONTEXT_MENU_CALLS.showContextMenu.channel,
    (_event, request) => {
      menus.push(request);
      return menuAnswer;
    },
  );
  ipcMain.handle(CLIPBOARD_CALLS.writeClipboard.channel, (_event, text) =>
    clipboard.writeText(text),
  );
  // The files, as `main/editorHost/files.ts` answers them, over plain `fs`
  // and a poll (that module's own tests run it on both runtimes).
  const hash = (text) =>
    createHash("sha256").update(text, "utf8").digest("hex");
  const read = (path) => {
    if (!existsSync(path)) return { kind: "absent" };
    const raw = readFileSync(path, "utf8");
    const bom = raw.startsWith("\uFEFF");
    return {
      kind: "text",
      text: bom ? raw.slice(1) : raw,
      encoding: "utf-8",
      bom,
      hash: hash(raw),
    };
  };
  // Each followed file's hash, by `on:path`.
  const known = new Map();
  ipcMain.handle(
    EDITOR_FILE_CALLS.readEditorFile.channel,
    (_event, file, _decoding, large) => {
      // A file named `*.asked` is past the large-file confirmation limit, as
      // main says of a file over 10 MB on another machine (`files.ts`).
      if (file.path.endsWith(".asked") && large !== true)
        return { kind: "large", bytes: 12 * 1024 * 1024 };
      const now = read(filePath(file));
      known.set(fileKey(file), now.kind === "text" ? now.hash : null);
      return now;
    },
  );
  ipcMain.handle(
    EDITOR_FILE_CALLS.getEditorContainer.channel,
    () => CONTAINER_NAME,
  );
  ipcMain.handle(
    EDITOR_FILE_CALLS.writeEditorFile.channel,
    async (_event, request) => {
      if (writeDelay > 0) await new Promise((r) => setTimeout(r, writeDelay));
      const path = filePath(request.file);
      const now = read(path);
      const was = now.kind === "text" ? now.hash : null;
      if (!request.force && was !== request.hash) return { kind: "changed" };
      const full = (request.bom ? "\uFEFF" : "") + request.text;
      writeFileSync(path, full);
      known.set(fileKey(request.file), hash(full));
      const written = {
        kind: "written",
        hash: hash(full),
        bytes: Buffer.byteLength(full),
        created: was === null,
      };
      writes.push({ path, ...written });
      return written;
    },
  );
  let followed = [];
  ipcMain.on(EDITOR_FILE_CALLS.watchEditorFiles.channel, (event, files) => {
    followed = files;
    fileEvents = event.sender;
  });
  ipcMain.on(EDITOR_CALLS.tellEditorModified.channel, (_event, names) => {
    modifiedNames.push(names);
  });
  // The file tree's, over plain `fs`; its questions answered from
  // `treeAnswers`, each one asked kept in `treeAsked`.
  const listing = (path) => {
    try {
      return {
        kind: "entries",
        entries: readdirSync(path, { withFileTypes: true }).map((entry) => ({
          name: entry.name,
          directory: entry.isDirectory(),
        })),
      };
    } catch (error) {
      return { kind: "failed", reason: String(error.message) };
    }
  };
  const listingKey = (path) => JSON.stringify(listing(path));
  const listed = new Map();
  ipcMain.handle(
    EDITOR_FILE_CALLS.listEditorDirectory.channel,
    (_event, path) => {
      listed.set(path, listingKey(path));
      return listing(path);
    },
  );
  ipcMain.handle(
    EDITOR_FILE_CALLS.createEditorPath.channel,
    (_event, path, directory) => {
      if (existsSync(path)) return { kind: "failed", reason: "exists" };
      if (directory) mkdirSync(path, { recursive: true });
      else {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, "");
      }
      return { kind: "done" };
    },
  );
  ipcMain.handle(
    EDITOR_FILE_CALLS.renameEditorPath.channel,
    (_event, from, to) => {
      if (existsSync(to)) return { kind: "failed", reason: "exists" };
      renameSync(from, to);
      return { kind: "done" };
    },
  );
  // The tree's operations (`EditorTreeOpWire`), over plain `fs` as the
  // rest: a name taken is refused rather than made free, and the trash is
  // a removal (no Trash on the test's machine).
  ipcMain.handle(EDITOR_FILE_CALLS.editorTreeOp.channel, (_event, op) => {
    const done = [];
    const failed = [];
    const each = (path, act) => {
      try {
        act();
      } catch (error) {
        failed.push({ path, reason: String(error.message) });
      }
    };
    if (op.kind === "create")
      each(op.path, () => {
        if (existsSync(op.path)) throw new Error("exists");
        if (op.directory) mkdirSync(op.path, { recursive: true });
        else {
          mkdirSync(dirname(op.path), { recursive: true });
          writeFileSync(op.path, "");
        }
        done.push({ path: op.path });
      });
    else if (op.kind === "rename")
      each(op.from, () => {
        if (existsSync(op.to)) throw new Error("exists");
        renameSync(op.from, op.to);
        done.push({ from: op.from, path: op.to });
      });
    else if (op.kind === "transfer")
      for (const from of op.paths)
        each(from, () => {
          const to = join(op.folder, from.slice(dirname(from).length + 1));
          if (existsSync(to)) throw new Error("exists");
          if (op.way === "copy") cpSync(from, to, { recursive: true });
          else renameSync(from, to);
          done.push({ from, path: to });
        });
    else if (op.kind === "trash")
      for (const path of op.paths)
        each(path, () => {
          rmSync(path, { recursive: true });
          done.push({ path });
        });
    return { done, failed };
  });
  ipcMain.handle(EDITOR_FILE_CALLS.revealEditorPath.channel, () => ({
    kind: "failed",
    reason: "the test has no Finder",
  }));
  // No extension adds to the tree's menu here.
  ipcMain.handle(EDITOR_FILE_CALLS.editorFileTreeEntries.channel, () => []);
  ipcMain.handle(EDITOR_FILE_CALLS.runEditorFileTreeEntry.channel, () => null);
  ipcMain.handle(EDITOR_FILE_CALLS.deleteEditorPath.channel, (_event, path) => {
    rmSync(path, { recursive: true, force: true });
    return { kind: "done" };
  });
  let followedDirectories = [];
  let directoryEvents;
  ipcMain.on(
    EDITOR_FILE_CALLS.watchEditorDirectories.channel,
    (event, paths) => {
      followedDirectories = paths;
      directoryEvents = event.sender;
    },
  );
  // `:!` (`main/editorHost/shell.ts`, tested there): a canned listing, so
  // the screenshots of its output are the same on every machine.
  ipcMain.handle(EDITOR_CALLS.runShell.channel, (_event, _id, requests) => ({
    results: requests.map(() => ({
      output: [
        "total 48",
        "-rw-r--r--  1 dev  staff  1320 Nov 28 09:12 CONTRIBUTING.md",
        "-rw-r--r--  1 dev  staff  4211 Nov 28 09:12 README.md",
        "drwxr-xr-x  4 dev  staff   128 Nov 28 09:12 apps",
        "drwxr-xr-x 22 dev  staff   704 Nov 28 09:12 docs",
        "-rw-r--r--  1 dev  staff   912 Nov 28 09:12 package.json",
        "drwxr-xr-x  9 dev  staff   288 Nov 28 09:12 scripts",
        "",
      ].join("\n"),
      code: 0,
      signal: null,
    })),
  }));
  ipcMain.on(EDITOR_CALLS.cancelShell.channel, () => undefined);
  // The Markdown preview's links and pictures (`EditorHost`, on the
  // machine): files under `/work` are `WORK`'s; every link followed is kept.
  ipcMain.handle(EDITOR_CALLS.openEditorLink.channel, (_event, url) => {
    openedLinks.push(url);
  });
  ipcMain.handle(
    EDITOR_CALLS.resolveEditorPaths.channel,
    (_event, cwd, paths) =>
      paths.map((path) => {
        const absolute = path.startsWith("/") ? path : join(cwd, path);
        const there = workPath(absolute);
        return there !== absolute && existsSync(there) ? absolute : null;
      }),
  );
  ipcMain.handle(EDITOR_CALLS.readEditorEmbed.channel, (_event, path) => {
    const there = workPath(path);
    if (there === path || !existsSync(there)) return null;
    return {
      mediaType: "image/png",
      bytes: new Uint8Array(readFileSync(there)),
      signature: "1",
    };
  });
  ipcMain.handle(EDITOR_CALLS.editorEmbedSignature.channel, () => "1");
  ipcMain.handle(EDITOR_CALLS.askEditor.channel, (_event, request) => {
    treeAsked.push(request);
    return treeAnswers.shift() ?? -1;
  });
  setInterval(() => {
    if (directoryEvents === undefined || directoryEvents.isDestroyed()) return;
    for (const directory of followedDirectories) {
      const now = listingKey(directory);
      if (listed.get(directory) === now) continue;
      listed.set(directory, now);
      directoryEvents.send(EDITOR_FILE_CALLS.onEditorDirectoryChanged.channel, {
        directory,
        listing: listing(directory),
      });
    }
  }, 100).unref();
  setInterval(() => {
    if (fileEvents === undefined || fileEvents.isDestroyed()) return;
    for (const file of followed) {
      const now = read(filePath(file));
      const h = now.kind === "text" ? now.hash : null;
      if (known.has(fileKey(file)) && known.get(fileKey(file)) === h) continue;
      known.set(fileKey(file), h);
      fileEvents.send(EDITOR_FILE_CALLS.onEditorFileChanged.channel, {
        file,
        read: now,
      });
    }
  }, 100).unref();
}
// The Workspace's folder `/work` is `WORK` for the pickers' search and the
// reads of its files (`main/editorHost/search.ts` answers on the machine).
const WORK = join(scratch, "work");
const workPath = (path) =>
  path.startsWith("/work/") && existsSync(join(WORK, path.slice(6)))
    ? join(WORK, path.slice(6))
    : path;
// The attached container: its files are `CONTAINER`'s, by their path
// in it (`container:/usr/lib/x.rs` is `CONTAINER/usr/lib/x.rs`).
const CONTAINER = join(scratch, "container");
const CONTAINER_NAME = "api";
const filePath = (file) =>
  file.on === "toolchain" ? join(CONTAINER, file.path) : workPath(file.path);
const fileKey = (file) => `${file.on}:${file.path}`;
function workFiles(dir = WORK) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? workFiles(join(dir, entry.name))
      : [relative(WORK, join(dir, entry.name))],
  );
}
/** Search requests the page sent, and the ids it cancelled. */
const searches = [];
const cancelled = [];
function answerSearches() {
  ipcMain.on(EDITOR_FILE_CALLS.cancelEditorSearch.channel, (_event, id) => {
    cancelled.push(id);
  });
  ipcMain.on(EDITOR_FILE_CALLS.searchEditorFiles.channel, (event, request) => {
    searches.push(request);
    const send = (e) => {
      if (!cancelled.includes(request.id)) {
        event.sender.send(EDITOR_FILE_CALLS.onEditorSearch.channel, {
          id: request.id,
          ...e,
        });
      }
    };
    const files = workFiles().sort();
    if (request.kind === "files") {
      // In two batches, as a long listing comes.
      const half = Math.ceil(files.length / 2);
      send({ kind: "files", paths: files.slice(0, half) });
      setTimeout(() => {
        send({ kind: "files", paths: files.slice(half) });
        send({ kind: "done", count: files.length, capped: false });
      }, 50);
      return;
    }
    let regex;
    try {
      regex = new RegExp(
        request.pattern,
        /\p{Lu}/u.test(request.pattern) ? "gu" : "giu",
      );
    } catch (error) {
      send({ kind: "error", message: `regex parse error: ${String(error)}` });
      return;
    }
    const glob = request.glob;
    const matches = [];
    for (const path of files) {
      if (glob !== undefined && !path.endsWith(glob.replace(/^\*+/u, ""))) {
        continue;
      }
      readFileSync(join(WORK, path), "utf8")
        .split("\n")
        .forEach((text, i) => {
          regex.lastIndex = 0;
          const m = regex.exec(text);
          if (m === null) return;
          // rg's column: 1-based, in bytes.
          const column = Buffer.byteLength(text.slice(0, m.index)) + 1;
          matches.push({ path, line: i + 1, column, text });
        });
    }
    setTimeout(() => {
      send({ kind: "matches", matches });
      send({ kind: "done", count: matches.length, capped: false });
    }, 30);
  });
}
let fileEvents;
const treeAnswers = [];
const treeAsked = [];
const modifiedNames = [];
/** Hot exit's backups, by buffer number, and how many times each was sent. */
const backups = new Map();
const backupsSent = new Map();
/** The backups as main gives them back (`EditorStartWire.hotExit`). */
const keptBuffers = () =>
  [...backups.values()]
    .sort((a, b) => a.number - b.number)
    .map(({ chunks, ...record }) => ({ ...record, text: chunks.join("") }));
let restarting = false;
/** Each window's view as the page last flushed (`editorFlushed`). */
let flushedViews;
/** The buffers' and windows' own setting values, as the page last flushed them. */
let flushedSettings;
/** The file tree as the page last flushed it (`FileTree.kept`). */
let flushedTree;
/** The Editor's settings layers main holds, and how they are published to the page. */
let editorSettingsHeld;
let editorSettingsTo;
/**
 * The person's bindings in the Editor's modes, as main sends them
 * (`EditorKeybindingsWire`): none, until a test binds some (`bindKeys`);
 * the page places' tables (the tree, the picker, a field), DevHub's
 * defaults on this platform, as main sends them.
 */
const PLACE_TABLES = editorKeybindingsWire(
  [],
  new MainKeymap([], hostPlatform()),
).places;
let personBindings = { bindings: [], taken: [], places: PLACE_TABLES };
/** Each `--persist` the page asked: `[key, value, language]`. */
const persistedSettings = [];
/** The bound commands the page asked main to run (`runBoundCommand`). */
const boundCommandsRun = [];
const flushWaiters = [];
const takeViews = () => {
  const views = flushedViews;
  const settings = flushedSettings;
  const fileTree = flushedTree;
  flushedViews = undefined;
  flushedSettings = undefined;
  flushedTree = undefined;
  return {
    ...(views === undefined ? {} : { views }),
    ...(settings === undefined ? {} : { settings }),
    ...(fileTree === undefined ? {} : { fileTree }),
  };
};

async function main() {
  registerShellPageProtocol(new URL("page/", OUT).pathname, () => undefined);
  answerTheEditorPage();
  answerSearches();
  /** The Workspace's layout tree the page's windows are places of. */
  const workspaceTree = await answerTheTree(ipcMain, new URL("main-out/", OUT));

  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      preload: new URL("preload.cjs", import.meta.url).pathname,
    },
  });
  // The tests read the page at the size it was opened at; a window the
  // screen clamped (a 2x page on a screen too small for it) would fail
  // them for a reason none of them names, so it is said here, first.
  const [openedWidth, openedHeight] = win.getSize();
  if (openedWidth !== 1000 || openedHeight !== 700)
    throw new Error(
      `the test window is ${String(openedWidth)}x${String(openedHeight)}, not 1000x700: the screen is too small for it`,
    );
  /** Everything the page logged at warning level or above. */
  const logged = [];
  win.webContents.on("console-message", (event) => {
    if (event.level === "warning" || event.level === "error") {
      logged.push(`${event.level}: ${event.message}`);
    }
  });
  let loadFailure;
  win.webContents.on("did-fail-load", (_e, code, description, url) => {
    loadFailure = `${String(code)} ${description} ${url}`;
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    loadFailure = `renderer gone: ${details.reason}`;
  });

  const page = (js) => win.webContents.executeJavaScript(js);
  /** The items the window's status bar shows (the current window's), as a selector. */
  const STATUS_ITEMS = ".status-bar .status-bar-items:not([data-leaving])";
  /**
   * One item of the window's status bar as it is drawn (`StatusBar`'s
   * `data-item`): its words, its tooltip, its tone, its icon's class and
   * whether it is pressed; null when the bar has none of that id.
   */
  const statusItem = (id) =>
    page(`(() => {
      const one = document.querySelector(${JSON.stringify(STATUS_ITEMS)} + ' [data-item=${JSON.stringify(id)}]');
      return one === null ? null : {
        text: one.textContent,
        tooltip: one.title,
        tone: one.dataset.tone ?? "",
        icon: one.querySelector(".status-bar-icon > *")?.className ?? "",
        pressable: one.tagName === "BUTTON",
      };
    })()`);
  const pressStatusItem = (id) =>
    page(
      `document.querySelector(${JSON.stringify(STATUS_ITEMS)} + ' [data-item=${JSON.stringify(id)}]').click()`,
    );
  /**
   * A call of the page's probe, awaited there; what it threw is this
   * test's failure, with the page's stack, in place of Electron's "Script
   * failed to execute" (and not an error of the page's own).
   */
  /** The person binds keys in the Editor's modes (`[[keybindings]]`): the page hears it. */
  const bindKeys = async (bindings) => {
    personBindings = {
      bindings: bindings.map((one, index) => ({
        args: [],
        source: `keybindings[${String(index)}]`,
        ...one,
        keys: parseKeys(one.keys),
      })),
      taken: [],
      places: PLACE_TABLES,
    };
    win.webContents.send(
      EDITORS_CALLS.onEditorKeybindings.channel,
      personBindings,
    );
    // The page hears it in order with what is asked of it next.
    await page("0");
  };
  /**
   * A pane command as the workspace's key runs it (`<D-q>` and a key: the
   * Editor has no window keys of its own), once the page has heard where
   * the keyboard went.
   */
  const pane = async (...words) => {
    await workspaceTree.act(words);
    const { active, tabs } = workspaceTree.layout;
    await until(`the page heard pane ${words.join(" ")}`, async () => {
      const heard = await probe("tabs()");
      return (
        heard.active === active &&
        heard.tabs[active]?.focused === tabs[active].focused
      );
    });
  };
  const probe = async (call) => {
    const got = await page(`(async () => {
      try { return { value: await window.devhubEditorProbe.${call} }; }
      catch (error) { return { thrown: String(error?.stack ?? error) }; }
    })()`);
    if ("thrown" in got) throw new Error(`${call} threw: ${got.thrown}`);
    return got.value;
  };
  /**
   * What stands about a file of the Editor's (`fileNotices`), its key
   * starting with `prefix`: over its window's text, never a toast.
   */
  const fileNotice = async (prefix) =>
    (await probe("fileNotices()")).find((one) => one.key.startsWith(prefix));
  /** Press button `index` of what stands about a file, as the button over its text does. */
  const pressFileNotice = async (notice, index) => {
    assert.equal(
      await probe(
        `pressFileNotice(${JSON.stringify(notice.key)}, ${String(index)})`,
      ),
      true,
    );
  };
  /**
   * Wear a theme as DevHub does: the Editor's theme and the window's
   * palette, both from it, so the page's tokens are the theme's too.
   */
  const wear = (name) => {
    worn = DEVHUB_THEMES.find((theme) => theme.name === name);
    win.webContents.send(EDITORS_CALLS.onEditorTheme.channel, themeWire());
    win.webContents.send("editor-test:palette", shellPaletteOfTheme(worn));
  };
  /** Where the focus is: `where()` but the count of windows, which an output window changes. */
  const here = async () => {
    const where = await probe("where()");
    delete where.windows;
    return where;
  };

  /**
   * The page's count of the input it has dispatched (a listener on the
   * window, in the capture phase), and which page it is: input reaches the
   * page when the renderer gets to it, which on a loaded machine is later
   * than any fixed wait after sending it.
   */
  const INPUT = `(() => {
    if (window.devhubInputSeen === undefined) {
      const seen = { page: Math.random(), keyup: 0, mousedown: 0, mouseup: 0 };
      for (const type of ["keyup", "mousedown", "mouseup"])
        addEventListener(type, () => { seen[type] += 1; }, true);
      window.devhubInputSeen = seen;
    }
    return window.devhubInputSeen;
  })()`;
  /** Send input with `send`, then wait until the page has dispatched its `type`. */
  async function dispatched(type, send) {
    const before = await page(INPUT);
    send();
    const deadline = Date.now() + 10_000;
    for (;;) {
      const now = await page(INPUT);
      // A key that reloads the page is taken by the page it reloaded.
      if (now.page !== before.page || now[type] > before[type]) return;
      if (Date.now() > deadline)
        throw new Error(`the page did not get the ${type} sent to it`);
      await sleep(5);
    }
  }

  /** One key, as the OS gives it: keyDown, the character it types, keyUp. */
  async function key(keyCode, modifiers = []) {
    await dispatched("keyup", () => {
      win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      if ([...keyCode].length === 1 && !modifiers.some((m) => m !== "shift")) {
        win.webContents.sendInputEvent({ type: "char", keyCode, modifiers });
      }
      win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    });
    await sleep(40);
    // A window key's pane command answered, as the person sees it before
    // the next key (which would be held until then).
    await probe("paneSettled()");
  }

  /** Count every event that reaches Monaco's textarea itself. */
  const COUNT = `(() => {
    const input = document.querySelector("textarea.inputarea");
    window.reached = { keydown: 0, keypress: 0, beforeinput: 0, input: 0 };
    for (const type of Object.keys(window.reached)) {
      input.addEventListener(type, () => { window.reached[type] += 1; });
    }
  })()`;
  const reached = () => page("window.reached");
  const RESET = `Object.keys(window.reached).forEach((k) => { window.reached[k] = 0; })`;
  /**
   * An empty Editor, as a test starts from: `:qa!` closes every window
   * (its buffers dropped where modified), and the person shows the Editor
   * again: one window, on a new empty buffer.
   */
  const emptied = async () => {
    if ((await probe("session()")).windows > 0) await probe(`ex("qa!")`);
    await until(
      "every window closed",
      async () => (await probe("session()")).windows === 0,
    );
    await workspaceTree.showEditor();
    await until("the Editor shown again", async () =>
      (await probe("windows()")).some((one) => one.current),
    );
  };

  await win.loadURL(`${SHELL_ORIGIN}/test/editor/page.html`);
  // A page that never mounts says why: what it raised, logged or failed to load.
  await until("the editor", () =>
    page(
      `!!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`,
    ),
  ).catch((error) => {
    const why = [
      ...failures.map(
        (one) =>
          `raised: ${typeof one === "object" && one !== null ? (one.stack ?? JSON.stringify(one)) : String(one)}`,
      ),
      ...logged,
      ...(loadFailure === undefined ? [] : [`load failure: ${loadFailure}`]),
    ];
    throw new Error(
      `${error.message}\n${why.length === 0 ? "the page raised, logged and failed nothing" : why.join("\n")}`,
    );
  });
  win.focus();
  win.webContents.focus();
  await sleep(300);

  await test("the page loads under its CSP with nothing refused or logged", async () => {
    assert.equal(loadFailure, undefined);
    const csp = await page(
      `document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content`,
    );
    assert.match(
      csp,
      /^default-src 'none'; script-src 'self'; worker-src 'self';/u,
    );
    // The window's document's own policy, word for word: the Editor runs
    // under that one in the app.
    const shellPolicy =
      /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/u.exec(
        readFileSync(new URL("../../index.html", import.meta.url), "utf8"),
      )?.[1];
    assert.equal(csp, shellPolicy);
    assert.deepEqual(await probe("cspViolations()"), []);
    assert.deepEqual(logged, []);
    assert.deepEqual(failures, []);
  });

  await test("the editor worker starts under worker-src 'self' and answers", async () => {
    // Informational: whether the plain editor (no feature loaded) starts one.
    console.log(
      `# editor workers before a diff: ${String(await probe("workersStarted()"))}`,
    );
    assert.equal(await probe("diffInWorker()"), 1);
    assert.ok((await probe("workersStarted()")) >= 1);
    assert.deepEqual(await probe("cspViolations()"), []);
    assert.deepEqual(logged, []);
  });

  await test("the input is Monaco's textarea, focused, readonly in normal mode", async () => {
    assert.equal(
      await page(`!!document.querySelector(".native-edit-context")`),
      false,
    );
    assert.equal(
      await page(
        `document.activeElement?.matches("textarea.inputarea") ?? false`,
      ),
      true,
    );
    assert.equal(
      await page(`document.querySelector("textarea.inputarea").readOnly`),
      true,
    );
    assert.equal(await probe("mode()"), "normal");
  });

  await test("no frame is drawn in Monaco's default theme", async () => {
    const theme = await probe("theme()");
    const rgb = (hex) =>
      `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
    assert.equal(theme.first, rgb(theme.background));
  });

  await page(COUNT);

  /** The invariants of the key path, whatever the registry binds. */
  async function noLeak(what) {
    assert.deepEqual(
      await reached(),
      REACHED_NONE,
      `${what}: events at Monaco's textarea`,
    );
    assert.equal(
      await probe("outsideChanges()"),
      0,
      `${what}: a change outside the engine`,
    );
    assert.deepEqual(await probe("errors()"), [], `${what}: errors`);
    assert.equal(await page(`!!document.querySelector(".find-widget")`), false);
    assert.equal(
      await page(`!!document.querySelector(".quick-input-widget")`),
      false,
    );
  }

  await test("normal-mode keys go to the engine and never reach Monaco", async () => {
    await page(RESET);
    for (const k of [
      "x",
      "d",
      "d",
      "j",
      "Backspace",
      "Enter",
      "Tab",
      "Delete",
    ]) {
      await key(k);
    }
    // The platform's `<D-f>` in normal mode is the Editor's: live grep in
    // the picker, which owns the keys until it is closed; `<Esc>` closes
    // it, and the keys after are the engine's again.
    const grepOpenedAndClosed = async () => {
      await until(
        "the platform's <D-f>: the grep picker",
        async () => (await probe("picker()"))?.source === "grep",
      );
      await key("Escape");
      await until(
        "the picker closed",
        async () => (await probe("picker()")) === undefined,
      );
    };
    for (const modifier of ["meta", "control"]) {
      for (const k of ["f", "a", "d", "h"]) {
        await key(k, [modifier]);
        if (MAC && modifier === "meta" && k === "f")
          await grepOpenedAndClosed();
      }
    }
    if (!MAC) {
      await key("f", PICKER);
      await grepOpenedAndClosed();
    }
    await key("F1");
    await key("F3");
    await noLeak("normal-mode keys");
    // `x` is the engine's: it deleted, through the engine.
    assert.equal(await probe("mode()"), "normal");
    assert.equal(await probe("monacoHasEngineCarets()"), true);
    // undo, by `u` and by Cmd+Z, both the engine's
    await key("u");
    await key("z", ["meta"]);
    await noLeak("undo keys");
  });

  await test("the control: without the page's listener the same key reaches Monaco", async () => {
    await probe("setValue(" + JSON.stringify(TEXT) + ")");
    await probe("setCursors([[2, 3]])");
    await probe("listen(false)");
    try {
      await page(RESET);
      await key("a", [MOD]);
      assert.ok((await reached()).keydown >= 1);
      // Select all: Monaco's own core keybinding ran.
      assert.deepEqual(await probe("selections()"), [[1, 1, 7, 1]]);
    } finally {
      await probe("listen(true)");
      await probe("show()");
    }
  });

  await test("outside insert mode the carets are DevHub's, one block per cursor", async () => {
    await probe("setCursors([[2, 3], [3, 3], [7, 1]])");
    assert.equal(await probe("ownCarets()"), true);
    assert.equal(await probe("monacoCursorShown()"), false);
    await until("three carets", async () => (await probe("carets()")) === 3);
    assert.equal(await probe("monacoHasEngineCarets()"), true);
  });

  await test("insert mode types through the engine at every one of three cursors", async () => {
    await probe("setValue(" + JSON.stringify(TEXT) + ")");
    await probe(`setLanguage("typescript")`);
    await until("the TypeScript language", () => probe("languageLoaded()"));
    // The end of `  const a = 1;`, `  const b = 2;` and `  const c = 3;`
    // (on the `;`: `a` appends after it).
    await probe("setCursors([[2, 14], [3, 14], [4, 14]])");
    await key("a");
    assert.equal(await probe("mode()"), "insert");
    assert.equal(
      await page(`document.querySelector("textarea.inputarea").readOnly`),
      false,
    );
    assert.equal(await probe("ownCarets()"), false);
    assert.equal(await probe("monacoCursorShown()"), true);
    await page(RESET);
    await key("Q", ["shift"]);
    await key("W", ["shift"]);
    await key("Enter");
    await key("x");
    await noLeak("typing");
    assert.equal(
      await probe("value()"),
      [
        "function greet(name: string) {",
        "  const a = 1;QW",
        "  x",
        "  const b = 2;QW",
        "  x",
        "  const c = 3;QW",
        "  x",
        "  return name;",
        "}",
        "",
      ].join("\n"),
    );
    assert.deepEqual(await probe("selections()"), [
      [3, 4, 3, 4],
      [5, 4, 5, 4],
      [7, 4, 7, 4],
    ]);
  });

  await test("<CR> after a bracket indents by the language's rules", async () => {
    await probe("setCursors([[1, 31]])");
    await key("Enter");
    await key("y");
    const lines = (await probe("value()")).split("\n");
    assert.equal(lines[0], "function greet(name: string) {");
    assert.equal(lines[1], "  y");
  });

  await test("<Esc> leaves insert mode: readonly again, the cursor one left", async () => {
    await key("Escape");
    assert.equal(await probe("mode()"), "normal");
    assert.equal(
      await page(`document.querySelector("textarea.inputarea").readOnly`),
      true,
    );
    assert.deepEqual((await probe("cursors()")).cursors, [[2, 3, 2, 3]]);
    assert.equal(await probe("ownCarets()"), true);
    await noLeak("<Esc>");
  });

  await test("`.` replays an insert while the input is readonly, where the command put the cursor", async () => {
    await probe(`setValue("abcd\\n")`);
    await key("a");
    await key("x");
    await key("Escape");
    await key("l");
    await key(".");
    assert.equal(await probe("value()"), "axbxcd\n");
    assert.deepEqual((await probe("cursors()")).cursors, [[1, 4, 1, 4]]);
    // u undoes `.`, back to the cursor it started from
    await key("u");
    assert.equal(await probe("value()"), "axbcd\n");
    await noLeak("`.`");
  });

  await test("every insert primitive edits through Monaco's own command, readonly or not", async () => {
    await probe(
      "modelOptions({ tabSize: 4, indentSize: 4, insertSpaces: true })",
    );
    const cases = [
      ["primitive('type', 'Z')", [1, 1], "Zab\n    cd\n"],
      ["primitive('newline')", [1, 2], "a\nb\n    cd\n"],
      ["primitive('deleteLeft')", [1, 2], "b\n    cd\n"],
      ["primitive('deleteRight')", [1, 1], "b\n    cd\n"],
      ["primitive('tab')", [1, 1], "    ab\n    cd\n"],
      ["primitive('outdent')", [2, 5], "ab\ncd\n"],
    ];
    for (const [call, [l, c], expected] of cases) {
      await probe(`setValue("ab\\n    cd\\n")`);
      await probe(`setCursors([[${String(l)}, ${String(c)}]])`);
      const before = await probe("versionId()");
      await probe(call);
      assert.ok(
        (await probe("versionId()")) > before,
        `${call} changed nothing`,
      );
      assert.equal(await probe("value()"), expected, call);
    }
    assert.equal(
      await page(`document.querySelector("textarea.inputarea").readOnly`),
      true,
    );
  });

  // ---- the IME, through Chromium's own input method path (CDP) --------------

  const cdp = win.webContents.debugger;
  cdp.attach("1.3");
  const ime = (method, params) => cdp.sendCommand(`Input.${method}`, params);

  await test("an IME commit in insert mode is typed once by Monaco and heard once by the engine", async () => {
    await probe(`setValue("ab\\n")`);
    await key("a");
    assert.equal(await probe("mode()"), "insert");
    const commits = await probe("commits()");
    await ime("imeSetComposition", {
      text: "に",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await ime("imeSetComposition", {
      text: "にほん",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await ime("insertText", { text: "日本" });
    await until("the commit", async () => (await probe("commits()")) > commits);
    await sleep(100);
    assert.equal(await probe("commits()"), commits + 1);
    assert.equal(await probe("value()"), "a日本b\n");
    await key("Escape");
    // `.` replays the commit once more, from the insert log
    await key(".");
    assert.equal(await probe("value()"), "a日本日本b\n");
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("an IME commit outside insert mode never changes the text", async () => {
    await probe(`setValue("ab\\n")`);
    assert.equal(await probe("mode()"), "normal");
    const before = await probe("versionId()");
    await ime("imeSetComposition", {
      text: "あ",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await ime("insertText", { text: "あ" });
    await sleep(150);
    assert.equal(await probe("versionId()"), before);
    assert.equal(await probe("value()"), "ab\n");
    assert.equal(await probe("mode()"), "normal");
  });

  cdp.detach();

  // ---- the clipboard events -------------------------------------------------

  await test("paste, copy and cut never reach Monaco: they are the engine's <Paste> <Copy> <Cut>", async () => {
    await probe(`setValue("ab\\n")`);
    await page(`(() => {
      const input = document.querySelector("textarea.inputarea");
      window.clip = 0;
      for (const t of ["paste", "copy", "cut"]) input.addEventListener(t, () => { window.clip += 1; });
    })()`);
    await clipboard.writeText("from another app");
    for (const mode of ["normal", "insert"]) {
      if (mode === "insert") await key("i");
      win.webContents.paste();
      await sleep(150);
      win.webContents.copy();
      win.webContents.cut();
      await sleep(150);
      assert.equal(await page("window.clip"), 0, mode);
      // A copy or cut the engine took leaves the system clipboard as the
      // engine has it (G1: the cursor's line), never emptied by the
      // cancelled event, and the page's copy agrees with it.
      await until(
        "the page's copy and the system clipboard agree",
        async () =>
          (await probe("clipboard()")) === (await clipboard.readText()),
      );
      assert.notEqual(await clipboard.readText(), "", mode);
      assert.equal(await probe("outsideChanges()"), 0, mode);
      assert.deepEqual(await probe("errors()"), [], mode);
    }
    await key("Escape");
  });

  // ---- the mouse ---------------------------------------------------------------

  async function mouse(
    type,
    at,
    modifiers = [],
    clickCount = 1,
    button = "left",
  ) {
    const send = () =>
      win.webContents.sendInputEvent({
        type,
        x: Math.round(at.x),
        y: Math.round(at.y),
        button,
        clickCount,
        modifiers,
      });
    // A move is not always dispatched (none where the pointer already is).
    if (type === "mouseDown") await dispatched("mousedown", send);
    else if (type === "mouseUp") await dispatched("mouseup", send);
    else send();
    await sleep(40);
  }
  const point = (l, c) => probe(`clientPoint(${String(l)}, ${String(c)})`);
  /** A point a quarter into the grapheme from `a` to `b`: Monaco puts the caret before it. */
  const mid = (a, b) => ({ x: a.x + (b.x - a.x) / 4, y: a.y });

  await test("a click moves the engine's cursor, clamped by the caret rule", async () => {
    await probe(`setValue("hello world\\nsecond\\n")`);
    // on the first `l`
    const at = mid(await point(1, 3), await point(1, 4));
    await mouse("mouseDown", at);
    await mouse("mouseUp", at);
    assert.deepEqual((await probe("cursors()")).cursors, [[1, 3, 1, 3]]);
    // past the line's end: on its last grapheme
    const far = { x: (await point(2, 7)).x + 200, y: (await point(2, 7)).y };
    await mouse("mouseDown", far);
    await mouse("mouseUp", far);
    assert.deepEqual((await probe("cursors()")).cursors, [[2, 6, 2, 6]]);
    assert.equal(await probe("mode()"), "normal");
  });

  await test("a drag enters visual mode, with Monaco's end made inclusive", async () => {
    const from = mid(await point(1, 1), await point(1, 2));
    const to = mid(await point(1, 5), await point(1, 6));
    await mouse("mouseDown", from);
    await mouse("mouseMove", { x: (from.x + to.x) / 2, y: from.y }, [
      "leftButtonDown",
    ]);
    await mouse("mouseMove", to, ["leftButtonDown"]);
    await mouse("mouseUp", to);
    assert.equal(await probe("mode()"), "visual");
    // Monaco selected [1, 6) (`hello`); the engine's head is on the `o`
    const { cursors } = await probe("cursors()");
    assert.equal(cursors.length, 1);
    assert.equal(cursors[0][1] - cursors[0][3] >= 1, true);
    // shown as Monaco's selection again, to just after the head
    const [s] = await probe("selections()");
    assert.deepEqual([s[0], s[1], s[2]], [1, cursors[0][3], 1]);
    assert.equal(s[3], cursors[0][1] + 1);
    await key("Escape");
    assert.equal(await probe("mode()"), "normal");
  });

  await test("Alt+click adds a cursor", async () => {
    await probe("setCursors([[1, 1]])");
    const at = mid(await point(2, 3), await point(2, 4));
    await mouse("mouseDown", at, ["alt"]);
    await mouse("mouseUp", at, ["alt"]);
    const { cursors, primary } = await probe("cursors()");
    assert.deepEqual(cursors, [
      [1, 1, 1, 1],
      [2, 3, 2, 3],
    ]);
    // Monaco keeps its primary where it was
    assert.equal(primary, 0);
    await until("two carets", async () => (await probe("carets()")) === 2);
    await key("Escape");
    assert.equal((await probe("cursors()")).cursors.length, 1);
  });

  await test("a double-click selects a word (visual mode), a triple-click a line (visual line mode)", async () => {
    await probe(`setValue("hello world\\nsecond\\n")`);
    await probe("setCursors([[2, 1]])");
    const at = mid(await point(1, 8), await point(1, 9));
    await mouse("mouseDown", at, [], 1);
    await mouse("mouseUp", at, [], 1);
    await mouse("mouseDown", at, [], 2);
    await mouse("mouseUp", at, [], 2);
    assert.equal(await probe("mode()"), "visual");
    // `world`, inclusive: the head on its `d`
    assert.deepEqual((await probe("cursors()")).cursors, [[1, 11, 1, 7]]);
    await mouse("mouseDown", at, [], 3);
    await mouse("mouseUp", at, [], 3);
    assert.equal(await probe("mode()"), "visualLine");
    await key("Escape");
    assert.equal(await probe("mode()"), "normal");
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("the cursor keys in insert mode move the insert, as Vim's", async () => {
    await probe(`setValue("hello world\\nsecond\\n")`);
    await probe("setCursors([[1, 1]])");
    await key("i");
    await key("Right");
    await key("Right");
    await key("End");
    await key("Down");
    // End went past the line's end: Down kept to the end (curswant $)
    assert.deepEqual((await probe("cursors()")).cursors, [[2, 7, 2, 7]]);
    await key("Home");
    await key("X", ["shift"]);
    assert.equal(await probe("mode()"), "insert");
    await key("Escape");
    assert.equal(await probe("value()"), "hello world\nXsecond\n");
    // `.` repeats what was typed after the last move, as Vim's
    await key(".");
    assert.equal(await probe("value()"), "hello world\nXXsecond\n");
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("a right-click opens the edit menu, the cursor moved there first; a chosen item runs", async () => {
    await probe(`setValue("hello world\\nsecond\\n")`);
    await probe("setCursors([[1, 1]])");
    menus.length = 0;
    menuAnswer = "guiSelectAll";
    const at = mid(await point(2, 3), await point(2, 4));
    await mouse("mouseDown", at, [], 1, "right");
    await mouse("mouseUp", at, [], 1, "right");
    await until("the menu asked for", async () => menus.length === 1);
    assert.deepEqual(
      menus[0].items.map((item) => [item.label, item.enabled !== false]),
      [
        ["切り取り", true],
        ["コピー", true],
        ["貼り付け", true],
        ["すべて選択", true],
        // no language server in this window
        ["定義へ移動", false],
        ["参照を一覧で表示（gr）", false],
        ["シンボルの名前を変更（gR）", false],
        ["コードアクションを選ぶ（g.）", false],
        ["カーソル行の診断を表示（gd）", false],
        // the Workspace's list asks every host, server or none
        ["ワークスペースの診断を一覧で表示（gp）", true],
      ],
    );
    // the menu at the click, in the page's coordinates
    assert.ok(Math.abs(menus[0].at.x - at.x) <= 1, JSON.stringify(menus[0].at));
    await until(
      "すべて選択",
      async () => (await probe("mode()")) === "visualLine",
    );
    assert.deepEqual((await probe("cursors()")).cursors, [[3, 1, 1, 1]]);
    await key("Escape");
    // nothing chosen: the cursor went where the click was, and that is all
    menuAnswer = undefined;
    assert.equal(await probe("mode()"), "normal");
    assert.equal(menus.length, 1);
    const other = mid(await point(2, 5), await point(2, 6));
    await mouse("mouseDown", other, [], 1, "right");
    await mouse("mouseUp", other, [], 1, "right");
    await until("the menu asked for", async () => menus.length === 2);
    await sleep(200);
    // one menu for one right-click
    assert.equal(menus.length, 2);
    assert.deepEqual(
      (await probe("cursors()")).cursors,
      [[2, 5, 2, 5]],
      JSON.stringify({
        value: await probe("value()"),
        other,
        at: menus.map((m) => m.at),
        p25: await point(2, 5),
      }),
    );
    assert.equal(await probe("mode()"), "normal");
    // the middle button does nothing in the text
    const far = mid(await point(1, 2), await point(1, 3));
    await mouse("mouseDown", far, [], 1, "middle");
    await mouse("mouseUp", far, [], 1, "middle");
    assert.deepEqual((await probe("cursors()")).cursors, [[2, 5, 2, 5]]);
    assert.equal(await probe("value()"), "hello world\nsecond\n");
    assert.deepEqual(await probe("errors()"), []);
  });

  // ---- geometry with a proportional font ------------------------------------

  await test("geometry with a proportional font: wrapped rows, pixel curswant, round trips", async () => {
    await probe(
      `updateOptions({ fontFamily: "DejaVu Sans, Liberation Sans, Arial, sans-serif", fontSize: 16 })`,
    );
    await probe("layout(420, 400)");
    const I = "i".repeat(160);
    const W = "W".repeat(60);
    const lines = [
      I,
      W,
      ...Array.from(
        { length: 80 },
        (_, n) => `line ${String(n)} ${"mixed iWiW ".repeat(8)}`,
      ),
    ];
    await probe(`setValue(${JSON.stringify(lines.join("\n"))})`);
    await sleep(200);
    const count = await probe("viewLineCount()");
    assert.ok(count > lines.length, `nothing wrapped (${String(count)} rows)`);

    // The rows of a wrapped line tile it, and model↔view round trips.
    const rows = [];
    for (let v = 1; v <= count; v++)
      rows.push(await probe(`viewLineRange(${String(v)})`));
    for (let v = 1; v < count; v++) {
      const [a, b] = [rows[v - 1], rows[v]];
      if (a.startLineNumber === b.startLineNumber)
        assert.equal(a.endColumn, b.startColumn);
      else assert.equal(b.startColumn, 1);
    }
    const firstRows = rows.filter((r) => r.startLineNumber === 1);
    assert.ok(firstRows.length >= 2, "the `i` line wraps");
    for (let v = 1; v <= 6; v++) {
      const r = rows[v - 1];
      assert.deepEqual(
        await probe(
          `modelToView(${String(r.startLineNumber)}, ${String(r.startColumn)})`,
        ),
        { viewLine: v, column: 1 },
      );
      assert.deepEqual(await probe(`viewToModel(${String(v)}, 1)`), {
        lineNumber: r.startLineNumber,
        column: r.startColumn,
      });
    }

    // positionAtX(xOf(p)) is p, on rendered rows and on one far below.
    await probe("setScrollTop(0)");
    const far = count - 3;
    const farRange = rows[far - 1];
    for (const v of [1, 2, firstRows.length + 1, far]) {
      const r = rows[v - 1];
      for (let c = r.startColumn; c < r.endColumn; c += 3) {
        const x = await probe(
          `xOf(${String(r.startLineNumber)}, ${String(c)})`,
        );
        assert.ok(x >= 0);
        assert.deepEqual(
          await probe(`positionAtX(${String(v)}, ${String(x)})`),
          { lineNumber: r.startLineNumber, column: c },
          `row ${String(v)} column ${String(c)}`,
        );
      }
    }
    // measuring an unrendered row leaves the scroll where it was
    assert.equal(await probe("scrollTop()"), 0);
    const xFar = await probe(
      `xOf(${String(farRange.startLineNumber)}, ${String(farRange.startColumn + 5)})`,
    );
    await probe(`scrollToViewLine(${String(far)}, "center")`);
    assert.equal(
      await probe(
        `xOf(${String(farRange.startLineNumber)}, ${String(farRange.startColumn + 5)})`,
      ),
      xFar,
    );
    await probe("setScrollTop(0)");

    // `j` keeps a pixel x: from column 41 of `iiii`, onto `WWWW` at about
    // the same x, which is a much smaller column.
    const x = await probe("xOf(1, 41)");
    const landed = await probe(`positionAtWantX(2, ${String(x)})`);
    assert.equal(landed.lineNumber, 2);
    assert.ok(
      landed.column < 41 && landed.column > 1,
      `column ${String(landed.column)}`,
    );
    const lx = await probe(`xOf(2, ${String(landed.column)})`);
    const next = await probe(`xOf(2, ${String(landed.column + 1)})`);
    assert.ok(
      lx <= x && x < next,
      `${String(lx)} <= ${String(x)} < ${String(next)}`,
    );
    // and back: `k` from there lands at the `i` covering that x
    const back = await probe(`positionAtWantX(1, ${String(x)})`);
    assert.equal(back.column, 41);

    // `gj`: the next row of the same wrapped line, at the same x
    const p = { l: 1, c: rows[0].startColumn + 10 };
    const px = await probe(`xOf(${String(p.l)}, ${String(p.c)})`);
    const down = await probe(`positionAtX(2, ${String(px)})`);
    assert.equal(down.lineNumber, 1);
    assert.equal(down.column, rows[1].startColumn + 10);
    // past the row's end: its last grapheme; past the line's last row: the line end
    assert.deepEqual(await probe("positionAtX(1, 1e6)"), {
      lineNumber: 1,
      column: rows[0].endColumn - 1,
    });
    const lastI = firstRows.length;
    assert.deepEqual(await probe(`positionAtX(${String(lastI)}, 1e6)`), {
      lineNumber: 1,
      column: I.length + 1,
    });
    assert.deepEqual(await probe("errors()"), []);
  });

  // ---- folding ----------------------------------------------------------------

  await test("folding: zc zo zM zR zj on Monaco's indentation folds, carets stay on a row", async () => {
    await probe("layout(600, 400)");
    const text = ["a", "  b", "    b1", "    b2", "  x", "c", "  d", "e"].join(
      "\n",
    );
    const keys = async (...ks) => {
      for (const k of ks) {
        if (k.length === 1 && k !== k.toLowerCase()) await key(k, ["shift"]);
        else await key(k);
      }
    };
    await probe(`setValue(${JSON.stringify(text)})`);
    // pressed at once: the regions are not Monaco's debounced ones yet
    await probe("setCursors([[3, 1]])");
    await keys("z", "c");
    assert.deepEqual(
      (await probe("folds()")).map(
        (r) => `${r.startLine}-${r.endLine}${r.collapsed ? "c" : ""}`,
      ),
      ["1-5", "2-4c", "6-7"],
    );
    assert.equal(await probe("viewLineCount()"), 6);
    // the cursor the fold hid went to its first line, and it is drawn
    assert.deepEqual((await probe("cursors()")).cursors[0].slice(0, 2), [2, 1]);
    assert.equal(await probe("monacoHasEngineCarets()"), true);
    await until("one caret", async () => (await probe("carets()")) === 1);
    await keys("z", "M");
    assert.equal(await probe("viewLineCount()"), 3);
    await keys("z", "R");
    assert.equal(await probe("viewLineCount()"), 8);
    await keys("z", "j");
    assert.deepEqual((await probe("cursors()")).cursors[0].slice(0, 2), [2, 1]);
    // an edit shifts the folds: the next zc sees the text as it is now
    await keys("g", "g", "O", "Escape");
    await keys("j", "z", "c");
    assert.equal((await probe("folds()")).filter((r) => r.collapsed).length, 1);
    // a closed fold is one line: j steps over it, dd takes it whole, and again at the text's end
    await probe(`setValue(${JSON.stringify(text)})`);
    await probe("setCursors([[2, 1]])");
    await keys("z", "c", "j");
    assert.deepEqual((await probe("cursors()")).cursors[0].slice(0, 2), [5, 1]);
    await keys("k", "d", "d");
    assert.equal(await probe("value()"), "a\n  x\nc\n  d\ne");
    await probe(`setValue("a\\nb\\n  c\\n  d")`);
    await probe("setCursors([[2, 1]])");
    await keys("z", "c", "d", "d");
    assert.equal(await probe("value()"), "a");
    assert.deepEqual(await probe("errors()"), []);
  });

  // ---- language facts ---------------------------------------------------------

  await test("language facts: :set editor.language sets the model's language, its comments from Monaco's configuration, gq's leader", async () => {
    await page(RESET);
    await probe(`setValue("a")`);
    const facts = async (ft) => {
      await probe(`ex(${JSON.stringify(`set editor.language ${ft}`)})`);
      // each language's configuration loads lazily, once a model has it
      let got;
      await until(`${ft}'s configuration`, async () => {
        got = await probe("language()");
        return ft === "plaintext" || got.lineComment || got.blockComment;
      });
      return got;
    };
    assert.deepEqual(await facts("rust"), {
      id: "rust",
      lineComment: "//",
      blockComment: ["/*", "*/"],
    });
    assert.deepEqual(await facts("python"), {
      id: "python",
      lineComment: "#",
      blockComment: ["'''", "'''"],
    });
    assert.deepEqual(await facts("markdown"), {
      id: "markdown",
      blockComment: ["<!--", "-->"],
    });
    // DevHub's own grammars: Nim's nesting block comment
    assert.deepEqual(await facts("nim"), {
      id: "nim",
      lineComment: "#",
      blockComment: ["#[", "]#"],
    });
    assert.deepEqual(await facts("plaintext"), { id: "plaintext" });
    // an alias is its language; an unknown name is refused, nothing changed
    assert.equal((await facts("sh")).id, "shell");
    await probe(`ex("set editor.language nosuchlanguage")`);
    assert.match(await probe("message()"), /^E: E474: .*その言語はありません/u);
    assert.equal((await probe("language()")).id, "shell");
    // gq takes the language's line comment: `//` is text in shell
    await probe(`ex("set editor.text_width 7")`);
    await probe(`setValue("// a b c d")`);
    await probe("setCursors([[1, 1]])");
    await key("g");
    await key("q");
    await key("q");
    assert.equal(await probe("value()"), "// a b\nc d");
    await facts("rust");
    await probe(`setValue("// a b c d")`);
    await probe("setCursors([[1, 1]])");
    await key("g");
    await key("q");
    await key("q");
    assert.equal(await probe("value()"), "// a b\n// c d");
    await probe(
      `ex("set editor.language plaintext | set editor.text_width 0")`,
    );
    assert.deepEqual(await probe("errors()"), []);
  });

  // ---- the session: windows, tab pages, the theme, the shared registers ------

  await test("two windows of a :vs side by side, each its own editor at its place, the keys the current one's", async () => {
    await page(RESET);
    await probe("layout(1000, 700)");
    await probe(`setValue("one\\ntwo\\n")`);
    await probe(`split("left")`);
    // The split is the tree's: one pane command, its new place the window.
    assert.deepEqual(workspaceTree.commands.at(-1).words.slice(0, 2), [
      "split",
      "left",
    ]);
    const windows = (await probe("windows()")).sort(
      (a, b) => a.editor.x - b.editor.x,
    );
    assert.equal(windows.length, 2);
    const [left, right] = windows;
    assert.equal(left.current, true);
    assert.ok(left.editor.x + left.editor.width < right.editor.x);
    assert.ok(right.editor.x + right.editor.width <= 1000);
    // Each window is drawn at its place's slot: the slots the tree laid.
    const slots =
      await page(`[...document.querySelectorAll(".editor-test-place")].map((place) => {
      const r = place.getBoundingClientRect();
      return { x: r.x, width: r.width, frames: place.querySelectorAll(".devhub-editor-frame").length };
    })`);
    assert.equal(slots.length, 2);
    assert.deepEqual(
      slots.map((one) => one.frames),
      [1, 1],
    );
    assert.equal(
      await page(`document.querySelectorAll(".monaco-editor").length`),
      2,
    );
    // One path line per window and no status line in any: the window's
    // one status bar shows the current window's items. No title of the
    // page's own (the tree draws the places' titles).
    assert.equal(
      await page(`document.querySelectorAll(".devhub-editor-path").length`),
      2,
    );
    assert.equal(
      await page(
        `document.querySelectorAll(${JSON.stringify(STATUS_ITEMS)} + ' [data-item="editor.mode"]').length`,
      ),
      1,
    );
    assert.equal((await statusItem("editor.mode")).text, "ノーマル");
    assert.equal(
      await page(`document.querySelectorAll(".devhub-editor-title").length`),
      0,
    );
    // One buffer, two windows: both show its text.
    assert.equal(left.value, "one\ntwo\n");
    assert.equal(right.value, "one\ntwo\n");
    // A yank in one window is put in the other: the registers are shared.
    await key("y");
    await key("y");
    await probe("close()");
    assert.equal((await probe("windows()")).length, 1);
    await key("p");
    assert.equal(await probe("value()"), "one\none\ntwo\n");
    await noLeak("two windows");
  });

  // The Editor has no window keys of its own (`<C-w>` is free there, the
  // workspace's `<D-q>` keys move between panes): the move is the tree's
  // `pane focus`, as the key runs it.
  await test("latency: pane focus right and left between two editor windows, from the command to the frame that draws the other window current", async () => {
    await probe(`split("right")`);
    await until(
      "two windows",
      async () => (await probe("windows()")).length === 2,
    );
    const currentId = () =>
      probe("windows()").then((all) => all.find((one) => one.current)?.window);
    // In the page: from the call (made as the command is sent) to the first
    // frame whose callback sees the other window current (the frame that
    // paints it).
    await page(`(() => {
      window.latencyRun = (target) => new Promise((resolve) => {
        const start = performance.now();
        const frame = () => {
          const now = performance.now();
          const current = window.devhubEditorProbe.windows().find((one) => one.current)?.window;
          if (current === target) resolve(now - start);
          else if (now - start > 2000) resolve(-1);
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
    })()`);
    const times = [];
    for (let i = 0; i < 20; i++) {
      const from = await currentId();
      const all = await probe("windows()");
      const there = all.find((one) => one.window !== from);
      const here = all.find((one) => one.window === from);
      const target = there.window;
      const direction = there.editor.x > here.editor.x ? "right" : "left";
      const measured = page(`window.latencyRun(${JSON.stringify(target)})`);
      await workspaceTree.act(["focus", direction]);
      times.push(await measured);
      await sleep(120);
    }
    const sorted = [...times].sort((a, b) => a - b);
    console.log(
      `# latency pane focus right/left: median ${sorted[10].toFixed(1)} ms, max ${sorted.at(-1).toFixed(1)} ms, all ${times.map((t) => t.toFixed(1)).join(" ")}`,
    );
    assert.ok(sorted[0] >= 0, "every switch was drawn");
    await probe("close()");
  });

  await test("tab pages are the tree's: a new one, and coming back shows the first's windows again", async () => {
    await probe(`split("above")`);
    await probe("tabNew()");
    const shape = async () =>
      (await probe("tabs()")).tabs.map(
        (tab) => tab.panes.filter((pane) => pane.of === "editor").length,
      );
    assert.deepEqual(await shape(), [2, 1]);
    assert.equal((await probe("session()")).currentTab, 1);
    assert.equal(
      await page(`document.querySelectorAll(".monaco-editor").length`),
      1,
    );
    assert.equal(await probe("value()"), "");
    assert.equal(await probe("currentFocused()"), true);
    await probe("nextTab()");
    assert.equal((await probe("session()")).currentTab, 0);
    assert.equal(
      await page(`document.querySelectorAll(".monaco-editor").length`),
      2,
    );
    assert.equal(await probe("value()"), "one\none\ntwo\n");
    assert.equal(await probe("currentFocused()"), true);
    assert.deepEqual(await probe("errors()"), []);
    assert.deepEqual(workspaceTree.anomalies, []);
  });

  await test("a window's scrollbar takes the pointer: a press in its track pages, its slider dragged", async () => {
    // In a tab page of its own, closed after: the test after starts where
    // the test before left it.
    await probe("tabNew()");
    const rectOf = (selector, i = 0) =>
      page(`(() => {
        const r = document.querySelectorAll(${JSON.stringify(selector)})[${String(i)}]?.getBoundingClientRect();
        return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      })()`);
    const centreOf = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    // the scrollbar: over the text at the window's right edge, 8px wide;
    // a press in its track below the slider pages down
    await probe(
      `setValue(${JSON.stringify(Array.from({ length: 300 }, (_, i) => `line ${String(i + 1)}`).join("\n"))})`,
    );
    await until(
      "the scrollbar",
      async () => (await rectOf(".monaco-editor .scrollbar.vertical")) !== null,
    );
    const bar = await rectOf(".monaco-editor .scrollbar.vertical");
    const text = await rectOf(".monaco-editor");
    assert.equal(bar.width, 8);
    assert.equal(bar.x + bar.width, text.x + text.width);
    assert.equal(await probe("scrollTop()"), 0);
    // Monaco's scrollbar takes the pointer (its pointerdown is
    // preventDefault'ed, so no mousedown is dispatched to wait for).
    const press = async (type, at, modifiers = []) => {
      win.webContents.sendInputEvent({
        type,
        x: Math.round(at.x),
        y: Math.round(at.y),
        button: "left",
        clickCount: 1,
        modifiers,
      });
      await sleep(120);
    };
    const slider = await rectOf(".monaco-editor .scrollbar.vertical .slider");
    await press("mouseDown", {
      x: bar.x + 4,
      y: slider.y + slider.height + 30,
    });
    await press("mouseUp", { x: bar.x + 4, y: slider.y + slider.height + 30 });
    await until("a page down", async () => (await probe("scrollTop()")) > 0);
    // the slider dragged: the window follows it
    const paged = await probe("scrollTop()");
    const grip = centreOf(
      await rectOf(".monaco-editor .scrollbar.vertical .slider"),
    );
    await press("mouseDown", grip);
    await press("mouseMove", { x: grip.x, y: grip.y + 20 }, ["leftButtonDown"]);
    await press("mouseMove", { x: grip.x, y: grip.y + 60 }, ["leftButtonDown"]);
    await press("mouseUp", { x: grip.x, y: grip.y + 60 });
    await until("dragged", async () => (await probe("scrollTop()")) > paged);
    assert.equal(await probe("currentFocused()"), true);
    assert.deepEqual(await probe("errors()"), []);
    await probe(`ex("q!")`);
    await probe(`ex("tabfirst")`);
    assert.equal((await probe("session()")).currentTab, 0);
  });

  await test("a change of the session: :tabnext (the Editor has no gt), and CTRL-^ from inside a command", async () => {
    await page(RESET);
    const editors = () =>
      page(`document.querySelectorAll(".monaco-editor").length`);
    assert.equal((await probe("session()")).currentTab, 0);
    await probe(`ex("tabnext")`);
    assert.equal((await probe("session()")).currentTab, 1);
    assert.equal(await editors(), 1);
    // The keys follow the current window.
    assert.equal(await probe("currentFocused()"), true);
    // The new tab page's window has buffer 1 as its alternate: CTRL-^
    // changes the buffer it shows mid-command, and it gets a new engine.
    await probe(`key("<C-^>")`);
    assert.equal(await probe("value()"), "one\none\ntwo\n");
    assert.equal(await probe("currentFocused()"), true);
    await probe(`ex("tabprevious")`);
    assert.equal((await probe("session()")).currentTab, 0);
    assert.equal(await editors(), 2);
    assert.equal(await probe("currentFocused()"), true);
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("a file's conflict compared: from its first change, ]c to the next", async () => {
    const path = join(scratch, "compared.txt");
    const lines = Array.from(
      { length: 300 },
      (_, n) => `line ${String(n + 1)}`,
    );
    writeFileSync(path, `${lines.join("\n")}\n`);
    await probe(`open(${JSON.stringify(path)})`);
    await until(
      "the file's text",
      async () => (await probe("value()")) === lines.join("\n"),
    );
    for (const k of "250Gx") await probe(`key(${JSON.stringify(k)})`);
    writeFileSync(path, `${lines.join("\n").replace("line 150", "disk")}\n`);
    await until(
      "the conflict's notice",
      async () => !!(await fileNotice("conflict:")),
    );
    await pressFileNotice(await fileNotice("conflict:"), 0);
    const numbers = () =>
      page(`[...document.querySelectorAll(
        '[data-view="diff"] .modified .line-numbers.active-line-number',
      )].map((one) => one.textContent.trim())`);
    const at = async (line) =>
      until(`the cursor on line ${line}`, async () =>
        (await numbers()).includes(line),
      );
    await at("150");
    await key("]");
    await key("c");
    await at("250");
    // The status bar is the comparison's, not the text's under it.
    const said = () =>
      page(
        `document.querySelector(${JSON.stringify(STATUS_ITEMS)}).textContent`,
      );
    await until("the status bar on the comparison", async () => {
      const now = await said();
      return now.includes("差分: エディタ側") && now.includes("250 行、1 列");
    });
    await key("Tab");
    await until("the disk's side, at the same line", async () => {
      const now = await said();
      return now.includes("差分: ディスク側") && now.includes("250 行、1 列");
    });
    await key("Tab");
    // In the middle of the view, with the lines after it.
    await until("the lines after it", async () =>
      page(`[...document.querySelectorAll(
        '[data-view="diff"] .modified .line-numbers',
      )].some((one) => Number(one.textContent) >= 258)`),
    );
    await key("]");
    await key("c");
    await at("150");
    await probe(`ex("e!")`);
    await until(
      "the diff over with the conflict",
      async () =>
        !(await page(`!!document.querySelector('[data-view="diff"]')`)),
    );
    await emptied();
  });

  await test("a file: read, written at its hash, reloaded, a conflict, deleted", async () => {
    const path = join(scratch, "notes.txt");
    writeFileSync(path, "one\ntwo\n");
    // What the tests before this one were told is theirs.
    const saidBefore = notices.length;
    const value = () => probe("value()");
    const message = () => probe("message()");
    await probe(`open(${JSON.stringify(path)})`);
    await until("the file's text", async () => (await value()) === "one\ntwo");
    assert.deepEqual(await probe("buffer()"), {
      path,
      modified: false,
      conflict: false,
    });
    await probe(`key("x")`);
    assert.equal(await value(), "ne\ntwo");
    assert.equal((await probe("buffer()")).modified, true);
    await until("main told of the modified buffer", () =>
      modifiedNames.at(-1)?.some((name) => name.endsWith("notes.txt")),
    );
    await probe(`ex("w")`);
    await until("the write", () => readFileSync(path, "utf8") === "ne\ntwo\n");
    // A write says nothing: the buffer is no longer modified.
    await until(
      "the buffer saved",
      async () => !(await probe("buffer()")).modified,
    );
    assert.equal(writes.at(-1).bytes, 7);
    // Nothing is said of a write the person asked for and sees done.
    assert.deepEqual(
      notices.slice(saidBefore).filter((one) => one.level === "info"),
      [],
    );
    assert.equal(
      modifiedNames.at(-1).some((name) => name.endsWith("notes.txt")),
      false,
    );

    // Unmodified: reloaded at once, one undo step.
    writeFileSync(path, "ne\nTWO\nthree\n");
    await until("the reload", async () => (await value()) === "ne\nTWO\nthree");
    // A reload says nothing: the text is on screen.
    assert.deepEqual(
      notices.slice(saidBefore).filter((one) => one.level === "info"),
      [],
    );
    assert.equal((await probe("buffer()")).modified, false);
    await probe(`key("u")`);
    assert.equal(await value(), "ne\ntwo");
    assert.equal((await probe("buffer()")).modified, true);

    // Unmodified and reloaded: nothing to tell beyond the status bar.
    assert.equal(await fileNotice("conflict:"), undefined);
    // Modified: a conflict, a notice while it holds; :w is refused, :w! overwrites.
    writeFileSync(path, "an Agent's\n");
    await until("the conflict", async () => (await probe("buffer()")).conflict);
    await until(
      "the conflict's notice",
      async () => !!(await fileNotice("conflict:")),
    );
    const conflict = await fileNotice("conflict:");
    assert.match(
      conflict.summary,
      /notes\.txt がディスク上で変更されました。エディタにも保存していない変更があります$/u,
    );
    assert.deepEqual(conflict.actions, [
      "差分を見る",
      "再読み込み",
      "上書き保存",
    ]);
    // No Vim code, which is written `W12:` / `E37:` (not an `E7` inside
    // the test's random directory name, `devhub-editor-test-CE7Ho8`).
    assert.doesNotMatch(conflict.summary, /\b(?:W12|E\d+):/u);
    // Said once while it holds, not in the status bar.
    assert.doesNotMatch((await message()) ?? "", /W12|ディスク/u);
    assert.equal(await value(), "ne\ntwo");
    // The status bar marks it, in the warning role.
    await until(
      "the status bar's conflict flag, in the warning role",
      async () => {
        const file = await statusItem("editor.file");
        return file?.tone === "warning" && file.text === "競合";
      },
    );
    const beforeWrite = notices.length;
    await probe(`ex("w")`);
    await until("the refused write said at the cursor", async () =>
      /notes\.txt を保存しませんでした: ディスク上で変更されています.*:w!/u.test(
        (await probe("float()"))?.text ?? "",
      ),
    );
    assert.equal(notices.length, beforeWrite);
    assert.equal(readFileSync(path, "utf8"), "an Agent's\n");
    assert.equal(
      notices
        .slice(beforeWrite)
        .filter((one) => one.key?.startsWith("conflict:")).length,
      0,
    );
    // The buffer's file facts stand over its text, never a toast.
    assert.equal(
      notices.filter((one) =>
        /^(?:conflict|gone|read|write):/u.test(one.key ?? ""),
      ).length,
      0,
    );
    // 差分を見る: the disk's text beside the Editor's, over the window's; the
    // keys are the diff's, `:` is still the window's, `q` puts it away.
    const compared = () =>
      page(`(() => {
        const diff = document.querySelector('[data-view="diff"]');
        if (diff === null) return null;
        const text = (side) =>
          [...diff.querySelectorAll(".editor." + side + " .view-line")]
            .map((line) => line.textContent.replaceAll("\u00a0", " "));
        return {
          old: text("original"),
          new: text("modified"),
          asks: document.querySelectorAll(".devhub-editor-file-asks").length,
          marked: diff.querySelectorAll(".line-insert, .line-delete").length > 0,
        };
      })()`);
    await pressFileNotice(conflict, 0);
    await until("the disk beside the Editor's text", async () => {
      const now = await compared();
      return now?.marked && now.old.length > 0 && now.new.length > 1;
    });
    const { old, new: mine, asks } = await compared();
    assert.deepEqual(old, ["an Agent's"]);
    assert.deepEqual(mine, ["ne", "two"]);
    assert.equal(asks, 0);
    assert.equal(await probe("float()"), null);
    // One side has the keys: its caret is filled, the other's hollow.
    const filledCarets = () =>
      page(`["original", "modified"].map((side) =>
        [...document.querySelectorAll('[data-view="diff"] .editor.' + side + ' .devhub-caret')]
          .filter((one) => getComputedStyle(one).boxShadow === "none").length)`);
    await until(
      "the Editor's side alone with a filled caret",
      async () => (await filledCarets()).join() === "0,1",
    );
    await key("Tab");
    await until(
      "the disk's side alone with a filled caret",
      async () => (await filledCarets()).join() === "1,0",
    );
    await key("Tab");
    if (SHOTS !== undefined)
      writeFileSync(
        join(SHOTS, "disk-diff.png"),
        (await win.webContents.capturePage()).toPNG(),
      );
    await key("x");
    assert.equal(await value(), "ne\ntwo");
    await key(":");
    await until(
      "the window's own line",
      async () => (await probe("cmdline()")).awaited === ":",
    );
    await key("c", ["control"]);
    await until(
      "the line left",
      async () => (await probe("cmdline()")).awaited === null,
    );
    assert.notEqual(await compared(), null);
    await key("q");
    await until("the diff put away", async () => (await compared()) === null);
    // 再読み込み on the notice (`:e!`): the disk's text, the buffer's one u
    // away, and the conflict over: its notice closes.
    await pressFileNotice(conflict, 1);
    await until(
      "the disk's text",
      async () => (await value()) === "an Agent's",
    );
    assert.deepEqual(await probe("buffer()"), {
      path,
      modified: false,
      conflict: false,
    });
    await until(
      "the conflict's notice closed",
      async () => !(await fileNotice("conflict:")),
    );
    await probe(`key("u")`);
    assert.equal(await value(), "ne\ntwo");
    assert.equal((await probe("buffer()")).modified, true);
    await probe(`ex("w!")`);
    await until(
      "the overwrite",
      () => readFileSync(path, "utf8") === "ne\ntwo\n",
    );
    await until(
      "the conflict cleared",
      async () => !(await probe("buffer()")).conflict,
    );

    // Deleted: kept, modified, a notice while it is gone; 保存 writes it back.
    unlinkSync(path);
    await until("the gone notice", async () => !!(await fileNotice("gone:")));
    const gone = await fileNotice("gone:");
    assert.match(gone.summary, /notes\.txt はディスク上から削除されました$/u);
    assert.deepEqual(gone.actions, ["保存"]);
    assert.equal((await probe("buffer()")).modified, true);
    await pressFileNotice(gone, 0);
    await until(
      "written back",
      () => existsSync(path) && readFileSync(path, "utf8") === "ne\ntwo\n",
    );
    await until(
      "the gone notice closed",
      async () => !(await fileNotice("gone:")),
    );

    // A write that fails: a notice of the buffer's with 再試行, until it is written.
    await probe(`key("x")`);
    const unsaved = await value();
    chmodSync(path, 0o444);
    await probe(`ex("w")`);
    await until(
      "the failed write's notice",
      async () => !!(await fileNotice("write:")),
    );
    const failedWrite = await fileNotice("write:");
    assert.match(failedWrite.summary, /notes\.txt を保存できませんでした$/u);
    assert.deepEqual(failedWrite.actions, ["再試行"]);
    assert.equal((await probe("buffer()")).modified, true);
    // The failure is thrown bare by this file's own handler, not in words of
    // main's, so the page logs what it was: that, once, and nothing before it.
    await until("the failed write logged", () => logged.length > 0);
    assert.equal(logged.length, 1, logged.join("\n"));
    assert.match(logged[0], /^error: .*EACCES: .*notes\.txt'$/u);
    logged.length = 0;
    chmodSync(path, 0o644);
    await pressFileNotice(failedWrite, 0);
    await until(
      "the retried write",
      () => readFileSync(path, "utf8") === `${unsaved}\n`,
    );
    await until(
      "the failed write's notice closed",
      async () => !(await fileNotice("write:")),
    );
    assert.equal((await probe("buffer()")).modified, false);

    // In conflict and then deleted: there is no disk version to conflict
    // with any more, so the notice is the deleted one, not "changed".
    await probe(`key("x")`);
    writeFileSync(path, "the Agent again\n");
    await until(
      "the second conflict's notice",
      async () => !!(await fileNotice("conflict:")),
    );
    unlinkSync(path);
    await until(
      "the deleted notice",
      async () => !!(await fileNotice("gone:")),
    );
    await until(
      "the conflict's notice closed",
      async () => !(await fileNotice("conflict:")),
    );
    assert.equal((await probe("buffer()")).conflict, false);
    assert.equal((await probe("buffer()")).modified, true);
    await probe(`ex("w")`);
    await until("written back", () => existsSync(path));
    await until(
      "the deleted notice closed",
      async () => !(await fileNotice("gone:")),
    );
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("a file's final line end ends its last line ('eol', 'fixeol'): G, o and :w as Vim's", async () => {
    const path = join(scratch, "ten.txt");
    const ten = `${Array.from({ length: 10 }, (_, i) => `line ${String(i + 1)}`).join("\n")}\n`;
    writeFileSync(path, ten);
    const value = () => probe("value()");
    const message = () => probe("message()");
    await probe(`open(${JSON.stringify(path)})`);
    // Ten lines, not an eleventh empty one after them.
    await until(
      "the file's lines",
      async () => (await value()) === ten.slice(0, -1),
    );
    await probe(`key("G")`);
    assert.deepEqual((await probe("cursors()")).cursors, [[10, 1, 10, 1]]);
    await probe(`key("o")`);
    await probe(`primitive("type", "eleven")`);
    await probe(`key("<Esc>")`);
    await probe(`ex("w")`);
    await until(
      "the write",
      () => readFileSync(path, "utf8") === `${ten}eleven\n`,
    );
    await until(
      "the buffer saved",
      async () => !(await probe("buffer()")).modified,
    );

    // A file read without one is written with one (editor.fix_end_of_line),
    // and kept without one when it is false, said as [noeol].
    const bare = join(scratch, "bare.txt");
    writeFileSync(bare, "a\nb");
    await probe(`open(${JSON.stringify(bare)})`);
    await until("bare.txt", async () => (await value()) === "a\nb");
    assert.equal(await probe(`ex("set editor.end_of_line")`), undefined);
    await until("noeol", async () =>
      /^editor\.end_of_line = false（このバッファ）$/u.test(
        (await message()) ?? "",
      ),
    );
    await probe(`ex("set editor.fix_end_of_line false")`);
    const beforeBare = writes.length;
    await probe(`ex("w")`);
    await until("bare.txt written", () => writes.length > beforeBare);
    assert.equal(writes.at(-1).bytes, 3);
    assert.equal(readFileSync(bare, "utf8"), "a\nb");
    await probe(`ex("set editor.fix_end_of_line true")`);
    await probe(`ex("w")`);
    await until(
      "the line end added",
      () => readFileSync(bare, "utf8") === "a\nb\n",
    );
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("a container file: :e container:/…, read, marked, followed and written in the container", async () => {
    const inside = join(CONTAINER, "etc/hosts");
    mkdirSync(join(CONTAINER, "etc"), { recursive: true });
    writeFileSync(inside, "127.0.0.1 localhost\n");
    // The machine's /etc/hosts is not it: nothing of it is read here.
    const value = () => probe("value()");
    await probe(`ex("tabe container:/etc/hosts")`);
    await until(
      "the container file's text",
      async () => (await value()) === "127.0.0.1 localhost",
    );
    // The name is the window's path line's; what holds of it, the bar's.
    await until("the marks", () =>
      page(
        `[...document.querySelectorAll(".devhub-editor-path")].some((line) => line.title.startsWith("api:/etc/hosts"))`,
      ),
    );
    // Its place is named for the tree's title and tab as a container's.
    const focusedLabel = () => {
      const shown = workspaceTree.layout?.tabs[workspaceTree.layout.active];
      return shown === undefined
        ? undefined
        : workspaceTree.labels[shown.focused];
    };
    await until(
      "the place's label",
      () => focusedLabel() === "[コンテナ] /etc/hosts",
    );
    assert.match((await statusItem("editor.flags")).text, /コンテナ/u);
    // Changed in the container: reloaded, as a machine file is.
    writeFileSync(inside, "127.0.0.1 localhost api\n");
    await until(
      "the reload",
      async () => (await value()) === "127.0.0.1 localhost api",
    );
    await probe(`key("x")`);
    await probe(`ex("w")`);
    await until(
      "the write in the container",
      () => readFileSync(inside, "utf8") === "27.0.0.1 localhost api\n",
    );
    await until(
      "the buffer saved",
      async () => !(await probe("buffer()")).modified,
    );
    assert.equal(writes.at(-1).bytes, 23);
    await probe(`ex("tabclose")`);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("file ex commands: :e, :w {file}, E13, :w >>, :r, :sav", async () => {
    const path = join(scratch, "files-a.txt");
    const other = join(scratch, "files-b.txt");
    writeFileSync(path, "one\ntwo\n");
    const value = () => probe("value()");
    await probe(`ex("e ${path}")`);
    await until("the file's text", async () => (await value()) === "one\ntwo");
    // :w {file}: a copy, this buffer is not saved by it.
    await probe(`key("x")`);
    await probe(`ex("w ${other}")`);
    await until(
      "the copy",
      () => existsSync(other) && readFileSync(other, "utf8") === "ne\ntwo\n",
    );
    assert.deepEqual(
      { created: writes.at(-1).created, bytes: writes.at(-1).bytes },
      { created: true, bytes: 7 },
    );
    assert.equal((await probe("buffer()")).modified, true);
    assert.equal(readFileSync(path, "utf8"), "one\ntwo\n");
    // The file is there: asked, as Save As asks; 上書き overwrites.
    writeFileSync(other, "theirs\n");
    const beforeExists = notices.length;
    await probe(`ex("w ${other}")`);
    await until("the question", () =>
      notices
        .slice(beforeExists)
        .some((one) => /files-b\.txt は既にあります。$/u.test(one.summary)),
    );
    const exists = notices
      .slice(beforeExists)
      .find((one) => /files-b\.txt は既にあります。$/u.test(one.summary));
    assert.equal(exists.key, undefined);
    assert.deepEqual(exists.actions, ["上書き"]);
    assert.equal(readFileSync(other, "utf8"), "theirs\n");
    pressNotice(exists, 0);
    await until(
      "the overwrite",
      () => readFileSync(other, "utf8") === "ne\ntwo\n",
    );
    // A part of the buffer, appended.
    await probe(`ex("2w >> ${other}")`);
    await until(
      "the append",
      () => readFileSync(other, "utf8") === "ne\ntwo\ntwo\n",
    );
    // :r below the line, one undo step.
    await probe(`ex("r ${other}")`);
    await until(
      "the lines",
      async () => (await value()) === "ne\nne\ntwo\ntwo\ntwo",
    );
    await probe(`key("u")`);
    assert.equal(await value(), "ne\ntwo");
    const beforeNope = notices.length;
    await probe(`ex("r ${join(scratch, "nope.txt")}")`);
    await until("the missing file's notice", () =>
      notices
        .slice(beforeNope)
        .some((one) => /nope\.txt はありません。$/u.test(one.summary)),
    );
    // :sav: the buffer is that file, saved.
    const saved = join(scratch, "files-c.txt");
    await probe(`ex("sav ${saved}")`);
    await until(
      "the new file",
      () => existsSync(saved) && readFileSync(saved, "utf8") === "ne\ntwo\n",
    );
    assert.deepEqual(await probe("buffer()"), {
      path: saved,
      modified: false,
      conflict: false,
    });
    // :e! reads the file again.
    writeFileSync(saved, "ne\ntwo\n");
    await probe(`key("x")`);
    await probe(`ex("e!")`);
    await until("the file again", async () => (await value()) === "ne\ntwo");
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  /** Type text as the OS does, a key at a time. */
  async function type(text) {
    for (const ch of text) {
      await key(ch, /[A-Z:?"]/u.test(ch) ? ["shift"] : []);
    }
  }

  await test("the : line: one line of the Editor's component, in insert mode; <CR> runs the cursor's line", async () => {
    await page(RESET);
    await probe(`setValue("alpha\\nbeta\\ngamma\\n")`);
    await type(":");
    let line = await probe("cmdline()");
    assert.equal(line.awaited, ":");
    assert.equal(line.focused, true);
    assert.equal(line.mode, "insert");
    await type("3");
    await key("Enter");
    assert.deepEqual((await probe("cursors()")).cursors, [[3, 1, 3, 1]]);
    // a line that says nothing leaves nothing: what was typed is not echoed
    line = await probe("cmdline()");
    assert.equal(line.awaited, null);
    assert.equal(await probe("currentFocused()"), true);
    // <Up> with no row chosen puts the line typed before in the line;
    // CTRL-W and CTRL-U edit as in insert mode; <Esc> is normal mode, and
    // <Esc> there leaves
    await type(":");
    await key("Up");
    assert.equal((await probe("cmdline()")).value, "3");
    // <Down> goes back to what was typed, then to the rows under the line;
    // the one chosen is put in the line by <Tab>
    await key("Down");
    assert.equal((await probe("cmdline()")).value, "");
    await key("Down");
    assert.equal((await probe("cmdline()")).value, "");
    await key("Tab");
    assert.equal((await probe("cmdline()")).value, "3");
    await key("End");
    await type(" foo");
    await key("w", ["control"]);
    assert.equal((await probe("cmdline()")).value, "3 ");
    // CTRL-U deletes what is before the cursor: the row <Tab> put in the
    // line is this insert's own text, as what was typed after it
    await key("u", ["control"]);
    assert.equal((await probe("cmdline()")).value, "");
    await key("Escape");
    line = await probe("cmdline()");
    assert.equal(line.awaited, ":");
    assert.equal(line.mode, "normal");
    await key("Escape");
    assert.equal((await probe("cmdline()")).awaited, null);
    // CTRL-R {register}: a yank put in the line
    await key("y");
    await key("i");
    await key("w");
    await type(":");
    await key("r", ["control"]);
    await type('"');
    assert.equal((await probe("cmdline()")).value, "gamma");
    // CTRL-C leaves it, in any mode
    await key("c", ["control"]);
    assert.equal((await probe("cmdline()")).awaited, null);
    // a click into the window while the line is open: the keys stay the line's
    await type(":ab");
    const at = await probe("clientPoint(1, 2)");
    await mouse("mouseDown", at);
    await mouse("mouseUp", at);
    await key("x");
    line = await probe("cmdline()");
    assert.equal(line.awaited, ":");
    assert.equal(line.value, "abx");
    assert.equal(line.focused, true);
    await key("c", ["control"]);
    assert.deepEqual(await probe("errors()"), []);
    // a command that failed: the line again, what was typed and why under
    // it, as a quick input's validation message; no notice, no message row
    const beforeFrob = notices.length;
    await type(":frob");
    await key("Enter");
    line = await probe("cmdline()");
    assert.equal(line.awaited, ":");
    assert.equal(line.value, "frob");
    assert.equal(line.focused, true);
    assert.equal(line.note, "frob というコマンドはありません");
    assert.deepEqual(notices.slice(beforeFrob), []);
    // the line edited: the note is about another text, and goes
    await type("x");
    line = await probe("cmdline()");
    assert.equal(line.value, "frobx");
    assert.equal(line.note, null);
    await key("c", ["control"]);
    assert.equal((await probe("cmdline()")).awaited, null);
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("a paste in the command line is one line", async () => {
    await clipboard.writeText("two\nlines\n");
    await type(":");
    win.webContents.paste();
    await until(
      "the paste",
      async () => (await probe("cmdline()")).value === "two lines",
    );
    await key("c", ["control"]);
  });

  await test("/ previews its match as it is typed; <Esc> puts the view back", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${String(i)}`);
    lines[150] = "needle";
    await probe(`setValue(${JSON.stringify(lines.join("\n"))})`);
    const top = await probe("scrollTop()");
    await type("/need");
    assert.ok((await probe("scrollTop()")) > top);
    // the command line's own rule, as for `:`: <Esc> is its normal mode,
    // and <Esc> there leaves it
    await key("Escape");
    assert.equal((await probe("cmdline()")).mode, "normal");
    await key("Escape");
    assert.equal((await probe("cmdline()")).awaited, null);
    assert.equal(await probe("scrollTop()"), top);
    await type("/needle");
    await key("Enter");
    assert.deepEqual((await probe("cursors()")).cursors, [[151, 1, 151, 1]]);
  });

  await test("a search says what it finds in its field (3/17, 0/0); finding nothing says nothing else", async () => {
    await probe(
      `setValue(${JSON.stringify("alpha\nbeta\nalpha\ngamma\nalpha")})`,
    );
    await probe(`key("g")`);
    await probe(`key("g")`);
    const beforeSearch = notices.length;
    await type("/alpha");
    let line = await probe("cmdline()");
    assert.equal(line.count, "2/3");
    assert.equal(line.none, false);
    await type("x");
    line = await probe("cmdline()");
    assert.equal(line.count, "0/0");
    assert.equal(line.none, true);
    // Enter on no match: the line closes, the cursor stays, nothing is said.
    await key("Enter");
    line = await probe("cmdline()");
    assert.equal(line.awaited, null);
    assert.equal(line.float, null);
    assert.deepEqual((await probe("cursors()")).cursors, [[1, 1, 1, 1]]);
    // n with no match: nothing moves, nothing is said.
    await key("n");
    line = await probe("cmdline()");
    assert.equal(line.float, null);
    assert.deepEqual((await probe("cursors()")).cursors, [[1, 1, 1, 1]]);
    // A pattern that does not compile: said in the field.
    await type("/(");
    line = await probe("cmdline()");
    assert.equal(line.count, "無効なパターン");
    assert.equal(line.none, true);
    await key("Escape");
    await key("Escape");
    assert.equal((await probe("cmdline()")).awaited, null);
    // A mark that is not set: the key does nothing.
    await key("'");
    await key("z");
    line = await probe("cmdline()");
    assert.equal(line.float, null);
    assert.deepEqual(notices.slice(beforeSearch), []);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test(":s previews its matches as it is typed; :s///c asks in the message row", async () => {
    await probe(`setValue("one a\\ntwo a a\\nthree")`);
    await probe("setCursors([[1, 1]])");
    const lit = (kind) =>
      page(`document.querySelectorAll(".devhub-highlight-${kind}").length`);
    await type(":%s/a/");
    await until("the preview", async () => (await lit("substitute")) === 2);
    await type("x/g");
    await until("every match", async () => (await lit("substitute")) === 3);
    // <Esc> is the line's normal mode; <Esc> there leaves it
    await key("Escape");
    await key("Escape");
    await until("no preview", async () => (await lit("substitute")) === 0);
    await type(":%s/a/b/gc");
    await key("Enter");
    const question = () =>
      page(`(() => {
        const q = document.querySelector(".devhub-editor-question");
        return q && {
          text: q.textContent,
          font: getComputedStyle(q).fontFamily,
          quoted: getComputedStyle(q.querySelector(".devhub-editor-question-quoted")).fontFamily,
        };
      })()`);
    const asked = await question();
    assert.ok(asked, "the question is shown");
    assert.match(asked.text, /置換後/u);
    assert.match(asked.text, /Ctrl\+E/u);
    assert.doesNotMatch(asked.font, /monospace/u);
    assert.match(asked.quoted, /monospace/u);
    assert.equal(await lit("incsearch"), 1);
    await key("y");
    await key("n");
    // the cursor is on the match it asks about
    assert.deepEqual((await probe("cursors()")).cursors, [[2, 7, 2, 7]]);
    await key("y");
    assert.equal(await question(), null);
    assert.equal(await lit("incsearch"), 0);
    assert.equal(await probe("value()"), "one b\ntwo a b\nthree");
    await key("u");
    assert.equal(await probe("value()"), "one a\ntwo a a\nthree");
  });

  await test("a command's output is a read-only buffer below, the focus where it was; every key, search, yank and :q is the buffer's own", async () => {
    await probe(
      `setValue(${JSON.stringify(Array.from({ length: 60 }, (_, i) => `l${String(i)}`).join("\n"))})`,
    );
    // forty jumps to forty lines
    for (let i = 1; i <= 40; i++) {
      for (const digit of String(i)) await probe(`key("${digit}")`);
      await probe(`key("G")`);
    }
    const before = {
      where: await here(),
      cursors: await probe("cursors()"),
      mode: await probe("mode()"),
    };
    const windowsBefore = (await probe("windows()")).length;
    await type(":jumps");
    await key("Enter");
    // Below, in a window of its own; the focus, the cursor and the mode
    // exactly where they were.
    let windows = await probe("windows()");
    assert.equal(windows.length, windowsBefore + 1);
    const output = windows.find((one) =>
      (one.value ?? "").startsWith(" jump line  col file/text"),
    );
    assert.ok(output, "the :jumps output in a window");
    assert.equal(output.current, false);
    assert.deepEqual(await here(), before.where);
    assert.deepEqual(await probe("cursors()"), before.cursors);
    assert.equal(await probe("mode()"), before.mode);
    assert.equal(await probe("currentFocused()"), true);
    // Run again while it is shown: the same window, its text again, the
    // focus where it was.
    await type(":jumps");
    await key("Enter");
    windows = await probe("windows()");
    assert.equal(windows.length, windowsBefore + 1);
    assert.deepEqual(await here(), before.where);
    assert.deepEqual(await probe("cursors()"), before.cursors);
    // The person goes there with the window commands: it is a buffer.
    await pane("go", "down");
    const there = await probe("where()");
    assert.equal(there.name, ":jumps");
    assert.equal(there.readOnly, true);
    await key("G", ["shift"]);
    assert.ok((await probe("cursors()")).cursors[0][0] >= 40);
    await type("/l1");
    await key("Enter");
    const found = await probe("where()");
    const lines = (await probe("value()")).split("\n");
    assert.match(lines[found.cursor[0] - 1], / l1$/u);
    await type("yy");
    // Read-only: an edit is refused, the text as it was.
    const text = await probe("value()");
    await type("dd");
    assert.equal(await probe("value()"), text);
    // `:q` closes it; the window above has the keys again.
    await type(":q");
    await key("Enter");
    assert.equal((await probe("windows()")).length, windowsBefore);
    assert.equal((await probe("where()")).number, before.where.number);
    assert.equal(await probe("currentFocused()"), true);
    // What `yy` yanked there is in the unnamed register: `P` puts it here.
    const mine = await probe("value()");
    await type("P");
    assert.ok(
      (await probe("value()")).includes(`${lines[found.cursor[0] - 1]}\n`),
    );
    await type("u");
    assert.equal(await probe("value()"), mine);
    // One line is an info notice: no window.
    await type(":=");
    await key("Enter");
    assert.equal((await probe("windows()")).length, windowsBefore);
    await until("the line count as an info notice", () =>
      notices.some(
        (one) => one.level === "info" && /^全 \d+ 行$/u.test(one.summary),
      ),
    );
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("each window's editor fills its frame under its path line: no band, no status line", async () => {
    await probe("layout(innerWidth, innerHeight)");
    await probe(`split("left")`);
    for (const g of await probe("geometry()")) {
      // its path line across the frame's top, the editor right under it
      assert.deepEqual(
        { x: g.path.x, y: g.path.y, width: g.path.width },
        { x: g.frame.x, y: g.frame.y, width: g.frame.width },
      );
      assert.ok(g.path.height > 0);
      assert.deepEqual(
        { x: g.host.x, y: g.host.y, width: g.host.width },
        { x: g.frame.x, y: g.path.y + g.path.height, width: g.frame.width },
      );
      assert.deepEqual(g.monaco, g.host);
      assert.deepEqual(g.layout, {
        width: g.host.width,
        height: g.host.height,
      });
      // to the frame's foot: the window has no status line of its own
      assert.equal(g.host.y + g.host.height, g.frame.y + g.frame.height);
    }
    // no band for a scrollbar either: a window's scrollbar is drawn over
    // its text, at its right edge, 8px wide
    for (const [bar, editor] of await page(
      `[...document.querySelectorAll(".monaco-editor")].flatMap((e) => [...e.querySelectorAll(".scrollbar.vertical")].map((s) => [s.getBoundingClientRect(), e.getBoundingClientRect()].map((r) => [r.x, r.y, r.width, r.height])))`,
    )) {
      assert.equal(bar[2], 8);
      assert.equal(bar[0] + bar[2], editor[0] + editor[2]);
      assert.ok(
        bar[1] >= editor[1] && bar[1] + bar[3] <= editor[1] + editor[3],
      );
    }
    await probe("close()");
  });

  await test("hot exit: modified buffers survive a reload with their text and cursors, a changed file as a conflict", async () => {
    const hot = join(scratch, "hot.txt");
    const agent = join(scratch, "agent.txt");
    writeFileSync(hot, "one\ntwo\n");
    writeFileSync(agent, "mine\n");
    const value = () => probe("value()");
    const kept = keptBuffers;
    const keptPaths = () => kept().map((b) => b.path ?? b.text);
    const toTabOf = async (path) => {
      for (let i = 0; i < 8 && (await probe("buffer()")).path !== path; i++)
        await probe("nextTab()");
      assert.equal((await probe("buffer()")).path, path);
    };
    await probe(`open(${JSON.stringify(hot)})`);
    await until("hot.txt", async () => (await value()) === "one\ntwo");
    await probe(`key("x")`);
    await probe(`key("j")`);
    await probe(`key("l")`);
    await probe("tabNew()");
    await probe(`open(${JSON.stringify(agent)})`);
    await until("agent.txt", async () => (await value()) === "mine");
    await probe(`key("x")`);
    await probe("tabNew()");
    await probe(`ex("norm ihello")`);
    assert.equal(await value(), "hello");
    await until("main keeps the three", () =>
      [hot, agent, "hello"].every((one) => keptPaths().includes(one)),
    );
    const record = kept().find((b) => b.path === hot);
    assert.equal(record.text, "ne\ntwo");
    assert.equal(record.kind, "file");
    assert.equal(typeof record.base, "string");
    assert.equal(kept().find((b) => b.text === "hello").kind, "untitled");
    // Only the buffer that changed is sent again, as its chunks.
    const numberOf = (path) => kept().find((b) => b.path === path).number;
    const sentBefore = new Map(backupsSent);
    await toTabOf(hot);
    await probe(`key("x")`);
    await until(
      "hot.txt sent again",
      () => kept().find((b) => b.path === hot)?.text === "ne\nto",
    );
    assert.equal(
      backupsSent.get(numberOf(agent)),
      sentBefore.get(numberOf(agent)),
    );
    assert.ok(Array.isArray(backups.get(numberOf(hot)).chunks));
    await probe(`key("u")`);
    await until(
      "hot.txt as it was",
      () => kept().find((b) => b.path === hot)?.text === "ne\ntwo",
    );
    for (let i = 0; i < 8 && (await value()) !== "hello"; i++)
      await probe("nextTab()");

    // The tree's tabs, which the page's windows are places of again after.
    const tabsBefore = (await probe("session()")).tabs;
    // DevHub is gone a while: an Agent edits agent.txt meanwhile.
    writeFileSync(agent, "an Agent's\n");
    restarting = true;
    await page("window.beforeTheRestart = true");
    win.webContents.reload();
    await until("the page again", () =>
      page(
        `!window.beforeTheRestart && !!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`,
      ),
    );
    win.webContents.focus();

    // The untitled buffer: its text, modified; undo goes back to empty.
    assert.equal((await probe("session()")).tabs, tabsBefore);
    assert.equal(await value(), "hello");
    assert.equal((await probe("buffer()")).modified, true);
    await until("the conflict's notice for agent.txt", async () =>
      (await probe("fileNotices()")).some(
        (one) =>
          one.key.startsWith("conflict:") &&
          /agent\.txt がディスク上で変更されました/u.test(one.summary),
      ),
    );
    await probe(`key("u")`);
    assert.equal(await value(), "");
    assert.equal((await probe("buffer()")).modified, false);
    await probe("close()");

    // agent.txt: its kept text, flagged; written with :w!, nothing is kept.
    await toTabOf(agent);
    assert.equal(await value(), "ine");
    assert.deepEqual(await probe("buffer()"), {
      path: agent,
      modified: true,
      conflict: true,
    });
    await probe(`ex("w!")`);
    await until("the overwrite", () => readFileSync(agent, "utf8") === "ine\n");
    await until("agent.txt no longer kept", () => !keptPaths().includes(agent));
    await probe("close()");

    // hot.txt: its kept text and cursor; undo gives the disk's version back.
    await toTabOf(hot);
    assert.equal(await value(), "ne\ntwo");
    assert.deepEqual(await probe("cursors()"), {
      cursors: [[2, 2, 2, 2]],
      primary: 0,
    });
    assert.deepEqual(await probe("buffer()"), {
      path: hot,
      modified: true,
      conflict: false,
    });
    await probe(`key("u")`);
    assert.equal(await value(), "one\ntwo");
    assert.equal((await probe("buffer()")).modified, false);
    await until("none of them kept", () =>
      [hot, agent, "hello"].every((one) => !keptPaths().includes(one)),
    );
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  // The Workspace's files the pickers find (`WORK`, served as `/work`).
  const WORK_FILES = {
    "README.md": "# Work\n\nA folder to search.\n",
    "docs/editor.md": "# The editor\n\nA picker finds files.\n",
    "src/editor/core/fuzzy.ts": [
      "/** The fuzzy matcher. */",
      "export function fuzzyMatch(query: string, text: string) {",
      "  // 日本語 then the match: fuzzyMatch",
      "  return query.length <= text.length;",
      "}",
      "",
    ].join("\n"),
    "src/editor/page/main.tsx": "export const main = 1;\n",
  };
  for (const [path, text] of Object.entries(WORK_FILES)) {
    mkdirSync(dirname(join(WORK, path)), { recursive: true });
    writeFileSync(join(WORK, path), text);
  }
  const picker = () => probe("picker()");
  const textareas = () =>
    page(`document.querySelectorAll("textarea.inputarea").length`);
  const previewText = () =>
    page(
      `document.querySelector(".devhub-picker-preview .view-lines")?.textContent.replaceAll("\\u00a0", " ") ?? ""`,
    );

  await test("files: <D-e> lists the folder, typing ranks it, the preview shows the file, <CR> opens it", async () => {
    try {
      const windows = await textareas();
      await key("Escape");
      await key("e", PICKER);
      await until("the files listed", async () => {
        const p = await picker();
        return p?.source === "files" && !p.status.loading;
      });
      let p = await picker();
      assert.equal(p.count, 4);
      assert.equal(p.focused, true);
      assert.equal(searches.at(-1).kind, "files");
      await type("fuzzy");
      p = await picker();
      assert.equal(p.query, "fuzzy");
      assert.deepEqual(p.rows, ["f:src/editor/core/fuzzy.ts"]);
      // The preview is beside the list when the panel is wide enough
      // (`PREVIEW_MIN_WIDTH`; a 2x screenshot run on a small screen is not).
      if ((await page("innerWidth")) >= 760) {
        await until("the preview's text", async () =>
          (await previewText()).includes("The fuzzy matcher"),
        );
      } else {
        assert.equal(
          await page(`document.querySelector(".devhub-picker-preview")`),
          null,
        );
      }
      // The keys never left the query: the preview's editor is never focused.
      assert.equal((await picker()).focused, true);
      await key("Enter");
      assert.equal(await picker(), undefined);
      await until("the file opened", async () =>
        (await probe("value()")).includes("export function fuzzyMatch"),
      );
      assert.equal(
        (await probe("where()")).path,
        "/work/src/editor/core/fuzzy.ts",
      );
      assert.equal(await probe("mode()"), "normal");
      // The preview's editor went with the picker.
      assert.equal(await textareas(), windows);
    } finally {
      if ((await picker()) !== undefined) await key("Escape");
    }
  });

  await test("the picker's keys: <C-n> <C-p> move, <C-w> edits the query, <Esc> closes, <D-s> resumes it", async () => {
    try {
      await key("e", PICKER);
      await until("the files listed", async () => {
        const p = await picker();
        return p?.source === "files" && !p.status.loading;
      });
      await type("ed");
      let p = await picker();
      assert.equal(p.count >= 2, true);
      await key("n", ["control"]);
      assert.equal((await picker()).selected, 1);
      await key("p", ["control"]);
      await key("Down");
      assert.equal((await picker()).selected, 1);
      await key("Up");
      assert.equal((await picker()).selected, 0);
      await type(" fo");
      await key("w", ["control"]);
      assert.equal((await picker()).query, "ed ");
      await key("Down");
      const chosen = (await picker()).rows[1];
      await key("Escape");
      assert.equal(await picker(), undefined);
      await key("s", PICKER);
      p = await picker();
      assert.equal(p.source, "files");
      assert.equal(p.query, "ed ");
      assert.equal(p.rows[p.selected], chosen);
      await key("Escape");
    } finally {
      if ((await picker()) !== undefined) await key("Escape");
    }
  });

  await test("buffers: <D-t> lists them, the alternate first; <D-CR> opens one in a split", async () => {
    try {
      await probe(`open("/work/README.md")`);
      await until("README open", async () =>
        (await probe("value()")).includes("A folder to search"),
      );
      await key("t", PICKER);
      let p = await picker();
      assert.equal(p.source, "buffers");
      // the alternate (fuzzy.ts) first, the current one (README.md) last
      const names = await page(
        `[...document.querySelectorAll(".devhub-picker [role=option] .picker-label")].map((e) => e.textContent)`,
      );
      assert.equal(names[0], "fuzzy.ts");
      assert.equal(names.at(-1), "README.md");
      const before = (await probe("session()")).windows;
      await key("Enter", [MOD]);
      assert.equal(await picker(), undefined);
      await until(
        "a split",
        async () => (await probe("session()")).windows === before + 1,
      );
      assert.equal(
        (await probe("where()")).path,
        "/work/src/editor/core/fuzzy.ts",
      );
      await probe("close()");
      p = await picker();
      assert.equal(p, undefined);
      assert.deepEqual(await probe("errors()"), []);
    } finally {
      if ((await picker()) !== undefined) await key("Escape");
    }
  });

  await test("live grep: <D-f> searches as the query changes, <CR> opens at the match", async () => {
    try {
      await key("f", PICKER);
      let p = await picker();
      assert.equal(p.source, "grep");
      assert.equal(p.count, 0);
      const sent = searches.length;
      await type("then");
      await until("the grep's rows", async () => {
        const now = await picker();
        return now.count === 1 && !now.status.loading;
      });
      // Debounced: one search for the four keystrokes.
      assert.equal(searches.length - sent, 1);
      assert.deepEqual(searches.at(-1), {
        id: searches.at(-1).id,
        kind: "grep",
        pattern: "then",
        ignored: false,
      });
      p = await picker();
      const line = WORK_FILES["src/editor/core/fuzzy.ts"].split("\n")[2];
      const column = line.indexOf("then") + 1;
      assert.deepEqual(p.rows, [
        `m:src/editor/core/fuzzy.ts:3:${String(column)}`,
      ]);
      assert.equal(
        await page(
          `document.querySelector(".devhub-picker [role=option] .devhub-picker-match")?.textContent`,
        ),
        "then",
      );
      if ((await page("innerWidth")) >= 760) {
        await until("the preview at the match", async () =>
          page(
            `document.querySelector(".devhub-picker-preview .devhub-picker-preview-match") !== null`,
          ),
        );
      }
      await key("Enter");
      assert.equal(await picker(), undefined);
      await until("the file at the match", async () => {
        const w = await probe("where()");
        return w.path === "/work/src/editor/core/fuzzy.ts" && w.cursor[0] === 3;
      });
      assert.deepEqual((await probe("where()")).cursor, [3, column]);
    } finally {
      if ((await picker()) !== undefined) await key("Escape");
    }
  });

  await test("live grep: its scope's key searches the ignored files too, and says so; a new opening does not", async () => {
    try {
      await key("f", PICKER);
      await type("then");
      await until("the grep's rows", async () => {
        const now = await picker();
        return now.count === 1 && !now.status.loading;
      });
      const chosen = () =>
        page(
          `document.querySelector(".devhub-picker [role=radio][aria-checked=true]")?.textContent`,
        );
      assert.equal(await chosen(), ".gitignore の除外に従う");
      const sent = searches.length;
      await key("i", [MAC ? "meta" : "alt"]);
      await until("the search again", () => searches.length === sent + 1);
      assert.equal(searches.at(-1).ignored, true);
      assert.equal(searches.at(-1).pattern, "then");
      assert.equal(await chosen(), "除外中のファイルも");
      assert.equal((await picker()).focused, true);
      await key("Escape");
      await key("f", PICKER);
      assert.equal(await chosen(), ".gitignore の除外に従う");
    } finally {
      if ((await picker()) !== undefined) await key("Escape");
    }
  });

  await test("live grep: `pattern -- -g glob`, and <D-l> sends it to a result list where <CR> jumps", async () => {
    try {
      const windows = (await probe("session()")).windows;
      const origin = (await probe("where()")).path;
      await key("f", PICKER);
      await type("a -- -g *.md");
      await until("the grep's rows", async () => {
        const now = await picker();
        return now.count > 0 && !now.status.loading;
      });
      assert.equal(searches.at(-1).glob, "*.md");
      assert.equal(searches.at(-1).pattern, "a");
      assert.equal(
        (await picker()).rows.every(
          (row) => row.endsWith(".md") || /\.md:/u.test(row),
        ),
        true,
      );
      await key("l", [MOD]);
      assert.equal(await picker(), undefined);
      await until(
        "the result list",
        async () =>
          (await probe("session()")).windows === windows + 1 &&
          (await probe("where()")).readOnly,
      );
      const list = (await probe("value()")).split("\n");
      assert.equal(list.length > 1, true);
      assert.equal(
        list.every((one) => /^[^:]+\.md:\d+:\d+:/u.test(one)),
        true,
      );
      assert.equal((await probe("buffer()")).modified, false);
      // A named list of its own kind, which refuses changes (E21).
      let here = await probe("where()");
      assert.equal(here.kind, "list");
      assert.equal(here.name, "Grep: a -g *.md");
      await key("x");
      assert.match(await probe("message()"), /^E21: /u);
      // Said at the cursor, plainly, as a read-only editor says it.
      await until(
        "read-only, at the cursor",
        async () =>
          (await probe("cmdline()")).float ===
          "読み取り専用のため変更できません",
      );
      assert.equal(await probe("value()"), list.join("\n"));
      // It survives :restart: its name, its text, read-only, and <CR> opens
      // in the window it was sent from.
      restarting = true;
      await page("window.beforeTheRestart = true");
      await probe(`ex("restart")`).catch(() => undefined);
      await until("the page again", () =>
        page(
          `!window.beforeTheRestart && !!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`,
        ),
      );
      win.webContents.focus();
      here = await probe("where()");
      assert.equal(here.kind, "list");
      assert.equal(here.name, "Grep: a -g *.md");
      assert.equal(here.readOnly, true);
      assert.equal(await probe("value()"), list.join("\n"));
      assert.equal((await probe("buffer()")).modified, false);
      await probe(`ex("1")`);
      await key("j");
      const [path, lineNumber] = list[1].split(":");
      await key("Enter");
      await until(
        "the match opened in the Editor window last used",
        async () => {
          const w = await probe("where()");
          return (
            w.path === `/work/${path}` && w.cursor[0] === Number(lineNumber)
          );
        },
      );
      // In the Editor window last used, as Vim's quickfix: it switches its
      // buffer; the list is never replaced, and no window is made.
      assert.equal((await probe("session()")).windows, windows + 1);
      assert.notEqual(origin, undefined);
      // Again, the same window: its cursor goes to the match all the same,
      // and the open is a jump (CTRL-O comes back).
      await key("g");
      await key("g");
      assert.deepEqual((await probe("where()")).cursor, [1, 1]);
      await pane("go", "down");
      assert.equal((await probe("where()")).kind, "list");
      await key("Enter");
      await until("the match again, in the window that showed it", async () => {
        const w = await probe("where()");
        return w.path === `/work/${path}` && w.cursor[0] === Number(lineNumber);
      });
      await key("o", ["control"]);
      assert.deepEqual((await probe("where()")).cursor, [1, 1]);
      assert.equal((await probe("where()")).path, `/work/${path}`);
      // The list stays, below; close it.
      await pane("go", "down");
      assert.equal((await probe("where()")).readOnly, true);
      await probe("close()");
      assert.deepEqual(await probe("errors()"), []);
    } finally {
      if ((await picker()) !== undefined) await key("Escape");
    }
  });

  await test("the file tree: made from the new-page picker, its keys, opening a file, pane focus left and right, create, rename, trash", async () => {
    const root = mkdtempSync(join(scratch, "tree-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, ".env"), "");
    writeFileSync(join(root, "README.md"), "# hi\n");
    const tree = () => probe("tree()");
    const focusedEditor = () => probe("currentFocused()");
    await probe(`treeRoot(${JSON.stringify(root)})`);
    assert.equal((await tree()).open, false);
    // The windows earlier tests left (a page in a pane is never replaced,
    // so they leave more than one): the tree's place comes and goes beside them.
    const placesBefore = await page(
      `document.querySelectorAll(".editor-test-place").length`,
    );
    await workspaceTree.openFileTree();
    await until(
      "the tree listed",
      async () => (await tree()).rows.length === 3,
    );
    let t = await tree();
    assert.equal(t.open, true);
    assert.equal(t.focused, true);
    assert.deepEqual(t.rows, ["src", ".env", "README.md"]);
    // Its window is a place of the tree, made left of the windows like any
    // pane, and drawn there.
    const [files, text] =
      await page(`[...document.querySelectorAll(".editor-test-place")]
      .map((place) => place.getBoundingClientRect())
      .sort((a, b) => a.x - b.x)
      .map((r) => ({ x: r.x, width: r.width }))`);
    assert.ok(t.width >= 120, "the tree is as wide as its place");
    assert.ok(Math.abs(files.width - t.width) <= 1);
    assert.ok(text.x >= files.x + files.width);
    // l opens the folder, j l on the file opens it in the Editor window last
    // used, which shows it (its own buffer switch, as :e: no new window).
    await key("l");
    await until("src listed", async () => (await tree()).rows.length === 4);
    assert.deepEqual((await tree()).rows, [
      "src",
      "  a.ts",
      ".env",
      "README.md",
    ]);
    await key("j");
    await key("l");
    await until(
      "a.ts opened",
      async () => (await probe("value()")) === "export const a = 1;",
    );
    assert.equal(await probe("bufferPath()"), join(root, "src", "a.ts"));
    assert.equal((await tree()).focused, false);
    assert.equal(await focusedEditor(), true);
    // The pane at the left is the tree; the one at the right, back.
    await workspaceTree.act(["focus", "left"]);
    await until("the tree has the keys", async () => (await tree()).focused);
    t = await tree();
    assert.equal(t.focused, true);
    assert.equal(t.cursor, join(root, "src", "a.ts"));
    await workspaceTree.act(["focus", "right"]);
    await until("the window has the keys", async () => !(await tree()).focused);
    assert.equal(await focusedEditor(), true);
    await workspaceTree.act(["focus", "left"]);
    await until(
      "the tree has the keys again",
      async () => (await tree()).focused,
    );
    // A file made on disk shows up (the open directories are followed).
    writeFileSync(join(root, "src", "z.ts"), "");
    await until("z.ts shown", async () =>
      (await tree()).rows.includes("  z.ts"),
    );
    // a: in src (the cursor's a file in it); a trailing / makes a folder on the way.
    treeAnswers.push("lib/b.ts");
    await key("a");
    await until("b.ts made", async () =>
      (await tree()).rows.includes("    b.ts"),
    );
    assert.equal(treeAsked.at(-1).title, "src/ に新しいファイル");
    assert.equal(existsSync(join(root, "src", "lib", "b.ts")), true);
    assert.equal((await tree()).cursor, join(root, "src", "lib", "b.ts"));
    assert.equal((await tree()).focused, true);
    // r on a.ts, which is open: the buffer follows it.
    for (
      let i = 0;
      i < 4 && (await tree()).cursor !== join(root, "src", "a.ts");
      i++
    )
      await key("j");
    assert.equal((await tree()).cursor, join(root, "src", "a.ts"));
    treeAnswers.push("main.ts");
    await key("r");
    await until("renamed", async () =>
      (await tree()).rows.includes("  main.ts"),
    );
    assert.equal(treeAsked.at(-1).input.default, "a.ts");
    // (The tree's window is current: the buffer is seen in the list.)
    const paths = (await probe("bufferPaths()")).map((one) => one.path);
    assert.ok(paths.includes(join(root, "src", "main.ts")));
    assert.ok(!paths.includes(join(root, "src", "a.ts")));
    // d asks, Cancel first; ゴミ箱に入れる trashes.
    await type("G");
    assert.equal((await tree()).cursor, join(root, "README.md"));
    treeAnswers.push(1);
    await key("d");
    await sleep(200);
    assert.deepEqual(
      treeAsked.at(-1).rows.map((row) => row.label),
      ["ゴミ箱に入れる", "キャンセル"],
    );
    assert.equal(existsSync(join(root, "README.md")), true);
    treeAnswers.push(0);
    await key("d");
    await until(
      "README.md gone",
      async () => !(await tree()).rows.includes("README.md"),
    );
    assert.equal(existsSync(join(root, "README.md")), false);
    assert.equal((await tree()).cursor, join(root, ".env"));
    // q closes its window, its place with it; the keys are the window's again,
    // and the file opened made no place of its own.
    await key("q");
    await until("the tree closed", async () => !(await tree()).open);
    assert.equal(
      await page(`document.querySelectorAll(".editor-test-place").length`),
      placesBefore,
    );
    assert.equal(await focusedEditor(), true);
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
    assert.deepEqual(failures, []);
    assert.deepEqual(logged, []);
  });

  await test(":restart reloads the page; the session, an unsaved buffer and its view come back", async () => {
    const value = () => probe("value()");
    const tabs = (await probe("session()")).tabs;
    await probe("tabNew()");
    const lines = Array.from({ length: 200 }, (_, i) => `row ${String(i)}`);
    lines[0] = "after a restart";
    await probe(`ex(${JSON.stringify(`norm i${lines.join("\r")}`)})`);
    await probe("setScrollTop(1000)");
    await probe(`ex("norm 60G")`);
    // Where the window comes to rest: `60G` may scroll with an animation.
    let top = -1;
    await until("the scroll at rest", async () => {
      const was = top;
      await sleep(200);
      top = await probe("scrollTop()");
      return top === was;
    });
    assert.ok(top > 0);
    // As main asks a page it is about to discard (`EditorHost.retire`): it
    // sends what it has not, and where each window is.
    await new Promise((resolve) => {
      flushWaiters.push(resolve);
      win.webContents.send(EDITOR_CALLS.onEditorFlush.channel);
    });
    assert.ok(flushedViews.length > 0);
    // main hands the reloaded page what it was last sent (`restarting`)
    restarting = true;
    await page("window.beforeTheRestart = true");
    await probe(`ex("restart")`).catch(() => undefined);
    await until("the page again", () =>
      page(
        `!window.beforeTheRestart && !!window.devhubEditorProbe && !!document.querySelector(".monaco-editor")`,
      ),
    );
    win.webContents.focus();
    assert.equal((await probe("session()")).tabs, tabs + 1);
    assert.equal(await value(), lines.join("\n"));
    assert.equal((await probe("buffer()")).modified, true);
    await until(
      "the window scrolled as it was",
      async () => (await probe("scrollTop()")) === top,
    );
    await probe(`key("u")`);
    assert.equal(await value(), "");
    await probe("close()");
    assert.equal((await probe("session()")).tabs, tabs);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("keys fed after a window change go on in the new window: :b N | %s, :sp | b M, a macro's window key (the person's binding) then dd", async () => {
    const value = () => probe("value()");
    const before = await probe("session()");
    await probe("tabNew()");
    await probe(`ex("norm i1")`);
    await probe(`ex("norm o2")`);
    await probe(`ex("norm o3")`);
    const n = (await probe("where()")).number;
    await probe(`ex("enew")`);
    await probe(`ex("norm ia")`);
    await probe(`ex("norm ob")`);
    await probe(`ex("norm oc")`);
    const m = (await probe("where()")).number;
    assert.notEqual(m, n);
    // The rest of the line runs in the buffer the window came to show.
    await probe(`ex("b ${n} | %s/2/two/")`);
    assert.equal(await value(), "1\ntwo\n3");
    await probe(`ex("b ${m}")`);
    assert.equal(await value(), "a\nb\nc");
    await probe(`ex("b ${n}")`);
    // A split made mid-line has its engine at once: the rest is its.
    await probe(`ex("sp | b ${m} | 2")`);
    assert.equal((await probe("where()")).number, m);
    assert.deepEqual((await probe("where()")).cursor, [2, 1]);
    assert.equal((await probe("session()")).windows, before.windows + 2);
    // A macro: the window above (the one split from: `:sp`'s is below)
    // then dd, replayed, deletes there. The Editor has no window keys by
    // default: these are the person's (`[[keybindings]]`, `action:windowUp`).
    await bindKeys([
      { keys: "<C-w>j", place: "normal", command: "action:windowDown" },
      { keys: "<C-w>k", place: "normal", command: "action:windowUp" },
    ]);
    await probe(`key("q")`);
    await probe(`key("a")`);
    await probe(`key("<C-w>")`);
    await probe(`key("k")`);
    await probe(`key("d")`);
    await probe(`key("d")`);
    await probe(`key("q")`);
    assert.equal((await probe("where()")).number, n);
    await probe(`key("<C-w>")`);
    await probe(`key("j")`);
    assert.equal((await probe("where()")).number, m);
    await probe(`key("@")`);
    await probe(`key("a")`);
    assert.equal((await probe("where()")).number, n);
    assert.equal((await value()).split("\n").length, 1);
    await probe(`key("<C-w>")`);
    await probe(`key("j")`);
    assert.equal(await value(), "a\nb\nc");
    await bindKeys([]);
    await probe(`ex("bw! ${n} ${m}")`);
    while ((await probe("session()")).tabs > before.tabs)
      await probe("close()");
    assert.equal((await probe("session()")).windows, before.windows);
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("window settings: :set editor.line_numbers, relative_line_numbers, wrap, show_whitespace, cursor_line, scroll_off reach the window's editor, a split copies them", async () => {
    const opt = (name) => probe(`editorOption(${JSON.stringify(name)})`);
    const before = await probe("session()");
    await probe("tabNew()");
    await probe(
      `setValue(${JSON.stringify(Array.from({ length: 200 }, (_, i) => `line ${String(i + 1)} ${"word ".repeat(i % 7)}`).join("\n"))})`,
    );
    assert.equal((await opt("lineNumbers")).renderType, 1);
    assert.equal(await opt("wordWrap"), "on");
    await probe(
      `ex("set editor.relative_line_numbers true | set editor.wrap false | set editor.show_whitespace true | set editor.cursor_line true | set editor.scroll_off 5")`,
    );
    assert.equal((await opt("lineNumbers")).renderType, 2);
    assert.equal(await opt("wordWrap"), "off");
    assert.equal(await opt("renderWhitespace"), "all");
    assert.equal(await opt("renderLineHighlight"), "line");
    assert.equal(await opt("cursorSurroundingLines"), 5);
    await probe(
      `ex("set editor.line_numbers false | set editor.relative_line_numbers false")`,
    );
    assert.equal((await opt("lineNumbers")).renderType, 0);
    // The gutter changed: curswant stays where the text is.
    await probe(`key("w")`);
    const column = (await probe("where()")).cursor[1];
    await probe(`key("j")`);
    await probe(`key("j")`);
    assert.equal((await probe("where()")).cursor[1], column);
    // scrolloff: j keeps five lines below the cursor on screen.
    await probe(`ex("1")`);
    for (let i = 0; i < 60; i++) await probe(`key("j")`);
    const { last } = await probe("visibleViewLines()");
    const line = (await probe("where()")).cursor[0];
    assert.equal(line, 61);
    assert.ok(last - line >= 5, `last ${String(last)}, cursor ${String(line)}`);
    // A split has the window's options; setting them there is its own.
    await probe(`ex("sp")`);
    assert.equal(await opt("wordWrap"), "off");
    assert.equal(await opt("cursorSurroundingLines"), 5);
    await probe(`ex("set editor.wrap true")`);
    assert.equal(await opt("wordWrap"), "on");
    // (`:sp`'s window is below the one it split.)
    await pane("go", "up");
    assert.equal(await opt("wordWrap"), "off");
    await probe(`ex("set editor.line_ending")`);
    assert.equal(
      await probe("message()"),
      'editor.line_ending = "unix"（このバッファ）',
    );
    await probe(`ex("set editor.line_ending dos")`);
    assert.equal(
      await probe("message()"),
      "E: editor.line_ending はファイルから読んだままの値で、表示するだけです。設定はできません",
    );
    while ((await probe("session()")).tabs > before.tabs)
      await probe(`ex("q!")`);
    assert.equal((await probe("session()")).windows, before.windows);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test(":set scopes: :setbuffer is the buffer's, :setglobal the run's, --unset drops the narrower; :set key says where the value comes from", async () => {
    const before = await probe("session()");
    const said = async (expected) => {
      await probe(`ex("set editor.tab_width")`);
      return (await probe("message()")) === expected;
    };
    await probe("tabNew()");
    assert.ok(await said("editor.tab_width = 4（デフォルト）"));
    // The run's value goes through main and comes back to every Editor.
    await probe(`ex("setglobal editor.tab_width 6")`);
    await until("the run's value", () =>
      said("editor.tab_width = 6（この実行のあいだ）"),
    );
    await probe(`ex("setbuffer editor.tab_width 3")`);
    assert.ok(await said("editor.tab_width = 3（このバッファ）"));
    // Another buffer has the run's.
    await probe(`ex("vnew")`);
    assert.ok(await said("editor.tab_width = 6（この実行のあいだ）"));
    await probe(`ex("q!")`);
    assert.ok(await said("editor.tab_width = 3（このバッファ）"));
    // --unset drops the buffer's: the run's shows through.
    await probe(`ex("setbuffer editor.tab_width --unset")`);
    assert.ok(await said("editor.tab_width = 6（この実行のあいだ）"));
    await probe(`ex("setglobal editor.tab_width --unset")`);
    await until("the default again", () =>
      said("editor.tab_width = 4（デフォルト）"),
    );
    while ((await probe("session()")).tabs > before.tabs)
      await probe(`ex("q!")`);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("scrolls animate: CTRL-D draws frames between, the caret on its text in each; CTRL-D CTRL-D lands two half windows down", async () => {
    const before = await probe("session()");
    await probe("tabNew()");
    try {
      await probe(
        `setValue(${JSON.stringify(Array.from({ length: 400 }, (_, i) => `line ${String(i + 1)} ${"abc ".repeat(i % 5)}`).join("\n"))})`,
      );
      await probe(`ex("1")`);
      await sleep(200);
      assert.equal(await probe(`editorOption("smoothScrolling")`), true);
      const lineHeight = await probe(`editorOption("lineHeight")`);
      assert.equal(await probe("scrollTop()"), 0);
      assert.equal((await probe("where()")).cursor[0], 1);
      const { first, last } = await probe("visibleViewLines()");
      assert.equal(first, 1);
      const rows = last;
      /** Every frame drew the caret, on the row with the cursor's text. */
      const caretOnText = (frames) => {
        for (const f of frames) {
          assert.ok(f.shown, `no caret drawn at ${JSON.stringify(f)}`);
          assert.equal(
            f.on,
            f.want,
            `the caret off its text at ${JSON.stringify(f)}`,
          );
        }
      };
      const frames = await probe(`scrollFrames(["<C-d>"], 0, 400)`);
      // half the window's height (`windowRows`), a whole number of rows
      const end = frames[0].target;
      const half = end / lineHeight;
      assert.ok(Number.isInteger(half) && half >= 5, `half ${String(half)}`);
      assert.ok(
        frames.every((f) => f.target === end),
        JSON.stringify(frames),
      );
      assert.equal(frames.at(-1).scrollTop, end);
      const between = frames.filter(
        (f) => f.scrollTop > 0 && f.scrollTop < end,
      );
      assert.ok(between.length >= 2, `frames: ${JSON.stringify(frames)}`);
      // Drawn moving down only, and within VS Code's 125 ms or so.
      for (let i = 1; i < frames.length; i++)
        assert.ok(frames[i].scrollTop >= frames[i - 1].scrollTop);
      const landed = frames.find((f) => f.scrollTop === end);
      assert.ok(landed.t < 250, `landed at ${String(landed.t)} ms`);
      caretOnText(frames);
      assert.equal((await probe("where()")).cursor[0], 1 + half);

      // Two in quick succession: the second retargets the running animation.
      const twice = await probe(`scrollFrames(["<C-d>", "<C-d>"], 30, 450)`);
      assert.equal((await probe("where()")).cursor[0], 1 + 3 * half);
      assert.equal(twice.at(-1).scrollTop, 3 * end);
      assert.equal(await probe("targetScrollTop()"), 3 * end);
      for (let i = 1; i < twice.length; i++)
        assert.ok(twice[i].scrollTop >= twice[i - 1].scrollTop);
      caretOnText(twice);

      // Held: eight, 30 ms apart, never queue: landed within 250 ms of the
      // last, timed from when it came (its timer runs late on a busy
      // machine, and the scroll can only start then).
      const held = await probe(
        `scrollFrames(${JSON.stringify(Array(8).fill("<C-d>"))}, 30, 800)`,
      );
      assert.equal((await probe("where()")).cursor[0], 1 + 11 * half);
      const heldEnd = 11 * end;
      const heldLanded = held.find((f) => f.scrollTop === heldEnd);
      console.log(
        `# held <C-d>: landed at ${String(heldLanded?.t)} ms, the last of 8 keys at ${String(held.at(-1).lastKey)} ms (sent at 210)`,
      );
      assert.ok(
        heldLanded &&
          heldLanded.keys === 8 &&
          heldLanded.t - heldLanded.lastKey < 250,
        `held, landed ${heldLanded === undefined ? "never" : `${String(heldLanded.t - heldLanded.lastKey)} ms after the last key`}: [ms, scrollTop, keys handled] ${JSON.stringify(held.map((f) => [f.t, f.scrollTop, f.keys]))}, the last key at ${String(held.at(-1).lastKey)} ms`,
      );
      for (const f of held) assert.equal(f.on ?? f.want, f.want);

      // zt, H M L see the target: one after another at once.
      await probe(`ex("200")`);
      await probe(`key("z")`);
      await probe(`key("t")`);
      await probe(`key("L")`);
      assert.equal((await probe("where()")).cursor[0], 199 + rows);
      await probe(`key("H")`);
      assert.equal((await probe("where()")).cursor[0], 200);
      await sleep(300);
      assert.equal(await probe("scrollTop()"), 199 * lineHeight);

      // G: a jump of many windows lands exactly, quickly.
      const far = await probe(`scrollFrames(["G"], 0, 400)`);
      assert.equal((await probe("where()")).cursor[0], 400);
      assert.equal(far.at(-1).scrollTop, far.at(-1).target);
      assert.ok((await probe("visibleViewLines()")).last >= 400);

      // Off: every scroll lands in the frame it is asked for.
      await probe(`ex("set editor.scroll_animation false")`);
      assert.equal(await probe(`editorOption("smoothScrolling")`), false);
      await probe(`ex("1")`);
      const off = await probe(`scrollFrames(["<C-d>"], 0, 100)`);
      assert.ok(
        off.every((f) => f.scrollTop === end),
        JSON.stringify(off),
      );
      await probe(`ex("set editor.scroll_animation true")`);
      assert.equal(await probe(`editorOption("smoothScrolling")`), true);
    } finally {
      await probe(`ex("set editor.scroll_animation true")`);
      while ((await probe("session()")).tabs > before.tabs)
        await probe(`ex("q!")`);
    }
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("visual J joins the selection, as typed and after a drag", async () => {
    const before = await probe("session()");
    await probe("tabNew()");
    const text = `setValue("one\\ntwo\\nthree\\nfour")`;
    const typed = async (keys) => {
      for (const k of keys) {
        await key(k, k === k.toUpperCase() && k !== "$" ? ["shift"] : []);
      }
    };
    for (const [keys, want] of [
      ["Vj", "one two\nthree\nfour"],
      ["V", "one two\nthree\nfour"],
      ["jVk", "one two\nthree\nfour"],
      ["VG", "one two three four"],
      ["wVjj", "one\ntwo three four"],
      ["$Vj", "one two\nthree\nfour"],
    ]) {
      await probe(text);
      await typed(keys);
      assert.equal(await probe("mode()"), "visualLine", keys);
      await key("J", ["shift"]);
      assert.equal(await probe("value()"), want, keys);
      assert.equal(await probe("mode()"), "normal", keys);
    }
    // A drag (charwise), then V (linewise) or not.
    for (const then of ["", "V"]) {
      await probe(text);
      const from = mid(await point(1, 1), await point(1, 2));
      const to = mid(await point(2, 2), await point(2, 3));
      await mouse("mouseDown", from);
      await mouse(
        "mouseMove",
        { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
        ["leftButtonDown"],
      );
      await mouse("mouseMove", to, ["leftButtonDown"]);
      await mouse("mouseUp", to);
      if (then) await key("V", ["shift"]);
      await key("J", ["shift"]);
      assert.equal(await probe("value()"), "one two\nthree\nfour", then);
      assert.equal(await probe("mode()"), "normal", then);
    }
    while ((await probe("session()")).tabs > before.tabs)
      await probe(`ex("q!")`);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("while :s///c asks, a click into the file tree leaves the key to it", async () => {
    const before = await probe("session()");
    const tree = () => probe("tree()");
    const asked = () =>
      page(`!!document.querySelector(".devhub-editor-question")`);
    const root = mkdtempSync(join(scratch, "tree-asked-"));
    writeFileSync(join(root, "a.txt"), "a\n");
    writeFileSync(join(root, "b.txt"), "b\n");
    await probe(`treeRoot(${JSON.stringify(root)})`);
    await probe("tabNew()");
    await probe(`setValue("x x")`);
    await probe("setCursors([[1, 1]])");
    await workspaceTree.openFileTree();
    await until("the tree listed", async () => (await tree()).rows.length > 0);
    await pane("go", "right");
    // A key is taken when the page gets to it: on a loaded machine, later
    // than the 40 ms `key` waits.
    await until("the editor focused", async () => !(await tree()).focused);
    await type(":s/x/y/gc");
    await key("Enter");
    await until("the question", asked);
    const row = await page(`(() => {
      const r = document.querySelector(".devhub-editor-tree-row").getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    const cursorBefore = (await tree()).cursor;
    await mouse("mouseDown", row);
    await mouse("mouseUp", row);
    await sleep(50);
    assert.equal((await tree()).focused, false);
    assert.equal((await tree()).cursor, cursorBefore);
    assert.equal(await asked(), true);
    await key("y");
    assert.equal(await probe("value()"), "y x");
    await key("n");
    assert.equal(await asked(), false);
    assert.equal(await probe("value()"), "y x");
    // Now the tree takes the keys again; q closes it.
    await pane("go", "left");
    await until("the tree has the keys", async () => (await tree()).focused);
    await key("q");
    assert.equal((await tree()).open, false);
    while ((await probe("session()")).tabs > before.tabs)
      await probe(`ex("q!")`);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("floats: placed at a cursor near each edge, opened unfocused, focused for scroll and y, closed by <Esc>, an edit, a move", async () => {
    const lines = Array.from(
      { length: 120 },
      (_, i) => `line ${String(i + 1)} ${"x".repeat(i === 19 ? 150 : 10)}`,
    );
    await probe(`setValue(${JSON.stringify(lines.join("\n"))})`);
    const markdown = [
      "**greet**(`name`: string): string",
      "",
      "```ts",
      "function greet(name: string): string",
      "```",
      "",
      // A word spelled as a path stays text: a float links no file.
      "Says hello. See [the docs](https://example.com/docs), src/greet.ts.",
      ...Array.from({ length: 30 }, (_, i) => `- item ${String(i)}`),
    ].join("\n");
    const open = async (line, column, prefer) => {
      await probe(`setCursors([[${String(line)}, ${String(column)}]])`);
      await sleep(250);
      await probe(
        `openFloat(${String(line)}, ${String(column)}, ${JSON.stringify(markdown)}${prefer ? `, "${prefer}"` : ""})`,
      );
      await until(
        "the float is placed",
        async () => (await probe("float()"))?.visible === true,
      );
      // The first one waits for the Markdown renderer, and says so.
      await until(
        "the float's Markdown is drawn",
        async () => !/描画中/u.test((await probe("float()")).text),
      );
      // Its size settles over a few frames (it is measured, and measured
      // again once a scrollbar or the colouring has changed what it holds):
      // keys and readings wait for two equal looks.
      const look = async () => {
        const g = await probe("float()");
        return JSON.stringify([g.rect, g.scrollHeight, g.clientHeight]);
      };
      let was = await look();
      await until("the float's size is settled", async () => {
        await sleep(100);
        const now = await look();
        const same = now === was;
        was = now;
        return same;
      });
      return probe("float()");
    };
    /** Inside the windows' area, and off the anchor cell, on the side it says. */
    const placed = (f, side) => {
      assert.equal(f.side, side);
      const { rect, area, anchor } = f;
      assert.ok(rect.x >= area.x - 0.5, `${JSON.stringify(f)}`);
      assert.ok(rect.y >= area.y - 0.5, `${JSON.stringify(f)}`);
      assert.ok(rect.x + rect.width <= area.x + area.width + 0.5);
      assert.ok(rect.y + rect.height <= area.y + area.height + 0.5);
      assert.ok(rect.width <= 500.5 && rect.height <= 250.5);
      if (side === "above") assert.ok(rect.y + rect.height <= anchor.y + 0.5);
      else assert.ok(rect.y >= anchor.y + anchor.height - 0.5);
    };

    // top edge: no room above, so below
    let f = await open(1, 1);
    placed(f, "below");
    // the anchor is the cell the caret is drawn at
    const shown = (await probe("windows()")).find((one) => one.current).window;
    const caret = await page(
      `(() => { const r = document.querySelector('.devhub-editor-window[data-window="${String(shown)}"] .devhub-caret').getBoundingClientRect(); const p = document.documentElement.getBoundingClientRect(); return { x: r.left - p.left, y: r.top - p.top, height: r.height }; })()`,
    );
    assert.ok(
      Math.abs(caret.x - f.anchor.x) <= 1.5,
      `${JSON.stringify([caret, f.anchor])}`,
    );
    assert.ok(
      Math.abs(caret.y - f.anchor.y) <= 1.5,
      `${JSON.stringify([caret, f.anchor])}`,
    );
    // the editor keeps the keys; the float is not focused
    assert.equal(f.active, false);
    assert.equal(f.focusedState, false);
    assert.equal(await probe("currentFocused()"), true);
    // the UI font for prose, the editor's for code, the code coloured
    assert.notEqual(f.fonts.prose, f.fonts.code);
    assert.match(f.text, /Says hello/u);
    await until(
      "the code is coloured",
      async () => ((await probe("float()")).coloured ?? 0) > 0,
    );
    // A sentence alone waits for its Markdown in a box of the wait's size,
    // and takes the sentence's at once: it does not creep there by a few
    // pixels a frame, its text breaking at every word on the way.
    await probe("closeFloat()");
    await probe(
      `openFloat(1, 1, ${JSON.stringify(`**one** ${"word ".repeat(12)}`)})`,
    );
    const widths = await page(`(async () => {
      const seen = new Set();
      for (let i = 0; i < 40; i++) {
        await new Promise((next) => requestAnimationFrame(next));
        const box = document.querySelector(".devhub-editor-float");
        if (box !== null) seen.add(Math.round(box.getBoundingClientRect().width));
      }
      return [...seen];
    })()`);
    assert.ok(widths.length <= 3, JSON.stringify(widths));
    // a middle row: above
    await probe("closeFloat()");
    placed(await open(20, 5), "above");
    // the right edge of the text: kept inside the windows
    await probe("closeFloat()");
    placed(await open(20, 148), "above");
    // the bottom row of the window: above; below when asked and there is no room
    await probe("closeFloat()");
    await key("G", ["shift"]);
    await sleep(250);
    const last = (await probe("cursors()")).cursors[0][0];
    await probe("closeFloat()");
    placed(await open(last, 1), "above");
    await probe("closeFloat()");
    placed(await open(last, 1, "below"), "above");
    await probe("closeFloat()");
    // asked for below, with room
    await key("g");
    await key("g");
    await sleep(250);
    await probe("closeFloat()");
    placed(await open(20, 1, "below"), "below");

    // focus: K's second press (here its seam); scroll, gg, G, y
    assert.equal(await probe("focusFloat()"), true);
    await until(
      "the float has the keys",
      async () => (await probe("float()")).active,
    );
    const before = await probe("cursors()");
    await key("j");
    await key("j");
    f = await probe("float()");
    assert.ok(f.scrollTop > 0, `scrolled: ${String(f.scrollTop)}`);
    assert.ok(f.scrollHeight > f.clientHeight);
    await key("g");
    await key("g");
    assert.equal((await probe("float()")).scrollTop, 0);
    await key("G", ["shift"]);
    f = await probe("float()");
    // Its content does not go on growing: a box that kept narrowing (a
    // scrollbar's width taken from the content each time it was measured)
    // wrapped the text to thousands of pixels, and G reached a bottom that
    // moved away.
    await sleep(300);
    const later = await probe("float()");
    assert.equal(
      later.scrollHeight,
      f.scrollHeight,
      `the float's content grew after G: ${JSON.stringify([f.scrollHeight, later.scrollHeight])}`,
    );
    assert.ok(
      f.scrollTop >= f.scrollHeight - f.clientHeight - 1,
      JSON.stringify([f.scrollTop, f.scrollHeight, f.clientHeight]),
    );
    await key("d", ["control"]);
    await key("u", ["control"]);
    // the editor heard none of it
    assert.deepEqual(await probe("cursors()"), before);
    assert.equal(await probe("value()"), lines.join("\n"));
    await key("y");
    await until("the clipboard has it", async () =>
      (await probe("clipboard()")).includes("Says hello"),
    );
    assert.match(await probe("clipboard()"), /^\*\*greet\*\*/u);
    await key("Escape");
    assert.equal(await probe("float()"), null);
    assert.equal(await probe("currentFocused()"), true);
    // q closes it too
    await open(10, 1);
    await probe("focusFloat()");
    await until(
      "the float has the keys",
      async () => (await probe("float()")).active,
    );
    await key("q");
    assert.equal(await probe("float()"), null);
    assert.equal(await probe("currentFocused()"), true);

    // one that has not the keys closes on <Esc>; focused, a key it has no
    // use for is the text's
    await open(10, 1);
    await key("Escape");
    assert.equal(await probe("float()"), null);
    await open(10, 1);
    await probe("focusFloat()");
    await until(
      "the float has the keys",
      async () => (await probe("float()")).active,
    );
    await key("0");
    assert.equal(await probe("float()"), null);
    assert.equal(await probe("currentFocused()"), true);
    // its window elsewhere in the page: it goes along
    const placedAt = (await open(10, 1)).rect.x;
    await page(`(() => {
      const slot = document.querySelector(".devhub-editor-window").parentElement;
      slot.style.transform = "translateX(40px)";
    })()`);
    await until(
      "the float follows its window",
      async () => Math.abs((await probe("float()")).rect.x - placedAt - 40) < 2,
    );
    await page(
      `document.querySelector(".devhub-editor-window").parentElement.style.transform = ""`,
    );
    await probe("closeFloat()");

    // an edit closes it
    await open(10, 1);
    await key("x");
    assert.equal(await probe("float()"), null);
    // a move closes it
    await open(10, 2);
    await key("l");
    assert.equal(await probe("float()"), null);
    // scrolling the window closes it
    await open(10, 2);
    await probe("setScrollTop(60)");
    await until(
      "the float is closed",
      async () => (await probe("float()")) === null,
    );
    await probe("setScrollTop(0)");
    assert.deepEqual(await probe("errors()"), []);
    assert.deepEqual(await probe("cspViolations()"), []);
    assert.deepEqual(failures, []);
  });

  await test("a hover as wide as its content: a short signature is one line, never broken mid-word", async () => {
    // The person's `var i int` came out as `var i in` / `t`: the float was
    // sized from `scrollWidth`, an integer rounded to the nearest pixel, so
    // a content 81.02px wide got a box of 81 and its code wrapped. Several
    // lengths, so some width's fraction falls below a half whatever the
    // font's advance is.
    await probe(`setValue(${JSON.stringify("one\ntwo\nthree\nfour")})`);
    const snippets = [
      "var i int",
      "var n int64",
      "func f() error",
      "const max = 10",
      "type T struct{}",
      "var sum float64",
      "func penalty(a [][]int) int64",
      "x := 0",
    ];
    for (const code of snippets) {
      await probe(`setCursors([[2, 1]])`);
      await probe(
        `openFloat(2, 1, ${JSON.stringify(`\`\`\`go\n${code}\n\`\`\`\n\n---\n\nThe \`${code.split(" ")[1]}\` variable.`)})`,
      );
      await until(
        "the float is placed and coloured",
        async () =>
          (await probe("float()"))?.visible === true &&
          ((await probe("float()")).coloured ?? 0) > 0,
      );
      await sleep(150);
      const drawn = await page(`(() => {
        const pre = document.querySelector(".devhub-editor-float-code");
        const float = document.querySelector(".devhub-editor-float");
        const line = parseFloat(getComputedStyle(pre).lineHeight);
        return {
          lines: Math.round(pre.getBoundingClientRect().height / line),
          scrollsAcross: float.scrollWidth > float.clientWidth,
          width: float.getBoundingClientRect().width,
        };
      })()`);
      assert.equal(
        drawn.lines,
        1,
        `${JSON.stringify(code)} wrapped: ${JSON.stringify(drawn)}`,
      );
      assert.equal(drawn.scrollsAcross, false, JSON.stringify(drawn));
      await probe("closeFloat()");
      await until(
        "the float is closed",
        async () => (await probe("float()")) === null,
      );
    }
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("the session is sent to main to keep, and nothing failed", async () => {
    // Debounced: the last one sent is the session as it stands: its
    // windows, and no layout (where they are is the tree's).
    const windows = (await probe("session()")).windows;
    await until(
      "the session with its windows",
      async () =>
        sessions.length > 0 &&
        JSON.parse(sessions.at(-1)).windows.length === windows,
    );
    assert.equal("tabs" in JSON.parse(sessions.at(-1)), false);
    assert.deepEqual(failures, []);
  });

  await test("write then quit: :wqa, :xa, :w | q, :wq, ZZ wait for the writes; a failed write stops the quit", async () => {
    const value = () => probe("value()");
    const message = () => probe("message()");
    const a = join(scratch, "quit-a.txt");
    const b = join(scratch, "quit-b.txt");
    const reset = () => {
      writeFileSync(a, "one\ntwo\n");
      writeFileSync(b, "one\ntwo\n");
    };
    const readA = () => readFileSync(a, "utf8");
    const readB = () => readFileSync(b, "utf8");
    // a is hidden and modified, b is shown and modified.
    const twoModified = async () => {
      reset();
      await emptied();
      await probe(`ex("e ${a}")`);
      await until("a's text", async () => (await value()) === "one\ntwo");
      await probe(`key("x")`);
      await probe(`ex("e ${b}")`);
      await until("b's text", async () => (await value()) === "one\ntwo");
      await probe(`key("x")`);
      assert.equal((await probe("buffer()")).modified, true);
    };
    const emptyEditor = async () => (await probe("session()")).windows === 0;

    for (const line of ["wqa", "xa"]) {
      for (const delay of [0, 150]) {
        writeDelay = delay;
        await twoModified();
        const noticed = notices.length;
        await probe(`ex("${line}")`);
        await until(`:${line} (${delay} ms): every window closed`, emptyEditor);
        assert.equal(readA(), "ne\ntwo\n");
        assert.equal(readB(), "ne\ntwo\n");
        assert.equal(
          notices.slice(noticed).some((one) => /E37/u.test(one.summary)),
          false,
        );
      }
    }
    writeDelay = 0;

    // :w | q and :wq close the window after the write; ZZ is :x.
    for (const keys of ["ex:w | q", "ex:wq", "ZZ"]) {
      for (const delay of [0, 150]) {
        writeDelay = delay;
        reset();
        await emptied();
        await probe(`ex("e ${a}")`);
        await until("a's text", async () => (await value()) === "one\ntwo");
        await probe(`ex("sp")`);
        await probe(`key("x")`);
        assert.equal((await probe("where()")).windows, 2);
        if (keys === "ZZ") {
          await probe(`key("Z")`);
          await probe(`key("Z")`);
        } else {
          await probe(`ex(${JSON.stringify(keys.slice(3))})`);
        }
        // The window closed, then the tree's reading gives the other the
        // keyboard: no window is current between the two.
        await until(
          `${keys} (${delay} ms): one window, current`,
          async () =>
            (await probe("session()")).windows === 1 &&
            (await probe("windows()")).some((one) => one.current),
        );
        assert.equal(readA(), "ne\ntwo\n");
        assert.equal((await probe("buffer()")).modified, false);
      }
    }
    writeDelay = 0;

    // A write that fails (the file changed on disk meanwhile: E949) stops the quit.
    for (const keys of ["ex:wq", "ex:w | q", "ZZ", "ex:wqa", "ex:xa"]) {
      reset();
      await emptied();
      await probe(`ex("e ${a}")`);
      await until("a's text", async () => (await value()) === "one\ntwo");
      await probe(`ex("sp")`);
      await probe(`key("x")`);
      writeFileSync(a, "an Agent's\n");
      await until(
        "the conflict",
        async () => (await probe("buffer()")).conflict,
      );
      if (keys === "ZZ") {
        await probe(`key("Z")`);
        await probe(`key("Z")`);
      } else {
        await probe(`ex(${JSON.stringify(keys.slice(3))})`);
      }
      // Said at the cursor of the window that asked.
      await until(`${keys}: the refused write said`, async () =>
        /を保存しませんでした: ディスク上で変更されています。/u.test(
          (await probe("cmdline()")).float ?? "",
        ),
      );
      await sleep(150);
      assert.equal(readA(), "an Agent's\n");
      assert.equal((await probe("where()")).windows, 2, keys);
      assert.equal((await probe("buffer()")).modified, true, keys);
      assert.equal((await probe("where()")).path, a, keys);
      assert.doesNotMatch((await message()) ?? "", /E37/u);
    }
    await emptied();
    assert.equal(await probe("outsideChanges()"), 0);
    assert.deepEqual(await probe("errors()"), []);
  });

  await test(":q in the editor's only window closes its place, its buffer kept; a modified one asks first, from the : line and from a key", async () => {
    const value = () => probe("value()");
    const file = join(scratch, "only.txt");
    const fresh = async () => {
      writeFileSync(file, "one\ntwo\n");
      await emptied();
      await probe(`ex("e ${file}")`);
      await until("only.txt", async () => (await value()) === "one\ntwo");
    };
    const closed = async () => (await probe("session()")).windows === 0;
    const kept = async () =>
      (await probe("bufferPaths()")).find((one) => one.path === file);
    // Clean: :q, ZQ and a key the person bound to the window's quit
    // (`action:closeThisWindow`; none by default) close its place; the
    // buffer stays, hidden.
    await bindKeys([
      { keys: "<C-w>q", place: "normal", command: "action:closeThisWindow" },
    ]);
    for (const how of ["ex:q", "ZQ", "<C-w>q"]) {
      await fresh();
      if (how.startsWith("ex:")) await probe(`ex("q")`);
      else
        for (const k of how.match(/<[^>]+>|./gu))
          await probe(`key(${JSON.stringify(k)})`);
      await until(`${how}: the place closed`, closed);
      assert.equal((await kept())?.listed, true, how);
      assert.equal(
        await page(`document.querySelectorAll(".editor-test-place").length`),
        0,
      );
    }
    // :wq writes, then closes it.
    await fresh();
    await probe(`key("x")`);
    await probe(`ex("wq")`);
    await until(":wq: the place closed", closed);
    assert.equal(readFileSync(file, "utf8"), "ne\ntwo\n");
    // Modified: the Editor refuses it (E37), said as the unsaved
    // question; nothing closes until an answer.
    for (const answer of [0, 1]) {
      await fresh();
      await probe(`key("x")`);
      const before = notices.length;
      await probe(`ex("q")`);
      await until(
        ":q: the question",
        async () => !!(await fileNotice("unsaved:")),
      );
      const asked = await fileNotice("unsaved:");
      assert.equal(notices.length, before, "over the text, never a toast");
      assert.match(
        asked.summary,
        /only\.txt" に保存していない変更があります$/u,
      );
      assert.deepEqual(asked.actions, ["保存して閉じる", "破棄して閉じる"]);
      assert.equal((await probe("session()")).windows, 1);
      await pressFileNotice(asked, answer);
      await until(`answer ${String(answer)}: the place closed`, closed);
      assert.equal(
        readFileSync(file, "utf8"),
        answer === 0 ? "ne\ntwo\n" : "one\ntwo\n",
      );
    }
    // Modified, from a key: the same question; 破棄して閉じる closes it
    // (as :q!), its changes dropped.
    await fresh();
    await probe(`key("x")`);
    await probe(`key("<C-w>")`);
    await probe(`key("q")`);
    await until(
      "<C-w>q: the question",
      async () => !!(await fileNotice("unsaved:")),
    );
    assert.equal((await probe("session()")).windows, 1);
    // The changes undone, it goes; asked again, it is there again.
    await probe(`key("u")`);
    await until(
      "undone: the question gone",
      async () => (await fileNotice("unsaved:")) === undefined,
    );
    await probe(`key("x")`);
    await probe(`key("<C-w>")`);
    await probe(`key("q")`);
    await until(
      "<C-w>q again: the question",
      async () => !!(await fileNotice("unsaved:")),
    );
    await pressFileNotice(await fileNotice("unsaved:"), 1);
    await until("discarded: the place closed", closed);
    assert.equal((await kept())?.loaded, false);
    await bindKeys([]);
    // :q! drops the changes and closes it.
    await fresh();
    await probe(`key("x")`);
    await probe(`ex("q!")`);
    await until(":q!: the place closed", closed);
    assert.equal(readFileSync(file, "utf8"), "one\ntwo\n");
    assert.equal((await kept())?.loaded, false);
    await workspaceTree.showEditor();
    await until("the Editor shown again", async () =>
      (await probe("windows()")).some((one) => one.current),
    );
    assert.deepEqual(await probe("errors()"), []);
  });

  await test(":bd! drops a modified buffer's changes: :qa then closes every window, nothing refused", async () => {
    // from an empty editor (what the cases before left is dropped)
    await emptied();
    await probe(`ex("new")`);
    await probe(`ex("norm ichanged")`);
    assert.equal((await probe("buffer()")).modified, true);
    await probe(`ex("bd!")`);
    // The windows that showed it show another; it is gone with its changes.
    assert.equal((await probe("session()")).windows, 2);
    assert.equal((await probe("buffer()")).modified, false);
    const before = notices.length;
    await probe(`ex("qa")`);
    await until(
      "every window closed",
      async () => (await probe("session()")).windows === 0,
    );
    assert.equal(
      notices.slice(before).some((one) => /E37/u.test(one.summary)),
      false,
    );
    await emptied();
  });

  await test("X4: a buffer goes to the host whose server takes its language; K asks it; the status bar shows it; a dropped host is asked for again", async () => {
    await emptied();
    assert.ok(fakeHost.starts >= 1, "the page asked for its hosts");
    const file = join(scratch, "hosted.rs");
    writeFileSync(file, "fn main() {}\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until(
      "hosted.rs",
      async () => (await probe("value()")) === "fn main() {}",
    );
    const beforeHover = notices.length;
    await probe(`key("K")`);
    assert.equal(
      await probe("message()"),
      "E: rust の言語サーバーが設定されていません。:lsp add で追加できます",
    );
    // Said at the cursor, as VS Code says "No hover": not a notice.
    await until(
      "said at the cursor",
      async () =>
        (await probe("cmdline()")).float ===
        "rust の言語サーバーが設定されていません。:lsp add で追加できます",
    );
    assert.deepEqual(notices.slice(beforeHover), []);
    await probe(`key("l")`);
    assert.equal((await probe("cmdline()")).float, null);
    await probe(`key("h")`);
    // The host now runs a server for Rust: it is given the buffer.
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    await until("the document in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    const [number, sent] = [...fakeHost.docs].find(
      ([, doc]) => doc.file.path === file,
    );
    assert.equal(sent.text, "fn main() {}\n");
    assert.equal(sent.language, "rust");
    await until("the server in the status bar", async () =>
      /fake-ls/u.test((await statusItem("editor.server.fake-ls"))?.text ?? ""),
    );
    await probe(`key("K")`);
    await until("the hover in a float", async () =>
      /hover from the fake server/u.test(
        (await page(
          `document.querySelector(".devhub-editor-float")?.textContent`,
        )) ?? "",
      ),
    );
    // The server's diagnostics are squiggles, counted in the status bar,
    // and `]d` goes to one.
    fakeHost.rpc.notify("lsp/diagnostics", {
      doc: number,
      server: "fake-ls",
      diagnostics: [
        {
          range: {
            startLineNumber: 1,
            startColumn: 4,
            endLineNumber: 1,
            endColumn: 8,
          },
          severity: "error",
          message: "bad name",
          source: "fake",
        },
      ],
    });
    // Counted as VS Code counts them: each severity's icon and its count,
    // an item each.
    await until(
      "the error counted in the status bar",
      async () => (await statusItem("editor.errors"))?.text === "1",
    );
    assert.equal((await statusItem("editor.errors")).tone, "error");
    assert.equal((await statusItem("editor.warnings")).text, "0");
    await until(
      "its squiggle",
      async () => (await probe("squiggles()")).length === 1,
    );
    await probe(`key("]")`);
    await probe(`key("d")`);
    assert.deepEqual((await probe("cursors()")).cursors, [[1, 4, 1, 4]]);
    // An edit and a write reach it.
    await probe(`ex("s/main/start/")`);
    await probe(`ex("w")`);
    await until(
      "the change and the save",
      () =>
        fakeHost.docs.get(number)?.changes === 1 &&
        fakeHost.log.includes(`save ${String(number)}`),
    );
    // The host drops: the status bar says so, and the next request asks
    // for it again, which opens the buffer in the new one.
    const starts = fakeHost.starts;
    fakeHost.rpc.close();
    win.webContents.send(EDITOR_HOST_CALLS.onExtensionHostState.channel, {
      roles: ["machine", "toolchain"],
      state: "disconnected",
      message: "the link dropped",
    });
    await until("the disconnected host in the status bar", async () =>
      /切断/u.test((await statusItem("editor.hosts"))?.text ?? ""),
    );
    await probe(`key("K")`);
    assert.equal(
      await probe("message()"),
      "E: rust の言語サーバーはどれもホバーを提供していません",
    );
    // `K` provides nothing now, so it asked nothing; an open asks.
    await probe(`ex("e! ${file}")`);
    await probe(`ex("sp | enew | e ${join(scratch, "other.rs")}")`);
    await until("a new host", () => fakeHost.starts > starts);
    await until("the buffer again in the new host", () =>
      [...fakeHost.docs.values()].some(
        (doc) => doc.file.path === file && doc.text === "fn start() {}\n",
      ),
    );
    await until(
      "no disconnected host in the status bar",
      async () => (await statusItem("editor.hosts")) === null,
    );
    fakeHost.servers = [];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
    await until("the documents closed", () => fakeHost.docs.size === 0);
    assert.deepEqual(
      failures.filter((one) => String(one).startsWith("fake host")),
      [],
    );
    await emptied();
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("LSP info: `:lsp info` and the status item say every server for the buffer and why it is not serving it (no program, no root, a folder not trusted, settings refused), live, the focus never moving", async () => {
    await emptied();
    const folder = join(scratch, "lsp-info");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "main.go");
    writeFileSync(file, "package main\n");
    const refusal =
      "settings.toml: editor.language_servers.gopls.root_markers は拒否されました（3 行目、1 列目）: invalid_type。DevHub は最後に受け付けた設定で動作し続けています。";
    // As the real host says them (`extension-host-under-electron.mjs` has
    // a real host decide each): the reasons are the host's words.
    fakeHost.servers = [
      { name: "gopls", languages: ["go"], from: "settings", state: "idle" },
      {
        name: "missing-ls",
        languages: ["go"],
        from: "settings",
        state: "failed",
        message:
          "missing-ls: no-such-language-server was not found on PATH (searched /usr/bin, /bin)",
      },
      {
        name: "untrusted-ls",
        languages: ["go"],
        from: "settings",
        state: "failed",
        message: `untrusted-ls is not run: ${folder} is not trusted`,
      },
      {
        name: "pyright",
        languages: ["python"],
        from: "settings",
        state: "idle",
      },
    ];
    fakeHost.problems = [refusal];
    fakeHost.standings = {
      gopls: {
        name: "gopls",
        state: "none",
        reason: `root_required: none of go.work, go.mod is in ${folder} or a folder above it`,
      },
    };
    fakeHost.rpc.notify("lsp/serversChanged", {
      servers: fakeHost.servers,
      problems: fakeHost.problems,
    });
    await probe(`open(${JSON.stringify(file)})`);
    await until("main.go in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    const [number] = [...fakeHost.docs].find(
      ([, doc]) => doc.file.path === file,
    );
    const item = () =>
      page(`(() => {
        const servers = [...document.querySelectorAll(${JSON.stringify(STATUS_ITEMS)} + ' [data-item^="editor.server"]')];
        return servers.length === 0 ? null : {
          label: servers.map((one) => one.textContent).join("|"),
          // A server's state is its item's icon.
          icon: servers.map((one) => one.querySelector(".status-bar-icon > *")?.className ?? "").join("|"),
          tone: servers.map((one) => one.dataset.tone ?? "").join("|"),
          detail: document.querySelector(${JSON.stringify(STATUS_ITEMS)} + ' [data-item="editor.language"]').title,
        };
      })()`);
    // The status item: every server configured for Go, not running ones
    // too; three are one item, its icon the worst state's, its words in
    // its tooltip and in what it opens — never in the bar.
    await until("the servers in the status item", async () =>
      /言語サーバー 3/u.test((await item())?.label ?? ""),
    );
    const shown = await item();
    assert.equal(shown.label, "言語サーバー 3");
    assert.match(shown.icon, /^mac-severity mac-severity-error$/u);
    assert.equal(shown.tone, "error");
    assert.match(
      shown.detail,
      /gopls（未起動、machine\+toolchain）: root_required: none of go\.work, go\.mod/u,
    );
    assert.match(
      shown.detail,
      /missing-ls（失敗、machine\+toolchain）: .*not found on PATH/u,
    );
    assert.match(
      shown.detail,
      /untrusted-ls（失敗、machine\+toolchain）: .*is not trusted/u,
    );
    assert.match(shown.detail, /settings\.toml: editor\.language_servers/u);
    // `:lsp info`: its output buffer below, the focus where it was.
    const before = {
      where: await here(),
      cursors: await probe("cursors()"),
      mode: await probe("mode()"),
    };
    // Pressed, the item opens what `:lsp info` opens.
    await pressStatusItem("editor.servers");
    const info = async () =>
      (await probe("windows()")).find((one) =>
        /^言語サーバー: (?:\S+\/)?main\.go \(go\)\n/u.test(one.value ?? ""),
      );
    await until(
      "the :lsp info output",
      async () => (await info()) !== undefined,
    );
    let lines = (await info()).value.split("\n");
    assert.equal((await info()).current, false);
    assert.deepEqual(await here(), before.where);
    assert.deepEqual(await probe("cursors()"), before.cursors);
    assert.equal(await probe("mode()"), before.mode);
    assert.equal(await probe("currentFocused()"), true);
    assert.match(
      lines[1],
      /^Name +Host +From +State +Root +Pid +Documents +Restarts +Reason$/u,
    );
    assert.match(
      lines[2],
      /^gopls +machine\+toolchain +settings +none .*root_required: none of go\.work, go\.mod is in /u,
    );
    assert.match(
      lines[3],
      /^missing-ls +machine\+toolchain +settings +failed .*not found on PATH/u,
    );
    assert.match(lines[4], /^untrusted-ls +.* +failed .*is not trusted/u);
    assert.match(
      lines[5],
      /^pyright +.* +none .*go 用ではありません（対応: python）/u,
    );
    assert.deepEqual(lines.slice(-2), [
      "問題:",
      `  machine+toolchain: ${refusal}`,
    ]);
    // Live: the host says gopls runs now, and the file is accepted again.
    fakeHost.problems = [];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    fakeHost.rpc.notify("lsp/standing", {
      doc: number,
      servers: [
        {
          name: "gopls",
          state: "running",
          root: folder,
          pid: 777,
          documents: 1,
          restarts: 0,
        },
        {
          name: "missing-ls",
          state: "failed",
          reason: fakeHost.servers[1].message,
        },
        {
          name: "untrusted-ls",
          state: "failed",
          reason: fakeHost.servers[2].message,
        },
      ],
    });
    await until("the output updated in place", async () =>
      /^gopls +machine\+toolchain +settings +running +\S+ +777 +1 +0/mu.test(
        (await info())?.value ?? "",
      ),
    );
    lines = (await info()).value.split("\n");
    assert.ok(!lines.includes("問題:"));
    assert.deepEqual(await here(), before.where);
    // The item: gopls serving now, still one item whose icon is the
    // worst state's (missing-ls failed).
    await until("gopls in the status item", async () => {
      const now = await item();
      return (
        now?.label === "言語サーバー 3" &&
        now.icon === "mac-severity mac-severity-error" &&
        /^gopls（(?!未起動)/mu.test(now.detail)
      );
    });
    // Run again while it is open: one window, the focus where it was.
    const count = (await probe("windows()")).length;
    await type(":lsp info");
    await key("Enter");
    assert.equal((await probe("windows()")).length, count);
    assert.deepEqual(await here(), before.where);
    assert.deepEqual(await probe("cursors()"), before.cursors);
    assert.equal(await probe("mode()"), before.mode);
    assert.equal(await probe("currentFocused()"), true);
    fakeHost.servers = [];
    fakeHost.standings = {};
    fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
    await until("the documents closed", () => fakeHost.docs.size === 0);
    await emptied();
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("an extension's setting in the Editor: :set and :setlanguage on it, its language value said and persisted; the server it gates is withheld the buffer where it is false, and given it again", async () => {
    await emptied();
    // As main declares them from a manifest (`settings.enabled` with the
    // scopes global, language, buffer; its server's `enabledBy`).
    editorSettingsHeld.declarations = [
      {
        key: "fake.enabled",
        schema: { type: "boolean", description: "Serve" },
        default: true,
        scopes: ["global", "language", "buffer"],
        description: "Serve",
      },
    ];
    editorSettingsTo(win.webContents);
    fakeHost.servers = [
      {
        name: "fake-ls",
        languages: ["rust"],
        enabledBy: "fake.enabled",
        statusCommand: "ext:octo/fake.devhub:dashboard",
        state: "running",
      },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    const file = join(scratch, "gated.rs");
    writeFileSync(file, "fn main() {}\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("gated.rs in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    const [number, sent] = [...fakeHost.docs].find(
      ([, doc]) => doc.file.path === file,
    );
    assert.equal(sent.withheld, undefined);
    const withheld = () => fakeHost.docs.get(number)?.withheld;
    // Each server's item says its state first in its tooltip.
    const serversItem = async () =>
      (await page(
        `[...document.querySelectorAll(${JSON.stringify(STATUS_ITEMS)} + ' [data-item^="editor.server."]')].map((one) => one.title.split("。")[0]).join(", ")`,
      )) ?? "";
    // Its word in the status bar runs the command its part declared.
    await until("its word is a button", async () =>
      Boolean((await statusItem("editor.server.fake-ls"))?.pressable),
    );
    await pressStatusItem("editor.server.fake-ls");
    await until("the status command run", () =>
      boundCommandsRun.some(
        ([command]) => command === "ext:octo/fake.devhub:dashboard",
      ),
    );
    await probe(`ex("set fake.enabled")`);
    assert.equal(await probe("message()"), "fake.enabled = true（デフォルト）");
    // Off for Rust, this run: the host is told, the status bar says it.
    await probe(`ex("setlanguage fake.enabled false")`);
    assert.equal(
      await probe("message()"),
      "fake.enabled = false（rust、この実行のあいだ）",
    );
    // Main is told by a message, which comes when it comes.
    await until(
      "main holds the run's value for rust",
      () =>
        JSON.stringify(editorSettingsHeld.run.languages) ===
        JSON.stringify({ rust: { "fake.enabled": false } }),
    );
    await until(
      "withheld from fake-ls",
      () => JSON.stringify(withheld()) === JSON.stringify(["fake-ls"]),
    );
    await until("the status bar says it is off", async () =>
      /fake-ls: オフ/u.test(await serversItem()),
    );
    // This buffer's own value goes before its language's.
    await probe(`ex("setbuffer fake.enabled true")`);
    await until(
      "given again",
      () => JSON.stringify(withheld()) === JSON.stringify([]),
    );
    await probe(`ex("setbuffer fake.enabled --unset")`);
    await until(
      "withheld again",
      () => JSON.stringify(withheld()) === JSON.stringify(["fake-ls"]),
    );
    // A global value for this run does not reach over the language's.
    await probe(`ex("setglobal fake.enabled true")`);
    await probe(`ex("set fake.enabled")`);
    assert.equal(
      await probe("message()"),
      "fake.enabled = false（rust、この実行のあいだ）",
    );
    await probe(`ex("setlanguage fake.enabled --unset")`);
    await until(
      "given again once the language's value is dropped",
      () => JSON.stringify(withheld()) === JSON.stringify([]),
    );
    // Persisted to the language's section of its file.
    const persistedBefore = persistedSettings.length;
    await probe(`ex("setlanguage fake.enabled false --persist")`);
    await until("persisted", () => persistedSettings.length > persistedBefore);
    assert.deepEqual(persistedSettings.at(-1), ["fake.enabled", false, "rust"]);
    await until(
      "withheld by the file's value",
      () => JSON.stringify(withheld()) === JSON.stringify(["fake-ls"]),
    );
    await probe(`ex("set fake.enabled")`);
    assert.equal(
      await probe("message()"),
      "fake.enabled = false（rust、editor-settings.toml）",
    );
    assert.equal(
      fakeHost.log.filter((line) => line === `open ${file} rust`).length,
      1,
      "withheld and given again, never reopened",
    );
    editorSettingsHeld.declarations = [];
    editorSettingsHeld.file = { global: {}, languages: {} };
    editorSettingsHeld.run = { global: {}, languages: {} };
    editorSettingsTo(win.webContents);
    fakeHost.servers = [];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
    await until("the documents closed", () => fakeHost.docs.size === 0);
    await emptied();
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("LT1: `:lsp trace` opens the trace view, asks for the trace, shows the live conversation as a chat, pairs, filters and copies it; the setting keeps it on", async () => {
    await emptied();
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    const t0 = Date.now();
    const entry = (seq, fields) => ({ seq, at: t0 + seq * 10, ...fields });
    fakeHost.traceStreams = [
      {
        server: "fake-ls",
        root: "/work",
        entries: [
          entry(1, {
            kind: "system",
            source: "devhub",
            summary: "",
            text: "started: fake-ls (pid 7) in /work",
          }),
          entry(2, {
            kind: "request",
            dir: "out",
            method: "textDocument/hover",
            id: 1,
            summary: "main.rs:1:4",
            payload: { jsonrpc: "2.0", id: 1, method: "textDocument/hover" },
          }),
        ],
      },
    ];
    const levels = fakeHost.traceLevels.length;
    const windowsBefore = (await probe("windows()")).length;
    await until("the server known", async () => {
      await probe(`ex("lsp trace fake-ls")`);
      return (
        (await page(`document.querySelector(".lsp-trace") !== null`)) === true
      );
    });
    await until(
      "the page asked the host to record",
      () => fakeHost.traceLevels.slice(levels).at(-1)?.on === true,
    );
    const bubbles = () =>
      page(
        `[...document.querySelectorAll(".lsp-trace-bubble, .lsp-trace-system")].map((one) => one.textContent)`,
      );
    await until("what the host had, read", async () =>
      (await bubbles()).some((one) => /textDocument\/hover/u.test(one)),
    );
    assert.ok((await bubbles()).some((one) => /started: fake-ls/u.test(one)));
    // Live: what the host adds comes as it is recorded.
    fakeHost.rpc.notify("lsp/trace/entries", {
      streams: [
        {
          server: "fake-ls",
          root: "/work",
          entries: [
            entry(3, {
              kind: "response",
              dir: "in",
              method: "textDocument/hover",
              id: 1,
              answers: 2,
              elapsedMs: 12,
              summary: "34 chars",
              payload: { jsonrpc: "2.0", id: 1, result: { contents: "x" } },
            }),
            entry(4, {
              kind: "system",
              source: "stderr",
              summary: "",
              text: "fake: warming up",
            }),
            entry(5, {
              kind: "notification",
              dir: "out",
              method: "textDocument/didOpen",
              summary: "main.rs v1 rust, 13 chars, fnv1a 1a2b3c4d",
              payload: {
                jsonrpc: "2.0",
                method: "textDocument/didOpen",
                params: { textDocument: { text: "fn main() {}\n" } },
              },
            }),
          ],
        },
      ],
    });
    await until("the live messages", async () =>
      (await bubbles()).some((one) => /fake: warming up/u.test(one)),
    );
    assert.equal(
      await page(
        `document.querySelectorAll(".lsp-trace-out .lsp-trace-bubble").length`,
      ),
      2,
      "DevHub's messages on its side",
    );
    assert.equal(
      await page(
        `document.querySelectorAll(".lsp-trace-in .lsp-trace-bubble").length`,
      ),
      1,
      "the server's on its own",
    );
    // A request and its response light together.
    await page(
      `[...document.querySelectorAll(".lsp-trace-bubble")].find((one) => /12\\s?ms/u.test(one.textContent)).click()`,
    );
    await until(
      "the pair lit",
      async () =>
        (
          await page(
            `[...document.querySelectorAll(".lsp-trace-bubble.lsp-trace-lit")].map((one) => one.className)`,
          )
        ).length === 2,
    );
    // A filter shows only what matches.
    await page(`(() => {
      const input = [...document.querySelectorAll(".lsp-trace-field")][0];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "didOpen");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await until(
      "only didOpen",
      async () =>
        (await page(
          `document.querySelectorAll(".lsp-trace-bubble").length`,
        )) === 1,
    );
    // Copying what is shown gives the transcript: a header, one line per
    // message, the document's text summarized, not given.
    await clipboard.writeText("");
    await page(
      `[...document.querySelectorAll(".lsp-trace button")].find((one) => one.textContent === "表示中をコピー").click()`,
    );
    await until("copied", async () => (await clipboard.readText()) !== "");
    const copied = await clipboard.readText();
    assert.match(copied, /^# DevHub LSP trace\n/u);
    assert.match(copied, /# server: fake-ls\n/u);
    assert.match(
      copied,
      /\n\+\d+\.\d{3} → textDocument\/didOpen main\.rs v1 rust, 13 chars, fnv1a 1a2b3c4d\n?$/u,
    );
    assert.doesNotMatch(copied, /fn main/u);
    assert.doesNotMatch(copied, /hover/u, "only what the filter shows");
    // Clear asks the host to forget, and the view is empty.
    await page(
      `[...document.querySelectorAll(".lsp-trace button")].find((one) => one.textContent === "クリア").click()`,
    );
    await until("the host cleared", () => fakeHost.traceCleared > 0);
    // Closing the view asks the host to stop; `editor.lsp_trace` keeps it
    // on, and a new end hears it before it is asked anything. `:bd` closes
    // no place (its window shows another buffer); `:q` closes the split.
    assert.equal((await probe("windows()")).length, windowsBefore + 1);
    await probe(`ex("bd")`);
    await until(
      "the trace's view gone, its window kept",
      async () =>
        !(await page(`!!document.querySelector(".lsp-trace")`)) &&
        (await probe("windows()")).length === windowsBefore + 1,
    );
    await probe(`ex("q")`);
    await until(
      "the trace's split closed",
      async () => (await probe("windows()")).length === windowsBefore,
    );
    await until(
      "the host told to stop",
      () => fakeHost.traceLevels.at(-1)?.on === false,
    );
    await probe(`ex("set editor.lsp_trace true")`);
    await until(
      "the setting keeps it on",
      () => fakeHost.traceLevels.at(-1)?.on === true,
    );
    const starts = fakeHost.starts;
    fakeHost.rpc.close();
    win.webContents.send(EDITOR_HOST_CALLS.onExtensionHostState.channel, {
      roles: ["machine", "toolchain"],
      state: "disconnected",
      message: "the link dropped",
    });
    const file = join(scratch, "traced.rs");
    writeFileSync(file, "fn main() {}\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("a new host", () => fakeHost.starts > starts);
    await until("its level", () =>
      fakeHost.traceLevels.some(
        (level, at) => at >= levels && level.on && level.beforeServers,
      ),
    );
    await probe(`ex("set editor.lsp_trace false")`);
    await until("off again", () => fakeHost.traceLevels.at(-1)?.on === false);
    fakeHost.servers = [];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
    await until("the documents closed", () => fakeHost.docs.size === 0);
    fakeHost.traceStreams = [];
    assert.deepEqual(
      failures.filter((one) => String(one).startsWith("fake host")),
      [],
    );
    await emptied();
    assert.deepEqual(await probe("errors()"), []);
  });

  await test("a large file opens in Monaco's large-file mode, said in the status bar, with no folds; one past the confirmation limit is asked about", async () => {
    await emptied();
    const big = join(scratch, "big.ts");
    const lines = 310_000;
    writeFileSync(
      big,
      Array.from({ length: lines }, (_, i) =>
        i % 2 === 0 ? `if (a${String(i)}) {` : "  b();",
      ).join("\n"),
    );
    await probe(`open(${JSON.stringify(big)})`);
    await until("big.ts", async () => (await probe("size()")).lines === lines);
    assert.equal((await probe("size()")).tooLargeForTokenization, true);
    await until("the status bar's note", async () =>
      /大きなファイル/u.test((await statusItem("editor.large"))?.text ?? ""),
    );
    // Monaco has no folding for it: no folds, as Vim says.
    await probe(`key("z")`);
    await probe(`key("c")`);
    assert.equal(await probe("message()"), "E490: 折りたたみがありません");
    assert.deepEqual(await probe("errors()"), []);

    // Past the confirmation limit: asked, and opened on "Open Anyway".
    const asked = join(scratch, "remote.asked");
    writeFileSync(asked, readFileSync(big, "utf8"));
    treeAnswers.push(0);
    await probe("tabNew()");
    await probe(`open(${JSON.stringify(asked)})`);
    await until(
      "remote.asked",
      async () => (await probe("size()")).lines === lines,
    );
    assert.equal((await probe("size()")).tooLargeForTokenization, true);
    assert.deepEqual(
      treeAsked.at(-1).rows.map((row) => row.label),
      ["それでも開く", "開かない"],
    );
    assert.match(
      treeAsked.at(-1).title,
      /remote\.asked はとても大きなファイルです（12\.0 MB）/u,
    );
    // "Don't Open": refused, read-only, said in the text's place.
    await probe(`ex("bwipe!")`);
    treeAnswers.push(1);
    const beforeRefusal = notices.length;
    await probe(`open(${JSON.stringify(asked)})`);
    await until("the refusal", async () =>
      /remote\.asked を開いていません.*大きすぎるため（12\.0 MB）開いていません.*それでも開く/su.test(
        await page(
          `document.querySelector(".devhub-editor-unread")?.textContent ?? ""`,
        ),
      ),
    );
    assert.equal(notices.length, beforeRefusal, "no notice beside it");
    assert.equal(await probe("value()"), "");
    // :e! reads it after all: a new model, in the large-file mode.
    await probe(`ex("e!")`);
    await until(
      "remote.asked again",
      async () => (await probe("size()")).lines === lines,
    );
    assert.equal((await probe("size()")).tooLargeForTokenization, true);
    assert.equal((await probe("buffer()")).modified, false);
    await emptied();
  });

  await test("a reload keeps its one undo step unless it crosses the large-file threshold; :r past it makes a large model", async () => {
    await emptied();
    const grows = join(scratch, "grows.txt");
    writeFileSync(grows, "a\nb\n");
    await probe(`open(${JSON.stringify(grows)})`);
    await until("grows.txt", async () => (await probe("value()")) === "a\nb");
    assert.equal(await probe(`editorOption("wrappingStrategy")`), "advanced");
    // Past the DOM's measure, not the large-file threshold: the least
    // edits, wrapped by count, and `u` gives the text before.
    const longer = Array.from({ length: 3000 }, (_, i) => `line ${String(i)}`);
    writeFileSync(grows, `${longer.join("\n")}\n`);
    await until(
      "the reload",
      async () => (await probe("size()")).lines === 3000,
    );
    assert.equal(await probe(`editorOption("wrappingStrategy")`), "simple");
    assert.equal((await probe("size()")).tooLargeForTokenization, false);
    await probe(`key("u")`);
    assert.equal(await probe("value()"), "a\nb");
    await probe(`ex("e!")`);
    await until(
      "as on disk",
      async () => (await probe("size()")).lines === 3000,
    );
    // Past the large-file threshold: a new model, in its large-file mode.
    const many = Array.from({ length: 310_000 }, () => "x").join("\n");
    writeFileSync(grows, many);
    await until(
      "the large reload",
      async () => (await probe("size()")).lines === 310_000,
    );
    assert.equal((await probe("size()")).tooLargeForTokenization, true);
    assert.equal((await probe("buffer()")).modified, false);

    // :r of a large file into a small buffer: a large model, modified,
    // its undo starting there.
    const small = join(scratch, "small.txt");
    writeFileSync(small, "one\n");
    await probe("tabNew()");
    await probe(`open(${JSON.stringify(small)})`);
    await until("small.txt", async () => (await probe("value()")) === "one");
    await probe(`ex(${JSON.stringify(`r ${grows}`)})`);
    await until("the :r", async () => (await probe("size()")).lines > 300_000);
    assert.equal((await probe("size()")).tooLargeForTokenization, true);
    assert.equal((await probe("buffer()")).modified, true);
    // Said once, as an info notice: what was there before cannot be undone.
    await until("the undo boundary said", () =>
      notices.some(
        (one) =>
          one.level === "info" &&
          /ここより前の変更は元に戻せません/u.test(one.summary),
      ),
    );
    assert.deepEqual(await probe("errors()"), []);
    await emptied();
  });

  // ---- no caret but DevHub's outside insert mode ------------------------------

  /**
   * Outside insert and replace mode the only carets on screen are DevHub's
   * blocks: no Monaco editor in the page (every window's, the picker
   * preview's) shows its line caret, and the focused input paints none.
   * Monaco rewrites its root's `className` on a focus, option or theme
   * change, so the class that hides its caret lives on the window's host.
   */
  const STRAY_CARETS = `(() => {
    const stray = [];
    for (const editor of document.querySelectorAll(".monaco-editor")) {
      const where = editor.closest(".devhub-editor-window")
        ? "window " + editor.closest(".devhub-editor-window").dataset.window
        : "another editor";
      for (const cursor of editor.querySelectorAll(".cursors-layer > .cursor")) {
        const layer = getComputedStyle(cursor.parentElement);
        const own = getComputedStyle(cursor);
        if (layer.display !== "none" && own.display !== "none" && own.visibility !== "hidden" && cursor.getBoundingClientRect().width > 0) {
          stray.push(where + ": Monaco's caret is shown");
        }
      }
      const input = editor.querySelector("textarea.inputarea");
      if (input === document.activeElement) {
        if (!input.readOnly) stray.push(where + ": the input is editable");
        if (input.classList.contains("ime-input")) stray.push(where + ": the input is shown for a composition");
        const caret = getComputedStyle(input).caretColor;
        if (!/^rgba\\(.*, 0\\)$/u.test(caret)) stray.push(where + ": the input's caret is " + caret);
      }
    }
    return stray;
  })()`;
  /** The text, the line numbers, selections and DevHub's carets made transparent. */
  const MASK = `.devhub-editor-window .view-lines, .devhub-editor-window .view-lines *,
    .devhub-editor-window .margin, .devhub-editor-window .margin * { color: transparent !important; }
    .devhub-caret, .selected-text, .core-guide { background: transparent !important; box-shadow: none !important; }
    .devhub-editor-window .view-overlays svg { display: none !important; }`;
  /** Two frames of the page drawn from now: what was changed before is painted. */
  const frames = () =>
    page(
      "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
    );
  /**
   * The page as painted once what the step before changed (and the test's
   * mask) is on the screen, and stays: not a fixed wait, which a loaded
   * machine outlasts (its relayout after a `setValue` or a new tab page
   * painted later, the capture then of the frame before), but captures
   * frames apart until two agree, the region `measure`d again for each.
   */
  async function settledCapture(measure, what) {
    const deadline = Date.now() + 10_000;
    let last;
    for (;;) {
      await frames();
      const rect = await measure();
      const image = await win.webContents.capturePage(rect);
      const bitmap = image.toBitmap();
      if (
        last !== undefined &&
        JSON.stringify(last.rect) === JSON.stringify(rect) &&
        last.bitmap.equals(bitmap)
      )
        return { rect, image };
      if (Date.now() > deadline)
        throw new Error(`${what}: the page never painted the same twice`);
      last = { rect, bitmap };
    }
  }
  /** The pixels around the current window's primary caret, everything but a caret masked. */
  async function caretCrop(what) {
    await until("the caret laid out", () =>
      page(`(() => {
        const c = document.querySelector(".devhub-editor-window .monaco-editor.focused .devhub-caret");
        return !!c && c.getBoundingClientRect().height > 0;
      })()`),
    );
    const measure = () =>
      page(`(() => {
        const b = document.querySelector(".devhub-editor-window .monaco-editor.focused .devhub-caret").getBoundingClientRect();
        return { x: Math.round(b.left) - 12, y: Math.round(b.top), width: 36, height: Math.round(b.height) };
      })()`);
    const rect = await measure();
    // With EDITOR_SHOTS, the crop as it is drawn, at 2x.
    if (SHOTS) {
      const name = what.replace(/[^a-z0-9]+/giu, "-");
      writeFileSync(
        join(SHOTS, `caret-${name}.png`),
        (await win.webContents.capturePage(rect)).toPNG(),
      );
    }
    await page(`(() => {
      const s = document.createElement("style");
      s.id = "devhub-test-mask";
      s.textContent = ${JSON.stringify(MASK)};
      document.head.append(s);
    })()`);
    try {
      return (await settledCapture(measure, what)).image;
    } finally {
      await page(`document.getElementById("devhub-test-mask").remove()`);
    }
  }
  /** Whatever the mode's carets, nothing else draws one. */
  async function onlyDevHubCarets(what) {
    const mode = await probe("mode()");
    assert.ok(!["insert", "replace"].includes(mode), `${what}: ${mode}`);
    const image = await caretCrop(what);
    const bitmap = image.toBitmap();
    const width = image.getSize().width;
    // the crop's first pixel is the editor's ground (12px left of the block)
    const odd = [];
    for (let i = 0; i < bitmap.length; i += 4) {
      const off = [0, 1, 2].reduce(
        (s, c) => s + Math.abs(bitmap[i + c] - bitmap[c]),
        0,
      );
      if (off > 24) odd.push((i / 4) % width);
    }
    assert.deepEqual(
      [...new Set(odd)],
      [],
      `${what}: something painted at these x`,
    );
    assert.deepEqual(await page(STRAY_CARETS), [], what);
    assert.equal(await probe("ownCarets()"), true, `${what}: the class`);
  }
  /** The text and selections transparent, DevHub's carets as drawn. */
  const MASK_TEXT = `.devhub-editor-window .view-lines, .devhub-editor-window .view-lines *,
    .devhub-editor-window .margin, .devhub-editor-window .margin * { color: transparent !important; }
    .selected-text, .core-guide { background: transparent !important; box-shadow: none !important; }
    .devhub-editor-window .view-overlays svg { display: none !important; }`;
  /**
   * How one window's first caret is drawn, by its pixels: "filled" (the
   * middle of the cell is not the ground) or "hollow" (the middle is the
   * ground, the cell's edge is not).
   */
  async function caretLook(window, what) {
    const sel = `.devhub-editor-window[data-window="${String(window)}"] .devhub-caret`;
    await until(`${what}: window ${String(window)}'s caret laid out`, () =>
      page(`(() => {
        const c = document.querySelector(${JSON.stringify(sel)});
        return !!c && c.getBoundingClientRect().height > 0;
      })()`),
    );
    const measure = () =>
      page(`(() => {
        const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
        return { x: Math.round(b.left) - 8, y: Math.round(b.top), width: Math.round(b.width) + 16, height: Math.round(b.height) };
      })()`);
    await page(`(() => {
      const s = document.createElement("style");
      s.id = "devhub-test-mask";
      s.textContent = ${JSON.stringify(MASK_TEXT)};
      document.head.append(s);
    })()`);
    let rect;
    let image;
    try {
      ({ rect, image } = await settledCapture(
        measure,
        `${what}: window ${String(window)}'s caret`,
      ));
    } finally {
      await page(`document.getElementById("devhub-test-mask").remove()`);
    }
    const bitmap = image.toBitmap();
    const size = image.getSize();
    const ratio = size.width / rect.width;
    const at = (x, y) => {
      const i = (Math.floor(y) * size.width + Math.floor(x)) * 4;
      return [bitmap[i], bitmap[i + 1], bitmap[i + 2]];
    };
    const differs = (a, b) =>
      [0, 1, 2].reduce((n, c) => n + Math.abs(a[c] - b[c]), 0) > 24;
    const ground = at(2 * ratio, (rect.height / 2) * ratio);
    const midX = (rect.width / 2) * ratio;
    const centre = at(midX, (rect.height / 2) * ratio);
    const edge = [
      at(midX, 0.5 * ratio),
      at(midX, size.height - 0.5 * ratio - 1),
    ];
    if (differs(centre, ground)) return "filled";
    return edge.some((e) => differs(e, ground)) ? "hollow" : "nothing";
  }
  /**
   * Every window's caret as it should be: the filled block in the current
   * window while the page has the keys, a hollow one elsewhere. The file
   * tree's window draws the tree, no caret: it is left out.
   */
  async function caretsLookRight(what, pageHasKeys = true) {
    const trees = await page(
      `[...document.querySelectorAll(".devhub-editor-window")].filter((h) => h.querySelector(".devhub-editor-tree")).map((h) => h.dataset.window)`,
    );
    const windows = (await probe("windows()")).filter(
      (one) => !trees.includes(String(one.window)),
    );
    await until(`${what}: the classes`, async () =>
      (
        await page(
          `[...document.querySelectorAll(".devhub-editor-window")].map((h) => [h.dataset.window, h.classList.contains("devhub-has-keys")])`,
        )
      ).every(([id, active]) => {
        const w = windows.find((x) => String(x.window) === id);
        return w === undefined || active === (w.current && pageHasKeys);
      }),
    );
    for (const w of windows) {
      const filled = w.current && pageHasKeys;
      const name = `${what}: window ${String(w.window)}${w.current ? " (current)" : ""}`;
      assert.equal(
        await caretLook(w.window, what),
        filled ? "filled" : "hollow",
        name,
      );
      const style = await page(`(() => {
        const c = document.querySelector('.devhub-editor-window[data-window="${String(w.window)}"] .devhub-caret');
        const st = getComputedStyle(c);
        return { background: st.backgroundColor, shadow: st.boxShadow };
      })()`);
      assert.equal(
        /rgba\(.*, 0\)|transparent/u.test(style.background),
        !filled,
        `${name}: fill ${style.background}`,
      );
      assert.equal(style.shadow !== "none", !filled, `${name}: outline`);
    }
  }
  /** The page loses the focus (another pane has it) and gets it back. */
  const pageBlur = async () => {
    win.blur();
    await until(
      "the page unfocused",
      async () => !(await page("document.hasFocus()")),
    );
  };
  const pageFocus = async () => {
    win.focus();
    win.webContents.focus();
    await until("the page focused", () => page("document.hasFocus()"));
  };
  const clickAt = async (at) => {
    for (const type of ["mouseDown", "mouseUp"]) {
      win.webContents.sendInputEvent({
        type,
        x: Math.round(at.x),
        y: Math.round(at.y),
        button: "left",
        clickCount: 1,
      });
      await sleep(40);
    }
  };

  await test("outside insert mode no caret but DevHub's: <Esc>, visual mode, a click, a window switch", async () => {
    await emptied();
    await probe(`setValue(${JSON.stringify(TEXT)})`);
    await probe("setCursors([[2, 9]])");
    await onlyDevHubCarets("normal mode");
    await key("i");
    assert.equal(await probe("ownCarets()"), false);
    await key("Escape");
    await onlyDevHubCarets("after <Esc>");
    await key("v");
    await key("l");
    await onlyDevHubCarets("visual mode");
    await key("Escape");
    const at = await probe("clientPoint(3, 5)");
    await clickAt({ x: at.x + 2, y: at.y });
    await onlyDevHubCarets("after a click");
    await key("i");
    await clickAt({ x: at.x + 30, y: at.y });
    await key("Escape");
    await onlyDevHubCarets("after a click in insert mode and <Esc>");
    // The window loses the focus and gets it back: Monaco redraws its root.
    win.blur();
    await sleep(200);
    win.focus();
    win.webContents.focus();
    await until("the editor focused", () =>
      page(`!!document.querySelector(".monaco-editor.focused")`),
    );
    await onlyDevHubCarets("after a window switch");
    await caretsLookRight("one window, page focused");
    await pageBlur();
    await caretsLookRight("one window, page unfocused", false);
    await pageFocus();
    await caretsLookRight("one window, page focused again");
    // Another pane of the same document takes the keys (a terminal's input,
    // say): the window still has the focus, the Editor's pane does not, so
    // its caret is hollow as that terminal's cursor would be
    // (`shell/window/paneKeys.ts`).
    await page(`(() => {
      const other = document.createElement("textarea");
      other.id = "devhub-test-other-pane";
      document.body.append(other);
      other.focus();
    })()`);
    await caretsLookRight("another pane has the keys", false);
    await page(`document.getElementById("devhub-test-other-pane").remove()`);
    const back = await probe("clientPoint(1, 1)");
    await clickAt({ x: back.x + 2, y: back.y });
    await caretsLookRight("the keys back from another pane");
  });

  await test("outside insert mode no caret but DevHub's: splits, pane focus, tab pages", async () => {
    await probe(`ex("vsplit")`);
    await onlyDevHubCarets("a new split");
    await caretsLookRight("a new split");
    await key("i");
    await key("Escape");
    // (`:vsplit`'s window is right of the one it split, and current.)
    await pane("go", "left");
    await onlyDevHubCarets("pane go left");
    await caretsLookRight("pane go left");
    await pane("go", "right");
    await onlyDevHubCarets("pane go right");
    await caretsLookRight("pane go right");
    await pane("focus", "next");
    await caretsLookRight("pane focus next");
    await pane("focus", "back");
    await caretsLookRight("pane focus back");
    await assert.rejects(
      pane("go", "down"),
      /フォーカスのあるペーンの下にペーンはありません/u,
    );
    await caretsLookRight("pane go down (no pane below)");
    await assert.rejects(
      pane("go", "up"),
      /フォーカスのあるペーンの上にペーンはありません/u,
    );
    await caretsLookRight("pane go up (no pane above)");
    // a click into the other window
    const other = (await probe("windows()")).find((w) => !w.current);
    const where = await page(`(() => {
      const r = document.querySelector('.devhub-editor-window[data-window="${String(other.window)}"] .view-lines').getBoundingClientRect();
      return { x: r.left + 40, y: r.top + 8 };
    })()`);
    await clickAt(where);
    await until(
      "the click's window current",
      async () =>
        (await probe("windows()")).find((w) => w.window === other.window)
          .current,
    );
    await caretsLookRight("a click into the other window");
    // a second cursor in each window: the same rule for every cursor (on
    // text of its own, typed: this test does not lean on what one before
    // left, and the other window's carets ride the edit)
    await probe(`ex("norm iabcdef")`);
    await probe(`ex("norm oabcdef")`);
    await probe("setCursors([[1, 3], [2, 5]])");
    await caretsLookRight("two cursors");
    const count = async (id) =>
      page(
        `[...document.querySelectorAll('.devhub-editor-window[data-window="${String(id)}"] .devhub-caret')].length`,
      );
    const current = (await probe("windows()")).find((w) => w.current);
    assert.equal(await count(current.window), 2);
    await pane("focus", "next");
    // the two carets of the window that lost the keys are both hollow
    assert.equal(await count(current.window), 2);
    assert.equal(
      await page(
        `[...document.querySelectorAll('.devhub-editor-window[data-window="${String(current.window)}"] .devhub-caret')].every((c) => getComputedStyle(c).boxShadow !== "none")`,
      ),
      true,
    );
    await caretsLookRight("two cursors, the other window current");
    await pane("focus", "next");
    await probe("setCursors([[1, 1]])");
    await pageBlur();
    await caretsLookRight("two windows, page unfocused", false);
    await pageFocus();
    await caretsLookRight("two windows, page focused again");
    // the file tree takes the keys and gives them back: it is made at the
    // left, with the keys
    const root = mkdtempSync(join(scratch, "caret-tree-"));
    writeFileSync(join(root, "a.txt"), "a\n");
    await probe(`treeRoot(${JSON.stringify(root)})`);
    await workspaceTree.openFileTree();
    await until(
      "the tree listed",
      async () => (await probe("tree()")).rows.length > 0,
    );
    await until(
      "the tree has the keys",
      async () => (await probe("tree()")).focused,
    );
    await caretsLookRight("the file tree has the keys");
    await pane("go", "right");
    await until(
      "the tree gave them back",
      async () => !(await probe("tree()")).focused,
    );
    await caretsLookRight("the file tree gave the keys back");
    await pane("go", "left");
    await until(
      "the tree has the keys by pane go left",
      async () => (await probe("tree()")).focused,
    );
    await caretsLookRight("the file tree has the keys by pane go left");
    await pane("go", "right");
    await until(
      "the tree gave them back again",
      async () => !(await probe("tree()")).focused,
    );
    await pane("go", "left");
    await until(
      "the tree has the keys again",
      async () => (await probe("tree()")).focused,
    );
    await key("q");
    await until("the tree closed", async () => !(await probe("tree()")).open);
    await caretsLookRight("the file tree closed");
    // :s///c asks in the current window
    await probe(`setValue("x x\\nx\\n")`);
    await probe("setCursors([[1, 1]])");
    // the other window's cursor is a valid place in the shorter text too
    await pane("focus", "next");
    await probe("setCursors([[1, 1]])");
    await pane("focus", "next");
    await type(":s/x/y/gc");
    await key("Enter");
    await until("asked", () =>
      page(`!!document.querySelector(".devhub-editor-question")`),
    );
    await caretsLookRight("while :s///c asks");
    await key("q");
    await until(
      "the question ended",
      async () =>
        !(await page(`!!document.querySelector(".devhub-editor-question")`)),
    );
    await caretsLookRight("after :s///c");
    // two windows, a tab page of one, back
    await probe("tabNew()");
    await caretsLookRight("a new tab page");
    await probe("nextTab()");
    await caretsLookRight("back to the two windows' tab page");
    await probe("nextTab()");
    await probe("close()");
    await caretsLookRight("the tab page closed");

    await probe("close()");
    await onlyDevHubCarets("the split closed");
    await probe("tabNew()");
    await probe(`setValue("one\\ntwo\\n")`);
    await onlyDevHubCarets("a new tab page");
    await probe("nextTab()");
    await onlyDevHubCarets("back to the first tab page");
    await probe("nextTab()");
    await probe("close()");
    await onlyDevHubCarets("the tab page closed");
  });

  await test("outside insert mode no caret but DevHub's: the picker and its preview", async () => {
    try {
      await key("e", PICKER);
      await until(
        "the picker",
        async () => (await probe("picker()")) !== undefined,
      );
      await type("fuzzy");
      await sleep(300);
      // the preview's Monaco (when there is room for one) shows no caret either
      assert.deepEqual(await page(STRAY_CARETS), []);
      await caretsLookRight("the picker has the keys", false);
      await key("Escape");
      await until(
        "the picker closed",
        async () => (await probe("picker()")) === undefined,
      );
      await onlyDevHubCarets("the picker closed");
      await caretsLookRight("the picker closed");
    } finally {
      if ((await probe("picker()")) !== undefined) await key("Escape");
    }
  });

  // ---- Monaco's features, driven by commands ----------------------------
  //
  // Suggest, inline completions, semantic tokens and markers are loaded
  // (`monaco/load.ts`) with options that start nothing by themselves
  // (`monaco/options.ts`). Fake providers feed them and only `editor.trigger`
  // commands drive them, run as a key's handler would run them. What these
  // hold is `docs/language-servers.md`'s, "Completion: Monaco's widget".

  const ITEMS = JSON.stringify([
    { label: "foo", detail: "fn()" },
    { label: "fooBar", detail: "fn(x)" },
    { label: "food" },
  ]);
  const suggest = () => probe("suggest()");
  /**
   * The details panel beside the menu as drawn (`docs/design-language.md`
   * "Completion menu"): its box and the menu's, its signature line and
   * text, and how far its text runs below its box.
   */
  const detailsFit = () =>
    page(`(() => {
      const panel = document.querySelector(".suggest-details-container");
      const menu = document.querySelector(".suggest-widget.visible");
      if (!panel || !menu || panel.offsetWidth === 0) return null;
      const details = panel.querySelector(".suggest-details");
      const body = details?.querySelector(".body");
      if (!details || !body) return null;
      const type = details.querySelector(".header > .type");
      const docs = details.querySelector(".docs");
      const box = panel.getBoundingClientRect();
      const menuBox = menu.getBoundingClientRect();
      const bottoms = [type, docs]
        .filter((el) => el && el.offsetHeight > 0)
        .map((el) => el.getBoundingClientRect().bottom);
      const lines = [...details.querySelectorAll(".type, .docs p, .docs code, .docs pre")]
        .map((el) => el.scrollWidth - el.clientWidth);
      // Where its text's ink ends, from the panel's left edge: text node
      // by text node, since a paragraph's own box is as wide as the panel.
      let ink = 0;
      const walker = document.createTreeWalker(details, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        range.selectNodeContents(node);
        for (const rect of range.getClientRects())
          ink = Math.max(ink, rect.right - box.left);
      }
      return {
        text: details.textContent,
        signature: type && type.offsetHeight > 0 ? type.textContent : null,
        signatureFont: type ? getComputedStyle(type).fontFamily : "",
        width: box.width,
        ink,
        height: box.height,
        menuHeight: menuBox.height,
        textBelow: Math.max(0, ...bottoms.map((b) => b - box.bottom)),
        widest: Math.max(0, ...lines),
        scrolls: body.scrollHeight > body.clientHeight + 1,
      };
    })()`);
  /** Drawn whole, as wide as its text up to the bound, never shorter than the menu. */
  const assertDetailsFit = (fit) => {
    const said = JSON.stringify(fit);
    assert.ok(fit.textBelow <= 1, `no line cut at its foot: ${said}`);
    assert.ok(!fit.scrolls, `nothing to scroll to: ${said}`);
    assert.ok(fit.widest <= 1, `no line cut at its side: ${said}`);
    assert.ok(fit.height >= fit.menuHeight - 2, `as tall as the menu: ${said}`);
    assert.ok(fit.width >= 240 - 1 && fit.width <= 440 + 2, said);
    // As wide as its text: past its widest line only by its padding, edge
    // and the scrollbar's room, under 48 (a panel at the bound for a
    // short line was a bug: 435 for 222 of text).
    assert.ok(
      fit.width <= Math.max(240, fit.ink + 48),
      `no wider than its text: ${said}`,
    );
  };
  /** `fo` on line 1, insert mode after it, the widget open on foo, fooBar, food. */
  async function openSuggest(text = "fo\n") {
    // Counted afresh: `:restart` has reloaded the page since `COUNT`.
    await page(COUNT);
    await probe(`setValue(${JSON.stringify(text)})`);
    await probe(`setLanguage("plaintext")`);
    await probe(`fakeCompletions(${ITEMS})`);
    await key("A", ["shift"]);
    assert.equal(await probe("mode()"), "insert");
    await probe(`command("editor.action.triggerSuggest")`);
    await until("the suggest widget", async () => (await suggest()).shown);
  }
  const hex = (rgb) =>
    "#" +
    rgb
      .match(/\d+/gu)
      .slice(0, 3)
      .map((n) => Number(n).toString(16).padStart(2, "0"))
      .join("");
  const undoCount = async (to) => {
    let n = 0;
    while ((await probe("value()")) !== to && n < 10) {
      await key("u");
      n += 1;
    }
    return n;
  };
  const featuresOff = async () => {
    if (["insert", "replace"].includes(await probe("mode()"))) {
      await key("Escape");
    }
    await probe("featuresOff()");
  };

  await test("Monaco's features: the suggest widget opened, moved and accepted by commands alone; no key reaches it", async () => {
    try {
      await openSuggest();
      let s = await suggest();
      assert.deepEqual(s.labels, ["foo", "fooBar", "food"]);
      assert.equal(s.focused, "foo");
      await probe(`command("selectNextSuggestion")`);
      await until(
        "fooBar focused",
        async () => (await suggest()).focused === "fooBar",
      );
      assert.equal(
        await page(
          `document.activeElement?.matches("textarea.inputarea") ?? false`,
        ),
        true,
        "the input keeps the focus",
      );
      await probe(`command("acceptSelectedSuggestion")`);
      assert.equal(await probe("value()"), "fooBar\n");
      assert.equal((await suggest()).shown, false);
      assert.equal(await probe("mode()"), "insert");
      await noLeak("the widget by commands");
      // <CR>, <Tab> and <Down> with the widget open are the engine's: <CR>
      // with an item selected (the command focused foo) accepts it, and
      // <Tab> the selected item or the first (`completion`'s default), through the engine (one change counted inside it).
      await key("Escape");
      await openSuggest();
      await key("Enter");
      assert.equal(
        await probe("value()"),
        "foo\n",
        "<CR> accepts the selected item",
      );
      await key("Escape");
      await openSuggest();
      await key("Tab");
      assert.equal(
        await probe("value()"),
        "foo\n",
        "<Tab> accepts the item while the menu shows",
      );
      await key("Escape");
      await openSuggest();
      await key("Down");
      s = await suggest();
      assert.notEqual(s.focused, "fooBar", "<Down> does not move the widget");
      await noLeak("keys with the widget open");
    } finally {
      await featuresOff();
    }
  });

  await test("Monaco's features: the control: without the page's listener <Down> moves Monaco's widget", async () => {
    try {
      await openSuggest();
      await probe("listen(false)");
      try {
        await key("Down");
        assert.equal((await suggest()).focused, "fooBar");
      } finally {
        await probe("listen(true)");
      }
    } finally {
      await featuresOff();
      await probe("show()");
    }
  });

  await test("Monaco's features: undo stops: an accepted item in an insert, by the command and without its stops", async () => {
    try {
      // Inside an insert the undo stops are Monaco's typing stops
      // (`docs/editor.md` "Undo"): a new element where the kind of edit
      // changes, so `x<CR>y` is two `u` without any widget. An accepted item
      // is one such edit, by the command and without its own stops alike.
      await probe(`setValue("fo\\n")`);
      await key("A", ["shift"]);
      for (const k of ["x", "Enter", "y"]) await key(k);
      await key("Escape");
      assert.equal(await probe("value()"), "fox\ny\n");
      const typing = await undoCount("fo\n");
      console.log(`# undo: x<CR>y in an insert takes ${String(typing)} u`);
      await openSuggest();
      await probe(`command("acceptSelectedSuggestion")`);
      await key("Escape");
      assert.equal(await undoCount("fo\n"), 1, "an accepted item alone");
      await openSuggest();
      await probe(`command("selectNextSuggestion")`);
      await probe(`command("acceptSelectedSuggestion")`);
      await key("x");
      await key("Escape");
      assert.equal(await probe("value()"), "fooBarx\n");
      const byCommand = await undoCount("fo\n");
      assert.equal(byCommand, typing, "as x<CR>y");
      await openSuggest();
      await probe(`command("selectNextSuggestion")`);
      await probe("acceptWithoutUndoStops()");
      await key("x");
      await key("Escape");
      assert.equal(await probe("value()"), "fooBarx\n");
      assert.equal(await undoCount("fo\n"), byCommand, "without its stops");
      // A prefix typed in the insert, then the item: the command's own stop
      // before the item against none.
      const prefixThenItem = [];
      for (const accept of [
        `command("acceptSelectedSuggestion")`,
        "acceptWithoutUndoStops()",
      ]) {
        await page(COUNT);
        await probe(`setValue("f\\n")`);
        await probe(`fakeCompletions(${ITEMS})`);
        await key("A", ["shift"]);
        await key("o");
        await probe(`command("editor.action.triggerSuggest")`);
        await until("the suggest widget", async () => (await suggest()).shown);
        await probe(accept);
        await key("Escape");
        assert.equal(await probe("value()"), "foo\n");
        prefixThenItem.push(await undoCount("f\n"));
      }
      console.log(
        `# undo: o, then an item, takes ${String(prefixThenItem[0])} u by the command, ${String(prefixThenItem[1])} without its stops`,
      );
      // The command's stop before the item splits the insert there; without
      // it the prefix and the item are one step (the completion accepts that way).
      assert.deepEqual(prefixThenItem, [2, 1]);
      // `.` repeats the insert log, which has no accepted text (the completion's).
      await openSuggest("fo\nfo\n");
      await probe(`command("acceptSelectedSuggestion")`);
      await key("Escape");
      await key("j");
      await key(".");
      assert.equal(await probe("value()"), "foo\nfo\n");
      await noLeak("undo");
    } finally {
      await featuresOff();
    }
  });

  await test("Monaco's features: N cursors: the item goes in at each cursor", async () => {
    try {
      await probe(`setValue("fo\\nba\\nfo\\n")`);
      await probe(`setLanguage("plaintext")`);
      await probe(`fakeCompletions(${ITEMS})`);
      await probe("setCursors([[1, 2], [2, 2], [3, 2]])");
      await key("a");
      assert.equal(await probe("mode()"), "insert");
      await probe(`command("editor.action.triggerSuggest")`);
      await until("the suggest widget", async () => (await suggest()).shown);
      await probe(`command("acceptSelectedSuggestion")`);
      // VS Code's rule: where the text before a cursor is the primary's
      // prefix, the item replaces it; elsewhere the item is inserted whole.
      assert.equal(await probe("value()"), "foo\nbafoo\nfoo\n");
      assert.deepEqual(await probe("selections()"), [
        [1, 4, 1, 4],
        [2, 6, 2, 6],
        [3, 4, 3, 4],
      ]);
      await key("Escape");
      await noLeak("N cursors");
    } finally {
      await featuresOff();
    }
  });

  await test("Monaco's features: an IME composition while the widget is open", async () => {
    cdp.attach("1.3");
    try {
      await openSuggest();
      // `fob` matches `fo` but not `foo`: it shows what is filtered when.
      await probe(
        `fakeCompletions(${JSON.stringify([...JSON.parse(ITEMS), { label: "fob" }])})`,
      );
      await probe(`command("editor.action.triggerSuggest")`);
      await until("fob listed", async () =>
        (await suggest()).labels.includes("fob"),
      );
      const commits = await probe("commits()");
      await ime("imeSetComposition", {
        text: "o",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await sleep(100);
      const during = await suggest();
      await ime("insertText", { text: "o" });
      await until(
        "the commit",
        async () => (await probe("commits()")) > commits,
      );
      await sleep(200);
      const after = await suggest();
      // Not refiltered while composing; refiltered at the commit.
      assert.equal(during.shown, true);
      assert.ok(during.labels.includes("fob"), "unfiltered while composing");
      assert.equal(after.shown, true);
      assert.deepEqual(after.labels, ["foo", "fooBar", "food"]);
      assert.equal(await probe("commits()"), commits + 1);
      assert.equal(await probe("value()"), "foo\n");
      await probe(`command("selectNextSuggestion")`);
      await probe(`command("acceptSelectedSuggestion")`);
      assert.equal(await probe("value()"), "fooBar\n");
      assert.equal(await probe("outsideChanges()"), 0);
      assert.deepEqual(await probe("errors()"), []);
    } finally {
      cdp.detach();
      await featuresOff();
    }
  });

  await test("Monaco's features: <Esc> closes the widget, and outside insert mode it never opens", async () => {
    try {
      await openSuggest();
      await key("Escape");
      assert.equal(await probe("mode()"), "normal");
      await sleep(100);
      assert.equal((await suggest()).shown, false);
      await onlyDevHubCarets(
        "Monaco's features: after <Esc> with the widget open",
      );
      await probe(`command("editor.action.triggerSuggest")`);
      await sleep(300);
      assert.equal((await suggest()).shown, false, "normal mode: readOnly");
      await onlyDevHubCarets("Monaco's features: a trigger in normal mode");
      await noLeak("<Esc>");
    } finally {
      await featuresOff();
    }
  });

  await test("Monaco's features: two windows: the command opens the widget in the current one", async () => {
    try {
      await probe(`ex("vsplit")`);
      await openSuggest();
      const windows = await probe("windows()");
      const current = windows.find((w) => w.current).window;
      const host = await page(
        `document.querySelector(".suggest-widget.visible")?.closest(".devhub-editor-window")?.dataset.window`,
      );
      assert.equal(host, String(current));
      await noLeak("two windows");
    } finally {
      await featuresOff();
      await probe("close()");
    }
  });

  await test("Monaco's features: ghost text shown and accepted by commands only", async () => {
    try {
      await probe(`setValue("let x = \\n")`);
      await probe(`setLanguage("plaintext")`);
      await probe(`fakeInline("42;")`);
      await key("A", ["shift"]);
      // enabled: false: typing asks for nothing
      await key("a");
      await key("Backspace");
      await sleep(400);
      assert.equal((await probe("ghost()")).text, "", "nothing while typing");
      await probe(`command("editor.action.inlineSuggest.trigger")`);
      await until(
        "the ghost text",
        async () => (await probe("ghost()")).text === "42;",
      );
      const ghost = await probe("ghost()");
      // VS Code's look: the item's own tokens, italic, at 0.7 opacity.
      assert.deepEqual(
        [ghost.italic, ghost.opacity, ghost.syntaxHighlighted],
        ["italic", "0.7", true],
      );
      await probe(`command("editor.action.inlineSuggest.commit")`);
      assert.equal(await probe("value()"), "let x = 42;\n");
      await sleep(400);
      assert.equal(
        (await probe("ghost()")).text,
        "",
        "not asked again after accepting",
      );
      await probe(`command("editor.action.inlineSuggest.trigger")`);
      await until(
        "the ghost text again",
        async () => (await probe("ghost()")).text === "42;",
      );
      await key("Escape");
      await sleep(200);
      assert.equal((await probe("ghost()")).text, "", "gone in normal mode");
      await onlyDevHubCarets("Monaco's features: after ghost text");
      await noLeak("ghost text");
    } finally {
      await featuresOff();
    }
  });

  await test("Monaco's features: markers drawn in the theme's error and warning roles", async () => {
    try {
      await probe(`setValue(${JSON.stringify(TEXT)})`);
      await probe(`fakeMarkers([[2, 9, 10, "error"], [3, 9, 10, "warning"]])`);
      await until(
        "two squiggles",
        async () => (await probe("squiggles()")).length === 2,
      );
      const theme = editorTheme(worn);
      const drawn = await probe("squiggles()");
      assert.deepEqual(
        drawn.map((d) => [d.kind, d.color.toLowerCase()]),
        [
          ["squiggly-error", theme.monaco.colors["editorError.foreground"]],
          ["squiggly-warning", theme.monaco.colors["editorWarning.foreground"]],
        ],
      );
      // in normal mode too, where the editor is readOnly
      assert.equal(await probe("mode()"), "normal");
    } finally {
      await featuresOff();
    }
  });

  await test("Monaco's features: semantic tokens from a full-document provider take the theme's token rules", async () => {
    try {
      await probe(`setValue(${JSON.stringify(TEXT)})`);
      await probe(`setLanguage("typescript")`);
      await until(
        "tokens",
        async () => (await probe(`tokenColor(1, "greet")`)) !== null,
      );
      const before = await probe(`tokenColor(1, "greet")`);
      await probe(`fakeSemanticTokens([[1, 10, 5, "type"]])`);
      const want = editorTheme(worn).monaco.rules.find(
        (r) => r.token === "type",
      )?.foreground;
      await until("the semantic token drawn", async () => {
        const now = await probe(`tokenColor(1, "greet")`);
        return now !== null && hex(now) !== hex(before);
      });
      const after = await probe(`tokenColor(1, "greet")`);
      assert.notEqual(hex(before), `#${String(want)}`);
      assert.equal(after && hex(after), `#${String(want)}`);
    } finally {
      await featuresOff();
    }
  });

  await test("`:w<CR>` writes this buffer as typed while the menu offers wall, write, …; <Tab> takes the first item and closes the menu; <C-n> selects, <CR> takes, <CR> runs", async () => {
    await emptied();
    const a = join(scratch, "wa.txt");
    const b = join(scratch, "wb.txt");
    writeFileSync(a, "a\n");
    writeFileSync(b, "b\n");
    /** The menu over the line: its rows, and the selected one. */
    const menu = () =>
      page(`(() => {
        const rows = [...document.querySelectorAll(".suggest-widget.visible .monaco-list-row")];
        // A command's row reads its name, as inserted (its title is the
        // dim detail at the right).
        const label = (r) => r?.querySelector(".label-name")?.textContent ?? null;
        return {
          labels: rows.map(label),
          focused: label(rows.find((r) => r.classList.contains("focused"))),
        };
      })()`);
    await probe(`open(${JSON.stringify(a)})`);
    await until("wa.txt", async () => (await probe("value()")) === "a");
    // The menu opens as the line is typed, with nothing selected (the defaults
    // but for editor.completion.auto).
    await probe(`ex("setglobal editor.completion.auto true")`);
    try {
      await type("ix");
      await key("Escape");
      await probe(`ex(${JSON.stringify(`sp ${b}`)})`);
      await until("wb.txt", async () => (await probe("value()")) === "b");
      await type("iy");
      await key("Escape");
      await type(":w");
      await until("the menu offers wall", async () =>
        (await menu()).labels.includes("wall"),
      );
      assert.equal((await menu()).focused, null);
      await key("Enter");
      await until("wb.txt written", () => readFileSync(b, "utf8") === "yb\n");
      assert.equal((await probe("cmdline()")).awaited, null);
      await sleep(300);
      assert.equal(readFileSync(a, "utf8"), "a\n", ":w ran as :wall");
      // <Tab> takes the first item when none is selected: it is in the
      // line and the menu is closed; <CR> runs the line as it reads.
      await type(":wal");
      await until("the menu offers wall again", async () =>
        (await menu()).labels.includes("wall"),
      );
      await key("Tab");
      await until(
        "wall taken: the line reads wall, the menu closed",
        async () =>
          (await menu()).labels.length === 0 &&
          (await probe("cmdline()")).value === "wall",
      );
      await key("Enter");
      await until("wa.txt written", () => readFileSync(a, "utf8") === "xa\n");
      assert.equal((await probe("cmdline()")).awaited, null);
      // <C-n> selects: the item is in the line, the menu still open. <CR>
      // takes it (the menu closes) and the next <CR> runs the line.
      await type("iz");
      await key("Escape");
      await type(":wal");
      await until("the menu offers wall a third time", async () =>
        (await menu()).labels.includes("wall"),
      );
      await key("n", ["control"]);
      await until(
        "wall selected by <C-n>, and the line reads wall",
        async () =>
          (await menu()).focused === "wall" &&
          (await probe("cmdline()")).value === "wall",
      );
      await key("Enter");
      await until(
        "wall taken by <CR>: the menu closed, the line still open",
        async () =>
          (await menu()).labels.length === 0 &&
          (await probe("cmdline()")).value === "wall",
      );
      await key("Enter");
      await until("wb.txt written", () => readFileSync(b, "utf8") === "zyb\n");
      assert.equal((await probe("cmdline()")).awaited, null);
      // <C-e> puts back what was typed and closes the menu, as the
      // wildmenu's does.
      await type(":wal");
      await until("the menu offers wall a fourth time", async () =>
        (await menu()).labels.includes("wall"),
      );
      await key("n", ["control"]);
      await until(
        "the line reads wall",
        async () => (await probe("cmdline()")).value === "wall",
      );
      await key("e", ["control"]);
      await until(
        "the line reads wal again, no menu",
        async () =>
          (await probe("cmdline()")).value === "wal" &&
          (await menu()).labels.length === 0,
      );
      await key("c", ["control"]);
      await until(
        "the line closed",
        async () => (await probe("cmdline()")).awaited === null,
      );
    } finally {
      await probe(`ex("setglobal editor.completion.auto --unset")`);
      await emptied();
    }
  });

  await test("the completion menu: rows in the code's font, a short detail at the right, the description in the details panel beside it", async () => {
    await emptied();
    try {
      await type(":set editor.diagnostics.sig");
      await key("Tab");
      await until("the setting selected", async () =>
        /editor\.diagnostics\.signs/u.test(
          (await probe("cmdline()")).value ?? "",
        ),
      );
      const drawn = () =>
        page(`(() => {
          const widget = document.querySelector(".suggest-widget.visible");
          const details = document.querySelector(".suggest-details-container .suggest-details, .suggest-details");
          const row = widget?.querySelector(".monaco-list-row.focused");
          if (!widget || !row) return null;
          const w = widget.getBoundingClientRect();
          const d = details?.getBoundingClientRect();
          return {
            rowFont: getComputedStyle(row.querySelector(".label-name")).fontFamily,
            rowText: row.textContent,
            details: details && d.width > 0 ? details.textContent : null,
            detailsLeft: d?.left ?? null,
            widgetRight: w.right,
            widgetLeft: w.left,
            detailsRight: d?.right ?? null,
            detailsWidth: d?.width ?? null,
            pageWidth: document.body.clientWidth,
            detailsFont: details ? getComputedStyle(details).fontFamily : null,
          };
        })()`);
      await until("the details panel shows the description", async () =>
        /重大度/u.test((await drawn())?.details ?? ""),
      );
      const shown = await drawn();
      // The rows are code: the Editor's font (this page's is monospace).
      assert.match(shown.rowFont, /monospace/u, JSON.stringify(shown));
      // The long description is the panel's, not the row's.
      assert.doesNotMatch(shown.rowText, /重大度/u, JSON.stringify(shown));
      // Beside the menu: on its right where the panel fits there (Monaco's
      // panel is 330 wide), else on its left, and only where neither side
      // has room, above or below it.
      const fits = 330 + 4;
      if (shown.pageWidth - shown.widgetRight >= fits)
        assert.ok(
          shown.detailsLeft >= shown.widgetRight - 2,
          JSON.stringify(shown),
        );
      else if (shown.widgetLeft >= fits)
        assert.ok(
          shown.detailsRight <= shown.widgetLeft + 2,
          JSON.stringify(shown),
        );
      assert.doesNotMatch(shown.detailsFont, /monospace/u);
      // One details panel for every source, drawn whole: the setting's key
      // as code, its description, its type, default and value.
      const fit = await detailsFit();
      assert.ok(fit !== null, "the details panel is drawn");
      assertDetailsFit(fit);
      assert.equal(fit.signature, "editor.diagnostics.signs", fit.text);
      assert.match(fit.signatureFont, /monospace/u);
      assert.match(fit.text, /型: /u);
      assert.match(fit.text, /デフォルト: /u);
      await key("c", ["control"]);
      await until(
        "the line closed",
        async () => (await probe("cmdline()")).awaited === null,
      );
      // Commands by name: the right column is the title, or nothing; never
      // where they belong, which every row of the Editor's would say
      // alike. Beside the menu, the usage as code, then what it does.
      await type(":tab");
      await key("Tab");
      await until("the tab commands listed", () =>
        page(`[...document.querySelectorAll(".suggest-widget.visible .monaco-list-row")]
          .some((row) => row.querySelector(".label-name")?.textContent === "tabnext")`),
      );
      const rights = await page(`[...document.querySelectorAll(
        ".suggest-widget.visible .monaco-list-row .details-label")]
        .map((el) => ({ text: el.textContent, cut: el.scrollWidth > el.clientWidth + 1 }))`);
      assert.ok(
        rights.every((r) => r.text !== "エディタ" && !r.cut),
        JSON.stringify(rights),
      );
      await until("the command's details", async () =>
        /タブページ/u.test((await detailsFit())?.text ?? ""),
      );
      const command = await detailsFit();
      assertDetailsFit(command);
      assert.match(command.signature, /^:tab/u, command.text);
      await key("c", ["control"]);
      await until(
        "the line closed again",
        async () => (await probe("cmdline()")).awaited === null,
      );
    } finally {
      await emptied();
    }
  });

  await test("a server's items in Monaco's widget: as typed, <C-n> <C-y>, `.`, a trigger character, <C-e>, <Esc>, <C-x><C-o>, <CR> with and without a selection, editor.completion.auto false", async () => {
    await emptied();
    fakeHost.provides = {
      name: "fake-ls",
      features: ["hover", "completion"],
      triggers: { completion: ["."] },
    };
    fakeHost.completions = [];
    const file = join(scratch, "complete.rs");
    writeFileSync(file, "\n\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("complete.rs", async () => (await probe("value()")) === "\n");
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    await until("the document in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    await page(COUNT);
    const shown = async () => (await suggest()).shown;
    try {
      // 'autocomplete' (off by default, as Neovim's): typing opens it, the server asked once.
      await probe(`ex("set editor.completion.auto true")`);
      await key("i");
      await type("fo");
      await until("the widget, opened by typing", shown);
      assert.deepEqual((await suggest()).labels, ["foo", "fooBar", "food"]);
      assert.deepEqual(fakeHost.completions, [
        { pos: { lineNumber: 1, column: 2 } },
      ]);
      // Nothing selected (editor.completion.preselect, off by default): <C-n> selects the first.
      assert.equal((await suggest()).focused, null);
      await key("n", ["control"]);
      await until(
        "foo focused",
        async () => (await suggest()).focused === "foo",
      );
      await key("n", ["control"]);
      await until(
        "fooBar focused",
        async () => (await suggest()).focused === "fooBar",
      );
      await key("y", ["control"]);
      assert.equal(await probe("value()"), "fooBar\n");
      assert.equal(await shown(), false);
      // A trigger character asks again, with it.
      await type(".");
      await until(
        "asked with the trigger",
        () => fakeHost.completions.at(-1)?.trigger === ".",
      );
      await until("the widget after the trigger", shown);
      await key("e", ["control"]);
      assert.equal(await shown(), false);
      assert.equal(await probe("value()"), "fooBar.\n");
      // `.` types the accepted item again, asking nothing.
      await key("Escape");
      const asked = fakeHost.completions.length;
      await key("j");
      await key(".");
      assert.equal(await probe("value()"), "fooBar.\nfooBar.");
      assert.equal(fakeHost.completions.length, asked);
      // <CR> with nothing selected is a line break, the item not typed.
      await key("o");
      await type("f");
      await until("the widget on the new line", shown);
      assert.equal((await suggest()).focused, null);
      await key("Enter");
      assert.equal(await probe("value()"), "fooBar.\nfooBar.\nf\n");
      // <CR> with an item selected accepts it, with no line break.
      await type("f");
      await until("the widget on the line after", shown);
      await key("n", ["control"]);
      await until(
        "foo focused again",
        async () => (await suggest()).focused === "foo",
      );
      await key("Enter");
      assert.equal(await probe("value()"), "fooBar.\nfooBar.\nf\nfoo");
      assert.equal(await probe("mode()"), "insert");
      // <Esc> closes it (a new word: "foof" would match nothing).
      await type(" f");
      await until("the widget again", shown);
      await key("Escape");
      assert.equal(await probe("mode()"), "normal");
      assert.equal(await shown(), false);
      // editor.completion.auto false: only the keys open it.
      await probe(`ex("set editor.completion.auto false")`);
      const before = fakeHost.completions.length;
      await type("A");
      await type("o.");
      await sleep(300);
      assert.equal(await shown(), false);
      assert.equal(fakeHost.completions.length, before);
      await key("x", ["control"]);
      await key("o", ["control"]);
      await until("the widget by <C-x><C-o>", shown);
      await key("Escape");
      assert.equal(await shown(), false);
      await noLeak("completion");
    } finally {
      await probe(`ex("set editor.completion.auto --unset")`);
      if (await shown()) await key("Escape");
      fakeHost.provides = { name: "fake-ls", features: ["hover"] };
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await until("the documents closed", () => fakeHost.docs.size === 0);
      await emptied();
    }
  });

  await test("the focused item resolved: its docs beside the menu (editor.completion.documentation), its import applied on accept, or when the resolve answers after it", async () => {
    await emptied();
    fakeHost.provides = {
      name: "fake-ls",
      features: ["hover", "completion", "completionResolve"],
    };
    Object.assign(fakeHost, { resolves: [], resolveHeld: undefined });
    const file = join(scratch, "resolve.rs");
    writeFileSync(file, "\n\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("resolve.rs", async () => (await probe("value()")) === "\n");
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    await until("the document in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    const shown = async () => (await suggest()).shown;
    /** The documentation pane beside the menu, when it is drawn. */
    const docs = () =>
      page(`(() => {
        const el = document.querySelector(".suggest-details-container");
        return el && getComputedStyle(el).display !== "none" && el.offsetWidth > 0
          ? el.textContent
          : null;
      })()`);
    try {
      // The first item selected as the menu opens (editor.completion.preselect),
      // so <C-y> takes it; editor.completion.documentation（デフォルト）: the
      // focused item's docs, resolved.
      await probe(`ex("set editor.completion.preselect true")`);
      await key("i");
      await type("fo");
      await key("x", ["control"]);
      await key("o", ["control"]);
      await until("the widget", shown);
      await until("the docs of foo beside it", async () =>
        /The docs of foo\./u.test((await docs()) ?? ""),
      );
      // The one details panel, sized as the command line's is.
      assertDetailsFit(await detailsFit());
      assert.deepEqual(fakeHost.resolves, ["foo"]);
      // Accepted once resolved: the item and its import, in one step.
      await key("y", ["control"]);
      assert.equal(await probe("value()"), "use foo;\nfoo\n");
      await key("Escape");
      await key("u");
      assert.equal(await probe("value()"), "\n");
      // Accepted before the resolve answers: the item now, the import when it does.
      fakeHost.resolveHeld = [];
      await key("i");
      await type("fo");
      await key("x", ["control"]);
      await key("o", ["control"]);
      await until("the widget again", shown);
      await until("the resolve asked", () => fakeHost.resolveHeld.length > 0);
      await key("y", ["control"]);
      assert.equal(await probe("value()"), "foo\n");
      await key("Escape");
      for (const answer of fakeHost.resolveHeld.splice(0)) answer();
      fakeHost.resolveHeld = undefined;
      await until(
        "the import applied late",
        async () => (await probe("value()")) === "use foo;\nfoo\n",
      );
      // editor.completion.documentation off: no docs pane.
      await probe(`ex("set editor.completion.documentation false")`);
      await key("o");
      await type("fo");
      await key("x", ["control"]);
      await key("o", ["control"]);
      await until("the widget without docs", shown);
      await sleep(300);
      assert.equal(await docs(), null);
      await key("Escape");
      await noLeak("completion resolved");
    } finally {
      await probe(`ex("set editor.completion.documentation --unset")`);
      await probe(`ex("set editor.completion.preselect --unset")`);
      if (await shown()) await key("Escape");
      for (const answer of fakeHost.resolveHeld?.splice(0) ?? []) answer();
      fakeHost.resolveHeld = undefined;
      fakeHost.provides = { name: "fake-ls", features: ["hover"] };
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await until("the documents closed", () => fakeHost.docs.size === 0);
      await emptied();
    }
  });

  await test("diagnostics drawn as editor.diagnostics.* say (underline and signs by default, virtual text), and :diagnostics lists the Workspace's", async () => {
    await emptied();
    const file = join(scratch, "diagnosed.rs");
    writeFileSync(file, "fn main() {}\nlet x = 1;\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("diagnosed.rs", async () =>
      /fn main/u.test(await probe("value()")),
    );
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    await until("the document in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    const [number] = [...fakeHost.docs].find(
      ([, doc]) => doc.file.path === file,
    );
    const at = (line, from, to) => ({
      startLineNumber: line,
      startColumn: from,
      endLineNumber: line,
      endColumn: to,
    });
    const diagnostics = [
      {
        range: at(1, 4, 8),
        severity: "error",
        message: "bad name\nmore",
        source: "fake",
      },
      { range: at(2, 5, 6), severity: "warning", message: "unused" },
    ];
    // A sign is its severity's icon: a codicon, never a letter.
    const signs = () =>
      page(`[...document.querySelectorAll(".devhub-sign")].map((el) =>
        [...el.classList].find((c) => /^mac-severity-/u.test(c))).sort()`);
    const signGlyphs = () =>
      page(`[...document.querySelectorAll(".devhub-sign")].map((el) => {
        const before = getComputedStyle(el, "::before");
        return { font: before.fontFamily, text: el.textContent, content: before.content };
      })`);
    // Monaco may draw injected text's spaces as no-break spaces.
    const virtualText = async () =>
      (
        await page(
          `[...document.querySelectorAll(".devhub-diagnostic-inline")].map((el) => el.textContent)`,
        )
      ).map((text) => text.replaceAll("\u00a0", " "));
    try {
      fakeHost.rpc.notify("lsp/diagnostics", {
        doc: number,
        server: "fake-ls",
        diagnostics,
      });
      // Neovim's default: underline and signs, no virtual text.
      await until(
        "the squiggles",
        async () => (await probe("squiggles()")).length === 2,
      );
      await until(
        "the signs",
        async () =>
          (await signs()).join() === "mac-severity-error,mac-severity-warning",
      );
      for (const glyph of await signGlyphs()) {
        assert.match(glyph.font, /codicon/u, JSON.stringify(glyph));
        assert.equal(glyph.text, "", "no letter in the sign column");
        assert.notEqual(glyph.content, "none", JSON.stringify(glyph));
      }
      assert.deepEqual(await virtualText(), []);
      // Virtual text alone: no squiggle, no sign, the severity's icon and the
      // message's first line in its colour on a faint ground of it.
      await probe(`ex("set editor.diagnostics.underline false")`);
      await probe(`ex("set editor.diagnostics.signs false")`);
      await probe(`ex("set editor.diagnostics.virtual_text all")`);
      await until(
        "the virtual text",
        async () => (await virtualText()).length === 2,
      );
      assert.deepEqual((await virtualText()).sort(), ["bad name", "unused"]);
      const inline =
        await page(`[...document.querySelectorAll(".devhub-diagnostic-inline")].map((el) => {
        const style = getComputedStyle(el);
        const before = getComputedStyle(el, "::before");
        return {
          severity: [...el.classList].find((c) => /^mac-severity-/u.test(c)),
          color: style.color,
          ground: style.backgroundColor,
          icon: before.fontFamily,
          font: style.fontFamily,
        };
      }).sort((a, b) => a.severity.localeCompare(b.severity))`);
      assert.deepEqual(
        inline.map((one) => one.severity),
        ["mac-severity-error", "mac-severity-warning"],
      );
      for (const one of inline) {
        assert.match(one.icon, /codicon/u, JSON.stringify(one));
        assert.notEqual(one.ground, "rgba(0, 0, 0, 0)", JSON.stringify(one));
        assert.doesNotMatch(one.font, /devhub-editor|monospace/iu);
      }
      assert.notEqual(inline[0].color, inline[1].color, "each its severity's");
      assert.equal((await probe("squiggles()")).length, 0);
      assert.deepEqual(await signs(), []);
      // On the cursor's line alone.
      await probe(`ex("set editor.diagnostics.virtual_text current_line")`);
      await probe(`key("g")`);
      await probe(`key("g")`);
      await until(
        "the first line's alone",
        async () => (await virtualText()).length === 1,
      );
      assert.deepEqual(await virtualText(), ["bad name"]);
      await probe(`key("j")`);
      await until(
        "the second line's",
        async () => (await virtualText()).join("|") === "unused",
      );
      await probe(`ex("set editor.diagnostics.virtual_text --unset")`);
      await probe(`ex("set editor.diagnostics.underline --unset")`);
      await probe(`ex("set editor.diagnostics.signs --unset")`);
      await until("the signs again", async () => (await signs()).length === 2);
      // :diagnostics: every file's, as the host keeps them.
      fakeHost.allDiagnostics = [
        { file: { on: "machine", path: file }, server: "fake-ls", diagnostics },
        {
          file: { on: "machine", path: join(scratch, "closed.rs") },
          server: "fake-ls",
          diagnostics: [
            { range: at(3, 2, 3), severity: "info", message: "elsewhere" },
          ],
        },
      ];
      await probe(`ex("diagnostics")`);
      await until(
        "the list, or a message",
        async () =>
          /情報: elsewhere/u.test(await probe("value()")) ||
          ((await probe("message()")) ?? null) !== null,
      );
      assert.deepEqual(
        await probe("errors()"),
        [],
        `the message: ${String(await probe("message()"))}`,
      );
      assert.equal(
        await probe("value()"),
        // The files by path, each file's by where they start.
        [
          `${join(scratch, "closed.rs")}:3:2:情報: elsewhere`,
          `${file}:1:4:エラー: bad name more (fake)`,
          `${file}:2:5:警告: unused`,
        ].join("\n"),
        `the message: ${String(await probe("message()"))}`,
      );
      await noLeak("diagnostics");
    } finally {
      fakeHost.allDiagnostics = [];
      await probe(`ex("set editor.diagnostics.virtual_text --unset")`);
      await probe(`ex("set editor.diagnostics.underline --unset")`);
      await probe(`ex("set editor.diagnostics.signs --unset")`);
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await until("the documents closed", () => fakeHost.docs.size === 0);
      await emptied();
    }
  });

  await test("an inline diagnostic is one row over the view: in a narrow window it is cut with an ellipsis at the edge, never wrapped, and the text keeps its lines", async () => {
    await emptied();
    const file = join(scratch, "narrow.rs");
    writeFileSync(file, "let a = 1;\nlet b = 2;\nlet c = 3;\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("narrow.rs", async () => /let a/u.test(await probe("value()")));
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    await until("the document in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    const [number] = [...fakeHost.docs].find(
      ([, doc]) => doc.file.path === file,
    );
    try {
      await probe(`ex("set editor.diagnostics.virtual_text all")`);
      // Three windows side by side: the current one is narrow.
      await probe(`split("left")`);
      await probe(`split("left")`);
      fakeHost.rpc.notify("lsp/diagnostics", {
        doc: number,
        server: "fake-ls",
        diagnostics: [
          {
            range: {
              startLineNumber: 2,
              startColumn: 5,
              endLineNumber: 2,
              endColumn: 6,
            },
            severity: "error",
            message:
              "a message far longer than the narrow window can hold on the row after its line's end",
          },
        ],
      });
      const drawn = () =>
        page(`(() => {
          const editor = document.activeElement?.closest(".monaco-editor") ?? document.querySelector(".monaco-editor");
          const chip = [...document.querySelectorAll(".devhub-diagnostic-inline")]
            .find((one) => editor.contains(one));
          if (!chip) return null;
          const area = editor.querySelector(".devhub-diagnostic-inlines").getBoundingClientRect();
          const box = chip.getBoundingClientRect();
          const line = editor.querySelector(".view-line").getBoundingClientRect().height;
          return {
            right: box.right,
            areaRight: area.right,
            height: box.height,
            line,
            cut: chip.scrollWidth > chip.clientWidth,
            overflow: getComputedStyle(chip).textOverflow,
            wrap: getComputedStyle(chip).whiteSpace,
            viewLines: editor.querySelectorAll(".view-line").length,
          };
        })()`);
      await until("the chip drawn", async () => (await drawn()) !== null);
      const shown = await drawn();
      assert.ok(shown.right <= shown.areaRight + 0.5, JSON.stringify(shown));
      assert.ok(shown.height <= shown.line + 0.5, JSON.stringify(shown));
      assert.equal(shown.cut, true, JSON.stringify(shown));
      assert.equal(shown.overflow, "ellipsis");
      assert.equal(shown.wrap, "nowrap");
      // The text's own lines: three and the empty last, never one more.
      assert.ok(shown.viewLines <= 4, JSON.stringify(shown));
    } finally {
      await probe(`ex("set editor.diagnostics.virtual_text --unset")`);
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await until("the documents closed", () => fakeHost.docs.size === 0);
      await emptied();
    }
  });

  await test("a server's ghost text: asked after typing, drawn in the theme, <Tab> and `.`, <D-Right>, <C-]>, cancelled by <Esc>", async () => {
    await emptied();
    fakeHost.provides = {
      name: "fake-ls",
      features: ["hover", "inlineCompletion", "executeCommand"],
    };
    Object.assign(fakeHost, {
      inline: [],
      inlineText: "42;",
      inlineSlow: false,
      inlineEvents: [],
      commands: [],
      cancels: [],
    });
    const file = join(scratch, "ghost.rs");
    writeFileSync(file, "\n\n\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until("ghost.rs", async () => (await probe("value()")) === "\n\n");
    fakeHost.servers = [
      { name: "fake-ls", languages: ["rust"], state: "running" },
    ];
    fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
    await until("the document in the host", () =>
      [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
    );
    // Monaco draws the ghost text's spaces as no-break spaces.
    const ghost = async () =>
      (await probe("ghost()")).text.replaceAll("\u00a0", " ");
    const failedBefore = failures.length;
    const noticedBefore = notices.length;
    try {
      await key("i");
      // Typed in one turn of the page (the probe's key path, the engine's
      // as a key event's): Monaco asks DEBOUNCE_MS (75 ms) after the last
      // typed key, and key events sent one by one reach a loaded renderer
      // further apart than that, each such pause then asking at its column
      // (the design: a typist's pause asks, the next key cancels it). What
      // is claimed here is one ask once typing stopped.
      await page(
        `[..."let x = "].forEach((k) => window.devhubEditorProbe.key(k))`,
      );
      await until("the ghost text", async () => (await ghost()) === "42;");
      await sleep(300);
      // Asked once typing stopped, by typing, with the buffer's indent.
      assert.equal(fakeHost.inline.length, 1);
      assert.deepEqual(fakeHost.inline[0], {
        pos: { lineNumber: 1, column: 9 },
        invoked: false,
        tabSize: 4,
        insertSpaces: true,
      });
      const drawn = await probe("ghost()");
      assert.deepEqual(
        [drawn.italic, drawn.opacity, drawn.syntaxHighlighted],
        ["italic", "0.7", true],
      );
      await until("shown, told", () =>
        fakeHost.inlineEvents.some((one) => one.kind === "shown"),
      );
      assert.equal(fakeHost.inlineEvents[0].server, "fake-ls");
      assert.deepEqual(fakeHost.inlineEvents[0].item, {
        insertText: "42;",
        id: 1,
      });
      // <Tab> accepts it, and its command goes back to its server.
      await key("Tab");
      assert.equal(await probe("value()"), "let x = 42;\n\n");
      await until("the command", () => fakeHost.commands.length === 1);
      assert.deepEqual(fakeHost.commands[0], {
        server: "fake-ls",
        command: { title: "", command: "fake.accepted", arguments: [1] },
      });
      await key("Escape");
      assert.equal(await ghost(), "");
      // `.` types it again, asking nothing.
      const asked = fakeHost.inline.length;
      await key("j");
      await key(".");
      assert.equal(await probe("value()"), "let x = 42;\nlet x = 42;\n");
      await sleep(200);
      assert.equal(fakeHost.inline.length, asked);
      // <D-Right> accepts a word on the Mac; off it no key does (`<C-Right>`
      // is insert mode's WORD forward), so the person binds one; <C-]>
      // dismisses the rest.
      if (!MAC)
        await bindKeys([
          {
            keys: "<M-Right>",
            place: "insert",
            command: "insert:inlineAcceptWord",
          },
        ]);
      fakeHost.inlineText = "foo bar";
      await key("j");
      await key("i");
      await type("y");
      await until(
        "the ghost text again",
        async () => (await ghost()) === "foo bar",
      );
      await key("Right", [MAC ? "meta" : "alt"]);
      assert.equal(await probe("value()"), "let x = 42;\nlet x = 42;\nyfoo");
      await until("partly accepted, told", () =>
        fakeHost.inlineEvents.some((one) => one.kind === "partiallyAccepted"),
      );
      assert.equal(
        fakeHost.inlineEvents.find((one) => one.kind === "partiallyAccepted")
          .acceptedLength,
        3,
      );
      assert.equal(await ghost(), " bar");
      await key("]", ["control"]);
      assert.equal(await ghost(), "");
      // A request on its way is cancelled by <Esc>.
      fakeHost.inlineSlow = true;
      const before = fakeHost.inline.length;
      await type("z");
      await until("asked", () => fakeHost.inline.length > before);
      await key("Escape");
      await until("cancelled", () => fakeHost.cancels.length > 0);
      assert.deepEqual(failures.slice(failedBefore), []);
      assert.deepEqual(notices.slice(noticedBefore), []);
      await onlyDevHubCarets("after ghost text");
      await noLeak("ghost text");
    } finally {
      fakeHost.inlineSlow = false;
      if (!MAC) await bindKeys([]);
      if ((await probe("mode()")) !== "normal") await key("Escape");
      fakeHost.provides = { name: "fake-ls", features: ["hover"] };
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await until("the documents closed", () => fakeHost.docs.size === 0);
      await emptied();
    }
  });

  await test("a server's semantic tokens are drawn in the theme's rules, by type and modifier", async () => {
    await emptied();
    fakeHost.provides = {
      name: "fake-ls",
      features: ["hover", "semanticTokens"],
    };
    // `greet` a class (type 2), `ab` a readonly variable (type 8, modifier bit 0).
    fakeHost.tokens = [0, 0, 5, 2, 0, 0, 7, 2, 8, 1];
    fakeHost.tokenRequests = 0;
    const file = join(scratch, "semantic.rs");
    writeFileSync(file, "greet  ab\n");
    await probe(`open(${JSON.stringify(file)})`);
    await until(
      "semantic.rs",
      async () => (await probe("value()")) === "greet  ab",
    );
    try {
      // Before the server, the grammar draws `greet  ab` as one run.
      assert.equal(await probe(`tokenColor(1, "greet")`), null);
      fakeHost.servers = [
        { name: "fake-ls", languages: ["rust"], state: "running" },
      ];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
      await until("the document in the host", () =>
        [...fakeHost.docs.values()].some((doc) => doc.file.path === file),
      );
      const rule = (token) =>
        editorTheme(worn).monaco.rules.find((r) => r.token === token)
          ?.foreground;
      await until("the class drawn", async () => {
        const now = await probe(`tokenColor(1, "greet")`);
        return now !== null && hex(now) === `#${String(rule("class"))}`;
      });
      await until(
        "the readonly variable drawn",
        async () => (await probe(`tokenColor(1, "ab")`)) !== null,
      );
      assert.equal(
        hex(await probe(`tokenColor(1, "ab")`)),
        `#${String(rule("variable.readonly"))}`,
      );
      assert.ok(fakeHost.tokenRequests > 0);
      // An edit asks again, and the server's tokens follow the new text.
      // `x` after `ab`, at the end of the line: no token moves, as the fake
      // host's empty edits say.
      const asked = fakeHost.tokenRequests;
      await key("A", ["shift"]);
      await type("x");
      await key("Escape");
      await until("asked again", () => fakeHost.tokenRequests > asked);
      // The page named the result it held, and was sent the edits from it:
      // the tokens it held, drawn once the answer is in (meanwhile the edit
      // may have stretched `ab`'s token over the `x` typed after it).
      assert.equal(fakeHost.tokenNamed.at(-1), String(fakeHost.tokenIds - 1));
      await until("the readonly variable drawn again", async () => {
        const now = await probe(`tokenColor(1, "ab")`);
        return (
          now !== null && hex(now) === `#${String(rule("variable.readonly"))}`
        );
      });
      await noLeak("semantic tokens");
    } finally {
      fakeHost.provides = { name: "fake-ls", features: ["hover"] };
      fakeHost.tokens = [];
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await until("the documents closed", () => fakeHost.docs.size === 0);
      await emptied();
    }
  });

  await test("Monaco's features: the widget's look in each theme", async () => {
    try {
      for (const name of ["DevHub Light", "DevHub Dark"]) {
        wear(name);
        await sleep(200);
        await openSuggest();
        // The longest label a row may have to hold, with its detail.
        await probe(
          `fakeCompletions(${JSON.stringify([
            ...JSON.parse(ITEMS),
            {
              label: "fooWithALongNameMeasuredInTheEditorsFont",
              detail: "fn(first, second)",
            },
          ])})`,
        );
        await probe(`command("editor.action.triggerSuggest")`);
        await until(
          "the long label",
          async () => (await suggest()).labels.length === 4,
        );
        const s = await suggest();
        assert.deepEqual(
          s.clipped,
          [],
          `${name}: labels clipped in the UI font`,
        );
        // The design language's float and its quiet selected row
        // (`docs/design-language.md`, "Completion menu"): the raised
        // ground under `--elevation-float`, no line around it; the tokens
        // as the page resolves them, under the widget.
        const want = await page(`(() => {
          const host = document.querySelector(".suggest-widget.visible").parentElement;
          const probe = document.createElement("div");
          host.append(probe);
          const read = (property, value, as = "backgroundColor") => {
            probe.style.cssText = property + ": " + value;
            return getComputedStyle(probe)[as];
          };
          const out = {
            background: read("background-color", "var(--raised)"),
            shadow: read("box-shadow", "var(--elevation-float)", "boxShadow"),
            selected: read("background-color", "var(--vscode-editorSuggestWidget-selectedBackground)"),
            accent: read("background-color", "var(--accent)"),
          };
          probe.remove();
          return out;
        })()`);
        assert.equal(s.background, want.background, name);
        assert.equal(s.edge, "0px", `${name}: no line around a float`);
        assert.notEqual(want.shadow, "none", name);
        assert.equal(s.shadow, want.shadow, name);
        assert.equal(s.selected, want.selected, name);
        assert.notEqual(s.selected, want.accent, `${name}: a wash, not a fill`);
        assert.notEqual(s.cursor, "pointer", "no pointing hand");
        assert.equal(s.detail, "fn()", "the focused row's detail");
        // The labels are the code's type, as every editor's are
        // (`docs/design-language.md`), and still fit.
        assert.match(s.font, /monospace/u);
        if (SHOTS) {
          writeFileSync(
            join(SHOTS, `xm-suggest-${name.replace(" ", "-")}.png`),
            (await win.webContents.capturePage()).toPNG(),
          );
        }
        await featuresOff();
      }
    } finally {
      wear("DevHub Light");
      await featuresOff();
    }
  });

  // A press on a row is `<C-y>`: the engine accepts it, so nothing
  // changes outside it, and `.` types it again.
  await test("a click on a row accepts it through the engine, as <C-y>", async () => {
    try {
      await openSuggest();
      const outside = await probe("outsideChanges()");
      const at = (await suggest()).rowPoint;
      for (const type of ["mouseDown", "mouseUp"]) {
        win.webContents.sendInputEvent({
          type,
          x: Math.round(at.x),
          y: Math.round(at.y),
          button: "left",
          clickCount: 1,
        });
        await sleep(60);
      }
      await until(
        "fooBar accepted",
        async () => (await probe("value()")) === "fooBar\n",
      );
      assert.equal((await probe("outsideChanges()")) - outside, 0);
      assert.equal((await suggest()).shown, false);
      assert.equal(await probe("mode()"), "insert");
      assert.equal(
        await page(
          `document.activeElement?.matches("textarea.inputarea") ?? false`,
        ),
        true,
        "the input keeps the focus",
      );
      await key("Escape");
      await probe(`setValue("fooBar\\nfo\\n")`);
      await key("j");
      await key(".");
      assert.equal(await probe("value()"), "fooBar\nfooBar\n");
      await noLeak("a click on a row");
    } finally {
      await featuresOff();
    }
  });

  await test("Markdown preview: beside the buffer, drawn from unsaved text, a picture beside it, nothing run, links routed, scroll keys, closed again", async () => {
    const failedBefore = failures.length;
    const noticedBefore = notices.length;
    await key("Escape");
    // One window, whatever the tests before left: every other pane of the
    // tab on screen is closed.
    {
      const shown = workspaceTree.layout?.tabs[workspaceTree.layout.active];
      const ids = (node) =>
        node.kind === "pane"
          ? [node.id]
          : node.children.flatMap((child) => ids(child.node));
      for (const id of shown === undefined ? [] : ids(shown.root))
        if (id !== shown.focused)
          await workspaceTree.act(["close", id, "--force"]);
    }
    // A one-pixel PNG beside the file, found relative to its folder.
    mkdirSync(join(WORK, "notes", "img"), { recursive: true });
    writeFileSync(
      join(WORK, "notes", "img", "dot.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    writeFileSync(
      join(WORK, "notes", "doc.md"),
      [
        "# Title",
        "",
        "Some *prose* and a [site](https://example.com/page).",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
        "",
        "![dot](img/dot.png)",
        "",
        "<script>window.ranFromMarkdown = true</script>",
        "",
        "[bad](javascript:window.ranFromMarkdown=true)",
        "",
        ...Array.from({ length: 80 }, (_, i) => `Line ${String(i)}.\n`),
      ].join("\n"),
    );
    // Not Markdown: the toggle says so and opens nothing.
    await type(":e src/editor/core/fuzzy.ts");
    await key("Enter");
    const before = (await probe("session()")).windows;
    const beforeToggle = notices.length;
    win.webContents.send(EDITOR_CALLS.onEditorToggleMarkdownPreview.channel);
    await until("the refusal", () =>
      notices
        .slice(beforeToggle)
        .some((one) => /^Markdown バッファではありません/u.test(one.summary)),
    );
    assert.equal((await probe("session()")).windows, before);
    await type(":e notes/doc.md");
    await key("Enter");
    // Its language told to the broker (an extension's `language:<id>`),
    // each language once on a port.
    const told = () =>
      fakeUi.activated
        .filter((one) => one.generation === fakeUi.generation)
        .map((one) => one.event);
    await until("language:markdown", async () =>
      told().includes("language:markdown"),
    );
    assert.deepEqual(told(), [...new Set(told())]);
    const source = (await probe("windows()")).find((w) => w.current);
    win.webContents.send(EDITOR_CALLS.onEditorToggleMarkdownPreview.channel);
    await until("the preview", async () =>
      page(`!!document.querySelector(".devhub-editor-preview h1")`),
    );
    const drawn = (selector) =>
      page(
        `[...document.querySelectorAll(".devhub-editor-preview ${selector}")].map((e) => e.textContent)`,
      );
    assert.deepEqual(await drawn("h1"), ["Title"]);
    assert.equal((await drawn("table td")).join(","), "1,2");
    assert.match((await drawn("pre")).join(""), /const x = 1;/u);
    // Right of the file's window, which keeps the keys.
    const windows = await probe("windows()");
    assert.equal(windows.length, 2);
    const right = windows.reduce((a, b) => (b.editor.x > a.editor.x ? b : a));
    assert.notEqual(right.window, source.window);
    assert.equal(windows.find((w) => w.window === source.window).current, true);
    // The picture, read beside the file; no script, no javascript: link.
    await until("the picture", async () =>
      page(
        `[...document.querySelectorAll(".devhub-editor-preview img")].some((i) => i.src.startsWith("data:image/png"))`,
      ),
    );
    assert.equal(
      await page(
        `document.querySelectorAll(".devhub-editor-preview script").length`,
      ),
      0,
    );
    assert.equal(
      await page(
        `[...document.querySelectorAll(".devhub-editor-preview a")].some((a) => (a.getAttribute("href") ?? "").startsWith("javascript"))`,
      ),
      false,
    );
    // A link goes through the Editor's link opener.
    await page(
      `[...document.querySelectorAll(".devhub-editor-preview a")].find((a) => a.textContent === "site").click()`,
    );
    await until("the link", async () =>
      openedLinks.includes("https://example.com/page"),
    );
    assert.equal(await page(`window.ranFromMarkdown === true`), false);
    // Typed and not saved: drawn again once the text rests.
    await type("ggo## Added here");
    await key("Escape");
    await until("the unsaved heading", async () =>
      (await drawn("h2")).includes("Added here"),
    );
    // The cursor at the end: the drawing follows it down.
    await type("G");
    await until(
      "followed",
      async () =>
        (await page(
          `document.querySelector(".devhub-editor-preview").scrollTop`,
        )) > 0,
    );
    // In the preview's window, its keys scroll it; CTRL-W is still the engine's.
    await pane("go", "right");
    await until(
      "in the preview",
      async () =>
        (await probe("windows()")).find((w) => w.window === right.window)
          .current,
    );
    await key("g");
    await key("g");
    await until(
      "gg",
      async () =>
        (await page(
          `document.querySelector(".devhub-editor-preview").scrollTop`,
        )) === 0,
    );
    await key("j");
    await until(
      "j",
      async () =>
        (await page(
          `document.querySelector(".devhub-editor-preview").scrollTop`,
        )) > 0,
    );
    // Asked again: the window goes, the file's stays.
    win.webContents.send(EDITOR_CALLS.onEditorToggleMarkdownPreview.channel);
    await until("closed", async () =>
      page(`!document.querySelector(".devhub-editor-preview")`),
    );
    assert.equal((await probe("windows()")).length, 1);
    await type(":e!");
    await key("Enter");
    assert.deepEqual(failures.slice(failedBefore), []);
    // Only the refusal asked for above: nothing failed.
    assert.deepEqual(
      notices.slice(noticedBefore).map((one) => one.summary),
      [
        "Markdown バッファではありません: プレビューは Markdown ファイルを描画します",
      ],
    );
  });

  // ---- files dropped from the OS (Chromium's own drag path, through CDP) ------

  await test("files dropped from the OS open in the window they were dropped on, a folder is said in place", async () => {
    const failedBefore = failures.length;
    const noticedBefore = notices.length;
    await key("Escape");
    await emptied();
    await probe("layout(1000, 700)");
    // Files on this machine's disk, outside the Workspace folder (/work),
    // as Finder hands them: `webUtils.getPathForFile` reads their paths.
    const dropped = join(scratch, "dropped");
    mkdirSync(join(dropped, "lib"), { recursive: true });
    writeFileSync(join(dropped, "c.ts"), "const c = 1;\n");
    writeFileSync(join(dropped, "d.ts"), "const d = 2;\n");
    writeFileSync(join(dropped, "e.md"), "# e\n");
    await probe(`split("left")`);
    const byX = (windows) => windows.sort((a, b) => a.editor.x - b.editor.x);
    const [left, right] = byX(await probe("windows()"));
    assert.equal(left.current, true);
    const leftBuffer = left.status?.name ?? null;
    const centreOf = (frame) => ({
      x: Math.round(frame.editor.x + frame.editor.width / 2),
      y: Math.round(frame.editor.y + frame.editor.height / 2),
    });
    const debug = win.webContents.debugger;
    debug.attach("1.3");
    const drag = (type, at, files) =>
      debug.sendCommand("Input.dispatchDragEvent", {
        type,
        x: at.x,
        y: at.y,
        data: { items: [], files, dragOperationsMask: 1 },
      });
    // What the page heard of the drags, for a wait that times out.
    await page(`window.heardDrags = [];
      for (const type of ["dragenter", "dragover", "dragleave", "drop"])
        addEventListener(type, (e) => {
          heardDrags.push([type, e.clientX, e.clientY]);
        }, true);`);
    const outline = () =>
      page(`(() => {
        const el = document.querySelector(".drop-mark:not([data-leaving])");
        if (!el) return { heard: heardDrags.slice(-6) };
        const r = el.getBoundingClientRect();
        return { shown: true, x: r.x, width: r.width, heard: heardDrags.slice(-6) };
      })()`);
    // A wait that, on timing out, says what the page showed.
    const showing = (what, check, shown) =>
      until(what, check).catch(async (error) => {
        throw new Error(`${error.message}: ${JSON.stringify(await shown())}`);
      });
    const files = [
      join(dropped, "c.ts"),
      join(dropped, "lib"),
      join(dropped, "d.ts"),
    ];
    // Over the left window: it is outlined. A drag through CDP is one
    // dragover per event, and a second at another place in the same drag
    // was not seen to reach the page, so each window is its own drag here
    // (a drag from Finder sends dragover as the pointer moves).
    await drag("dragEnter", centreOf(left), files);
    await drag("dragOver", centreOf(left), files);
    await showing(
      "the left window outlined",
      async () => {
        const box = await outline();
        return box?.shown === true && Math.abs(box.x - left.editor.x) <= 1;
      },
      outline,
    );
    await drag("dragCancel", centreOf(left), files);
    // Over the right window: it is outlined, the left one no longer is.
    await drag("dragEnter", centreOf(right), files);
    await drag("dragOver", centreOf(right), files);
    await showing(
      "the right window outlined",
      async () => {
        const box = await outline();
        return (
          box?.shown === true &&
          Math.abs(box.x - right.editor.x) <= 1 &&
          Math.abs(box.width - right.editor.width) <= 1
        );
      },
      outline,
    );
    // Let go over the right window: it shows the first file (an Editor
    // window switches its buffer, as `:e`) and takes the keys; the left one
    // shows what it showed, and no window is made.
    await drag("drop", centreOf(right), files);
    await showing(
      "c.ts in the right window",
      async () => {
        const all = byX(await probe("windows()"));
        const [l, r] = all;
        // The final line end is the file's 'eol', not the model's text.
        return (
          all.length === 2 &&
          r.current &&
          r.value === "const c = 1;" &&
          !l.current &&
          l.window === left.window &&
          r.window === right.window
        );
      },
      async () => ({
        windows: await probe("windows()"),
        buffers: await probe("bufferPaths()"),
      }),
    );
    assert.equal(
      byX(await probe("windows()"))[0].status?.name ?? null,
      leftBuffer,
    );
    assert.equal(await probe("bufferPath()"), join(dropped, "c.ts"));
    assert.equal((await outline()).shown, undefined);
    // The rest: a listed buffer, read when shown; the folder is not one.
    const buffers = await probe("bufferPaths()");
    assert.deepEqual(
      buffers.find((one) => one.path === join(dropped, "d.ts")),
      { path: join(dropped, "d.ts"), listed: true, loaded: false },
    );
    assert.equal(
      buffers.some((one) => one.path === join(dropped, "lib")),
      false,
    );
    // The folder, said where it was dropped (at the cursor), not a notice.
    await showing(
      "the folder said in place",
      async () =>
        ((await probe("float()"))?.text ?? "").includes(
          "フォルダは開けません: lib",
        ),
      () => probe("float()"),
    );
    assert.equal(await probe("currentFocused()"), true);
    debug.detach();
    assert.deepEqual(failures.slice(failedBefore), []);
    assert.deepEqual(notices.slice(noticedBefore), []);
  });

  if (SHOTS) {
    const shot = async (name) => {
      await sleep(300);
      const image = await win.webContents.capturePage();
      writeFileSync(join(SHOTS, `${name}.png`), image.toPNG());
    };
    const TS = [
      "export function greet(name: string): string {",
      "  // Say hello, once.",
      "  const greeting = `Hello, ${name}!`;",
      '  return greeting.length > 0 ? greeting : "";',
      "}",
      "",
    ].join("\n");
    const fresh = emptied;
    await probe("layout(innerWidth, innerHeight)");
    for (const name of ["DevHub Light", "DevHub Dark"]) {
      wear(name);
      await fresh();
      await probe(`setLanguage("typescript")`);
      await probe(`setValue(${JSON.stringify(TS)})`);
      await probe("setCursors([[3, 9]])");
      const base = name.endsWith("Light") ? "light" : "dark";
      // Two tab pages of the tree, the first current.
      mkdirSync(join(WORK, "src"), { recursive: true });
      writeFileSync(join(WORK, "src/greet.ts"), TS);
      writeFileSync(join(WORK, "README.md"), "# Greet\n");
      await probe("tabNew()");
      await probe(`open("/work/README.md")`);
      await probe("nextTab()");
      await probe(`open("/work/src/greet.ts")`);
      await sleep(200);
      await probe(`setLanguage("typescript")`);
      await probe("setCursors([[3, 9]])");
      await probe("ex('set ts?')");
      await shot(`${base}-one-window`);
      // The design language's Editor floats and marks
      // (`docs/design-language.md`): a language server in the status bar,
      // diagnostics as signs, inline text and underlines, a hover.
      fakeHost.servers = [
        { name: "fake-ls", languages: ["typescript"], state: "running" },
      ];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: fakeHost.servers });
      await until("greet.ts in the host", () =>
        [...fakeHost.docs.values()].some((doc) =>
          doc.file.path.endsWith("/src/greet.ts"),
        ),
      );
      const [doc] = [...fakeHost.docs].find(([, d]) =>
        d.file.path.endsWith("/src/greet.ts"),
      );
      const range = (line, from, to) => ({
        startLineNumber: line,
        startColumn: from,
        endLineNumber: line,
        endColumn: to,
      });
      fakeHost.rpc.notify("lsp/diagnostics", {
        doc,
        server: "fake-ls",
        diagnostics: [
          {
            range: range(3, 9, 17),
            severity: "warning",
            message: "'greeting' could be inlined",
          },
          {
            range: range(4, 10, 18),
            severity: "error",
            message: "Property 'lenght' does not exist on type 'string'",
          },
          {
            range: range(2, 6, 9),
            severity: "hint",
            message: "unused comment word",
            tags: ["unnecessary"],
          },
        ],
      });
      await probe(`ex("set editor.diagnostics.virtual_text all")`);
      await key("Escape");
      await sleep(400);
      await shot(`${base}-diagnostics`);
      await probe(`ex("set editor.diagnostics.virtual_text --unset")`);
      await probe("setCursors([[1, 17]])");
      await probe(
        `openFloat(1, 17, ${JSON.stringify('```typescript\nfunction greet(name: string): string\n```\n\n---\n\nSay hello to `name`, once. Returns the greeting, or `""` when there is none.')})`,
      );
      await until(
        "the hover is placed",
        async () => (await probe("float()"))?.visible === true,
      );
      await shot(`${base}-hover`);
      await key("Escape");
      fakeHost.servers = [];
      fakeHost.rpc.notify("lsp/serversChanged", { servers: [] });
      await probe("setCursors([[3, 9]])");
      await probe(`split("left")`);
      await probe("setCursors([[1, 8], [2, 6]])");
      await key("i");
      await shot(`${base}-two-windows`);
      await key("Escape");
      // The current window's caret filled, the other's hollow; then the
      // page without the focus: both hollow.
      await probe("setCursors([[3, 9]])");
      await shot(`${base}-carets-page-focused`);
      await pageBlur();
      await shot(`${base}-carets-page-unfocused`);
      await pageFocus();
      await type(":s/greet/hello/g");
      await shot(`${base}-two-windows-cmdline`);
      await key("c", ["control"]);
      // the completion menu under the command input
      await type(":tab");
      await key("Tab");
      await shot(`${base}-cmdline-completion`);
      await key("Escape");
      await key("Escape");
      // an error, as a notification
      await type(":frob");
      await key("Enter");
      await shot(`${base}-error`);
      // :ls, its output buffer below, the keys where they were
      await type(":ls");
      await key("Enter");
      await shot(`${base}-ls-output`);
      // :reg, another command's output: a buffer of its own
      await probe("setCursors([[1, 1]])");
      await type('"ayy');
      await type(":reg");
      await key("Enter");
      await shot(`${base}-reg-output`);
      // :!ls, the shell's output, in its own buffer too
      await type(":!ls -l");
      await key("Enter");
      let shown = [];
      await until("the output shown", async () => {
        shown = await probe("windows()");
        return shown.some((one) => (one.value ?? "").startsWith(":!ls -l"));
      }).catch((error) => {
        // What the windows held instead, so a timeout says why.
        throw new Error(
          `${error.message}: ${JSON.stringify(shown.map((one) => (one.value ?? "").slice(0, 80)))}`,
        );
      });
      await shot(`${base}-shell-output`);
      // The output is the window below: closed.
      await pane("go", "down");
      await probe("close()");
      await fresh();
      await key("e", PICKER);
      await until("the files listed", async () => {
        const p = await probe("picker()");
        return p?.source === "files" && !p.status.loading;
      });
      await type("ed");
      await key("Down");
      await shot(`${base}-picker-files`);
      await key("Escape");
      await key("f", PICKER);
      await type("fuzzy");
      await until("the grep's rows", async () => {
        const p = await probe("picker()");
        return p.count > 0 && !p.status.loading;
      });
      await key("Down");
      await key("Down");
      await shot(`${base}-picker-grep`);
      await key("Escape");
    }
    // The file tree, in both themes.
    const project = mkdtempSync(join(scratch, "devhub-"));
    for (const [path, text] of [
      ["src/editor/page/fileTree/tree.ts", TS],
      ["src/editor/page/fileTree/model.ts", ""],
      ["src/editor/page/main.tsx", ""],
      ["src/editor/core/engine.ts", ""],
      ["src/main/editorHost/files.ts", ""],
      ["docs/editor.md", ""],
      [".gitignore", ""],
      [".env", ""],
      ["package.json", "{}"],
      ["README.md", ""],
      ["tsconfig.json", "{}"],
    ]) {
      mkdirSync(join(project, path, ".."), { recursive: true });
      writeFileSync(join(project, path), text);
    }
    await probe(`treeRoot(${JSON.stringify(project)})`);
    for (const name of ["DevHub Light", "DevHub Dark"]) {
      wear(name);
      await fresh();
      const base = name.endsWith("Light") ? "light" : "dark";
      if (!(await probe("tree()")).open) {
        await workspaceTree.openFileTree();
        await until(
          "listed",
          async () => (await probe("tree()")).rows.length > 0,
        );
        // src/ editor/ page/ fileTree/ open, tree.ts opened, the tree's keys back.
        for (const k of [
          "j",
          "l",
          "l",
          "l",
          "l",
          "j",
          "l",
          "l",
          "l",
          "l",
          "j",
          "l",
        ]) {
          await key(k);
          await sleep(150);
        }
        await probe(`setLanguage("typescript")`);
        await probe("setCursors([[3, 9]])");
        await pane("go", "left");
      }
      await shot(`${base}-file-tree`);
      await pane("go", "right");
      await shot(`${base}-file-tree-editor-focused`);
      await pane("go", "left");
    }
  }

  win.destroy();
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  app.exit(failed === 0 ? 0 : 1);
}
