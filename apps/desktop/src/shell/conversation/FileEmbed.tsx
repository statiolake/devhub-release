/**
 * A file an answer embeds instead of repeating it: a Markdown image whose
 * target is a file on the Agent's machine, `![sales](out/sales.png)`, alone
 * in its paragraph.
 *
 * The file is found as a link's is — relative to the Agent's directory (or,
 * inside an embedded Markdown file, to that file's folder), absolute, or
 * `~/…` (`resolvePaths`) — and its bytes are read from that machine by main
 * (`readEmbedFile`, `main/agent/conversation/embedFiles.ts`). It is then drawn
 * as the kind its name and contents say (`previewKindOfFile`): a picture, an
 * SVG, a Markdown document or a Marp deck, a Mermaid diagram, a diff, a page,
 * a chart — through the same `FencePreview` a fence of that kind is, with the
 * file's path in the header as a button that opens it in the editor.
 *
 * While the embed is on screen it asks main every two seconds whether the file
 * has changed (`embedSignature`: its size, time and checksum) and, when it
 * has, reads it again and draws it in place — so an Agent that edits a chart
 * file again and again is seen editing it. A file that is not there, or that
 * may not be embedded, is one quiet line naming it, until it is there.
 */

import { type ReadingOf, whileAsked } from "../useReading";
import { dataUrl } from "../../model/bytes";
import { namesFile } from "../../model/outsideLinks";
import { PICTURE_TYPES } from "../../model/pictures";
import { parentPath } from "../../model/pathNames";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { EmbedFileWire } from "../../ipc/embeds";
import { useAgentCwd, useConversationActions } from "./ConversationContext";
import {
  EmbedBaseContext,
  EmbedSourceContext,
  type EmbedSource,
} from "./embedContext";
import { imageUrl } from "./EntryParts";
import { FencePreview, type PreviewProps } from "./Preview";
import { Lightbox, LightboxPicture, useEnlarged } from "./Lightbox";
import { Picture } from "./Picture";
import {
  bytesKindOfPath,
  extensionOf,
  previewKindOfFile,
  previewKindsOfPath,
  type PreviewKind,
} from "./previewKinds";
import { toBase64 } from "../../model/base64";

/** How often an embed on screen asks whether its file has changed. */
export const EMBED_POLL_MS = 2000;

/** The fence word a file of each kind would be written under, for its source's colours. */
const LANGUAGE: Record<PreviewKind["id"], string> = {
  svg: "svg",
  mermaid: "mermaid",
  markdown: "markdown",
  marp: "markdown",
  diff: "diff",
  html: "html",
  "vega-lite": "json",
  image: "image",
};

/** The file's reading, or that there is none. */
type State =
  | ReadingOf<{ readonly absolute: string; readonly file: EmbedFileWire }>
  | { readonly kind: "missing" };

/** Whether `src` names a file rather than a page: no scheme, not `//host`. */
export function isLocalSource(src: string | undefined): src is string {
  return src !== undefined && namesFile(src.trim());
}

/** Whether a file of this name can be embedded at all. */
export function isEmbeddable(path: string): boolean {
  return previewKindsOfPath(path).length > 0;
}

/** Why a file is not shown in its place. */
function Note({ children }: { readonly children: ReactNode }) {
  return (
    <p className="conversation-embed-note" role="note">
      埋め込みなし: {children}
    </p>
  );
}

/** The header a file being read has: its name, which opens nothing yet. */
function readingSource(name: string, path: string): EmbedSource {
  return { name, path, absolute: path, open: () => undefined };
}

/** Whether `element` is on screen, and the page shown. */
function useOnScreen(element: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const target = element.current;
    if (target === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setShown(entry?.isIntersecting === true),
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [element]);
  return shown;
}

/**
 * How the file `path` names is read: found as a link's is, from the folder
 * of the file it is written in or else the Agent's, then its bytes;
 * `undefined`: it is not there.
 */
function useNamedFile(
  path: string,
): () => Promise<
  { readonly absolute: string; readonly file: EmbedFileWire } | undefined
> {
  const { resolvePaths, readEmbedFile } = useConversationActions();
  const agentCwd = useAgentCwd();
  const cwd = useContext(EmbedBaseContext) ?? agentCwd;
  return useCallback(async () => {
    const [absolute] = await resolvePaths(cwd, [path]);
    if (typeof absolute !== "string") return undefined;
    const file = await readEmbedFile(absolute);
    return file === null ? undefined : { absolute, file };
  }, [cwd, path, resolvePaths, readEmbedFile]);
}

export const FileEmbed = memo(function FileEmbed({
  path,
  alt,
  depth,
  renderMarkdown,
}: {
  readonly path: string;
  readonly alt: string;
} & Pick<PreviewProps, "depth" | "renderMarkdown">) {
  const { readEmbedFile, embedSignature, filesGone, openFile, reportFailure } =
    useConversationActions();
  const named = useNamedFile(path);
  const [state, setState] = useState<State>({ kind: "reading" });
  const box = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(box);
  const embeddable = isEmbeddable(path);

  const read = useCallback(async (): Promise<State> => {
    const answer = await named();
    return answer === undefined
      ? { kind: "missing" }
      : { kind: "read", answer };
  }, [named]);

  useEffect(() => {
    if (!embeddable) return;
    return whileAsked(read(), setState, {
      draw: (failure) => {
        setState({ kind: "failed", failure });
      },
    });
  }, [embeddable, read]);

  // While it is on screen and the page is shown, look for a change: nobody
  // tells main of one, the file being any on the Agent's machine. One that can
  // be read no more stays as it was drawn; one that is not there, or could
  // not be read, is looked for again: an Agent names a file before it writes
  // it, and takes one away to write it anew.
  const watched =
    embeddable && state.kind !== "reading" && filesGone === undefined
      ? state
      : undefined;
  useEffect(() => {
    if (watched === undefined || !onScreen) return;
    let current = true;
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy || document.visibilityState === "hidden") return;
      busy = true;
      void (async () => {
        if (watched.kind !== "read") {
          const found = await read();
          if (current && found.kind === "read") setState(found);
          return;
        }
        const signature = await embedSignature(watched.answer.absolute);
        if (!current || signature === watched.answer.file.signature) return;
        if (signature === null) {
          setState({ kind: "missing" });
          return;
        }
        const file = await readEmbedFile(watched.answer.absolute);
        if (!current) return;
        setState(
          file === null
            ? { kind: "missing" }
            : { kind: "read", answer: { ...watched.answer, file } },
        );
      })()
        .catch(() => {
          // A look that failed (the machine away for a moment) is tried again.
        })
        .finally(() => {
          busy = false;
        });
    }, EMBED_POLL_MS);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [watched, onScreen, embedSignature, readEmbedFile, read]);

  const drawn = useMemo(() => {
    if (state.kind !== "read") return undefined;
    const { file, absolute } = state.answer;
    const binary = bytesKindOfPath(absolute);
    if (binary !== undefined) {
      const url = imageUrl({
        mediaType: file.mediaType,
        source: { kind: "data", base64: toBase64(file.bytes) },
        label: alt,
      });
      return url === undefined ? undefined : { kind: binary, code: url };
    }
    const text = new TextDecoder("utf-8").decode(file.bytes);
    const kind = previewKindOfFile(absolute, text, depth);
    return kind === undefined ? undefined : { kind, code: text };
  }, [state, alt, depth]);

  const source: EmbedSource | undefined = useMemo(
    () =>
      state.kind === "read"
        ? {
            name: alt || path,
            path,
            absolute: state.answer.absolute,
            open: () => {
              void openFile(state.answer.absolute, undefined).catch(
                reportFailure,
              );
            },
          }
        : undefined,
    [state, alt, path, openFile, reportFailure],
  );

  let body: ReactNode;
  if (!embeddable) {
    body = (
      <Note>
        <code>{path}</code> は DevHub が描画できる種類のファイルではありません
        {extensionOf(path) === "" ? "" : `（${extensionOf(path)}）`}。
      </Note>
    );
  } else if (state.kind !== "read" && filesGone !== undefined) {
    body = (
      <Note>
        <code>{path}</code> — {filesGone}
      </Note>
    );
  } else if (state.kind === "reading") {
    // A picture's figure is drawn while its file is read, its picture's box
    // already in place (`RasterPreview`), so its bytes arriving fill it
    // rather than push everything under it down.
    const picture = bytesKindOfPath(path);
    body =
      picture === undefined ? (
        <div className="conversation-embed-reading" aria-busy="true" />
      ) : (
        <EmbedSourceContext.Provider value={readingSource(alt || path, path)}>
          <FencePreview
            key={picture.id}
            kind={picture}
            code=""
            info={alt || path}
            depth={depth}
            renderMarkdown={renderMarkdown}
          />
        </EmbedSourceContext.Provider>
      );
  } else if (state.kind === "missing") {
    body = (
      <Note>
        ファイル <code>{path}</code> がありません。
      </Note>
    );
  } else if (state.kind === "failed") {
    body = (
      <Note>
        <code>{path}</code> — {state.failure}
      </Note>
    );
  } else if (drawn === undefined) {
    body = (
      <Note>
        <code>{path}</code> は DevHub が描画できません。
      </Note>
    );
  } else {
    const folder = parentPath(state.answer.absolute);
    body = (
      <EmbedSourceContext.Provider value={source}>
        <EmbedBaseContext.Provider value={folder}>
          <FencePreview
            // A file that changed kind (an .md that became a deck) starts again.
            key={drawn.kind.id}
            kind={drawn.kind}
            code={drawn.code}
            info={
              drawn.kind.binary === true ? alt || path : LANGUAGE[drawn.kind.id]
            }
            depth={depth}
            renderMarkdown={renderMarkdown}
          />
        </EmbedBaseContext.Provider>
      </EmbedSourceContext.Provider>
    );
  }
  return (
    <div className="conversation-embed" ref={box} data-path={path}>
      {body}
    </div>
  );
});

/** Whether a local image inside a line (a table cell) is drawn in place. */
export function isInlinePicture(path: string): boolean {
  return extensionOf(path) in PICTURE_TYPES;
}

/**
 * A local picture inside a line of text or a table cell — a screenshot in a
 * comparison table — drawn in place from its bytes (read as an embed is:
 * `resolvePaths`, `readEmbedFile`), in a box at most the cell's width and a
 * modest height, there before the file is read, its aspect kept; a click
 * opens it large. What is not a picture,
 * or not there, is `fallback`: a link to the file, as before.
 */
export const InlineImage = memo(function InlineImage({
  path,
  alt,
  fallback,
}: {
  readonly path: string;
  readonly alt: string;
  readonly fallback: ReactNode;
}) {
  const named = useNamedFile(path);
  const picture = isInlinePicture(path);
  // undefined while reading; null when it is not drawn.
  const [url, setUrl] = useState<string | null | undefined>(
    picture ? undefined : null,
  );
  const { enlarged, onClick, close } = useEnlarged(typeof url === "string");
  useEffect(() => {
    if (!picture) return;
    const read = async () => {
      const file = (await named())?.file;
      return file?.mediaType.startsWith("image/") === true
        ? dataUrl(file.mediaType, toBase64(file.bytes))
        : null;
    };
    return whileAsked(read(), setUrl, {
      draw: () => {
        setUrl(null);
      },
    });
  }, [picture, named]);
  if (url === null) return <>{fallback}</>;
  const label = alt || path;
  // Its box is there while the file is read, and the picture is drawn in
  // it: a box of a fixed shape the picture can only deepen (`Picture.tsx`).
  return (
    <>
      <Picture
        className="conversation-inline-image"
        src={url}
        alt={label}
        title={path}
        boxed
        onClick={onClick}
      />
      {enlarged && url !== undefined ? (
        <Lightbox label={label} onClose={close}>
          <LightboxPicture src={url} alt={label} />
        </Lightbox>
      ) : null}
    </>
  );
});
