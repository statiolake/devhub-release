/**
 * What the page's chrome draws (`Chrome.tsx`; `docs/editor.md` "The chrome:
 * status lines, command input, messages"), read off the windows, their
 * engines and the command line, and kept until something of it changes
 * (`forget`).
 */

import { NO_FILE } from "./files";
import { primaryOf } from "../core/types";
import { isSearchLine, type CmdlineKind } from "../core/cmdline";
import type { SearchCount } from "../core/search";
import { isLargeModel } from "../monaco/options";
import { ownBuffer } from "../session/ownBuffers";
import { isDrawnKind, isWrittenKind } from "../../model/editorSessionFile";
import type { LayoutRect } from "../../model/geometry";
import { encodingLabel } from "../../model/textEncoding";
import {
  activeSearchCount,
  type HighlightHost,
} from "../core/actions/highlight";
import type { CommandQuestion } from "../core/context";
import type { OptionStore } from "../core/optionStore";
import { monaco } from "../monaco/load";
import { bufferOf, type WindowId } from "../session/model";
import type { LineNote } from "./CommandLine";
import { statusCounts } from "./diagnostics";
import type { DiagnosticsDrawn } from "./diagnosticsDrawn";
import type { Mounted } from "./editorWindows";
import {
  type WindowState,
  statusLine,
  type StatusBarFacts,
  type StatusLine,
  type TextFacts,
} from "./frames";
import type { HostDocuments } from "./hostDocuments";
import { invisibleMode, unscanned } from "../monaco/invisibles";
import type { FloatShown } from "./pageFloat";
import type { EditorController } from "./controller";

/**
 * What the page's chrome draws: each window's status line (in its frame),
 * the message line and a question over the current window, the command
 * input and the float.
 */
export interface Chrome {
  /** The windows drawn at their places, each with its status line. */
  readonly windows: readonly WindowChrome[];
  /** The current window's editor in the page, while it is drawn. */
  readonly area: LayoutRect | undefined;
  /** The whole page: the tree's area, where a float may go. */
  readonly page: LayoutRect;
  /** The command line the current engine waits for, by its first character. */
  readonly awaited: CmdlineKind | undefined;
  /** What that command line starts with (`'<,'>`, or the line that failed, opened again). */
  readonly lineStart: string;
  /**
   * Under the command line's field (`docs/editor.md` "Feedback"): why the
   * line typed failed, or what a search line finds (`3/17`, `0/0`).
   * `error`: drawn as a validation message.
   */
  readonly lineNote: LineNote | undefined;
  /** Which command line this is: a new one (one opened again too) is a new input. */
  readonly lineSerial: number;
  /** What the current engine asks (`:s///c`), shown as a notification while it waits. */
  readonly question: CommandQuestion | undefined;
  /** The float, while one is open (`pageFloat.ts`). */
  readonly float: FloatShown | undefined;
}

/** A window drawn at its place, for its status line. */
export interface WindowChrome {
  readonly window: WindowId;
  readonly current: boolean;
  /** The current window's is the whole status bar; another's its own line. */
  readonly status: StatusLine | StatusBarFacts;
}

/** The status bar's note on a large file, what is `off` for it as VS Code's notification says it; none when nothing is. */
function largeFileNote(off: readonly string[]): StatusBarFacts["largeFile"] {
  if (off.length === 0) return undefined;
  return {
    label: "大きなファイル",
    detail: `エディタの応答性を保つため、この大きなファイルでは${off.join("、")}をオフにしています。`,
  };
}

/** What the file tree says of itself: its rows are not its window's editor's. */
export interface TreeStatus {
  /** Its cursor's row (1-based) and how many there are. */
  readonly place: Required<Pick<WindowState, "line" | "rows">>;
  readonly search?: SearchCount;
}

/** Where `element` is in `page`, in its pixels; in the window's, of no page. */
export function rectInPage(page: Element | null, element: Element): LayoutRect {
  const at = element.getBoundingClientRect();
  const origin = page?.getBoundingClientRect() ?? { left: 0, top: 0 };
  return {
    x: at.left - origin.left,
    y: at.top - origin.top,
    width: at.width,
    height: at.height,
  };
}

/** What the chrome is read off (`EditorController.chromeTarget`). */
export interface PageChromeTarget
  extends Pick<
    EditorController,
    | "session"
    | "texts"
    | "files"
    | "windows"
    | "hosts"
    | "git"
    | "diskDiff"
    | "line"
    | "float"
  > {
  readonly options: OptionStore;
  readonly documents: HostDocuments;
  readonly diagnostics: DiagnosticsDrawn;
  /** What the Workspace goes without for want of its folder's trust, and why (`EditorSettingsWire.untrusted`). */
  readonly untrusted: string | undefined;
  /** The page's element, over the tree's area. */
  readonly page: HTMLElement | null;
  /** Where `element` is in the page, in its pixels. */
  rectIn(element: Element): LayoutRect;
  highlightHost(m: Mounted): HighlightHost;
  /** What the file tree says in its window's status bar. */
  tree(): TreeStatus;
}

export class PageChrome {
  private read: Chrome | undefined;

  constructor(private readonly editor: PageChromeTarget) {}

  /** What is drawn now. */
  now(): Chrome {
    this.read ??= this.compute();
    return this.read;
  }

  /** Something of it changed: read again when it is next asked for. */
  forget(): void {
    this.read = undefined;
  }

  private compute(): Chrome {
    const { session: s, page } = this.editor;
    const drawn = this.editor.windows;
    const windows: WindowChrome[] = [];
    for (const m of drawn.mounted.values()) {
      if (!drawn.drawn(m.window)) continue;
      const set = m.engine.cursors;
      const primary = primaryOf(set).head;
      const compared = this.editor.diskDiff.statusOf(m);
      const line = statusLine(
        s,
        m.window,
        {
          mode: m.engine.mode,
          cursors: set.cursors.length,
          line: primary.lineNumber,
          column: primary.column,
          rows: m.model.getLineCount(),
          ...(m.buffer === ownBuffer(s, "files")
            ? this.editor.tree().place
            : {}),
          ...(compared === undefined
            ? {}
            : {
                mode: compared.mode,
                cursors: 1,
                line: compared.line,
                column: compared.column,
                compared: compared.side === "old" ? "disk" : "editor",
              }),
        },
        drawn.containerName,
        this.editor.files.mark(m.buffer),
        this.editor.git.stateOf(m.buffer),
      );
      const current = m.window === s.current;
      windows.push({
        window: m.window,
        current,
        status: current ? this.statusBar(m, line) : line,
      });
    }
    const { current } = drawn;
    return {
      windows,
      area:
        current !== undefined && drawn.drawn(current.window)
          ? this.editor.rectIn(current.host)
          : undefined,
      page: {
        x: 0,
        y: 0,
        width: page?.clientWidth ?? 0,
        height: page?.clientHeight ?? 0,
      },
      ...this.editor.line.drawnOver(current),
      question: current?.engine.question,
      float: this.editor.float.shown(),
    };
  }

  /** The status bar: the current window's state and, of a text, its language, indent, line ends. */
  private statusBar(m: Mounted, status: StatusLine): StatusBarFacts {
    const { session, untrusted, windows } = this.editor;
    const recording = m.engine.recording;
    const waiting = windows.waiting()?.engine.waitingFor;
    const search = this.searchCountOf(m);
    const { hosts, waits, ...language } = this.editor.hosts.standing.status(
      m.model.getLanguageId(),
      m.buffer,
      this.editor.documents.unsent(m.buffer),
    );
    return {
      ...status,
      ...(hosts === undefined ? {} : { hosts }),
      ...(recording === undefined ? {} : { recording: `記録中 @${recording}` }),
      ...(search === undefined ? {} : { search }),
      ...(waiting?.busy === true
        ? { waiting: `${waiting.server}: ${waiting.what}` }
        : {}),
      // The Workspace's own folder first: nothing starts before it is trusted.
      ...(untrusted !== undefined
        ? { untrusted: { reason: untrusted, folder: null } }
        : waits === undefined
          ? {}
          : { untrusted: waits }),
      ...(isWrittenKind(bufferOf(session, m.buffer).kind)
        ? { ...this.textFacts(m), ...language }
        : {}),
    };
  }

  private textFacts(m: Mounted): Partial<StatusBarFacts> & TextFacts {
    const { options, diagnostics } = this.editor;
    const spaces = options.get("editor.insert_spaces", m.lines) === true;
    const width = options.get(
      spaces ? "editor.indent_width" : "editor.tab_width",
      m.lines,
    );
    const marks = invisibleMode((key) => options.get(key, m.lines, m.window));
    const largeFile = largeFileNote([
      ...(isLargeModel(m.model)
        ? ["構文ハイライト", "折り返し", "折りたたみ"]
        : []),
      ...(marks !== "off" && unscanned(m.model) ? ["不可視文字の印"] : []),
    ]);
    const id = m.model.getLanguageId();
    const language = monaco.languages
      .getLanguages()
      .find((one) => one.id === id);
    return {
      language:
        id === "plaintext"
          ? "プレーンテキスト"
          : (language?.aliases?.[0] ?? id),
      indent: `${spaces ? "スペース" : "タブ幅"}: ${String(width)}`,
      encoding: encodingLabel(
        (this.editor.texts.models.get(m.buffer)?.file ?? NO_FILE).encoding,
      ),
      eol: m.model.getEOL() === "\r\n" ? "CRLF" : "LF",
      ...(largeFile === undefined ? {} : { largeFile }),
      ...statusCounts(diagnostics.of(m.buffer)),
    };
  }

  /**
   * What the status bar says of the search in `m` (`12/24`): the file
   * tree's in its window, the comparison's over the text it is drawn over,
   * the last search's elsewhere; none in a window that draws no text, nor
   * while a search line is open (the line says it, at its end).
   */
  private searchCountOf(m: Mounted): SearchCount | undefined {
    if (m.buffer === ownBuffer(this.editor.session, "files"))
      return this.editor.tree().search;
    if (isDrawnKind(bufferOf(this.editor.session, m.buffer).kind))
      return undefined;
    const compared = this.editor.diskDiff.statusOf(m);
    if (compared !== undefined) return compared.search;
    const line = m.engine.awaitedLine;
    if (isSearchLine(line)) return undefined;
    const set = m.engine.cursors;
    return activeSearchCount(this.editor.highlightHost(m), primaryOf(set).head);
  }
}
