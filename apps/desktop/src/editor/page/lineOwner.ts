/**
 * The command line of one Editor (`docs/keybindings.md` "The command line"),
 * the side of what it runs in (`LineTarget`). How the line is drawn and typed
 * in is `CommandLine.tsx`; the controller (`controller.ts`) gives it the
 * current window and hands it the keys first.
 */

import type { ExtensionKey } from "../../model/extensionKey";
import { ownWindow } from "../session/ownBuffers";
import { exCommandLine } from "../core/actions/cmdline";
import { oneNormalCommand } from "../core/insert/keys";
import type { KeyedEntry } from "../core/keymapTables";
import { searchBackward, searchForward } from "../core/motions/search";
import type { DirectoryEntry } from "../../model/directoryEntry";
import { noGitLines } from "../core/gitLines";
import {
  helpText,
  mayNameAnother,
  whoRuns,
  type CommandDeclaration,
  type Completions,
  type CommandOutput,
  type LineAnswer,
  type LineRunner,
  noCompletions,
} from "../../model/commandLine";
import { boundPageCommandId } from "../../model/pagePlaces";
import { commandLineTable } from "../../model/commandLineEntries";
import { pushHistory } from "../../model/lineHistory";
import { endIncsearch } from "../core/actions/highlight";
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
import {
  type BufferId,
  primaryOf,
  isTyping,
  isVisual,
  type Key,
} from "../core/types";
import { isPlainChar } from "../../model/vimKeys";
import { languageFacts } from "../monaco/languageConfig";
import { listBuffers } from "../session/buffers";
import { bufferName, namesOf, type UnsavedLoss } from "../session/model";
import type { PageId } from "../../model/ids";
import type {
  LineContext,
  LineNote,
  LineTarget,
  OpenLine,
} from "./CommandLine";
import { commandTyped } from "./commandHistory";
import type { BufferFiles } from "./bufferFiles";
import type { EditorPagePorts } from "./controller";
import type { Chrome, PageChromeTarget } from "./pageChrome";
import type { Mounted } from "./editorWindows";
import type { PageSurface } from "./extensionPage/surface";
import { feedbackOf, type RanFrom } from "./feedback";
import {
  type CommandAgain,
  type EngineMessage,
  errorOf,
} from "../core/engineCore";
import { editorCommands } from "./lineCompletion";
import { LINE_EDITOR } from "./lineEditor";
import { lineLayer } from "./lineLayer";
import { previewLineSearch, scrollBack } from "./lineSearch";
import { errorNotice } from "./notices";
import { type CmdlineKind, isSearchLine } from "../core/cmdline";
import type { EditorController } from "./controller";
import type { PageFloat } from "./pageFloat";
import type { HeldTyping } from "./heldTyping";
import type { PageHosts } from "./hosts";

/** For a close given by the keys. */
const CLOSE_AGAIN: CommandAgain = { line: "q", forced: "q!" };

const OPENS = {
  ":": exCommandLine,
  "/": searchForward,
  "?": searchBackward,
} as const satisfies Record<CmdlineKind, KeyedEntry>;

export interface LineOwnerTarget
  extends Pick<
    EditorController,
    | "session"
    | "current"
    | "run"
    | "commandFailed"
    | "act"
    | "focus"
    | "owns"
    | "cmdlineEnv"
    | "lineServices"
    | "treeCommand"
    | "report"
  > {
  readonly registry: Registry;
  readonly shared: SharedServices;
  readonly commands: BoundCommands;
  readonly ports: Pick<
    EditorPagePorts,
    "commandLineEntries" | "runCommandLine" | "listDirectory"
  >;
  readonly extensions: Pick<PageSurface, "complete">;
  readonly extensionCommands: ReadonlyMap<string, ExtensionKey>;
  readonly document: Document;
  currentMounted(): Mounted | undefined;
  readonly lineWaits: HeldTyping["lineWaits"];
  readonly holdLine: HeldTyping["holdLine"];
  lineLeft(): void;
  asking(): Mounted | undefined;
  /** Its engine waits for the shell or a result. */
  shellWaiting(): Mounted | undefined;
  readonly nameOf: EditorController["nameOf"];
  /** Whether it was written; why not is said. */
  save(bufferId: BufferId): Promise<boolean>;
  readonly highlightHost: PageChromeTarget["highlightHost"];
  readonly serverNames: PageHosts["serverNames"];
  showOutput(output: CommandOutput, about: BufferId): void;
  readonly sayAtCursor: PageFloat["sayAtCursor"];
  readonly askUnsaved: BufferFiles["askUnsaved"];
  /** `window` is the current one from now on. */
  goTo(windowId: PageId): void;
  reportRaw(what: string, failure: unknown): void;
  redraw(): void;
  changed(): void;
}

/** As LSP names it: the completion menu's icon. */
const LINE_KINDS: Readonly<Record<CompletionKind, string>> = {
  command: "function",
  option: "property",
  file: "file",
  directory: "folder",
  buffer: "file",
  extension: "value",
  encoding: "enum",
};

interface FailedLine {
  readonly text: string;
  readonly reason: string;
}

export class LineOwner implements LineTarget {
  /** What the command running came from. */
  private origin: RanFrom = "keys";
  /** The line that command came from, as typed. */
  private originLine = "";
  private failedLine: FailedLine | undefined;
  private lineNote: LineNote | undefined;
  private lineText: string | undefined;
  private lineSerial = 0;
  /**
   * The command line open here, from the key that opened it until it is run
   * (`handleLine`) or cancelled (`cancelLine`). It owns the keys (`keepLine`,
   * `toLine`).
   */
  private typing:
    | { readonly kind: CmdlineKind; readonly start: string }
    | undefined;
  /** The open line, once it is drawn (`lineOpened`). */
  private openLine: OpenLine | undefined;
  /** Keys that came before the open line was drawn. */
  private readonly lineKeys: Key[] = [];
  /**
   * Puts the current window back where it was scrolled when a search line
   * opened.
   */
  private scrollBack: (() => void) | undefined;
  /** As the command line last named them. */
  private entries: readonly CommandDeclaration[] = [];
  /**
   * Settled once they were named, or could not be: until then a name is not
   * known to be nobody's (`mayNameAnother`).
   */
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

  get fromKeys(): boolean {
    return this.origin === "keys";
  }

  openOver(m: Mounted): boolean {
    return this.typing !== undefined || m.engine.awaitedLine !== undefined;
  }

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
    // first: run now it would run on the empty stand-in, or before them. It is
    // typed again then.
    if (kind !== undefined && this.editor.lineWaits(kind, line)) {
      const { partTyped } = m.engine;
      this.cancelLine();
      this.editor.holdLine(partTyped, line);
      return;
    }
    // A name that is not the Editor's, before DevHub's commands were first
    // named.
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

  private commandsHere(): readonly CommandDeclaration[] {
    return editorCommands(this.editor.registry, {
      mode: isVisual(this.editor.currentMounted()?.engine.mode ?? "normal")
        ? "visual"
        : "normal",
      overTree: this.overTree(),
    });
  }

  reads(line: string): boolean {
    const { registry } = this.editor;
    const read = readExLine(line, registry);
    if (read.kind === "ex")
      return read.commands.every((one) => one.error === undefined);
    if (read.kind === "devhub" || read.action.kind === "refused") return false;
    return registry.findNamed(read.action.value) !== undefined;
  }

  focus(): void {
    this.editor.focus();
  }

  /** Kept for the lines run after. */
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

  private runnerOf(line: string): LineRunner {
    return whoRuns(
      commandLineTable(this.entries, this.commandsHere()),
      line,
      true,
    );
  }

  readonly devhubLines: DevHubLines = {
    owns: (line) => this.runnerOf(line).kind !== "editor",
    run: (line) => {
      const who = this.runnerOf(line);
      if (who.kind === "tree") this.runTreeLine(line, who);
      else this.runDevHubLine(line);
    },
  };

  /** The tree runs the line's command on its cursor row, as its key would. */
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

  /** A refused line opens again with why; a usage is an output buffer. */
  private lineAnswered(line: string, answer: LineAnswer): void {
    if (answer.kind === "refused") {
      this.reopenLine(":", { text: line, reason: answer.reason });
      return;
    }
    this.editor.showOutput(answer, this.editor.current().bufferId);
  }

  private overTree(): boolean {
    const s = this.editor.session;
    return s.current === ownWindow(s, "files");
  }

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
   * `open_command_line` with the keys in this Editor (`docs/keybindings.md`
   * "Where it is typed").
   */
  openCommandLine(): void {
    if (this.giveBackFocus()) return;
    const mode = this.editor.current().engine.mode;
    if (isTyping(mode)) this.editor.act(oneNormalCommand);
    this.editor.act(OPENS[":"]);
  }

  /**
   * The directory a file word needs is listed, and an extension's command
   * asked, before the items are given; what was listed is kept for the line's
   * life.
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
   * Only from normal mode: a line that left the window in another mode is not
   * typed again.
   */
  private reopenLine(kind: CmdlineKind, failed: FailedLine): void {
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

  /** A failure said under the line is about another text once it is edited. */
  lineEdited(): void {
    if (
      this.lineNote?.error !== true ||
      this.editor.current().engine.awaitedLine !== ":"
    )
      return;
    this.lineNote = undefined;
    this.editor.redraw();
  }

  sayError(error: EngineMessage, m: Mounted): void {
    if (error.unsaved !== undefined) {
      this.askUnsaved(error.unsaved, error.again ?? CLOSE_AGAIN, m);
      return;
    }
    const said = feedbackOf(errorOf(error), this.origin);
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
   * The unsaved-changes question (`BufferFiles.askUnsaved`) for every close
   * that would lose changes, by the keys or by the pointer. The command was
   * given in `m`'s window, and is again, wherever the question was answered: in
   * the window the person has gone to it would drop another buffer's changes.
   */
  askUnsaved(
    { bufferId: buffer, by }: UnsavedLoss,
    again: CommandAgain,
    m: Pick<Mounted, "windowId" | "bufferId">,
  ): void {
    const verb = by === "reopen" ? "開き直す" : "閉じる";
    this.editor.askUnsaved(buffer, {
      windowId: m.windowId,
      shown: m.bufferId,
      actions: [
        {
          label: `保存して${verb}`,
          run: () => {
            this.editor.goTo(m.windowId);
            void this.editor.save(buffer).then((saved) => {
              // The command was for that window: moved on from, it is not
              // given to another.
              if (
                saved &&
                this.editor.currentMounted()?.windowId === m.windowId
              )
                this.runLine(again.line);
            });
          },
        },
        {
          label: `破棄して${verb}`,
          run: () => {
            this.editor.goTo(m.windowId);
            this.runLine(again.forced);
          },
        },
      ],
    });
  }

  /** Runs an ex command line as if typed after `:` (a notice's answer). */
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

  keepsLineAt(element: Element): boolean {
    return this.editor.owns(element);
  }

  lineOpen(): boolean {
    return this.editor.current().engine.awaitedLine !== undefined;
  }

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

  /** The open line takes the focus again. False when none is open. */
  giveBackFocus(): boolean {
    return this.toLine([]);
  }

  /**
   * `keys` that came to a window go into the open line, or wait for it to be
   * drawn. False when no line is open.
   */
  toLine(keys: readonly Key[]): boolean {
    if (!this.openOver(this.editor.current())) return false;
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
   * The open line's engine is the current window's, whatever happened under it:
   * a view's cursors set (an open's position, a reload, an edit from outside),
   * which leaves an engine's line, or another engine made current (a late open,
   * a window shown again). A line opened by a key is noted here.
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
    // Nothing to type it in.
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
    const name = this.editor.nameOf(m.bufferId);
    this.editor.report(
      errorNotice(
        `${typing.kind} の行は ${name} で開き直せないため閉じました${typed === "" ? "" : `。入力した「${typed}」は履歴に残しました（${typing.kind} のあと <Up> で戻せます）`}`,
      ),
    );
    this.editor.focus();
  }

  /** Before it is drawn, what it opened with and the characters held for it. */
  private typedInLine(start: string): string {
    if (this.openLine !== undefined) return this.openLine.text;
    const held = this.lineKeys.filter(isPlainChar);
    return start + held.join("");
  }

  /** Run or left: the keys are the windows' again. */
  private lineClosed(): void {
    this.typing = undefined;
    this.openLine = undefined;
    this.lineKeys.length = 0;
  }

  lineOpened(line: OpenLine): () => void {
    const m = this.editor.current();
    this.scrollBack = scrollBack(m.editor, m.view);
    this.openLine = line;
    for (const key of this.lineKeys.splice(0)) line.take(key);
    return () => {
      if (this.openLine === line) this.openLine = undefined;
    };
  }

  /** `listings` are the directories listed so far. */
  private completionSource(
    listings: ReadonlyMap<string, readonly DirectoryEntry[]>,
    answers: ReadonlyMap<string, readonly string[]> = new Map(),
  ): CompletionSource {
    const state = this.editor.session;
    return {
      registry: this.editor.registry,
      settings: () => this.editor.shared.options.list(),
      resolve: (name) => {
        const m = this.editor.current();
        return this.editor.shared.options.resolve(name, m.lines, m.windowId);
      },
      names: namesOf(state, this.editor.shared.state.get(machineHome, 0)),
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

  /** The extension's part may start for it. None on a failure, which is said. */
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

  /** A directory that cannot be listed has none. */
  private async listForCompletion(
    directory: string,
  ): Promise<readonly DirectoryEntry[]> {
    const listing = await this.editor.ports.listDirectory(directory);
    return listing.kind === "entries" ? listing.entries : [];
  }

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
   * A `:s` typed so far shows what it would replace
   * (`editor.incremental_command`). Reading the line changes nothing: a pattern
   * address does not become the last search, and its errors are not said.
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
      option: (ref) => options.get(ref.key, m.lines, m.windowId) as never,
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
