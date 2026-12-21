/**
 * The Markdown preview drawn (`docs/editor.md` "Markdown preview"): each
 * window drawn (`Mounted`) that shows the `preview` buffer has the
 * Markdown it follows (`preview.ts`) over its Monaco, in the window's own
 * element (a portal).
 *
 * Drawn by the conversation's renderer (`MarkdownDocument`: GitHub's
 * Markdown, KaTeX, Mermaid and the other fence previews, code coloured),
 * from the buffer's text as it is, saved or not: again a moment after the
 * text stops changing (`PREVIEW_DEBOUNCE_MS`). Raw HTML is not drawn
 * (`skipHtml`), a link's unknown scheme is emptied, and the page's CSP
 * runs no script but its own, so nothing in the document runs.
 *
 * A link opens as one clicked in this Workspace's Editor does
 * (`openEditorLink`); a relative link or picture is looked for in the
 * file's folder on the Workspace's machine, a file opens in the window of
 * the buffer drawn, a picture is read from there. Pictures from the web
 * are not fetched (the page may not, and opening a file is not a request
 * to fetch what it names). The drawing scrolls with the cursor: the block
 * its line is in is brought into sight when the line changes or the text is
 * drawn again.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { EmbedFileWire, FileRange } from "../../../ipc/conversation";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
  type ConversationActions,
} from "../../../shell/conversation/ConversationContext";
import {
  MarkdownDocument,
  RemoteImagesContext,
} from "../../../shell/conversation/Markdown";
import {
  PathLinks,
  PathLinksProvider,
} from "../../../shell/conversation/pathLinks";
import "../../../shell/conversation/conversation.css";
import type { BufferNumber, WindowId } from "../../session/model";
import type { EditorController } from "../controller";
import type { MarkdownPreview, PreviewSource } from "./preview";

/** How long the text rests before it is drawn again. */
export const PREVIEW_DEBOUNCE_MS = 150;

/** What the preview asks of the page's main. */
export interface PreviewPorts {
  readonly writeClipboard: (text: string) => Promise<void>;
  /** A link out, as one clicked in this Workspace's Editor (`openEditorLink`). */
  readonly openLink: (url: string) => Promise<void>;
  /** Which of `paths` name a file on the Workspace's machine, relative to `cwd`. */
  readonly resolvePaths: (
    cwd: string,
    paths: readonly string[],
  ) => Promise<readonly (string | null)[]>;
  readonly readEmbedFile: (path: string) => Promise<EmbedFileWire | null>;
  readonly embedSignature: (path: string) => Promise<string | null>;
  readonly reportFailure: (error: unknown) => void;
}

function isRelative(path: string): boolean {
  return !path.startsWith("/") && !path.startsWith("~/");
}

function previewActions(
  ports: PreviewPorts,
  preview: MarkdownPreview,
  /** The preview buffer the window shows. */
  shown: BufferNumber,
): ConversationActions {
  const refuse = (what: string) => () =>
    Promise.reject(new Error(`${what} is not available in the preview`));
  const none = refuse("this");
  return {
    writeClipboard: ports.writeClipboard,
    copyText: ports.writeClipboard,
    writeClipboardImage: refuse("画像のコピー"),
    writeClipboardRich: refuse("リッチテキストのコピー"),
    saveSlidesPdf: refuse("スライドの保存"),
    saveSlideImages: refuse("スライドの保存"),
    // The Editor page has no native menu: a right-click is dismissed.
    showContextMenu: () => Promise.resolve(undefined),
    openLink: ports.openLink,
    send: none,
    startEditingPending: none,
    editPending: none,
    stopEditingPending: none,
    removePending: none,
    sendPendingNow: none,
    instruct: none,
    rewind: none,
    cancelLimitResume: none,
    interrupt: none,
    stopTask: none,
    goal: none,
    runInBackground: none,
    answer: none,
    setSetting: none,
    cliDefaults: () => Promise.resolve(undefined),
    setCliDefault: none,
    profileChoices: () => Promise.resolve([]),
    switchProfile: none,
    openResume: () => undefined,
    openMcp: () => undefined,
    restart: none,
    saveDraft: () => Promise.resolve(),
    // A relative path with no folder (a container file's) names nothing.
    resolvePaths: async (cwd, paths) => {
      const asked = paths.filter((p) => cwd !== undefined || !isRelative(p));
      const found =
        asked.length === 0 ? [] : await ports.resolvePaths(cwd ?? "/", asked);
      let at = 0;
      return paths.map((p) =>
        cwd !== undefined || !isRelative(p) ? (found[at++] ?? null) : null,
      );
    },
    readEmbedFile: ports.readEmbedFile,
    embedSignature: ports.embedSignature,
    openFile: (path: string, range: FileRange | undefined) => {
      preview.open(
        shown,
        path,
        range === undefined
          ? undefined
          : range.kind === "line"
            ? { lineNumber: range.line, column: range.column }
            : { lineNumber: range.from, column: 1 },
      );
      return Promise.resolve();
    },
    reportFailure: ports.reportFailure,
  } satisfies ConversationActions;
}

/** `model`'s text, drawn again once it has rested `PREVIEW_DEBOUNCE_MS`. */
function useRestedText(source: PreviewSource | undefined): string {
  const model = source?.model;
  const [text, setText] = useState(() => model?.getValue() ?? "");
  useEffect(() => {
    if (model === undefined) {
      setText("");
      return;
    }
    setText(model.getValue());
    let timer: number | undefined;
    const listener = model.onDidChangeContent(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!model.isDisposed()) setText(model.getValue());
      }, PREVIEW_DEBOUNCE_MS);
    });
    return () => {
      window.clearTimeout(timer);
      listener.dispose();
    };
  }, [model]);
  return text;
}

/**
 * The block of the drawing that starts at `line` or is the last to start
 * before it (`data-source-line`).
 */
function blockAt(body: HTMLElement, line: number): HTMLElement | undefined {
  let best: { el: HTMLElement; line: number } | undefined;
  for (const el of body.querySelectorAll<HTMLElement>("[data-source-line]")) {
    const at = Number(el.dataset.sourceLine);
    if (at <= line && (best === undefined || at >= best.line))
      best = { el, line: at };
  }
  return best?.el;
}

function PreviewView({
  preview,
  window,
  buffer: shown,
  source,
  ports,
}: {
  readonly preview: MarkdownPreview;
  /** The window it is drawn in, and the preview buffer that window shows. */
  readonly window: WindowId;
  readonly buffer: BufferNumber;
  readonly source: PreviewSource | undefined;
  readonly ports: PreviewPorts;
}) {
  const text = useRestedText(source);
  const actions = useMemo(
    () => previewActions(ports, preview, shown),
    [ports, preview, shown],
  );
  const links = useMemo(
    () => new PathLinks(actions.resolvePaths, actions.reportFailure),
    [actions],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current ?? undefined;
    if (el === undefined) return undefined;
    preview.scrollers.set(window, el);
    return () => {
      if (preview.scrollers.get(window) === el)
        preview.scrollers.delete(window);
    };
  }, [preview, window]);
  // Follow the cursor: when its line (or the buffer) changes, or the text
  // is drawn again (it may have moved, and a line typed is drawn after the
  // cursor got there), the block it is in comes into sight, a third of the
  // way down. Scrolling the drawing alone is left as it is.
  const line = source?.line;
  const buffer = source?.buffer;
  const followed = useRef<{ key: string; text: string } | undefined>(undefined);
  useEffect(() => {
    const el = scroller.current;
    const inner = body.current;
    if (el === null || inner === null || line === undefined) return;
    const key = `${String(buffer)}:${String(line)}`;
    const was = followed.current;
    if (was?.key === key && was.text === text) return;
    followed.current = { key, text };
    const block = blockAt(inner, line);
    if (block === undefined) {
      el.scrollTop = 0;
      return;
    }
    const top =
      block.getBoundingClientRect().top -
      el.getBoundingClientRect().top +
      el.scrollTop;
    el.scrollTop = Math.max(0, top - el.clientHeight / 3);
  }, [buffer, line, text]);
  return (
    <div className="devhub-editor-preview" ref={scroller}>
      {source === undefined ? (
        <div className="devhub-editor-preview-empty">
          プレビューする Markdown
          バッファがありません。このタブページのウインドウで Markdown
          ファイルを開いてください。
        </div>
      ) : (
        <ConversationActionsProvider value={actions}>
          <PathLinksProvider value={links}>
            <AgentCwdProvider value={source.folder}>
              <RemoteImagesContext.Provider value={false}>
                <div className="devhub-editor-preview-name">{source.name}</div>
                <div
                  className="conversation-markdown devhub-editor-preview-body"
                  ref={body}
                >
                  <MarkdownDocument source={text} settled sourceLines />
                </div>
              </RemoteImagesContext.Provider>
            </AgentCwdProvider>
          </PathLinksProvider>
        </ConversationActionsProvider>
      )}
    </div>
  );
}

export function PreviewWindows({
  controller,
  preview,
  ports,
}: {
  readonly controller: EditorController;
  readonly preview: MarkdownPreview;
  readonly ports: PreviewPorts;
}) {
  // The controller's changes: which windows, which buffer, the cursor.
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome(),
  );
  const session = controller.session;
  const isPreview = (buffer: BufferNumber) =>
    session.buffers.get(buffer)?.kind === "preview";
  return (
    <>
      {[...controller.mountedWindows().values()].flatMap((m) =>
        !isPreview(m.buffer)
          ? []
          : [
              createPortal(
                <div
                  onPointerDown={() => {
                    controller.goToWindowOf(m.window);
                  }}
                >
                  <PreviewView
                    preview={preview}
                    window={m.window}
                    buffer={m.buffer}
                    source={preview.source(m.buffer)}
                    ports={ports}
                  />
                </div>,
                m.host,
                `preview-${String(m.window)}`,
              ),
            ],
      )}
    </>
  );
}
