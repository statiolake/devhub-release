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

import { markdownActions } from "../markdownActions";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type { FileRange } from "../../../ipc/conversation";
import type { EmbedFileWire } from "../../../ipc/embeds";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
  type ConversationActions,
} from "../../../shell/conversation/ConversationContext";
import { MarkdownDocument } from "../../../shell/conversation/Markdown";
import { RemotePictures } from "../../../shell/conversation/RemotePicture";
import {
  PathLinks,
  PathLinksProvider,
} from "../../../shell/conversation/pathLinks";
import { DocumentFind } from "../../../shell/conversation/documentFind";
import { FindBar } from "../../../shell/find/FindBar";
import type { FindHears } from "../../../shell/find/engine";
import { useFind } from "../../../shell/find/useFind";
import { Lingers } from "../../../shell/motion";
import "../../../shell/conversation/conversation.css";
import type { BufferNumber, WindowId } from "../../session/model";
import type { EditorController } from "../controller";
import { Unread } from "../UnreadWindows";
import type {
  PreviewWindowsModel,
  PreviewSource,
  PreviewUnread,
} from "./preview";
import { SETTLED_MS } from "../../../model/hand";
import { isAbsoluteOrBelowHome } from "../../../model/homePath";

/** How long the text rests before it is drawn again. */
export const PREVIEW_DEBOUNCE_MS = SETTLED_MS;

/** What the preview asks of the page's main. */
export interface PreviewWindowPorts {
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
  return !isAbsoluteOrBelowHome(path);
}

function previewActions(
  ports: PreviewWindowPorts,
  preview: PreviewWindowsModel,
  /** The preview buffer the window shows. */
  shown: BufferNumber,
): ConversationActions {
  return {
    ...markdownActions(ports, "the preview"),
    openLink: ports.openLink,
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
  current,
  focus,
}: {
  readonly preview: PreviewWindowsModel;
  /** The window it is drawn in, and the preview buffer that window shows. */
  readonly window: WindowId;
  readonly buffer: BufferNumber;
  readonly source: PreviewSource | undefined;
  readonly ports: PreviewWindowPorts;
  /** Its window is the current one: what is found is found in it. */
  readonly current: boolean;
  /** The Editor's keyboard, back from the find bar. */
  readonly focus: () => void;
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
  const find = useFind({
    element: scroller,
    shown: current && source !== undefined,
    focus,
  });
  const { finding, act } = find;
  useEffect(() => {
    preview.finds.set(window, act);
    return () => {
      if (preview.finds.get(window) === act) preview.finds.delete(window);
    };
  }, [preview, window, act]);
  const startFind = useCallback(
    (hears: FindHears) =>
      body.current === null || scroller.current === null
        ? undefined
        : new DocumentFind(body.current, scroller.current, hears, "view"),
    [],
  );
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
  const drawn = (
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
              <RemotePictures>
                <div className="devhub-editor-preview-name">{source.name}</div>
                <div
                  className="conversation-markdown devhub-editor-preview-body"
                  ref={body}
                >
                  <MarkdownDocument
                    source={text}
                    settled
                    sourceLines
                    until="wait"
                  />
                </div>
              </RemotePictures>
            </AgentCwdProvider>
          </PathLinksProvider>
        </ConversationActionsProvider>
      )}
    </div>
  );
  return (
    <>
      {drawn}
      <Lingers>
        {finding ? (
          <FindBar
            ref={find.bar}
            start={startFind}
            scope={{ key: String(buffer), name: "プレビューを検索中" }}
            revision={text}
            onClose={find.close}
          />
        ) : null}
      </Lingers>
    </>
  );
}

/** The preview, or what stands for the file it draws while that has no text: never an empty page. */
function PreviewPane({
  controller,
  source,
  ...rest
}: Omit<Parameters<typeof PreviewView>[0], "source" | "focus"> & {
  readonly controller: EditorController;
  readonly source: PreviewSource | PreviewUnread | undefined;
}) {
  const focus = useCallback(() => {
    controller.focus();
  }, [controller]);
  if (source === undefined || !("unread" in source))
    return <PreviewView source={source} focus={focus} {...rest} />;
  return (
    <Unread
      key={source.unread}
      controller={controller}
      window={rest.window}
      buffer={source.unread}
    />
  );
}

export function PreviewWindows({
  controller,
  preview,
  ports,
}: {
  readonly controller: EditorController;
  readonly preview: PreviewWindowsModel;
  readonly ports: PreviewWindowPorts;
}) {
  // The controller's changes: which windows, which buffer, the cursor.
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
  const session = controller.session;
  const isPreview = (buffer: BufferNumber) =>
    session.buffers.get(buffer)?.kind === "preview";
  return (
    <>
      {[...controller.windows.mounted.values()].flatMap((m) =>
        !isPreview(m.buffer)
          ? []
          : [
              createPortal(
                <div
                  onPointerDown={() => {
                    controller.goToWindowOf(m.window);
                  }}
                >
                  <PreviewPane
                    controller={controller}
                    preview={preview}
                    window={m.window}
                    buffer={m.buffer}
                    source={preview.source(m.buffer)}
                    ports={ports}
                    current={session.current === m.window}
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
