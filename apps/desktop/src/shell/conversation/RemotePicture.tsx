/**
 * A picture from the web in a Markdown document: fetched once the person
 * asks for it, never as it is drawn.
 *
 * To fetch a picture is to send its address to whoever is there, and the
 * address is the words of whoever wrote the document: an Agent that read
 * something it should not have, or a file from anywhere. So its place says
 * what it is and where it would come from, and a press shows it, with every
 * other one of the same message (`RemotePictures`). What DevHub holds itself (a file of the
 * Workspace, a `data:` picture) is drawn as it is.
 *
 * The place has the box the picture is then drawn in (`Picture.tsx`), so a
 * press moves nothing.
 */

import { Listeners } from "../../model/listeners";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { BOX_RATIO, Picture } from "./Picture";

/**
 * The addresses the person asked for, on this page: one already fetched is
 * drawn wherever it is written again, and when its message is drawn anew
 * (a transcript lets go of what is far off the screen).
 */
const asked = new Set<string>();
const listeners = new Listeners<() => void>();

function ask(addresses: Iterable<string>): void {
  for (const address of addresses) asked.add(address);
  listeners.tell();
}

function subscribe(listener: () => void): () => void {
  return listeners.add(listener);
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

export function RemotePicture({
  src,
  alt,
}: {
  readonly src: string;
  readonly alt: string;
}) {
  const together = useContext(RemotePicturesContext);
  const shown = useSyncExternalStore(subscribe, () => asked.has(src));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (together === undefined) return;
    together.push(src);
    return () => {
      together.splice(together.indexOf(src), 1);
    };
  }, [together, src]);
  if (shown && !failed)
    return (
      <Picture
        src={src}
        alt={alt}
        boxed
        onError={() => {
          setFailed(true);
        }}
      />
    );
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
        setFailed(false);
        ask([src, ...(together ?? [])]);
      }}
    >
      <span className="conversation-remote-picture-words">
        {alt === "" ? null : <span>{alt}</span>}
        <span className="conversation-remote-picture-address">{src}</span>
        <span>
          {failed
            ? "読み込めませんでした。押すともう一度読み込みます"
            : "押すと Web の画像をまとめて読み込みます"}
        </span>
      </span>
    </button>
  );
}
