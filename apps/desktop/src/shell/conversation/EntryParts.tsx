/**
 * The pieces a tool call and a request are drawn from: JSON as it came off the
 * wire, an image, a tool's output.
 */

import { named } from "../components/named";
import { dataUrl } from "../../model/bytes";
import { exitCodeWords } from "../../model/endedWords";
import type { JsonValue } from "../../model/jsonValue";
import {
  persistedNote,
  type ImageRef,
  type ToolOutput,
  type ToolOutputPart,
} from "../../model/conversation";
import { useState } from "react";
import { useEnlarged } from "./Lightbox";
import { ImageLightbox, openLabel, usePictureMenu } from "./OpenPicture";
import { RemotePicture, RemotePictures } from "./RemotePicture";
import { LinkedText } from "./LinkedText";
import { valueWords } from "../../model/noticeWords";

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

/** What a picture is called where its address may stand beside it: its caption, else its name, unless that is the address. */
const placeAlt = (image: ImageRef, caption: string | undefined): string =>
  caption ?? (image.source.kind === "url" ? "" : image.label);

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
  const { enlarged, enlarge, close } = useEnlarged();
  const src = imageUrl(image);
  const called = caption ?? image.label;
  const show = onOpen ?? enlarge;
  const menu = usePictureMenu(src ?? "", image.label, show);
  if (src === undefined) {
    return (
      <div className="conversation-image-missing" title={image.label}>
        ここには表示しない画像: {image.label}
      </div>
    );
  }
  const alt = placeAlt(image, caption);
  return (
    <figure className="conversation-image">
      {/* Its caption is under its place already. */}
      <RemotePicture src={src} alt="">
        {({ onError, takesKeys }) => (
          <button
            ref={takesKeys}
            type="button"
            className="conversation-image-open"
            {...named(openLabel(called), called)}
            onClick={show}
            onContextMenu={menu.onContextMenu}
            onKeyDown={menu.onKeyDown}
          >
            <img src={src} alt="" onError={onError} />
          </button>
        )}
      </RemotePicture>
      {caption === undefined ? null : (
        <figcaption className="conversation-image-caption">
          {caption}
        </figcaption>
      )}
      {enlarged ? (
        <ImageLightbox images={[{ src, alt }]} start={0} onClose={close} />
      ) : null}
    </figure>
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
  const drawn = images.flatMap((image, index) => {
    const src = imageUrl(image);
    return src === undefined
      ? []
      : [{ index, src, alt: placeAlt(image, captions?.[index]) }];
  });
  return (
    <RemotePictures>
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
            images={drawn}
            start={Math.max(
              0,
              drawn.findIndex((one) => one.index === open),
            )}
            onClose={() => setOpen(undefined)}
          />
        )}
      </div>
    </RemotePictures>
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
    case "persisted": {
      const { note, path } = persistedNote(part);
      return (
        <>
          <div className="conversation-output-note" data-persisted="">
            {note}
            {path !== undefined ? (
              <>
                {" "}
                <code>
                  <LinkedText text={path} />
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
}

export function OutputView({ output }: { readonly output: ToolOutput }) {
  return (
    <RemotePictures>
      {output.map((part, index) => (
        <PartView key={index} part={part} />
      ))}
    </RemotePictures>
  );
}
