/**
 * The Markdown preview drawn over the Monaco of each window that shows a
 * `preview` buffer (`docs/editor.md` "Markdown preview"); `preview.ts` says
 * what it draws.
 */

import type { FloatPorts } from "../Float";
import type { FilePlace } from "../../../model/editorFileAt";
import type { BufferId } from "../../core/types";
import { InWindow, OverWindows } from "../OverWindows";
import { markdownActions } from "../markdownActions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
  type ConversationActions,
} from "../../../shell/conversation/ConversationContext";
import { MarkdownDocument } from "../../../shell/conversation/Markdown";
import { SOURCE_LINE_ATTRIBUTE } from "../../../shell/conversation/render/markdownHast";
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
import type { PageId } from "../../../model/ids";
import type { EditorController, EditorPagePorts } from "../controller";
import { Unread } from "../UnreadWindows";
import type {
  PreviewWindowsModel,
  PreviewSource,
  DrawnSource,
} from "./preview";
import { SETTLED_MS } from "../../../model/hand";
import { isAbsoluteOrBelowHome } from "../../../model/homePath";
import type { EditorBridge } from "../../../ipc/contract";

export const PREVIEW_DEBOUNCE_MS = SETTLED_MS;

export interface PreviewWindowPorts
  extends FloatPorts,
    Pick<EditorPagePorts, "openLink">,
    Pick<ConversationActions, "readEmbedFile" | "embedSignature"> {
  /** Which of `paths` name a file on the Workspace's machine, relative to `cwd`. */
  readonly resolvePaths: EditorBridge["resolveEditorPaths"];
}

function previewActions(
  ports: PreviewWindowPorts,
  preview: PreviewWindowsModel,
  shown: BufferId,
): ConversationActions {
  return {
    ...markdownActions(ports, "プレビュー"),
    openLink: ports.openLink,
    // A relative path with no folder (a container file's) names nothing.
    resolvePaths: async (cwd, paths) => {
      const names = (p: string) =>
        cwd !== undefined || isAbsoluteOrBelowHome(p);
      const asked = paths.filter(names);
      const found =
        asked.length === 0 ? [] : await ports.resolvePaths(cwd ?? "/", asked);
      let at = 0;
      return paths.map((p) => (names(p) ? (found[at++] ?? null) : null));
    },
    readEmbedFile: ports.readEmbedFile,
    embedSignature: ports.embedSignature,
    openFile: (path: string, range: FilePlace | undefined) => {
      preview.open(
        shown,
        path,
        range === undefined
          ? undefined
          : { lineNumber: range.line, column: range.column },
      );
      return Promise.resolve();
    },
  } satisfies ConversationActions;
}

function useRestedText(source: DrawnSource | undefined): string {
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

/** The last block of the drawing that starts at `line` or before it. */
function blockAt(body: HTMLElement, line: number): HTMLElement | undefined {
  let best: { el: HTMLElement; line: number } | undefined;
  for (const el of body.querySelectorAll<HTMLElement>(
    `[${SOURCE_LINE_ATTRIBUTE}]`,
  )) {
    const at = Number(el.getAttribute(SOURCE_LINE_ATTRIBUTE));
    if (at <= line && (best === undefined || at >= best.line))
      best = { el, line: at };
  }
  return best?.el;
}

function PreviewView({
  preview,
  windowId: window,
  bufferId: shown,
  source,
  ports,
  current,
  focus,
}: {
  readonly preview: PreviewWindowsModel;
  readonly windowId: PageId;
  readonly bufferId: BufferId;
  readonly source: DrawnSource | undefined;
  readonly ports: PreviewWindowPorts;
  /** What is found is found in the current window's preview. */
  readonly current: boolean;
  /** Gives the Editor the keys back from the find bar. */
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
  // The drawn text counts too: the block may have moved, and a line typed is
  // drawn after the cursor got there. Scrolling the drawing alone is left as it
  // is.
  const line = source?.line;
  const buffer = source?.bufferId;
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
          プレビューする Markdown バッファがありません。このタブページのペーンで
          Markdown ファイルを開いてください。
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

/**
 * The preview, or what stands for the file it draws while that has no text:
 * never an empty page.
 */
function PreviewPane({
  controller,
  source,
  ...rest
}: Omit<Parameters<typeof PreviewView>[0], "source" | "focus"> & {
  readonly controller: EditorController;
  readonly source: PreviewSource | undefined;
}) {
  const focus = useCallback(() => {
    controller.focus();
  }, [controller]);
  if (source?.kind !== "unread")
    return <PreviewView source={source} focus={focus} {...rest} />;
  return (
    <Unread
      key={source.bufferId}
      controller={controller}
      windowId={rest.windowId}
      bufferId={source.bufferId}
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
  return (
    <OverWindows controller={controller}>
      {(m) =>
        preview.isPreview(m.bufferId) ? (
          <InWindow controller={controller} windowId={m.windowId}>
            <PreviewPane
              controller={controller}
              preview={preview}
              windowId={m.windowId}
              bufferId={m.bufferId}
              source={preview.source(m.bufferId)}
              ports={ports}
              current={controller.session.current === m.windowId}
            />
          </InWindow>
        ) : null
      }
    </OverWindows>
  );
}
