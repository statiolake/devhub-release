/**
 * What the Electron test (`test/editor/editor-under-electron.mjs`) reads
 * and drives: `window.devhubEditorProbe`. It reaches the current window's
 * editor and engine through the controller, and changes the session only
 * by its steps, as a command would.
 */

import { exCommandLine } from "../core/actions/cmdline";
import { machineFile } from "../../model/workspaceFile";
import { positionAtWantX } from "../core/change";
import type { CursorPlaces, Pos } from "../core/types";
import { comparePos } from "../core/types";
import { selectionsToPlaces } from "../monaco/buffer";
import { languageFacts } from "../monaco/languageConfig";
import { editorWorkersStarted, monaco } from "../monaco/load";
import { OWN_CARETS } from "../monaco/view";
import { bufferName, ok, isModified } from "../session/model";
import { openPath } from "../session/open";
import { nextTab } from "../session/treeTabs";
import {
  closeWindow,
  splitWindow,
  tabWindow,
  type SplitSide,
} from "../session/windows";
import type { EditorController } from "./controller";
import { floatParts } from "./floatParts";
import type { FileTree } from "./fileTree/tree";
import type { Pickers } from "./picker/pickers";
import { featuresProbe } from "./probeFeatures";
import { floatArea } from "./pageFloat";
import { LINE_EDITOR, lineEditorIn } from "./lineEditor";

export interface ProbeOptions {
  readonly controller: EditorController;
  readonly tree: FileTree;
  readonly pickers: Pickers;
  readonly page: HTMLElement;
  /** What the page draws in the float layer, over its box: its question, float and pickers (`mount.tsx`). */
  readonly floats: HTMLElement;
  readonly errors: readonly string[];
  readonly cspViolations: readonly string[];
  readonly firstBackground: () => string | undefined;
  readonly background: () => string | undefined;
  /** The control for the no-leak test: Monaco with no listener in front. */
  readonly listen: (on: boolean) => void;
  /** Files are read only once the returned release is called: a test types while a window's file is being read. */
  readonly holdReads: () => () => void;
}

function sortedPlaces(
  positions: readonly (readonly [number, number])[],
): CursorPlaces {
  const cursors = positions.map(([lineNumber, column]) => {
    const p = { lineNumber, column };
    return { head: p, anchor: p };
  });
  const primary = cursors[0];
  const sorted = [...cursors].sort((a, b) => comparePos(a.head, b.head));
  return { cursors: sorted, primary: sorted.indexOf(primary) };
}

const plain = (p: Pos) => [p.lineNumber, p.column];

export function installProbe(options: ProbeOptions): void {
  const { controller: c, page, floats } = options;
  let releaseReads: (() => void) | undefined;
  const m = () => c.current();
  /** Where `el` is in the page, in its pixels. */
  const rectIn = (el: Element | null | undefined) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const p = page.getBoundingClientRect();
    return {
      x: r.left - p.left,
      y: r.top - p.top,
      width: r.width,
      height: r.height,
    };
  };
  /**
   * Whether a pane command an engine sent waits for the tree's answer (the
   * keys after it held meanwhile): a probe call that typed one resolves
   * once it has settled, as a person sees the window it made before typing on.
   */
  const paneWaiting = () =>
    [...c.windows.mounted.values()].some((one) => {
      const waiting = one.engine.waitingFor;
      return waiting?.server === "DevHub" && waiting.what.startsWith("pane ");
    });
  const paneSettled = async () => {
    while (paneWaiting())
      await new Promise((resolve) => setTimeout(resolve, 2));
  };
  const probe = {
    // Monaco's features, fed by fakes and driven by commands.
    ...featuresProbe(c),
    value: () => m().model.getValue(),
    versionId: () => m().model.getVersionId(),
    /** The current model's size, without reading its text (the large-files bench). */
    size: () => ({
      lines: m().model.getLineCount(),
      length: m().model.getValueLength(),
      tooLargeForTokenization: (
        m().model as unknown as { isTooLargeForTokenization(): boolean }
      ).isTooLargeForTokenization(),
    }),
    /** One line of the current model. */
    line: (n: number) => m().model.getLineContent(n),
    /** `editor.incremental_search` / `editor.incremental_command`: the command line's text as typed so far. */
    previewLine: (kind: "/" | "?" | ":", text: string) => {
      c.line.previewSearch(kind, text);
    },
    /** The command line typed after `/`, `?` or `:` ends with `<CR>`. */
    submitLine: (text: string) => {
      c.line.handleLine(text);
    },
    /** Send what the page has not sent yet (the session, hot exit) now. */
    flushSave: () => {
      c.persistence.flushSave();
    },
    mode: () => m().engine.mode,
    message: () => m().engine.message?.text,
    errors: () => [...options.errors],
    outsideChanges: () => c.texts.outsideChanges,
    /** What stands about each buffer's file (`BufferFiles.syncFileNotices`): key, words and buttons. */
    fileNotices: () =>
      [...c.files.allFacts()].flatMap(([buffer, facts]) =>
        facts.map(({ notice: one }) => ({
          buffer,
          key: one.key,
          summary: one.summary,
          detail: one.detail,
          actions: (one.actions ?? []).map((action) => action.label),
        })),
      ),
    /** Press button `index` of the file notice `key`, as its pane's button does. */
    pressFileNotice: (key: string, index: number) => {
      for (const facts of c.files.allFacts().values()) {
        const action = facts.find((one) => one.notice.key === key)?.notice
          .actions?.[index];
        if (action !== undefined) {
          action.run();
          return true;
        }
      }
      return false;
    },
    commits: () => c.commits,
    clipboard: () => c.clipboard.read(),
    /** Monaco's selections: [anchor line, anchor column, head line, head column], primary first. */
    selections: () =>
      (m().editor.getSelections() ?? []).map((s) => [
        s.selectionStartLineNumber,
        s.selectionStartColumn,
        s.positionLineNumber,
        s.positionColumn,
      ]),
    /** The engine's cursors: [head line, head column, anchor line, anchor column], and the primary. */
    cursors: () => ({
      cursors: m().engine.cursors.cursors.map((cur) => [
        ...plain(cur.head),
        ...plain(cur.anchor),
      ]),
      primary: m().engine.cursors.primary,
    }),
    /** Whether Monaco's selections are the engine's carets (normal mode). */
    monacoHasEngineCarets: () => {
      const shown = selectionsToPlaces(m().editor.getSelections() ?? []);
      const set = m().engine.cursors;
      return (
        shown.primary === set.primary &&
        shown.cursors.length === set.cursors.length &&
        shown.cursors.every(
          (cur, i) =>
            comparePos(cur.head, set.cursors[i].head) === 0 &&
            comparePos(cur.anchor, cur.head) === 0,
        )
      );
    },
    carets: () => m().host.querySelectorAll(".devhub-caret").length,
    ownCarets: () =>
      m().editor.getContainerDomNode().classList.contains(OWN_CARETS),
    monacoCursorShown: () => {
      const layer = m().host.querySelector(".cursors-layer");
      return layer !== null && getComputedStyle(layer).display !== "none";
    },
    /** Cursors at these 1-based positions, the first primary, as a click would put them. */
    setCursors: (positions: readonly (readonly [number, number])[]) => {
      const now = m();
      c.run(now, () => {
        now.engine.handleViewCursors(sortedPlaces(positions));
      });
    },
    /** Replace the current buffer's text (outside the engine: not counted as a leak). */
    setValue: (text: string) => {
      const now = m();
      c.texts.changing(() => {
        now.model.setValue(text);
        now.model.detectIndentation(true, 4);
      });
      c.run(now, () => {
        now.engine.handleViewCursors(sortedPlaces([[1, 1]]));
      });
    },
    /** One insert primitive, straight to the view, whatever the mode. */
    primitive: (
      name:
        | "type"
        | "newline"
        | "deleteLeft"
        | "deleteRight"
        | "tab"
        | "outdent",
      text?: string,
    ) => {
      const now = m();
      c.run(now, () => {
        if (name === "type") now.view.insert.type(text ?? "");
        else now.view.insert[name]();
      });
    },
    listen: options.listen,
    /**
     * The current window's engine runs `line` as the line it waits for,
     * the controller not told: something under the open line takes it
     * from it (`keepLine`'s line that no window can take again).
     */
    runUnderLine: (line: string) => {
      const now = m();
      c.run(now, () => {
        now.engine.handleLine(line);
      });
    },
    /** Hold every file read until `releaseReads()`. */
    holdReads: () => {
      releaseReads?.();
      releaseReads = options.holdReads();
    },
    releaseReads: () => {
      releaseReads?.();
      releaseReads = undefined;
    },
    /** Show the engine's cursors again (after the control let Monaco move them). */
    show: () => {
      m().view.showCursors(m().engine.cursors, m().engine.mode);
    },
    setLanguage: (id: string) => {
      monaco.editor.setModelLanguage(m().model, id);
    },
    modelOptions: (o: monaco.editor.ITextModelUpdateOptions) => {
      m().model.updateOptions(o);
    },
    /** One of the current editor's options, by its `EditorOption` name (`lineNumbers`, `wordWrap`). */
    editorOption: (name: keyof typeof monaco.editor.EditorOption) =>
      JSON.parse(
        JSON.stringify(
          m().editor.getOption(monaco.editor.EditorOption[name]) ?? null,
        ),
      ) as unknown,
    updateOptions: (o: monaco.editor.IEditorOptions) => {
      m().editor.updateOptions(o);
    },
    /** The page (the tree's area) at this size: its places, and the windows at them, laid out again. */
    layout: (width: number, height: number) => {
      page.style.right = "auto";
      page.style.bottom = "auto";
      page.style.width = `${String(width)}px`;
      page.style.height = `${String(height)}px`;
    },
    scrollTop: () => m().editor.getScrollTop(),
    setScrollTop: (top: number) => {
      m().editor.setScrollTop(top, monaco.editor.ScrollType.Immediate);
    },
    /** Client coordinates of a model position's left edge, mid-row. */
    clientPoint: (lineNumber: number, column: number) => {
      const editor = m().editor;
      const at = editor.getScrolledVisiblePosition({ lineNumber, column });
      const rect = editor.getDomNode()?.getBoundingClientRect();
      if (!at || !rect) return undefined;
      return { x: rect.left + at.left, y: rect.top + at.top + at.height / 2 };
    },
    // The View, as the engine sees it.
    viewLineCount: () => m().view.viewLineCount(),
    viewLineRange: (v: number) => m().view.viewLineRange(v),
    modelToView: (l: number, col: number) =>
      m().view.modelToView({ lineNumber: l, column: col }),
    viewToModel: (v: number, col: number) =>
      m().view.viewToModel({ viewLine: v, column: col }),
    visibleViewLines: () => m().view.visibleViewLines(),
    /** The folds, as the engine sees them. */
    folds: () => m().view.folding.regions(),
    /** The current buffer's language facts (`CommandContext.language`, `languageConfig.ts`). */
    language: () => languageFacts(m().model.getLanguageId()),
    xOf: (l: number, col: number) =>
      m().view.xOf({ lineNumber: l, column: col }),
    positionAtX: (v: number, x: number) => m().view.positionAtX(v, x),
    /** Where `j` lands from a curswant x (`change.ts`' own helper). */
    positionAtWantX: (l: number, x: number) => positionAtWantX(m().view, l, x),
    scrollToViewLine: (v: number, at: "top" | "center" | "bottom") => {
      m().view.scrollToViewLine(v, at);
    },
    languageLoaded: () =>
      monaco.editor
        .tokenize("const", "typescript")[0]
        ?.some((token) => token.type.startsWith("keyword")) ?? false,
    theme: () => ({
      first: options.firstBackground(),
      background: options.background(),
    }),
    cspViolations: () => [...options.cspViolations],
    workersStarted: editorWorkersStarted,
    /** A diff computed in the editor worker: the worker answers under the CSP. */
    diffInWorker: () =>
      new Promise<number>((resolve, reject) => {
        const host = document.createElement("div");
        host.style.cssText = "position:absolute;width:200px;height:100px;top:0";
        document.body.append(host);
        const diff = monaco.editor.createDiffEditor(host, {});
        const original = monaco.editor.createModel("a\nb\n");
        const modified = monaco.editor.createModel("a\nc\n");
        diff.setModel({ original, modified });
        const done = (n: number | undefined) => {
          diff.dispose();
          original.dispose();
          modified.dispose();
          host.remove();
          if (n === undefined)
            reject(new Error("the diff has no line changes"));
          else resolve(n);
        };
        diff.onDidUpdateDiff(() => {
          done(diff.getLineChanges()?.length);
        });
      }),

    // ---- the session: what the keys do, as steps -------------------------------
    /** One key, by the page's own input path (the current window's engine). */
    key: (k: string) => {
      c.target.handleKey(k);
      return paneSettled();
    },
    /** Once no pane command waits for the tree (after keys sent as input events). */
    paneSettled,
    /**
     * `keys` given one by one, `gap` ms apart (the first at once), and every
     * frame for `ms` sampled: the scroll top as drawn and where it is going,
     * and the primary's caret block as drawn: the text of the row it sits on
     * (the `.view-line` its middle is in), with the text it should be on;
     * and how many keys were handled by then, the last at `lastKey` ms (the
     * gaps are timers, which a busy machine runs late: what a key's scroll
     * is timed from is when it came).
     */
    scrollFrames: (keys: readonly string[], gap: number, ms: number) =>
      new Promise<unknown[]>((resolve) => {
        const frames: unknown[] = [];
        const start = performance.now();
        let handled = 0;
        let lastKey = 0;
        const press = (k: string) => {
          lastKey = Math.round(performance.now() - start);
          c.target.handleKey(k);
          handled += 1;
        };
        keys.forEach((k, i) => {
          if (i === 0) press(k);
          else
            setTimeout(() => {
              press(k);
            }, i * gap);
        });
        const text = (s: string | null) => (s ?? "").replaceAll(" ", " ");
        const sample = () => {
          const { editor, engine, host, view } = m();
          const head = engine.cursors.cursors[engine.cursors.primary].head;
          const box = editor.getDomNode()?.getBoundingClientRect();
          const caret = host
            .querySelector(".devhub-caret")
            ?.getBoundingClientRect();
          let on: string | undefined;
          if (caret && caret.height > 0) {
            const middle = caret.top + caret.height / 2;
            for (const row of host.querySelectorAll(".view-line")) {
              const r = row.getBoundingClientRect();
              if (middle >= r.top && middle < r.bottom)
                on = text(row.textContent);
            }
          }
          frames.push({
            t: Math.round(performance.now() - start),
            scrollTop: editor.getScrollTop(),
            target: view.geometry.targetScrollTop(),
            line: head.lineNumber,
            want: m().model.getLineContent(head.lineNumber),
            // the caret drawn inside the editor's box, on the text of `on`
            shown:
              caret !== undefined &&
              box !== undefined &&
              caret.height > 0 &&
              caret.bottom > box.top &&
              caret.top < box.bottom,
            on,
            keys: handled,
            lastKey,
          });
          if (performance.now() - start < ms) requestAnimationFrame(sample);
          else resolve(frames);
        };
        requestAnimationFrame(sample);
      }),
    targetScrollTop: () => m().view.geometry.targetScrollTop(),
    /** Whether the current window's editor has the keys. */
    currentFocused: () => m().editor.hasTextFocus(),
    /**
     * `:sp` (`above`) / `:vs` (`left`) of the current window. These and the
     * other steps here settle once the tree has answered their pane command.
     */
    split: (side: SplitSide) => c.apply(splitWindow(c.session, { side })),
    /** `:q` of the current window. */
    close: () => c.apply(closeWindow(c.session, {})),
    tabNew: () => c.apply(tabWindow(c.session, { buffer: "new" })),
    /** Open a file in the current window, as `:e` and the pickers do. */
    open: (path: string) =>
      c.apply(openPath(c.session, { file: machineFile(path) })),
    /** `:e!`, as its step: the current buffer's file read again. */
    reloadFromDisk: () => {
      const win = c.session.windows.get(m().window);
      if (win)
        c.apply(ok(c.session, [{ type: "reloadBuffer", buffer: win.buffer }]));
    },
    /**
     * The open picker: its source, and as the one picker draws it —
     * the query, the rows (item keys, in order, the first 50), how many the
     * query keeps, the selection — and how its search stands.
     */
    picker: () => {
      const state = options.pickers.state;
      if (!state) return undefined;
      const panel = document.querySelector(".devhub-picker");
      const field = panel?.querySelector<HTMLInputElement>(".picker-input");
      const options_ = [
        ...(panel?.querySelectorAll<HTMLElement>("[role=option]") ?? []),
      ];
      return {
        source: state.source,
        query: field?.value ?? state.query,
        rows: options_.slice(0, 50).map((row) => row.dataset.id ?? ""),
        count: Number(
          panel?.querySelector<HTMLElement>(".picker-count")?.dataset.count ??
            0,
        ),
        selected: options_.findIndex(
          (row) => row.getAttribute("aria-selected") === "true",
        ),
        status: state.status,
        focused:
          field !== null &&
          field !== undefined &&
          document.activeElement === field,
      };
    },
    /** The file the current window shows (its absolute path), and the primary cursor. */
    where: () => {
      const s = c.session;
      const win = s.windows.get(m().window);
      const entry = win && s.buffers.get(win.buffer);
      return {
        path: entry?.file?.path,
        number: entry?.number,
        name: entry && bufferName(s, entry),
        kind: entry?.kind,
        readOnly: entry?.readOnly === true,
        windows: [...c.windows.mounted.keys()].length,
        cursor: plain(
          m().engine.cursors.cursors[m().engine.cursors.primary].head,
        ),
      };
    },
    /** An ex command line, submitted. */
    ex: async (line: string) => {
      await paneSettled();
      c.act(exCommandLine);
      c.line.handleLine(line);
      await paneSettled();
    },
    /** The current buffer as the session has it: modified, the conflict flag. */
    buffer: () => {
      const win = c.session.windows.get(m().window);
      const entry = win && c.session.buffers.get(win.buffer);
      return {
        path: entry?.file?.path,
        modified: entry && isModified(entry),
        conflict: entry?.conflict !== undefined,
      };
    },
    nextTab: () => c.apply(nextTab(c.session, c.places.tabs(), undefined)),
    /** The windows on screen: id, editor rectangle, status text, current. */
    windows: () =>
      c.chrome.now().windows.map((one) => {
        const mounted = c.windows.mounted.get(one.window);
        return {
          window: one.window,
          editor: mounted === undefined ? undefined : rectIn(mounted.host),
          current: one.current,
          status: one.status,
          value: mounted?.model.getValue(),
        };
      }),
    /** The tree's tabs as the Editor last heard them. */
    tabs: () => c.places.tabs(),
    /** The command input: the line being typed (with its caret and focus). */
    cmdline: () => {
      // `:` `/` `?` are one command line (`CommandLine.tsx`, `lineEditor.ts`),
      // drawn where every line is (`lineLayer.ts`): the document's, not the page's
      const lineRoot = document.querySelector(`.${LINE_EDITOR}`);
      const line = lineRoot === null ? undefined : lineEditorIn(lineRoot);
      return {
        awaited: c.chrome.now().awaited ?? null,
        value: line?.text ?? null,
        caret: line?.caret ?? null,
        focused: line?.focused ?? false,
        /** The command line's Vim mode (it starts in insert). */
        mode: line?.mode ?? null,
        /** Why the line failed, under the field. */
        note:
          document.querySelector(".devhub-editor-cmdline-note")?.textContent ??
          null,
        /** What a search line finds (`3/17`), and whether it is none. */
        count:
          document.querySelector(".devhub-editor-cmdline-count")?.textContent ??
          null,
        none:
          document
            .querySelector(".devhub-editor-cmdline-count")
            ?.hasAttribute("data-none") ?? false,
        /** A float's text at the cursor (`sayAtCursor`), if one is open. */
        float:
          floats.querySelector(".devhub-editor-float")?.textContent?.trim() ??
          null,
      };
    },
    /** Open a float at a position of the current window (`K`'s seam), unfocused. */
    openFloat: (
      lineNumber: number,
      column: number,
      markdown: string,
      prefer?: "above" | "below",
    ) => {
      c.float.open({
        at: { lineNumber, column },
        parts: floatParts(markdown),
        ...(prefer === undefined ? {} : { prefer }),
      });
    },
    focusFloat: () => c.float.focus(),
    closeFloat: () => {
      c.float.close();
    },
    /** The float as drawn: its box, side, whether it has the keys, its scroll, and its anchor and area. */
    float: () => {
      const el = floats.querySelector<HTMLElement>(".devhub-editor-float");
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const p = page.getBoundingClientRect();
      const shown = c.chrome.now().float;
      return {
        rect: {
          x: r.left - p.left,
          y: r.top - p.top,
          width: r.width,
          height: r.height,
        },
        side: el.dataset.side,
        visible: getComputedStyle(el).visibility !== "hidden",
        active: document.activeElement === el,
        focusedState: shown?.focused,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        text: el.textContent,
        coloured: el.querySelectorAll(".devhub-editor-float-code span").length,
        fonts: {
          prose: getComputedStyle(el).fontFamily,
          code:
            el.querySelector(".devhub-editor-float-code") === null
              ? null
              : getComputedStyle(
                  el.querySelector(".devhub-editor-float-code") as Element,
                ).fontFamily,
        },
        anchor: shown?.anchor,
        area:
          shown === undefined
            ? c.chrome.now().page
            : floatArea(c.chrome.now().page, shown),
      };
    },
    /** Each window's place against what Monaco and the DOM drew. */
    geometry: () =>
      c.chrome.now().windows.map((one) => {
        const mounted = c.windows.mounted.get(one.window);
        const info = mounted?.editor.getLayoutInfo();
        return {
          window: one.window,
          frame: mounted === undefined ? null : rectIn(mounted.frame),
          host: mounted === undefined ? null : rectIn(mounted.host),
          /** The window's path line, over its editor. */
          path: rectIn(mounted?.frame.querySelector(".devhub-editor-path")),
          monaco: rectIn(mounted?.host.querySelector(".monaco-editor")),
          layout: info ? { width: info.width, height: info.height } : null,
        };
      }),
    session: () => ({
      windows: c.session.windows.size,
      tabs: c.places.tabs().tabs.length,
      currentTab: c.places.tabs().active,
    }),
    /** The file tree: open, whether it has the keys (the DOM's focus), its rows as drawn, the cursor's. */
    tree: () => {
      const pane = document.querySelector<HTMLElement>(".devhub-editor-tree");
      const view = options.tree.view();
      return {
        open: options.tree.open,
        // The keys are in its window (the tree is drawn over the window's
        // editor, whose input has them).
        focused:
          pane
            ?.closest(".devhub-editor-window")
            ?.contains(document.activeElement) === true && options.tree.focused,
        root: view.root,
        rows: [
          ...(pane?.querySelectorAll(".devhub-editor-tree-row") ?? []),
        ].map(
          (row) =>
            `${"  ".repeat(Number(row.getAttribute("aria-level") ?? 1) - 1)}${row.textContent ?? ""}`,
        ),
        cursor: view.rows[view.cursor]?.path,
        width: pane?.getBoundingClientRect().width ?? 0,
      };
    },
    treeRoot: (path: string) => {
      options.tree.changeRoot(path);
    },
    /** Every buffer's path, and whether it is listed and loaded (`:ls`). */
    bufferPaths: () =>
      [...c.session.buffers.values()].map((one) => ({
        path: one.file?.path,
        listed: one.listed,
        loaded: one.loaded,
      })),
    /** The current buffer's path, if it is a file's. */
    bufferPath: () => {
      const s = c.session;
      return s.buffers.get(
        (s.current === undefined ? undefined : s.windows.get(s.current))
          ?.buffer ?? 0,
      )?.file?.path;
    },
  };
  Object.assign(window, { devhubEditorProbe: probe });
}
