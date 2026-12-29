/**
 * An Editor page driven whole for a test (`bufferFiles.test.ts` and its
 * neighbours): the real
 * controller, with its real Monaco editors under jsdom, on a bridge of
 * fakes. What the page does towards everything outside it is one list, in
 * the order it did it (`log`): what it reads and writes, what it tells
 * main, what it declares and reports, and each message to a language host.
 *
 * The Editor is driven by what the page gives it: keys to its input target,
 * a command line through the target the line is opened with
 * (`LineContext.target`), the tree's port (`openWindowFor`, `setSlot`,
 * `places.set`), and main's news of a file.
 */

import { aWorkspaceId, aPageId } from "../../model/ids.testKit";
import { anEditorHotExitBufferWire } from "../../ipc/editorHotExit.testKit";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import type { EditorHotExitBufferWire } from "../../ipc/editorHotExit";
import { fileKey, machineFile, type FileRef } from "../../model/workspaceFile";
import type {
  EditorFileReadWire,
  EditorFileWrittenWire,
} from "../../ipc/editorFiles";
import type { EditorNoticeWire, EditorStartWire } from "../../ipc/editor";
import type {
  DocChange,
  DocOpen,
  RpcChannel,
  RpcMessage,
} from "../../ipc/extensionHost";
import type { LineAnswer } from "../../model/commandLine";
import type { PageNotice } from "../../shell/pageNotices/registry";
import { monacoUnderJsdom } from "../monaco/jsdom.testKit";
import { monaco } from "../monaco/load";
import type { CmdlineKind } from "../core/cmdline";
import type { BufferId, Key } from "../core/types";
import { bufferOf, type WindowId, isModified } from "../session/model";
import type { LineContext, LineTarget, OpenLine } from "./CommandLine";
import { EditorController, type EditorPagePorts } from "./controller";
import { backupDelayMs } from "./hotExit";
import { noticeLevelOf } from "../../model/notice";
import { builtin } from "../../model/themes/catalog.testKit";
import { editorTheme } from "../../model/themes/monacoTheme";

/** A text's hash on the fake disk: its lines, so an expectation reads (`#one|two|`). */
export const hashOf = (text: string): string =>
  `#${text.replaceAll("\n", "|")}`;

/** A file as main reads it. */
export function textFile(
  text: string,
  more: Partial<Extract<EditorFileReadWire, { kind: "text" }>> = {},
): EditorFileReadWire {
  return {
    kind: "text",
    text,
    encoding: "utf-8",
    bom: false,
    hash: hashOf(text),
    ...more,
  };
}

/** What a file that asks first (`large`) reads as once it is read whole. */
const LARGE = textFile("large\n");

/** A promise held until it is let go. */
class Gate {
  private held: Promise<void> | undefined;
  private open = (): void => undefined;

  hold(): void {
    this.held = new Promise((resolve) => {
      this.open = resolve;
    });
  }

  release(): void {
    this.passLater()();
  }

  /** What comes from here on passes; what is held already does by the answer. */
  passLater(): () => void {
    this.held = undefined;
    return this.open;
  }

  async pass<T>(answer: () => T): Promise<T> {
    await this.held;
    return answer();
  }
}

export interface TestEditorOptions {
  /** The files on the Workspace's machine, by path (`/w` is its folder). */
  readonly files?: Readonly<Record<string, string | EditorFileReadWire>>;
  readonly start?: Partial<EditorStartWire>;
  /** What main answers to a line naming DevHub's command. */
  readonly answer?: (line: string) => LineAnswer | null;
  /** DevHub's commands come once this settles. */
  readonly named?: Promise<void>;
}

export class TestEditor {
  readonly controller: EditorController;
  /** What the page did towards the outside, in order. */
  readonly log: string[] = [];
  /** The Workspace's files, by `fileKey`. */
  readonly disk = new Map<string, EditorFileReadWire>();
  readonly reads = new Gate();
  readonly writes = new Gate();
  /** The person's answer in the quick pick (`nextAnswer`). */
  readonly answers = new Gate();
  /** Whether the page asked to be told what git says. */
  gitFollowed = false;
  /** The files whose text in git's index was asked for, and what it is (none: there is none). */
  readonly gitAsked: string[] = [];
  readonly gitReads = new Gate();
  gitBase: string | undefined;
  /** What the next read throws. */
  nextRead: Error | undefined;
  /** What the next write answers instead of writing. */
  nextWrite: EditorFileWrittenWire | Error | undefined;
  /** What the next question in the quick pick is answered. */
  nextAnswer: number | string = -1;
  /** Each window's page notices, as last declared. */
  readonly pageNotices = new Map<WindowId, readonly PageNotice[]>();
  readonly reported: EditorNoticeWire[] = [];
  /** Run as each message about a document is posted to the host. */
  onHostMessage: () => void = () => undefined;
  private readonly windows: WindowId[] = [];
  private host: ((message: unknown) => void) | undefined;

  constructor(options: TestEditorOptions = {}) {
    for (const [path, file] of Object.entries(options.files ?? {}))
      this.write(path, file);
    const page = document.createElement("div");
    const held = document.createElement("div");
    page.append(held);
    const floats = document.createElement("div");
    document.body.append(page, floats);
    this.controller = new EditorController(
      held,
      floats,
      {
        workspace: aWorkspaceId("w"),
        root: "/w",
        home: "/home/user",
        commands: [],
        ...options.start,
      },
      {
        theme: editorTheme(builtin("DevHub Dark")),
        font: { family: "monospace", size: 13, lineHeight: 20 },
      },
      this.ports(options.answer ?? (() => null), options.named),
    );
  }

  // ---- the fakes -------------------------------------------------------------------

  private ports(
    answer: (line: string) => LineAnswer | null,
    named: Promise<void> = Promise.resolve(),
  ): EditorPagePorts {
    const unused = (what: string) => () => {
      throw new Error(`the test's bridge was asked for ${what}`);
    };
    const said = (text: string) => {
      this.log.push(text);
    };
    return {
      saveSession: () => {
        said("session");
      },
      report: (notice) => {
        this.reported.push(notice);
        said(`report ${noticeLevelOf(notice)}: ${notice.summary}`);
      },
      resolve: (key) => {
        said(`resolve ${key}`);
      },
      declareNotices: (window, notices) => {
        this.pageNotices.set(window, notices);
        said(
          `notices ${String(window)}: ${notices.map((one) => one.key).join(",")}`,
        );
      },
      readClipboard: () => Promise.resolve(""),
      writeClipboard: () => Promise.resolve(),
      showMenu: () => {
        said("menu");
        return Promise.resolve(undefined);
      },
      runShell: unused("a shell"),
      cancelShell: unused("a shell"),
      openLink: unused("a link"),
      setRunSetting: unused("a setting"),
      persistSetting: unused("a setting"),
      runBoundCommand: unused("a bound command"),
      askFolderTrust: unused("a folder's trust"),
      addLanguageServer: (language) => {
        this.log.push(`add server ${language}`);
        return Promise.resolve();
      },
      commandLineEntries: () =>
        named.then(() => [
          { name: "new_workspace", category: "", keys: [], needs: "nothing" },
        ]),
      runCommandLine: (line) => {
        said(`devhub ${line}`);
        return Promise.resolve(answer(line));
      },
      readFile: (file, decoding, large) => {
        said(
          `read ${name(file)}${large === true ? " large" : ""}${
            decoding.encoding === undefined ? "" : ` as ${decoding.encoding}`
          }`,
        );
        return this.reads.pass(() => {
          const failed = this.nextRead;
          this.nextRead = undefined;
          if (failed !== undefined) throw failed;
          const read = this.disk.get(fileKey(file)) ?? { kind: "absent" };
          return read.kind === "large" && large === true ? LARGE : read;
        });
      },
      containerName: () => Promise.resolve("api"),
      ask: (request) => {
        said(`ask ${request.title}`);
        return this.answers.pass(() => this.nextAnswer);
      },
      writeFile: ({ file, text, encoding, bom, hash, force }) => {
        said(
          `write ${name(file)} ${JSON.stringify(text)} over ${String(hash)}${
            encoding === "utf-8" ? "" : ` as ${encoding}`
          }${bom ? " bom" : ""}${force ? " force" : ""}`,
        );
        return this.writes.pass((): EditorFileWrittenWire => {
          const next = this.nextWrite;
          this.nextWrite = undefined;
          if (next instanceof Error) throw next;
          if (next !== undefined) return next;
          const on = this.disk.get(fileKey(file));
          const now = on?.kind === "large" ? LARGE : on;
          const there = now?.kind === "text" ? now.hash : null;
          if (!force && there !== hash) return { kind: "changed" };
          this.disk.set(fileKey(file), textFile(text, { encoding, bom }));
          return {
            kind: "written",
            hash: hashOf(text),
            bytes: text.length,
            created: there === null,
          };
        });
      },
      watchFiles: (files) => {
        said(`watch ${files.map(name).join(",")}`);
      },
      followGit: (follow) => {
        this.gitFollowed = follow;
      },
      readGitBase: (path) => {
        this.gitAsked.push(path);
        return this.gitReads.pass(() =>
          this.gitBase === undefined
            ? { kind: "none", reason: "ない" }
            : { kind: "text", text: this.gitBase },
        );
      },
      tellModified: (names) => {
        said(`modified ${names.join(",")}`);
      },
      backup: (backup) => {
        said(
          `backup ${String(backup.number)} ${JSON.stringify(backup.chunks.join(""))} over ${String(backup.base)}`,
        );
      },
      discardBackup: (number) => {
        said(`discard ${String(number)}`);
      },
      listDirectory: () =>
        Promise.resolve({
          kind: "entries",
          entries: [
            { name: "a.txt", directory: false },
            { name: "src", directory: true },
          ],
        }),
      reconnectHosts: () => undefined,
      createPath: unused("a path"),
      renamePath: unused("a path"),
      removePath: unused("a path"),
      runPane: (words) => {
        said(`pane ${words.join(" ")}`);
        return Promise.resolve();
      },
      tellWindows: (windows) => {
        said(
          `windows ${windows
            .map((one) => `${one.label}${one.modified === true ? "+" : ""}`)
            .join(",")}`,
        );
      },
      listenFrame: () => ({ dispose: () => undefined }),
    };
  }

  /**
   * A language host for Markdown at the far end of a port, answering what
   * it is asked and nothing more: each message of the page's about a
   * document is in the log as it is posted.
   */
  connectHost(): void {
    const channel: RpcChannel = {
      post: (message: RpcMessage) => {
        if (!("method" in message)) return;
        if ("id" in message) {
          this.answer(message.id, { servers: [MARKDOWN] });
          return;
        }
        const told = docMessage(message.method, message.params);
        if (told === undefined) return;
        this.log.push(told);
        this.onHostMessage();
      },
      listen: (onMessage) => {
        this.host = onMessage;
      },
      close: () => undefined,
    };
    this.controller.hosts.connect(
      { generation: 1, peer: { kind: "host", roles: ["machine"] } },
      channel,
    );
  }

  private answer(id: number, result: unknown): void {
    queueMicrotask(() => {
      this.host?.({ jsonrpc: "2.0", id, result });
    });
  }

  // ---- the machine ------------------------------------------------------------------

  /** `path` on the disk now, saying nothing to the page. */
  write(path: string, file: string | EditorFileReadWire): void {
    this.disk.set(
      `machine:${path}`,
      typeof file === "string" ? textFile(file) : file,
    );
  }

  /** `path` changed on the disk (`undefined`: deleted), and main says so. */
  changeOnDisk(
    path: string,
    file: string | EditorFileReadWire | undefined,
  ): void {
    if (file === undefined) this.disk.delete(`machine:${path}`);
    else this.write(path, file);
    this.fileChanged({
      file: { on: "machine", path },
      read: this.disk.get(`machine:${path}`) ?? { kind: "absent" },
    });
  }

  private fileChanged(
    change: Parameters<EditorController["files"]["fileChanged"]>[0],
  ): void {
    this.controller.files.fileChanged(change);
  }

  // ---- the page ---------------------------------------------------------------------

  /** A window of `path`'s at a place of the tree, the keyboard in it; its file read. */
  async open(path: string): Promise<WindowId> {
    const window = this.openUnread({ file: { path } });
    await settled();
    return window;
  }

  /** The same, its file still being read. */
  openUnread(args: Parameters<EditorController["openWindowFor"]>[0]): WindowId {
    const window = this.controller.openWindowFor(args);
    this.place(window);
    return window;
  }

  /** The place of `window` drawn and given the keyboard, as the tree does. */
  place(window: WindowId): void {
    if (!this.windows.includes(window)) {
      this.windows.push(window);
      const slot = document.createElement("div");
      document.body.append(slot);
      this.controller.setSlot(window, slot);
    }
    this.controller.places.set({
      tabs: [
        {
          panes: this.windows.map((one) => ({
            id: aPageId(`p${String(one)}`),
            of: "editor" as const,
            page: one,
            label: "",
          })),
          focused: aPageId(`p${String(window)}`),
        },
      ],
      active: 0,
    });
  }

  /** Keys as the page's listeners give them: `ihello<Esc>`. */
  keys(text: string): void {
    for (const key of text.match(/<[^<>]+>|[^]/gu) ?? [])
      this.controller.target.handleKey(key as Key);
  }

  /** The open command line as it is drawn: what it is given, and what it takes. */
  drawLine(typed = ""): DrawnLine {
    const kind = this.controller.chrome.now().awaited;
    if (kind === undefined) throw new Error("no command line is open");
    const target = this.lineTarget(kind);
    return new DrawnLine(
      target,
      this.controller.chrome.now().lineStart + typed,
    );
  }

  /** What a line of `kind` opened here is given. */
  lineContext(kind: CmdlineKind): LineContext {
    return this.controller.line.lineContext(kind);
  }

  /** `<D-q>:` with the keys in this Editor. */
  openLine(): void {
    this.controller.line.openCommandLine();
  }

  private lineTarget(kind: CmdlineKind): LineTarget {
    const { target } = this.lineContext(kind);
    if (target === undefined) throw new Error("the line has nothing to run in");
    return target;
  }

  /** `:` typed, then `text` and `<CR>`. */
  line(text: string): void {
    this.keys(":");
    this.drawLine().submit(text);
  }

  /** The current window's text. */
  get text(): string {
    return this.controller.current().model.getValue();
  }

  /** The current window's primary cursor: line and column. */
  get cursor(): readonly [number, number] {
    const { cursors, primary } = this.controller.current().engine.cursors;
    const { head } = cursors[primary]!;
    return [head.lineNumber, head.column];
  }

  get mode(): string {
    return this.controller.current().engine.mode;
  }

  /** Whether buffer `number` (the current window's) is modified, as the session says. */
  modified(number: BufferId = this.controller.current().buffer): boolean {
    return isModified(bufferOf(this.controller.session, number));
  }

  /** What the page did since the last call. */
  take(): string[] {
    return this.log.splice(0);
  }

  /** What stands about buffer `buffer`'s file, over its windows' text. */
  asks(buffer: BufferId = 1): readonly PageNotice[] {
    return this.controller.files.asks(buffer);
  }

  /** Press the button `label` over a file's text, of a page's notice, or of the last one reported. */
  press(label: string): void {
    const files = [...this.controller.session.buffers.keys()];
    for (const notices of [
      ...files.map((one) => this.asks(one)),
      ...this.pageNotices.values(),
    ])
      for (const notice of notices) {
        const action = notice.actions?.find((one) => one.label === label);
        if (action !== undefined) {
          action.run();
          return;
        }
      }
    const last = this.reported.at(-1);
    const index = last?.actions?.findIndex((one) => one.label === label) ?? -1;
    if (last?.handle === undefined || index < 0)
      throw new Error(`no notice has a button ${label}`);
    this.controller.notices.act(last.handle, index);
  }

  /** The page going (`pagehide`, main asking before a quit). */
  flush(): void {
    this.controller.persistence.flushSave();
  }
}

/** A command line drawn: what `CommandLine.tsx` does of it. */
export class DrawnLine implements OpenLine {
  readonly taken: Key[] = [];
  private readonly end: () => void;

  constructor(
    readonly target: LineTarget,
    public text: string,
  ) {
    this.end = target.lineOpened(this);
  }

  take(key: Key): void {
    this.taken.push(key);
    this.text += key;
  }

  /** Its text edited to `text`, as each key typed in it does. */
  type(kind: CmdlineKind, text: string): void {
    this.text = text;
    this.target.lineEdited();
    this.target.previewSearch(kind, text);
  }

  submit(text = this.text): void {
    this.target.handleLine(text);
    this.end();
    this.target.focus();
  }

  cancel(): void {
    if (this.target.lineOpen()) this.target.cancelLine();
    this.end();
    this.target.focus();
  }
}

const MARKDOWN = { name: "marksman", languages: ["*"], state: "running" };

/** A message about a document, as the log says it. */
function docMessage(method: string, params: unknown): string | undefined {
  switch (method) {
    case "doc/open":
      return `host open ${JSON.stringify((params as DocOpen).text)}`;
    case "doc/change":
      return `host change ${JSON.stringify(
        (params as DocChange).changes.map((one) => one.text),
      )}`;
    case "doc/save":
      return "host save";
    case "doc/close":
      return "host close";
    default:
      return undefined;
  }
}

const name = (file: FileRef): string =>
  file.on === "machine" ? file.path : fileKey(file);

/** A buffer main kept (hot exit). */
export function keptBuffer(
  text: string,
  more: Partial<EditorHotExitBufferWire> = {},
): EditorHotExitBufferWire {
  return anEditorHotExitBufferWire({
    number: 1,
    kind: "file",
    file: machineFile("/w/a.txt"),
    text,
    encoding: "utf-8",
    cursor: { lineNumber: 1, column: 1 },
    ...more,
  });
}

/** What was asked of the bridge has answered; no time has passed. */
export async function settled(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** Before a suite's tests: monaco under jsdom; around each, its timers faked and its editors gone. */
export function pageUnderJsdom(): void {
  beforeAll(() => {
    monacoUnderJsdom();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    for (const one of monaco.editor.getEditors()) one.dispose();
    document.body.replaceChildren();
    vi.useRealTimers();
  });
}

export const A = "/w/a.txt";
export const B = "/w/b.txt";
export const ONE = "one\ntwo\nthree\n";

/** An Editor on `files`, a language host connected, `a.txt` open in its one window; nothing in the log. */
export async function editor(
  options: TestEditorOptions = {},
): Promise<TestEditor> {
  const e = new TestEditor({ files: { [A]: ONE }, ...options });
  e.connectHost();
  await settled();
  await e.open(A);
  e.take();
  return e;
}

/** The time a small text's backup waits after a save of the session. */
export const BACKUP_MS = backupDelayMs(0);

export const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms);
