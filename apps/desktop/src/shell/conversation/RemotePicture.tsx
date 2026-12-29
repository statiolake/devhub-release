/**
 * A picture wherever a conversation shows one (Markdown's, a tool's, a
 * message's, the lightbox), and what its place says until it may be fetched.
 * One from the web is fetched once the person asks for it, never as it is
 * drawn.
 *
 * To fetch a picture is to send its address to whoever is there, and the
 * address is the words of whoever wrote the document: an Agent that read
 * something it should not have, or a file from anywhere. So its place says
 * what it is and where it would come from, and a press shows it, with every
 * other one of the same message (`RemotePictures`). What DevHub holds itself
 * (a file of the Workspace, a `data:` picture) is drawn as it is.
 *
 * The place has the box the picture is then drawn in (`Picture.tsx`), so a
 * press moves nothing.
 */

import { Listeners } from "../../model/listeners";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BOX_RATIO, type PictureSource } from "./Picture";

/**
 * The addresses the person asked for, on this page, and whether each came:
 * one already fetched is drawn wherever it is written again, and when its
 * message is drawn anew (a transcript lets go of what is far off the screen).
 */
const asked = new Map<string, "shown" | "failed">();
const listeners = new Listeners<() => void>();

function note(addresses: Iterable<string>, came: "shown" | "failed"): void {
  for (const address of addresses) asked.set(address, came);
  listeners.tell();
}

function subscribe(listener: () => void): () => void {
  return listeners.add(listener);
}

/** Whether the picture at `src` is drawn: DevHub's own, or asked for and not failed; `undefined`: not asked for. */
export function usePictureShown(src: string): boolean | undefined {
  const came = useSyncExternalStore(subscribe, () => asked.get(src));
  if (holdsItsBytes(src)) return true;
  return came === undefined ? undefined : came === "shown";
}

/** The addresses in the message being drawn, each as often as it is there. */
const RemotePicturesContext = createContext<string[] | undefined>(undefined);

/**
 * One message, or one document: a press on one of its pictures shows them
 * all. Inside another it is a part of that one.
 */
export function RemotePictures({ children }: { readonly children: ReactNode }) {
  const outer = useContext(RemotePicturesContext);
  const own = useMemo<string[]>(() => [], []);
  return (
    <RemotePicturesContext.Provider value={outer ?? own}>
      {children}
    </RemotePicturesContext.Provider>
  );
}

/** Whether a picture's address is one of DevHub's own to draw: its bytes are in it. */
export function holdsItsBytes(src: string): boolean {
  return /^(?:data|blob):/iu.test(src.trim());
}

/** What a picture that is shown needs of its place. */
export interface ShownPicture {
  readonly onError: () => void;
  /** The control it is drawn as: given the keys once, when it takes the place of the button that had them. */
  readonly takesKeys: (control: HTMLElement | null) => void;
}

export function RemotePicture({
  src,
  alt,
  children,
}: PictureSource & {
  /** The picture, once it may be drawn. */
  readonly children: (shown: ShownPicture) => ReactNode;
}) {
  const together = useContext(RemotePicturesContext);
  const shown = usePictureShown(src);
  const pressed = useRef(false);
  const takesKeys = useCallback((control: HTMLElement | null) => {
    if (control === null || !pressed.current) return;
    pressed.current = false;
    control.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (together === undefined || holdsItsBytes(src)) return;
    together.push(src);
    return () => {
      together.splice(together.indexOf(src), 1);
    };
  }, [together, src]);
  if (shown === true)
    return children({
      onError: () => {
        if (!holdsItsBytes(src)) note([src], "failed");
      },
      takesKeys,
    });
  return (
    <button
      type="button"
      className="mac-hit conversation-picture-box conversation-remote-picture"
      style={{ aspectRatio: String(BOX_RATIO) }}
      title={src}
      data-alt={alt === "" ? undefined : alt}
      onClick={(event) => {
        // A badge is often a link's own words: the press is the picture's.
        event.preventDefault();
        event.stopPropagation();
        pressed.current = true;
        note([src, ...(together ?? [])], "shown");
      }}
    >
      <span className="conversation-remote-picture-words">
        {alt === "" ? null : <span>{alt}</span>}
        <span className="conversation-remote-picture-address">{src}</span>
        <span>
          {shown === false
            ? "読み込めませんでした。押すともう一度読み込みます"
            : "押すと Web の画像をまとめて読み込みます"}
        </span>
      </span>
    </button>
  );
}
