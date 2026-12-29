/**
 * A `frame` node (`docs/extensions.md`, "Web frames"): the
 * extension's web content in a sandboxed iframe (`allow-scripts`,
 * `allow-same-origin`: the origin is its token's own, never this page's;
 * `allow-forms`: a form's `submit` reaches the frame's own script, and the
 * frame's policy, `form-action 'none'`, sends it nowhere; no
 * permission, no referrer), loading
 * `devhub-frame://<token>/<entry>` once its token is registered with main
 * (`main/shell/framesProtocol.ts`), which asks this page's surface for each
 * file and serves it under the frame's own policy.
 *
 * The frame script DevHub puts first in its HTML talks to this view by
 * `postMessage`, and only a message from this iframe's own window is
 * heard: `message` (`devhub.post`, to the part's `onMessage`), `ready` (the
 * document loaded: the part's `frame.post`s waiting are sent, and the keys
 * go into it if they were placed on its page), `entered`
 * (it took the focus: its region is the page's current one, or, off screen,
 * the keys go back) and `exited`
 * (it lost it), of which the window is told either way, as it hears no move
 * of the focus between frames (`frameFocused`), `leave`
 * (`<Esc><Esc>`), `pointer` (where the pointer moved in it, which the
 * window does not hear: said as a move over the iframe) and `error` (what the frame's
 * scripts threw or rejected and did not handle, with its stack). This view
 * tells it the theme: what this page's root is told of the appearance
 * (`APPEARANCE_PROPERTIES`), before its document loads and at each change, so
 * the frame changes its colours with everything around it; and whether the
 * page is on screen (`shown`), which its document says as any page's does
 * (`document.hidden`, `visibilitychange`). A file that
 * could not be had is said as the page's notice, never left blank; so is
 * each unhandled error, in order (the first is most often the cause), one
 * that comes again counted, until the person dismisses them.
 */

import { cssZoom } from "../../../shell/cssZoom";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { APPEARANCE_PROPERTIES, frameProperties } from "../../../model/palette";
import { frameOrigin, type FrameTheme } from "../../../ipc/webFrames";
import { observeColorScheme } from "../../../shell/appearance";
import { failureWords } from "../../../shell/failure";
import type {
  FrameNode,
  Json,
} from "../../../../../../packages/extension-api/devhub";
import type { ExtensionPage } from "./surface";
import { usePageNotices } from "../../../shell/pageNotices/registry";
import {
  frameFocused,
  keysBack,
  mayTakeFocus,
  placedRegion,
} from "../../../shell/window/keyboard";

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

/** What this page's root is told of the appearance now, as a frame has it. */
function themeNow(): FrameTheme {
  const style = getComputedStyle(document.documentElement);
  return frameProperties(
    APPEARANCE_PROPERTIES.map(
      (name) => [name, style.getPropertyValue(name).trim()] as const,
    ).filter(([, value]) => value !== ""),
  );
}

function entryOf(node: FrameNode): string {
  const path = "page" in node.source ? node.source.page : node.source.path;
  return path.split("/").map(encodeURIComponent).join("/");
}

export function FrameView({
  page,
  region,
  node,
  current,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: FrameNode;
  /** Its region is the page's current one: the keys the page is given are its. */
  readonly current: boolean;
}) {
  const [token, setToken] = useState<string | undefined>();
  const [refused, setRefused] = useState<string | undefined>();
  const [thrown, setThrown] = useState<readonly Thrown[]>([]);
  /** Its document is loaded: it can take a key. */
  const [loaded, setLoaded] = useState(false);
  const iframe = useRef<HTMLIFrameElement | null>(null);
  const source = JSON.stringify(node.source);
  const failure = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => (token === undefined ? undefined : page.frameFailure(token)),
  );

  useEffect(() => {
    let live = true;
    let made: string | undefined;
    page.openFrame(JSON.parse(source) as FrameNode["source"], themeNow()).then(
      (one) => {
        made = one;
        if (live) setToken(one);
        else page.closeFrame(one);
      },
      (error: unknown) => {
        if (live) setRefused(failureWords(error));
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
    const origin = frameOrigin(token);
    const tell = (devhubFrame: Json): void => {
      iframe.current?.contentWindow?.postMessage({ devhubFrame }, origin);
    };
    const send = (message: Json): void => {
      tell({ kind: "message", message });
    };
    let told = "";
    const theme = (): void => {
      const properties = themeNow();
      const now = JSON.stringify(properties);
      if (!ready || now === told) return;
      told = now;
      tell({ kind: "theme", properties });
    };
    const unobserve = observeColorScheme(theme);
    // A document starts shown, as its page is when it loads it.
    let toldShown = true;
    const shown = (): void => {
      if (!ready || page.shown === toldShown) return;
      toldShown = page.shown;
      tell({ kind: "shown", shown: toldShown });
    };
    const unsubscribe = page.subscribe(shown);
    const enter = (): void => {
      // The element, then its document: the keys go into it.
      iframe.current?.focus();
      iframe.current?.contentWindow?.focus();
    };
    const detach = page.attachFrame(region, {
      id: node.id,
      enter,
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
        // Its document has the theme its token was registered with.
        told = "";
        theme();
        toldShown = true;
        shown();
        for (const message of waiting.splice(0)) send(message);
        setLoaded(true);
        // The keyboard was placed on the page before its frame could take
        // a key. (Never on a status item's card, whose Escape is the
        // card's: a frame that took the keys by itself would keep it.)
        const own = iframe.current;
        if (
          own !== null &&
          page.state.region === region &&
          placedRegion()?.contains(own) === true &&
          mayTakeFocus(own)
        )
          enter();
      } else if (data.kind === "message") {
        page.frameMessage(node.id, (data.message ?? null) as Json);
      } else if (data.kind === "entered") {
        if (iframe.current !== null && keysBack(iframe.current)) return;
        page.clickView(region);
        frameFocused();
      } else if (data.kind === "exited") {
        frameFocused();
      } else if (data.kind === "leave") {
        page.leaveFrame(region);
      } else if (data.kind === "pointer") {
        // The window hears no pointer over a frame: where it is in the
        // frame is said as a move over the frame's element, so what reads
        // the window's pointer (a pane's handle, `PaneApp.tsx`) reads it
        // here too. The frame says it in its own pixels, the event is in the
        // window's.
        const element = iframe.current;
        if (element !== null) {
          const box = element.getBoundingClientRect();
          const zoom = cssZoom(element);
          element.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              clientX: box.left + Number(data.x) * zoom,
              clientY: box.top + Number(data.y) * zoom,
            }),
          );
        }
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
      unobserve();
      unsubscribe();
      window.removeEventListener("message", listener);
      setThrown([]);
      setLoaded(false);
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
            summary: "このフレームのファイルを読み込めませんでした。",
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
                  : `（${String(one.times)} 回）${one.text}`,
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
          aria-label={node.id}
          data-focus-home={current && loaded ? "frame" : undefined}
          sandbox="allow-scripts allow-same-origin allow-forms"
          allow=""
          referrerPolicy="no-referrer"
          src={`${frameOrigin(token)}/${entryOf(node)}`}
        />
      )}
    </div>
  );
}
