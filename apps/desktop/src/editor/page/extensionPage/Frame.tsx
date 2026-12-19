/**
 * A `frame` node (`docs/editor-extensions.md`, "Web frames"): the
 * extension's web content in a sandboxed iframe (`allow-scripts` and
 * `allow-same-origin`: the origin is its token's own, never this page's; no
 * permission, no referrer), loading
 * `devhub-frame://<token>/<entry>` once its token is registered with main
 * (`main/shell/framesProtocol.ts`), which asks this page's surface for each
 * file and serves it under the frame's own policy.
 *
 * The frame script DevHub puts first in its HTML talks to this view by
 * `postMessage`, and only a message from this iframe's own window is
 * heard: `message` (`devhub.post`, to the part's `onMessage`), `ready` (the
 * document loaded: the part's `frame.post`s waiting are sent), `entered`
 * (it took the focus: its region is the page's current one), `leave`
 * (`<Esc><Esc>`), `pointer` (where the pointer moved in it, which the
 * window does not hear: said as a move over the iframe) and `error` (what the frame's
 * scripts threw or rejected and did not handle, with its stack). A file that
 * could not be had is said as the page's notice, never left blank; so is
 * each unhandled error, in order (the first is most often the cause), one
 * that comes again counted, until the person dismisses them.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  FrameNode,
  Json,
} from "../../../../../../packages/extension-api/devhub";
import type { ExtensionPage } from "./surface";
import { usePageNotices } from "../../../shell/pageNotices/registry";

/** The scheme main serves frames on (`FRAME_SCHEME`). */
const FRAME_SCHEME = "devhub-frame";

interface FrameScriptMessage {
  readonly kind?: unknown;
  readonly message?: unknown;
  readonly key?: unknown;
  readonly text?: unknown;
  readonly x?: unknown;
  readonly y?: unknown;
}

/** An error the frame's scripts left unhandled, and how often it came. */
interface Thrown {
  readonly text: string;
  readonly times: number;
}

function entryOf(node: FrameNode): string {
  const path = "page" in node.source ? node.source.page : node.source.path;
  return path.split("/").map(encodeURIComponent).join("/");
}

export function FrameView({
  page,
  region,
  node,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: FrameNode;
}) {
  const [token, setToken] = useState<string | undefined>();
  const [refused, setRefused] = useState<string | undefined>();
  const [thrown, setThrown] = useState<readonly Thrown[]>([]);
  const iframe = useRef<HTMLIFrameElement | null>(null);
  const source = JSON.stringify(node.source);
  const failure = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => (token === undefined ? undefined : page.frameFailure(token)),
  );

  useEffect(() => {
    let live = true;
    let made: string | undefined;
    page.openFrame(JSON.parse(source) as FrameNode["source"]).then(
      (one) => {
        made = one;
        if (live) setToken(one);
        else page.closeFrame(one);
      },
      (error: unknown) => {
        if (live)
          setRefused(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      live = false;
      if (made !== undefined) page.closeFrame(made);
      setToken(undefined);
    };
  }, [page, source]);

  useEffect(() => {
    if (token === undefined) return;
    const waiting: Json[] = [];
    let ready = false;
    // Only to the frame's own document: if it ever held another, that
    // document hears nothing meant for the extension.
    const origin = `${FRAME_SCHEME}://${token}`;
    const send = (message: Json): void => {
      iframe.current?.contentWindow?.postMessage(
        { devhubFrame: { kind: "message", message } },
        origin,
      );
    };
    const detach = page.attachFrame(region, {
      id: node.id,
      enter: () => {
        // The element, then its document: the keys go into it.
        iframe.current?.focus();
        iframe.current?.contentWindow?.focus();
      },
      post: (message) => {
        if (ready) send(message);
        else waiting.push(message);
      },
    });
    const listener = (event: MessageEvent): void => {
      const own = iframe.current?.contentWindow;
      if (own === undefined || own === null || event.source !== own) return;
      const data = (event.data as { devhubFrame?: FrameScriptMessage } | null)
        ?.devhubFrame;
      if (data === undefined) return;
      if (data.kind === "ready") {
        ready = true;
        for (const message of waiting.splice(0)) send(message);
      } else if (data.kind === "message") {
        page.frameMessage(node.id, (data.message ?? null) as Json);
      } else if (data.kind === "entered") {
        page.clickView(region);
      } else if (data.kind === "leave") {
        page.leaveFrame(region);
      } else if (data.kind === "pointer") {
        // The window hears no pointer over a frame: where it is in the
        // frame is said as a move over the frame's element, so what reads
        // the window's pointer (a pane's handle, `PaneApp.tsx`) reads it
        // here too.
        const box = iframe.current?.getBoundingClientRect();
        if (box !== undefined)
          iframe.current?.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              clientX: box.left + Number(data.x),
              clientY: box.top + Number(data.y),
            }),
          );
      } else if (data.kind === "error") {
        const text = String(data.text);
        setThrown((before) =>
          before.some((one) => one.text === text)
            ? before.map((one) =>
                one.text === text ? { text, times: one.times + 1 } : one,
              )
            : [...before, { text, times: 1 }],
        );
      }
    };
    window.addEventListener("message", listener);
    return () => {
      detach();
      window.removeEventListener("message", listener);
      setThrown([]);
    };
  }, [page, token, region, node.id]);

  const said = refused ?? failure;
  // What went wrong with this frame is the page's notice (`usePageNotices`):
  // a file that could not be had, never a blank frame; each unhandled
  // error, in order (the first is most often the cause), one that comes
  // again counted, until the person dismisses them.
  usePageNotices(`frame:${region}:${node.id}`, [
    ...(said === undefined
      ? []
      : [
          {
            key: `frame-files:${region}:${node.id}`,
            level: "error" as const,
            summary: "このフレームのファイルを読み取れませんでした。",
            detail: said,
          },
        ]),
    ...(thrown.length === 0
      ? []
      : [
          {
            key: `frame-thrown:${region}:${node.id}`,
            level: "error" as const,
            summary: "このフレームのスクリプトが失敗し、処理されませんでした。",
            detail: thrown
              .map((one) =>
                one.times === 1
                  ? one.text
                  : `(${String(one.times)} 回) ${one.text}`,
              )
              .join("\n"),
            close: () => {
              setThrown([]);
            },
          },
        ]),
  ]);
  return (
    <div className="devhub-extension-page-frame" data-frame={node.id}>
      {token === undefined ? null : (
        <iframe
          ref={iframe}
          title={node.id}
          sandbox="allow-scripts allow-same-origin"
          allow=""
          referrerPolicy="no-referrer"
          src={`${FRAME_SCHEME}://${token}/${entryOf(node)}`}
        />
      )}
    </div>
  );
}
