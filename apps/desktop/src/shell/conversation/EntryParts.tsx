/**
 * The pieces a tool call and a request are drawn from: JSON as it came off the
 * wire, an image, a tool's output.
 */

import { dataUrl } from "../../model/bytes";
import { exitCodeWords } from "../../model/endedWords";
import type { JsonValue } from "../../model/jsonValue";
import type {
  ImageRef,
  ToolOutput,
  ToolOutputPart,
} from "../../model/conversation";
import { cutExtension } from "../../model/pathNames";
import { useState } from "react";
import { useConversationActions } from "./ConversationContext";
import { Lightbox, LightboxPicture } from "./Lightbox";
import { imageMenu, linkMenuHandlers } from "./linkMenu";
import { pngOf } from "./diagramCopy";
import { LinkedText } from "./LinkedText";
import { valueWords } from "../../model/noticeWords";
import { stepTo } from "../accessibility/roleKeys";

export function JsonView({ value }: { readonly value: JsonValue }) {
  return (
    <pre className="conversation-json">
      <code>{valueWords(value)}</code>
    </pre>
  );
}

/**
 * Where the page can read an image from: its own bytes, or an https URL. A
 * file on the Agent's machine, or a URL of another scheme, it does not open.
 */
export function imageUrl(image: ImageRef): string | undefined {
  switch (image.source.kind) {
    case "data":
      return dataUrl(image.mediaType, image.source.base64);
    case "url":
      return /^(?:data|https):/u.test(image.source.url)
        ? image.source.url
        : undefined;
    case "file":
      return undefined;
  }
}

/**
 * A picture where an answer, a message or a question shows one: a
 * thumbnail at its one size, always (the person: 「拡大した画像を縮小でき
 * ない、というかインラインで拡大せずポップアップで拡大表示でよい」). A click
 * on it, or Return with it focused, opens it in a lightbox over the page —
 * filling the window, past its own size if the window is larger; a click
 * there shows its own pixels, scrolled to pan, and back — and Esc, the
 * close button, a click outside, Back or Forward closes it, the focus back
 * on the thumbnail. Its right-click
 * offers Open, Copy Image and Save Image. Given `onOpen`, the row it is in
 * opens it (`ImageStrip`: ←/→ step between the row's pictures).
 */
export function ImageView({
  image,
  caption,
  onOpen,
}: {
  readonly image: ImageRef;
  /** What it shows, in words: an escalation attachment's `=CAPTION`. */
  readonly caption?: string;
  /** Opens it in its row's lightbox; absent, its own. */
  readonly onOpen?: () => void;
}) {
  const url = imageUrl(image);
  const {
    showContextMenu,
    writeClipboardImage,
    saveSlideImages,
    reportFailure,
  } = useConversationActions();
  const [open, setOpen] = useState(false);
  if (url === undefined) {
    return (
      <div className="conversation-image-missing" title={image.label}>
        ここには表示しない画像: {image.label}
      </div>
    );
  }
  const alt = caption ?? image.label;
  const show = onOpen ?? (() => setOpen(true));
  const menu = linkMenuHandlers(
    () =>
      imageMenu({
        open: show,
        copyImage: () => writeClipboardImage(pngOf(url)),
        saveImage: async () =>
          saveSlideImages({
            images: [await pngOf(url)],
            name: cutExtension(image.label)[0] || "image",
          }),
      }),
    showContextMenu,
    reportFailure,
  );
  return (
    <figure className="conversation-image">
      <button
        type="button"
        className="conversation-image-open"
        title={alt}
        aria-label={`${alt} を開く`}
        onClick={show}
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <img src={url} alt="" />
      </button>
      {caption === undefined ? null : (
        <figcaption className="conversation-image-caption">
          {caption}
        </figcaption>
      )}
      {open ? (
        <ImageLightbox
          images={[{ src: url, alt }]}
          start={0}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </figure>
  );
}

/**
 * Pictures opened large, one at a time: ←/→ step between them (the row
 * they are in), with where it is said (`2 / 3`).
 */
export function ImageLightbox({
  images,
  start,
  onClose,
}: {
  readonly images: readonly { readonly src: string; readonly alt: string }[];
  readonly start: number;
  readonly onClose: () => void;
}) {
  const [at, setAt] = useState(start);
  const shown = images[at] ?? images[0]!;
  return (
    <Lightbox
      label={shown.alt}
      onClose={onClose}
      onKeyDown={(event) => {
        if (images.length < 2) return;
        const to = stepTo(event.key, at, images.length, "horizontal");
        if (to === undefined) return;
        event.preventDefault();
        setAt(to);
      }}
    >
      <LightboxPicture key={at} src={shown.src} alt={shown.alt} />
      {images.length < 2 ? null : (
        <span
          className="mac-float conversation-lightbox-count"
          aria-live="polite"
        >
          {at + 1} / {images.length}
        </span>
      )}
    </Lightbox>
  );
}

/**
 * Images in a row of thumbnails, each opening in a lightbox where ←/→ step
 * through the row: what a message was sent with, what a tool gave back, and
 * an escalation's `--attach` pictures (`EscalationAttachments`), each under
 * its caption.
 */
export function ImageStrip({
  images,
  captions,
  label,
}: {
  readonly images: readonly ImageRef[];
  /** Each image's caption, by index, where it has one. */
  readonly captions?: readonly (string | undefined)[];
  /** The row's accessible name, when it is a section of its own. */
  readonly label?: string;
}) {
  const [open, setOpen] = useState<number | undefined>(undefined);
  if (images.length === 0) return null;
  const shown = images.flatMap((image, index) => {
    const src = imageUrl(image);
    return src === undefined
      ? []
      : [{ index, src, alt: captions?.[index] ?? image.label }];
  });
  return (
    <div
      className="conversation-images"
      role={label === undefined ? undefined : "group"}
      aria-label={label}
    >
      {images.map((image, index) => (
        <ImageView
          key={index}
          image={image}
          caption={captions?.[index]}
          onOpen={() => setOpen(index)}
        />
      ))}
      {open === undefined ? null : (
        <ImageLightbox
          images={shown}
          start={Math.max(
            0,
            shown.findIndex((one) => one.index === open),
          )}
          onClose={() => setOpen(undefined)}
        />
      )}
    </div>
  );
}

function PartView({ part }: { readonly part: ToolOutputPart }) {
  switch (part.kind) {
    case "text":
      return (
        <pre className="conversation-output">
          <code>
            <LinkedText text={part.text} />
          </code>
        </pre>
      );
    case "image":
      return (
        <div className="conversation-output-image">
          <ImageView image={part.image} />
        </div>
      );
    case "reference":
      return (
        <div className="conversation-output-reference">
          ツール <code>{part.name}</code> を読み込み
        </div>
      );
    case "command":
      return (
        <>
          {part.output !== "" ? (
            <pre className="conversation-output">
              <code>
                <LinkedText text={part.output} />
              </code>
            </pre>
          ) : null}
          {part.stderr !== undefined ? (
            <>
              <div className="conversation-tool-section">標準エラー出力</div>
              <pre className="conversation-output" data-stream="stderr">
                <code>
                  <LinkedText text={part.stderr} />
                </code>
              </pre>
            </>
          ) : null}
          {part.interrupted ? (
            <div className="conversation-output-note" data-failed="">
              中断
            </div>
          ) : null}
          {part.exitCode !== undefined ? (
            <div
              className="conversation-output-note"
              data-failed={part.exitCode !== 0 || undefined}
            >
              {exitCodeWords(part.exitCode)}
            </div>
          ) : null}
        </>
      );
    case "persisted":
      return (
        <>
          <div className="conversation-output-note" data-persisted="">
            {part.note}
            {part.path !== undefined && !part.note.includes(part.path) ? (
              <>
                {" "}
                <code>
                  <LinkedText text={part.path} />
                </code>
              </>
            ) : null}
          </div>
          {part.preview !== "" ? (
            <pre className="conversation-output">
              <code>
                <LinkedText text={part.preview} />
              </code>
            </pre>
          ) : null}
        </>
      );
  }
}

export function OutputView({ output }: { readonly output: ToolOutput }) {
  return (
    <>
      {output.map((part, index) => (
        <PartView key={index} part={part} />
      ))}
    </>
  );
}
