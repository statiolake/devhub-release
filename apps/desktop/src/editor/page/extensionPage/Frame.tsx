/**
 * A `frame` node (XT14, `docs/editor-extensions.md`, "Web frames"): the
 * extension's web content in a sandboxed iframe (`allow-scripts` alone, so
 * an opaque origin; no permission, no referrer), loading
 * `devhub-frame://<token>/<entry>` once its token is registered with main
 * (`main/shell/framesProtocol.ts`), which asks this page's surface for each
 * file and serves it under the frame's own policy.
 *
 * The frame script DevHub puts first in its HTML talks to this view by
 * `postMessage`, and only a message from this iframe's own window is
 * heard: `message` (`devhub.post`, to the part's `onMessage`), `ready` (the
 * document loaded: the part's `frame.post`s waiting are sent), `entered`
 * (it took the focus: its region is the page's current one) and `leave`
 * (`<Esc><Esc>`, or `<C-w>` for the page). A file that could not be had is
 * said over the frame, never left blank.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  FrameNode,
  Json,
} from "../../../../../../packages/extension-api/devhub";
import type { ExtensionPage } from "./surface";

/** The scheme main serves frames on (`FRAME_SCHEME`). */
const FRAME_SCHEME = "devhub-frame";

interface FrameScriptMessage {
  readonly kind?: unknown;
  readonly message?: unknown;
  readonly key?: unknown;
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
    const send = (message: Json): void => {
      iframe.current?.contentWindow?.postMessage(
        { devhubFrame: { kind: "message", message } },
        "*",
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
        page.leaveFrame(region, data.key === "<C-w>" ? "<C-w>" : undefined);
      }
    };
    window.addEventListener("message", listener);
    return () => {
      detach();
      window.removeEventListener("message", listener);
    };
  }, [page, token, region, node.id]);

  const said = refused ?? failure;
  return (
    <div className="devhub-extension-page-frame" data-frame={node.id}>
      {said === undefined ? null : (
        <div
          className="devhub-extension-page-status"
          data-kind="failed"
          role="alert"
        >
          A file of this frame could not be read: {said}
        </div>
      )}
      {token === undefined ? null : (
        <iframe
          ref={iframe}
          title={node.id}
          sandbox="allow-scripts"
          allow=""
          referrerPolicy="no-referrer"
          src={`${FRAME_SCHEME}://${token}/${entryOf(node)}`}
        />
      )}
    </div>
  );
}
