/**
 * What the Electron test (`test/editor/editor-under-electron.mjs`) reads and
 * drives: `window.devhubEditorProbe`. It changes the session only by its steps,
 * as a command would.
 */

import type { LayoutDirection } from "../../model/layoutPlaces";
import type { FloatSide } from "../core/languageFeatures";
import { later } from "../../model/later";
import type { CmdlineKind } from "../core/cmdline";
import type { ScrollPlace } from "../core/view";
import { isLargeModel } from "../monaco/options";
import { exCommandLine } from "../core/actions/cmdline";
import { machineFile } from "../../model/workspaceFile";
import { positionAtWantX } from "../core/change";
import { placesInOrder } from "../core/cursors";
import type { CursorPlaces, Pos } from "../core/types";
import { primaryOf, posEquals, caret } from "../core/types";
import { selectionsToPlaces } from "../monaco/buffer";
import { languageFacts } from "../monaco/languageConfig";
import { editorWorkersStarted, monaco } from "../monaco/load";
import { OWN_CARETS } from "../monaco/view";
import {
  bufferName,
  ok,
  isModified,
  currentWindowIfAny,
} from "../session/model";
import { openPath } from "../session/open";
import { nextTab } from "../session/treeTabs";
import { closeWindow, splitWindow, tabWindow } from "../session/windows";
import type { EditorController } from "./controller";
import { floatParts } from "./floatParts";
import { TREE_ELEMENT_CLASS, type FileTree } from "./fileTree/tree";
import type { Pickers } from "./picker/pickers";
import { featuresProbe } from "./probeFeatures";
import { floatArea } from "./pageFloat";
import { rectInPage } from "./pageChrome";
import { LINE_EDITOR, lineEditorIn } from "./lineEditor";

export interface ProbeOptions {
  readonly controller: EditorController;
  readonly tree: FileTree;
  readonly pickers: Pickers;
  readonly page: HTMLElement;
  readonly floats: HTMLElement;
  readonly errors: readonly string[];
  readonly cspViolations: readonly string[];
  readonly firstBackground: () => string | undefined;
  readonly background: () => string | undefined;
  /** The control for the no-leak test: Monaco with no listener in front. */
  readonly listen: (on: boolean) => void;
  /**
   * Until the returned release is called: a test types while a window's file is
   * being read.
   */
  readonly holdReads: () => () => void;
}

function sortedPlaces(
  positions: readonly (readonly [number, number])[],
): CursorPlaces {
  return placesInOrder(
    positions.map(([lineNumber, column]) => caret({ lineNumber, column })),
  );
}

const plain = (p: Pos) => [p.lineNumber, p.column];

export function installProbe(options: ProbeOptions): void {
  const { controller: c, page, floats } = options;
  let releaseReads: (() => void) | undefined;
  const m = () => c.current();
  const rectIn = (el: Element | null | undefined) =>
    el ? rectInPage(page, el) : null;
  /**
   * The keys after such a command are held meanwhile: a probe call that typed
   * one resolves once it has settled, as a person sees the window it made
   * before typing on.
   */
  const paneWaiting = () =>
    [...c.windows.mounted.values()].some(
      (one) => one.engine.waitingFor?.pane === true,
    );
  const paneSettled = async () => {
    while (paneWaiting()) await later(2);
  };
  const probe = {
    ...featuresProbe(c),
    value: () => m().model.getValue(),
    versionId: () => m().model.getVersionId(),
    /** The text itself is not read (the large-files bench). */
    size: () => ({
      lines: m().model.getLineCount(),
      length: m().model.getValueLength(),
      tooLargeForTokenization: isLargeModel(m().model),
    }),
    line: (n: number) => m().model.getLineContent(n),
    /** As the command line's text is typed. */
    previewLine: (kind: CmdlineKind, text: string) => {
      c.line.previewSearch(kind, text);
    },
    submitLine: (text: string) => {
      c.line.handleLine(text);
    },
    flushSave: () => {
      c.persistence.flushSave();
    },
    mode: () => m().engine.mode,
    message: () => m().engine.message?.text,
    error: () => {
      const said = m().engine.message;
      return said?.error === true
        ? { code: said.code, words: said.text }
        : undefined;
    },
    errors: () => [...options.errors],
    outsideChanges: () => c.texts.outsideChanges,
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
    /** [anchor line, anchor column, head line, head column], primary first. */
    selections: () =>
      (m().editor.getSelections() ?? []).map((s) => [
        s.selectionStartLineNumber,
        s.selectionStartColumn,
        s.positionLineNumber,
        s.positionColumn,
      ]),
    /** [head line, head column, anchor line, anchor column]. */
    cursors: () => ({
      cursors: m().engine.cursors.cursors.map((cur) => [
        ...plain(cur.head),
        ...plain(cur.anchor),
      ]),
      primary: m().engine.cursors.primary,
    }),
    /** In normal mode they are. */
    monacoHasEngineCarets: () => {
      const shown = selectionsToPlaces(m().editor.getSelections() ?? []);
      const set = m().engine.cursors;
      return (
        shown.primary === set.primary &&
        shown.cursors.length === set.cursors.length &&
        shown.cursors.every(
          (cur, i) =>
            posEquals(cur.head, set.cursors[i].head) &&
            posEquals(cur.anchor, cur.head),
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
    /** Lines and columns from 1, the first primary, as a click would put them. */
    setCursors: (positions: readonly (readonly [number, number])[]) => {
      const now = m();
      c.run(now, () => {
        now.engine.handleViewCursors(sortedPlaces(positions));
      });
    },
    /** Outside the engine, and not counted as a leak. */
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
    /** Straight to the view, whatever the mode. */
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
     * The controller is not told: something under the open line takes it from
     * it (`keepLine`'s line that no window can take again).
     */
    runUnderLine: (line: string) => {
      const now = m();
      c.run(now, () => {
        now.engine.handleLine(line);
      });
    },
    holdReads: () => {
      releaseReads?.();
      releaseReads = options.holdReads();
    },
    releaseReads: () => {
      releaseReads?.();
      releaseReads = undefined;
    },
    /** After the control let Monaco move them. */
    show: () => {
      m().view.showCursors(m().engine.cursors, m().engine.mode);
    },
    setLanguage: (id: string) => {
      monaco.editor.setModelLanguage(m().model, id);
    },
    modelOptions: (o: monaco.editor.ITextModelUpdateOptions) => {
      m().model.updateOptions(o);
    },
    editorOption: (name: keyof typeof monaco.editor.EditorOption) =>
      JSON.parse(
        JSON.stringify(
          m().editor.getOption(monaco.editor.EditorOption[name]) ?? null,
        ),
      ) as unknown,
    updateOptions: (o: monaco.editor.IEditorOptions) => {
      m().editor.updateOptions(o);
    },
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
    viewLineCount: () => m().view.viewLineCount(),
    viewLineRange: (v: number) => m().view.viewLineRange(v),
    modelToView: (l: number, col: number) =>
      m().view.modelToView({ lineNumber: l, column: col }),
    viewToModel: (v: number, col: number) =>
      m().view.viewToModel({ viewLine: v, column: col }),
    visibleViewLines: () => m().view.visibleViewLines(),
    folds: () => m().view.folding.regions(),
    language: () => languageFacts(m().model.getLanguageId()),
    xOf: (l: number, col: number) =>
      m().view.xOf({ lineNumber: l, column: col }),
    positionAtX: (v: number, x: number) => m().view.positionAtX(v, x),
    positionAtWantX: (l: number, x: number) => positionAtWantX(m().view, l, x),
    scrollToViewLine: (v: number, at: ScrollPlace) => {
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
    /** The worker answers under the CSP. */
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

    /** By the page's own input path. */
    key: (k: string) => {
      c.target.handleKey(k);
      return paneSettled();
    },
    /** After keys sent as input events. */
    paneSettled,
    /**
     * `keys` given one by one, `gap` ms apart (the first at once), and every
     * frame for `ms` sampled: the caret's row is the `.view-line` its middle is
     * in. `lastKey` is there because the gaps are timers, which a busy machine
     * runs late: what a key's scroll is timed from is when it came.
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
          const head = primaryOf(engine.cursors).head;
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
            // Inside the editor's box, on the text of `on`.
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
    currentFocused: () => m().editor.hasTextFocus(),
    /**
     * `:sp` (`above`), `:vs` (`left`). It settles, as the other steps here do,
     * once the tree has answered its pane command.
     */
    split: (side: LayoutDirection) => c.apply(splitWindow(c.session, { side })),
    close: () => c.apply(closeWindow(c.session, {})),
    tabNew: () => c.apply(tabWindow(c.session, { on: { kind: "new" } })),
    open: (path: string) =>
      c.apply(openPath(c.session, { file: machineFile(path) })),
    reloadFromDisk: () => {
      const win = c.session.windows.get(m().windowId);
      if (win)
        c.apply(
          ok(c.session, [{ type: "reloadBuffer", bufferId: win.bufferId }]),
        );
    },
    /**
     * The first 50 rows by their item keys, in order; how many the query keeps
     * is `count`.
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
    where: () => {
      const s = c.session;
      const win = s.windows.get(m().windowId);
      const entry = win && s.buffers.get(win.bufferId);
      return {
        path: entry?.file?.path,
        number: entry?.number,
        name: entry && bufferName(s, entry),
        kind: entry?.kind,
        readOnly: entry?.readOnly === true,
        windows: [...c.windows.mounted.keys()].length,
        cursor: plain(primaryOf(m().engine.cursors).head),
      };
    },
    ex: async (line: string) => {
      await paneSettled();
      c.act(exCommandLine);
      c.line.handleLine(line);
      await paneSettled();
    },
    buffer: () => {
      const win = c.session.windows.get(m().windowId);
      const entry = win && c.session.buffers.get(win.bufferId);
      return {
        path: entry?.file?.path,
        modified: entry && isModified(entry),
        conflict: entry?.conflict !== undefined,
      };
    },
    nextTab: () => c.apply(nextTab(c.session, c.places.tabs(), undefined)),
    windows: () =>
      c.chrome.now().windows.map((one) => {
        const mounted = c.windows.mounted.get(one.windowId);
        return {
          window: one.windowId,
          editor: mounted === undefined ? undefined : rectIn(mounted.host),
          current: one.current,
          status: one.status,
          value: mounted?.model.getValue(),
        };
      }),
    tabs: () => c.places.tabs(),
    cmdline: () => {
      // Drawn in the document's line layer (`lineLayer.ts`), not in the page.
      const lineRoot = document.querySelector(`.${LINE_EDITOR}`);
      const line = lineRoot === null ? undefined : lineEditorIn(lineRoot);
      return {
        awaited: c.chrome.now().awaited ?? null,
        value: line?.text ?? null,
        caret: line?.caret ?? null,
        focused: line?.focused ?? false,
        mode: line?.mode ?? null,
        note:
          document.querySelector(".devhub-editor-cmdline-note")?.textContent ??
          null,
        count:
          document.querySelector(".devhub-editor-cmdline-count")?.textContent ??
          null,
        none:
          document
            .querySelector(".devhub-editor-cmdline-count")
            ?.hasAttribute("data-none") ?? false,
        float:
          floats.querySelector(".devhub-editor-float")?.textContent?.trim() ??
          null,
      };
    },
    /** `K`'s seam; it opens unfocused. */
    openFloat: (
      lineNumber: number,
      column: number,
      markdown: string,
      prefer?: FloatSide,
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
    float: () => {
      const el = floats.querySelector<HTMLElement>(".devhub-editor-float");
      if (!el) return null;
      const shown = c.chrome.now().float;
      return {
        rect: rectIn(el),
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
        const mounted = c.windows.mounted.get(one.windowId);
        const info = mounted?.editor.getLayoutInfo();
        return {
          window: one.windowId,
          frame: mounted === undefined ? null : rectIn(mounted.frame),
          host: mounted === undefined ? null : rectIn(mounted.host),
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
    tree: () => {
      const pane = document.querySelector<HTMLElement>(
        `.${TREE_ELEMENT_CLASS}`,
      );
      const view = options.tree.view();
      return {
        open: options.tree.open,
        // The keys are in its window: the tree is drawn over the window's
        // editor, whose input has them.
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
    bufferPaths: () =>
      [...c.session.buffers.values()].map((one) => ({
        path: one.file?.path,
        listed: one.listed,
        loaded: one.loaded,
      })),
    bufferPath: () => {
      const s = c.session;
      return s.buffers.get(currentWindowIfAny(s)?.bufferId ?? 0)?.file?.path;
    },
  };
  Object.assign(window, { devhubEditorProbe: probe });
}
