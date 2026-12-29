/**
 * The command line of one Editor (`docs/keybindings.md` "The command
 * line"), the side of what it runs in (`LineTarget`): which line is open and
 * from when, whose the keys are meanwhile, who runs what was typed (the
 * Editor's engine, main for DevHub's command, the file tree for its own),
 * and what is said of a line that failed. How the line is drawn and typed
 * in is `CommandLine.tsx`; the controller (`controller.ts`) gives it the
 * current window and hands it the keys first.
 */

import { ownWindow } from "../session/ownBuffers";
import { exCommandLine } from "../core/actions/cmdline";
import { oneNormalCommand } from "../core/insert/keys";
import type { KeyedEntry } from "../core/keymapTables";
import { searchBackward, searchForward } from "../core/motions/search";
import type { ParserState } from "../core/parser";
import type { DirectoryEntry } from "../../model/directoryEntry";
import { noGitLines } from "../core/gitLines";
import {
  helpText,
  mayNameAnother,
  whoRuns,
  type CommandDeclaration,
  type Completions,
  type LineAnswer,
  type LineRunner,
  noCompletions,
} from "../../model/commandLine";
import { boundPageCommandId } from "../../model/pagePlaces";
import { commandLineTable } from "../../model/commandLineEntries";
import type { FileTreeCommandId } from "../../model/fileTreeCommands";
import { pushHistory } from "../../model/lineHistory";
import { endIncsearch, type HighlightHost } from "../core/actions/highlight";
import type { CmdlineEnv, CmdlineKind } from "../core/cmdline";
import {
  candidatesAt,
  type CompletionKind,
  completionSite,
  extensionKey,
  listingNeeded,
  type CompletionSource,
} from "../core/cmdlineComplete";
import type { CommandContext } from "../core/context";
import { readExLine } from "../core/ex/dispatch";
import { lspWords } from "../core/ex/commands/lsp";
import {
  endSubstitutePreview,
  showSubstitutePreview,
  substituteLinePreview,
} from "../core/ex/commands/substitute";
import type {
  BoundCommands,
  DevHubLines,
  SharedServices,
} from "../core/services";
import { machineHome } from "../core/fileNames";
import {
  noFloats,
  noLanguageFeatures,
  noPickers,
  noPrompts,
} from "../core/languageFeatures";
import type { Registry } from "../core/registry";
import { searchHistory } from "../core/search";
import { primaryOf, isTyping, isVisual, type Key } from "../core/types";
import { isPlainChar } from "../../model/vimKeys";
import { languageFacts } from "../monaco/languageConfig";
import { listBuffers } from "../session/buffers";
import {
  bufferName,
  currentWindowIfAny,
  namedInCommand,
  type BufferNumber,
  type UnsavedLoss,
  type Session,
} from "../session/model";
import type {
  LineContext,
  LineNote,
  LineTarget,
  OpenLine,
} from "./CommandLine";
import { commandTyped } from "./commandHistory";
import type { UnsavedAsk } from "./bufferFiles";
import type { EditorPagePorts } from "./controller";
import type { Chrome } from "./pageChrome";
import type { Mounted } from "./editorWindows";
import type { PageSurface } from "./extensionPage/surface";
import { feedbackOf, type RanFrom } from "./feedback";
import type { CommandAgain, EngineMessage } from "../core/engineCore";
import { editorCommands } from "./lineCompletion";
import { LINE_EDITOR } from "./lineEditor";
import { lineLayer } from "./lineLayer";
import { previewLineSearch, scrollBack } from "./lineSearch";
import type { CommandOutput } from "./messages";
import { errorNotice } from "./notices";
import type { Notice } from "../../model/notice";
import { isSearchLine } from "../core/cmdline";

/** A close by the keys, given again. */
const CLOSE_AGAIN: CommandAgain = { line: "q", forced: "q!" };

/** What opens each line. */
const OPENS = {
  ":": exCommandLine,
  "/": searchForward,
  "?": searchBackward,
} as const satisfies Record<CmdlineKind, KeyedEntry>;

/** What the command line needs of its Editor (`EditorController.lineTarget`). */
export interface LineOwnerTarget {
  readonly session: Session;
  readonly registry: Registry;
  /** The Editor's registers, settings and feature state. */
  readonly shared: SharedServices;
  /** DevHub's commands for the line's own bindings. */
  readonly commands: BoundCommands;
  readonly ports: Pick<
    EditorPagePorts,
    "commandLineEntries" | "runCommandLine" | "listDirectory"
  >;
  readonly extensions: Pick<PageSurface, "complete">;
  /** The extensions' ex commands by name: the extension each runs. */
  readonly extensionCommands: ReadonlyMap<string, string>;
  readonly document: Document;
  /** The current window; it throws where there is none on screen. */
  current(): Mounted;
  currentMounted(): Mounted | undefined;
  /** Run `f` as one engine call of `m`'s. */
  run<T>(m: Mounted, f: () => T): T;
  commandFailed(failure: unknown): void;
  /** Do what `entry` does in the current window, whatever keys the person has for it: not typed, so a file being read never holds it. */
  act(entry: KeyedEntry): void;
  /** Whether a line of `kind` waits: for the current window's file, still being read, or what was typed at it before. */
  lineWaits(kind: CmdlineKind, line: string): boolean;
  /** `line`, typed into the command `into`, given once what it waits for is there. */
  holdLine(into: ParserState, line: string): void;
  /** The command line was left without being run. */
  lineLeft(): void;
  /** The window whose engine asks a question, which has the keys. */
  asking(): Mounted | undefined;
  /** The window whose engine waits for the shell or a result. */
  shellWaiting(): Mounted | undefined;
  focus(): void;
  /** Whether `node` is this Editor's. */
  owns(node: Node): boolean;
  nameOf(buffer: BufferNumber): string;
  /** `buffer` written to its file, as `:w` in it: whether it was; why not is said. */
  save(buffer: BufferNumber): Promise<boolean>;
  highlightHost(m: Mounted): HighlightHost;
  cmdlineEnv(): CmdlineEnv;
  lineServices(): SharedServices;
  /** The hosts' language servers by name (`:lsp`'s words). */
  serverNames(): readonly string[];
  /** The file tree's command, run: why it did not, or nothing. */
  treeCommand(id: FileTreeCommandId): string | undefined;
  /** A command's output buffer, shown from outside a command. */
  showOutput(output: CommandOutput, about: BufferNumber): void;
  sayAtCursor(m: Mounted, text: string): void;
  report(notice: Notice): void;
  /** The unsaved-changes question about `buffer` (`BufferFiles.askUnsaved`). */
  askUnsaved(buffer: BufferNumber, ask: UnsavedAsk): void;
  reportRaw(what: string, failure: unknown): void;
  /** Only the line changed: the page's chrome drawn again. */
  redraw(): void;
  changed(): void;
}

/** A line's candidate's kind as LSP names it: the completion menu's icon. */
const LINE_KINDS: Readonly<Record<CompletionKind, string>> = {
  command: "function",
  option: "property",
  file: "file",
  directory: "folder",
  buffer: "file",
  extension: "value",
  encoding: "enum",
};

export class LineOwner implements LineTarget {
  /** What the command running came from: its error is said there (`feedback.ts`). */
  private origin: RanFrom = "keys";
  /** The command line running, as typed. */
  private originLine = "";
  /** A command line that failed: opened again with it, and why (`handleLine`). */
  private failedLine:
    | { readonly text: string; readonly reason: string }
    | undefined;
  private lineNote: LineNote | undefined;
  private lineText: string | undefined;
  private lineSerial = 0;
  /**
   * The command line open here, from the key that opened it until it is
   * run (`handleLine`) or cancelled (`cancelLine`): its kind and the text
   * it opened with. It owns the keys (`keepLine`, `toLine`).
   */
  private typing:
    | { readonly kind: CmdlineKind; readonly start: string }
    | undefined;
  /** The open line, once it is drawn (`lineOpened`): it takes a key that came to a window, and says what is typed in it. */
  private openLine: OpenLine | undefined;
  /** Keys for the open line that came before it was drawn: given to it when it is. */
  private readonly lineKeys: Key[] = [];
  /** The current window back where it was scrolled when a search line opened (`<Esc>`). */
  private scrollBack: (() => void) | undefined;
  /** DevHub's commands as the command line last named them: who runs a line (`devhubLines`). */
  private entries: readonly CommandDeclaration[] = [];
  /** They were named, or could not be, once: until then a name is not known to be nobody's (`mayNameAnother`). */
  private named: Promise<void> | undefined;

  constructor(private readonly editor: LineOwnerTarget) {
    this.named = this.refreshEntries().then(
      () => {
        this.named = undefined;
      },
      () => {
        this.named = undefined;
      },
    );
  }

  /** Whether the command running came from the keys, not from a command line. */
  get fromKeys(): boolean {
    return this.origin === "keys";
  }

  /** Whether a command line is open over `m`, the current window. */
  openOver(m: Mounted): boolean {
    return this.typing !== undefined || m.engine.awaitedLine !== undefined;
  }

  /** The command line as the page draws it over `m`, the current window (`Chrome`). */
  drawnOver(
    m: Mounted | undefined,
  ): Pick<Chrome, "awaited" | "lineStart" | "lineNote" | "lineSerial"> {
    return {
      awaited: this.typing?.kind ?? m?.engine.awaitedLine,
      lineStart:
        this.lineText ?? this.typing?.start ?? m?.engine.lineStart ?? "",
      lineNote: this.lineNote,
      lineSerial: this.lineSerial,
    };
  }

  handleLine(line: string): void {
    const m = this.editor.current();
    const kind = m.engine.awaitedLine;
    // The file under it is still being read, or what was typed at it comes
    // first: a line on the text waits as a key does, and is typed again
    // then. Run now it would run on the empty stand-in, or before them.
    if (kind !== undefined && this.editor.lineWaits(kind, line)) {
      const { partTyped } = m.engine;
      this.cancelLine();
      this.editor.holdLine(partTyped, line);
      return;
    }
    // A name that is not the Editor's, before DevHub's commands were first
    // named: typed again once they are, never refused for a table that has
    // not come.
    if (
      kind === ":" &&
      this.named !== undefined &&
      mayNameAnother(commandLineTable([], this.commandsHere()), line)
    ) {
      const { partTyped } = m.engine;
      this.cancelLine();
      void this.named.then(() => {
        if (this.editor.currentMounted() !== undefined)
          this.editor.holdLine(partTyped, line);
      });
      return;
    }
    this.lineClosed();
    this.endDrawn(m, kind);
    this.scrollBack = undefined;
    this.lineSerial += 1;
    this.lineNote = undefined;
    this.lineText = undefined;
    this.failedLine = undefined;
    this.origin = kind ?? "keys";
    this.originLine = line;
    try {
      this.editor.run(m, () => {
        m.engine.handleLine(line);
      });
    } finally {
      this.origin = "keys";
    }
    const failed = this.failedLine;
    this.failedLine = undefined;
    if (failed !== undefined && kind !== undefined)
      this.reopenLine(kind, failed);
  }

  /**
   * What a command line opened in this Editor is given (`CommandLine.tsx`):
   * this Editor, DevHub's commands now and the Editor's, the lines of its
   * kind typed before, its registers and settings.
   */
  lineContext(kind: CmdlineKind): LineContext {
    return {
      target: this,
      entries: () =>
        kind === ":" ? this.refreshEntries() : Promise.resolve([]),
      editorCommands: this.commandsHere(),
      history: this.editor.cmdlineEnv().history(kind),
      cancel: () => undefined,
      commands: this.editor.commands,
      shared: this.editor.lineServices(),
    };
  }

  /** The Editor's own commands, as a line opened now names them. */
  private commandsHere(): readonly CommandDeclaration[] {
    return editorCommands(this.editor.registry, {
      mode: isVisual(this.editor.currentMounted()?.engine.mode ?? "normal")
        ? "visual"
        : "normal",
      overTree: this.overTree(),
    });
  }

  /** `LineTarget.reads`: an action, or ex commands the parser takes. */
  reads(line: string): boolean {
    const { registry } = this.editor;
    const read = readExLine(line, registry);
    if (read.kind === "ex")
      return read.commands.every((one) => one.error === undefined);
    if (read.kind === "devhub" || "error" in read.action) return false;
    const { kind, id } = read.action;
    return kind === "action"
      ? registry.findAction(id) !== undefined
      : registry.findAlias(id) !== undefined;
  }

  focus(): void {
    this.editor.focus();
  }

  /** DevHub's commands now, asked of main and kept for the lines run after. */
  private refreshEntries(): Promise<readonly CommandDeclaration[]> {
    const asked = this.editor.ports.commandLineEntries();
    asked.then(
      (entries) => {
        this.entries = entries;
      },
      () => undefined,
    );
    return asked;
  }

  /**
   * Who runs a line this Editor is given, however it came (typed, `@:`, a
   * mapping, `:normal`): `whoRuns`, over the one table.
   */
  private runnerOf(line: string): LineRunner {
    return whoRuns(
      commandLineTable(this.entries, this.commandsHere()),
      line,
      true,
    );
  }

  /** The lines that are not the Editor's own: DevHub's commands, and the file tree's. */
  readonly devhubLines: DevHubLines = {
    owns: (line) => this.runnerOf(line).kind !== "editor",
    run: (line) => {
      const who = this.runnerOf(line);
      if (who.kind === "tree") this.runTreeLine(line, who);
      else this.runDevHubLine(line);
    },
  };

  /**
   * A line naming the file tree's command (`files:<id>`): the tree runs it
   * on its cursor row, as its key would (`mount.tsx` sets `treeCommand`),
   * and what it says back is said as DevHub's are.
   */
  private runTreeLine(
    line: string,
    { command, read }: Extract<LineRunner, { kind: "tree" }>,
  ): void {
    if (read.kind === "help") {
      this.lineAnswered(line, {
        kind: "help",
        command: `:${command.name} --help`,
        text: helpText(command),
      });
      return;
    }
    const id = boundPageCommandId("files", command.name);
    if (id === undefined) throw new Error(`the tree has no ${command.name}`);
    const reason =
      read.kind === "refused"
        ? read.message
        : (command.reason ?? this.editor.treeCommand(id));
    if (reason === undefined) return;
    void Promise.resolve().then(() => {
      this.lineAnswered(line, { kind: "refused", reason });
    });
  }

  /** What a line that is not the Editor's says back: the line again with why, or a usage in an output buffer. */
  private lineAnswered(line: string, answer: LineAnswer): void {
    if (answer.kind === "refused") {
      this.reopenLine(":", { text: line, reason: answer.reason });
      return;
    }
    this.editor.showOutput(
      { command: answer.command, text: answer.text },
      this.editor.current().buffer,
    );
  }

  /** The current window is the file tree's: a line opened there is over the tree. */
  private overTree(): boolean {
    const s = this.editor.session;
    return s.current === ownWindow(s, "files");
  }

  /**
   * A line naming DevHub's command: main runs it through the path its key
   * takes. A refusal opens the line again with what was typed and why, as
   * a failed ex line does; a command's usage (`--help`) is its output
   * buffer, as the Editor's own commands' is.
   */
  private runDevHubLine(line: string): void {
    this.editor.ports
      .runCommandLine(line)
      .then((answer) => {
        if (answer !== null) this.lineAnswered(line, answer);
      })
      .catch((failure: unknown) => {
        this.editor.commandFailed(failure);
      });
  }

  /**
   * `<D-q>:` with the keys in this Editor: the command line, opened as `:`
   * opens it (a count, a visual selection's `'<,'>`), so the two keys are
   * one here; from insert mode as `<C-o>:`, one command and back to insert.
   * A line open already keeps the keys.
   */
  openCommandLine(): void {
    if (this.giveBackFocus()) return;
    const mode = this.editor.current().engine.mode;
    if (isTyping(mode)) this.editor.act(oneNormalCommand);
    this.editor.act(OPENS[":"]);
  }

  /**
   * The Editor's own completion of a line one of its commands reads
   * (`core/cmdlineComplete.ts`): files, buffers, settings, an extension's
   * words. The directory a file word needs is listed, and an extension's
   * command asked, before the items are given; what was listed is kept for
   * the line's life.
   */
  lineCompletion(): (text: string, caret: number) => Promise<Completions> {
    const listings = new Map<string, readonly DirectoryEntry[]>();
    const answers = new Map<string, readonly string[]>();
    const source = () => this.completionSource(listings, answers);
    return async (text, caret) => {
      const site = completionSite(text, caret, source().registry);
      if (site === undefined) return noCompletions(caret);
      if (site.kind === "extension") {
        const key = extensionKey(site.command, site.before);
        if (!answers.has(key))
          answers.set(
            key,
            await this.completeForExtension(site.command, site.before),
          );
      }
      const directory = listingNeeded(site, source().names);
      if (directory !== undefined && !listings.has(directory))
        listings.set(directory, await this.listForCompletion(directory));
      return {
        from: site.from,
        to: caret,
        items: candidatesAt(site, source()).map((one) => ({
          insert: one.text,
          label: one.label,
          kind: LINE_KINDS[one.kind],
          ...(one.detail === undefined ? {} : { detail: one.detail }),
          ...(one.signature === undefined ? {} : { signature: one.signature }),
          ...(one.description === undefined
            ? {}
            : { description: one.description }),
        })),
      };
    };
  }

  /**
   * A command line that failed opens again holding what was typed, and why
   * under it, as a quick input keeps its text with a validation message
   * (`docs/editor.md` "Feedback"). Only from normal mode: a line that left
   * the window in another mode is not typed again.
   */
  private reopenLine(
    kind: CmdlineKind,
    failed: { readonly text: string; readonly reason: string },
  ): void {
    const m = this.editor.currentMounted();
    if (m === undefined || m.engine.mode !== "normal") return;
    this.editor.run(m, () => {
      m.engine.act(OPENS[kind]);
    });
    if (m.engine.awaitedLine !== kind) return;
    this.lineSerial += 1;
    this.lineText = failed.text;
    this.lineNote = { text: failed.reason, error: true };
    this.editor.changed();
  }

  /** The command line's text was edited: a failure said under it is about another text now. */
  lineEdited(): void {
    if (
      this.lineNote?.error !== true ||
      this.editor.current().engine.awaitedLine !== ":"
    )
      return;
    this.lineNote = undefined;
    this.editor.redraw();
  }

  /**
   * An error a command said, where it belongs (`feedback.ts`): nothing, the
   * command line, the cursor, or the question of an unsaved close.
   */
  sayError(error: EngineMessage, m: Mounted): void {
    if (error.unsaved !== undefined) {
      this.askUnsaved(error.unsaved, error.again ?? CLOSE_AGAIN, m);
      return;
    }
    const said = feedbackOf(error.text, this.origin);
    switch (said.kind) {
      case "none":
        return;
      case "line":
        this.failedLine = { text: this.originLine, reason: said.text };
        return;
      case "cursor":
        this.editor.sayAtCursor(m, said.text);
        return;
    }
  }

  /**
   * The unsaved-changes question (`feedback.ts`, class 4), the one prompt
   * for every close that would lose changes, by the keys or by the pointer:
   * a fact of the buffer that stops it, over its text for as long as it
   * holds (`BufferFiles.askUnsaved`), with the buttons
   * 保存して{verb} / 破棄して{verb}. To save writes that buffer, whichever is
   * the current one, and once it is written gives the command again; of
   * several (`:qa`) the next is asked about then.
   */
  private askUnsaved(
    { buffer, by }: UnsavedLoss,
    again: CommandAgain,
    m: Mounted,
  ): void {
    const verb = by === "reopen" ? "開き直す" : "閉じる";
    this.editor.askUnsaved(buffer, {
      window: m.window,
      shown: m.buffer,
      actions: [
        {
          label: `保存して${verb}`,
          run: () => {
            void this.editor.save(buffer).then((saved) => {
              // The command was for that window: moved on from, it is not
              // given to another.
              if (saved && this.editor.currentMounted()?.window === m.window)
                this.runLine(again.line);
            });
          },
        },
        {
          label: `破棄して${verb}`,
          run: () => {
            this.runLine(again.forced);
          },
        },
      ],
    });
  }

  /** An ex command line, as if typed after `:` (a notice's answer). */
  runLine(line: string): void {
    const m = this.editor.current();
    // `<Esc>` is the engine's own: no person's binding takes it.
    if (m.engine.mode !== "normal")
      this.editor.run(m, () => {
        m.engine.handleKey("<Esc>");
      });
    this.editor.act(OPENS[":"]);
    if (this.editor.current().engine.awaitedLine !== ":") return;
    this.handleLine(line);
  }

  /** A click in this Editor (`owns`) keeps the line: its next key gives the line the keys back (`giveBackFocus`). */
  keepsLineAt(element: Element): boolean {
    return this.editor.owns(element);
  }

  lineOpen(): boolean {
    return this.editor.current().engine.awaitedLine !== undefined;
  }

  /** What the window drew for the line being typed is gone. */
  private endDrawn(m: Mounted, kind: CmdlineKind | undefined): void {
    if (isSearchLine(kind)) endIncsearch(this.editor.highlightHost(m));
    if (kind === ":") endSubstitutePreview(this.editor.highlightHost(m));
  }

  cancelLine(): void {
    this.lineClosed();
    const m = this.editor.current();
    const kind = m.engine.awaitedLine;
    this.endDrawn(m, kind);
    if (isSearchLine(kind)) this.scrollBack?.();
    this.scrollBack = undefined;
    this.lineNote = undefined;
    this.lineText = undefined;
    this.editor.run(m, () => {
      m.engine.cancelLine();
    });
    this.editor.lineLeft();
  }

  /**
   * While a command line is typed, the keys are its: its element takes
   * the focus again. False when none is.
   */
  giveBackFocus(): boolean {
    return this.toLine([]);
  }

  /**
   * While a command line is open the keys are its (`docs/keybindings.md`
   * "It owns the keys"): `keys` that came to a window go into the line,
   * which takes the focus back, or wait for it to be drawn; never to the
   * buffer. False when no line is open.
   */
  toLine(keys: readonly Key[]): boolean {
    if (
      this.typing === undefined &&
      this.editor.current().engine.awaitedLine === undefined
    )
      return false;
    const line = this.openLine;
    if (line === undefined) {
      this.lineKeys.push(...keys);
      return true;
    }
    for (const key of keys) line.take(key);
    if (keys.length === 0)
      lineLayer(this.editor.document)
        .querySelector<HTMLElement>(`.${LINE_EDITOR} textarea`)
        ?.focus();
    return true;
  }

  /**
   * The open line's engine is the current window's, whatever happened
   * under it: a view's cursors set (an open's position, a reload, an edit
   * from outside), which leaves an engine's line, or another engine made
   * current (a late open, a window shown again). Opened again there as its
   * key opens it, its text kept (`typing.start`, and the line drawn stays,
   * as its serial does). A line opened by a key is noted here.
   */
  keepLine(): void {
    const m = this.editor.currentMounted();
    if (m === undefined) return;
    const awaited = m.engine.awaitedLine;
    const typing = this.typing;
    if (typing === undefined) {
      if (awaited !== undefined)
        this.typing = {
          kind: awaited,
          start: this.lineText ?? m.engine.lineStart,
        };
      return;
    }
    if (awaited === typing.kind) return;
    if (
      this.editor.asking() === undefined &&
      this.editor.shellWaiting() === undefined
    )
      this.editor.run(m, () => {
        const engine = m.engine;
        if (engine.awaitedLine !== undefined) engine.cancelLine();
        if (isTyping(engine.mode)) engine.act(oneNormalCommand);
        else if (engine.pending) engine.handleKey("<Esc>");
        engine.act(OPENS[typing.kind]);
      });
    if (m.engine.awaitedLine === typing.kind) return;
    // Nothing to type it in: closed, and said. What was typed is kept as
    // the newest line of its kind's history, for `<Up>` in the next line;
    // its keys went nowhere else.
    const typed = this.typedInLine(typing.start);
    this.lineClosed();
    this.lineText = undefined;
    this.lineNote = undefined;
    this.lineSerial += 1;
    if (typed !== "") {
      if (typing.kind === ":") commandTyped(typed);
      else
        m.services.state.set(
          searchHistory,
          m.lines.id,
          pushHistory(m.services.state.get(searchHistory, m.lines.id), typed),
        );
    }
    const name = this.editor.nameOf(m.buffer);
    this.editor.report(
      errorNotice(
        `${typing.kind} の行は ${name} で開き直せないため閉じました${typed === "" ? "" : `。入力した「${typed}」は履歴に残しました（${typing.kind} のあと <Up> で戻せます）`}`,
      ),
    );
    // The keys back to the window, as a line closed gives them.
    this.editor.focus();
  }

  /**
   * What is typed in the open line: its text once it is drawn, else what
   * it opened with and the characters held for it.
   */
  private typedInLine(start: string): string {
    if (this.openLine !== undefined) return this.openLine.text;
    const held = this.lineKeys.filter(isPlainChar);
    return start + held.join("");
  }

  /** The line is run or left: the keys are the windows' again. */
  private lineClosed(): void {
    this.typing = undefined;
    this.openLine = undefined;
    this.lineKeys.length = 0;
  }

  /**
   * A command line opened: where the window was, for `<Esc>` after an
   * incsearch scrolled it; `line` takes the keys that come to a window
   * while it is open. The keys that came before it was drawn go in now.
   */
  lineOpened(line: OpenLine): () => void {
    const m = this.editor.current();
    this.scrollBack = scrollBack(m.editor, m.view);
    this.openLine = line;
    for (const key of this.lineKeys.splice(0)) line.take(key);
    return () => {
      if (this.openLine === line) this.openLine = undefined;
    };
  }

  /** What `:` line completion reads (`core/cmdlineComplete.ts`); `listings` are the directories listed so far. */
  private completionSource(
    listings: ReadonlyMap<string, readonly DirectoryEntry[]>,
    answers: ReadonlyMap<string, readonly string[]> = new Map(),
  ): CompletionSource {
    const state = this.editor.session;
    const win = currentWindowIfAny(state);
    // `%` of a container file is `container:/…`, as the file commands read it.
    const pathOf = (n: number) => namedInCommand(state, n);
    return {
      registry: this.editor.registry,
      settings: () => this.editor.shared.options.list(),
      resolve: (name) => {
        const m = this.editor.current();
        return this.editor.shared.options.resolve(name, m.lines, m.window);
      },
      names: {
        root: state.root,
        home: this.editor.shared.state.get(machineHome, 0),
        current: win === undefined ? undefined : pathOf(win.buffer),
        alternate:
          win?.alternate === undefined ? undefined : pathOf(win.alternate),
        ofBuffer: pathOf,
      },
      buffers: () =>
        listBuffers(state)
          .filter((entry) => entry.file !== undefined)
          .map((entry) => ({
            number: entry.number,
            name: bufferName(state, entry),
          })),
      listing: (directory) => listings.get(directory),
      extension: (command, before) =>
        answers.get(extensionKey(command, before)),
    };
  }

  /** What an extension's command completes after `before` (its part may start for it); none on a failure, which is said. */
  private async completeForExtension(
    command: string,
    before: readonly string[],
  ): Promise<readonly string[]> {
    // `:lsp`'s own: its subcommands, then the hosts' servers.
    if (command === "lsp") return lspWords(before, this.editor.serverNames());
    const repository = this.editor.extensionCommands.get(command);
    if (repository === undefined) return [];
    try {
      return await this.editor.extensions.complete(repository, before);
    } catch (failure: unknown) {
      this.editor.reportRaw("補完の候補を取得できませんでした。", failure);
      return [];
    }
  }

  /** A directory's entries for completion; a directory that cannot be listed has none. */
  private async listForCompletion(
    directory: string,
  ): Promise<readonly DirectoryEntry[]> {
    const listing = await this.editor.ports.listDirectory(directory);
    return listing.kind === "entries" ? listing.entries : [];
  }

  /** `editor.incremental_search` and `editor.incremental_command`: the command line's text changed. */
  previewSearch(kind: CmdlineKind, text: string): void {
    const m = this.editor.current();
    if (kind === ":") {
      this.previewCommand(m, text);
      return;
    }
    const set = m.engine.cursors;
    this.lineNote = previewLineSearch(
      this.editor.highlightHost(m),
      (pos) => {
        m.view.reveal(pos, "centerIfOutside");
      },
      kind,
      text,
      primaryOf(set).head,
    );
    this.editor.redraw();
  }

  /**
   * `editor.incremental_command`: a `:s` typed so far shows what it would replace, in the
   * spans its range has now; anything else shows nothing. Reading the line
   * changes nothing: a pattern address does not become the last search,
   * and its errors are not said.
   */
  private previewCommand(m: Mounted, text: string): void {
    const host = this.editor.highlightHost(m);
    const { options, state } = this.editor.shared;
    const ctx: CommandContext = {
      buffer: m.lines,
      view: m.view,
      mode: m.engine.mode,
      cursors: m.engine.cursors,
      count: undefined,
      register: undefined,
      chars: [],
      line: text,
      option: (ref) => options.get(ref.key, m.lines, m.window) as never,
      get: (ref) => state.get(ref, m.lines.id),
      set: () => undefined,
      message: () => undefined,
      output: () => undefined,
      error: () => undefined,
      fail: () => undefined,
      language: languageFacts(m.model.getLanguageId()),
      features: noLanguageFeatures,
      gitLines: noGitLines,
      floats: noFloats,
      pickers: noPickers,
      prompts: noPrompts,
    };
    const preview = substituteLinePreview(ctx, text, this.editor.registry);
    if (preview) showSubstitutePreview(host, preview.spans, preview.args);
    else endSubstitutePreview(host);
  }
}
