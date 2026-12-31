/**
 * What the page's chrome draws (`docs/editor.md` "The chrome: status lines,
 * command input, messages"), read off the windows, their engines and the
 * command line, and kept until something of it changes (`forget`).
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
import { bufferOf } from "../session/model";
import type { PageId } from "../../model/ids";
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
import { PLAIN_TEXT } from "../../model/editorSettings";

export interface Chrome {
  /** The windows drawn at their places. */
  readonly windows: readonly WindowChrome[];
  /** The current window's editor, while it is drawn. */
  readonly area: LayoutRect | undefined;
  /** The tree's area, where a float may go. */
  readonly page: LayoutRect;
  readonly awaited: CmdlineKind | undefined;
  /** `'<,'>`, or the line that failed, opened again. */
  readonly lineStart: string;
  /** Drawn under the command line's field. */
  readonly lineNote: LineNote | undefined;
  /** Another number is a new input: a line opened again too. */
  readonly lineSerial: number;
  /** Shown as a notification while the current engine waits (`:s///c`). */
  readonly question: CommandQuestion | undefined;
  readonly float: FloatShown | undefined;
}

export interface WindowChrome {
  readonly windowId: PageId;
  readonly current: boolean;
  /** The current window's is the whole status bar. */
  readonly status: StatusLine | StatusBarFacts;
}

/**
 * `off` is what is turned off for the file, as VS Code's notification says it;
 * no note when nothing is.
 */
function largeFileNote(off: readonly string[]): StatusBarFacts["largeFile"] {
  if (off.length === 0) return undefined;
  return {
    label: "大きなファイル",
    detail: `エディタの応答性を保つため、この大きなファイルでは${off.join("、")}をオフにしています。`,
  };
}

/** The file tree's rows are not its window's editor's. */
export interface TreeStatus {
  /** The row of the tree's cursor is counted from 1. */
  readonly place: Required<Pick<WindowState, "line" | "rows">>;
  readonly search?: SearchCount;
}

/** In the page's pixels; in the window's, of no page. */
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
  /** This Workspace's (`EditorSettingsWire.untrusted`). */
  readonly untrusted: string | undefined;
  /** Laid over the tree's area. */
  readonly page: HTMLElement | null;
  rectIn(element: Element): LayoutRect;
  highlightHost(m: Mounted): HighlightHost;
  tree(): TreeStatus;
}

export class PageChrome {
  private read: Chrome | undefined;

  constructor(private readonly editor: PageChromeTarget) {}

  now(): Chrome {
    this.read ??= this.compute();
    return this.read;
  }

  forget(): void {
    this.read = undefined;
  }

  private compute(): Chrome {
    const { session: s, page } = this.editor;
    const drawn = this.editor.windows;
    const windows: WindowChrome[] = [];
    for (const m of drawn.mounted.values()) {
      if (!drawn.drawn(m.windowId)) continue;
      const set = m.engine.cursors;
      const primary = primaryOf(set).head;
      const compared = this.editor.diskDiff.statusOf(m);
      const line = statusLine(
        s,
        m.windowId,
        {
          mode: m.engine.mode,
          cursors: set.cursors.length,
          line: primary.lineNumber,
          column: primary.column,
          rows: m.model.getLineCount(),
          ...(m.bufferId === ownBuffer(s, "files")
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
        this.editor.files.mark(m.bufferId),
        this.editor.git.stateOf(m.bufferId),
      );
      const current = m.windowId === s.current;
      windows.push({
        windowId: m.windowId,
        current,
        status: current ? this.statusBar(m, line) : line,
      });
    }
    const { current } = drawn;
    return {
      windows,
      area:
        current !== undefined && drawn.drawn(current.windowId)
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

  private statusBar(m: Mounted, status: StatusLine): StatusBarFacts {
    const { session, untrusted, windows } = this.editor;
    const recording = m.engine.recording;
    const waiting = windows.waiting()?.engine.waitingFor;
    const search = this.searchCountOf(m);
    const { hosts, waits, ...language } = this.editor.hosts.standing.status(
      m.model.getLanguageId(),
      m.bufferId,
      this.editor.documents.unsent(m.bufferId),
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
      ...(isWrittenKind(bufferOf(session, m.bufferId).kind)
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
    const marks = invisibleMode((key) => options.get(key, m.lines, m.windowId));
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
        id === PLAIN_TEXT ? "プレーンテキスト" : (language?.aliases?.[0] ?? id),
      indent: `${spaces ? "スペース" : "タブ幅"}: ${String(width)}`,
      encoding: encodingLabel(
        (this.editor.texts.models.get(m.bufferId)?.file ?? NO_FILE).encoding,
      ),
      eol: m.model.getEOL() === "\r\n" ? "CRLF" : "LF",
      ...(largeFile === undefined ? {} : { largeFile }),
      ...statusCounts(diagnostics.of(m.bufferId)),
    };
  }

  /**
   * None in a window that draws no text, nor while a search line is open (the
   * line says it, at its end).
   */
  private searchCountOf(m: Mounted): SearchCount | undefined {
    if (m.bufferId === ownBuffer(this.editor.session, "files"))
      return this.editor.tree().search;
    if (isDrawnKind(bufferOf(this.editor.session, m.bufferId).kind))
      return undefined;
    const compared = this.editor.diskDiff.statusOf(m);
    if (compared !== undefined) return compared.search;
    const line = m.engine.awaitedLine;
    if (isSearchLine(line)) return undefined;
    const set = m.engine.cursors;
    return activeSearchCount(this.editor.highlightHost(m), primaryOf(set).head);
  }
}
