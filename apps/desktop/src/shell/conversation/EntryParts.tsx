/**
 * The pieces a tool call and a request are drawn from: JSON as it came off the
 * wire, a unified diff, an image, a tool's output.
 */

import type {
  FileDiff,
  ImageRef,
  JsonValue,
  ToolOutput,
  ToolOutputPart,
} from "../../model/conversation";
import { useState } from "react";
import { useAgentCwd, useConversationActions } from "./ConversationContext";
import { Lightbox, LightboxPicture } from "./Lightbox";
import { imageMenu, linkMenuHandlers } from "./linkMenu";
import { pngOf } from "./RasterPreview";
import { LinkedText } from "./LinkedText";
import { PathLink } from "./pathLinks";

export function JsonView({ value }: { readonly value: JsonValue }) {
  // A bare string is shown as itself: a command line or a path reads better
  // without the quotes and escapes JSON would give it.
  const text =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <pre className="conversation-json">
      <code>{text}</code>
    </pre>
  );
}

type LineKind = "add" | "remove" | "hunk" | "context";

function lineKind(line: string): LineKind {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "remove";
  return "context";
}

export interface DiffRow {
  readonly kind: LineKind;
  readonly text: string;
  /** The line's number in the file before and after, where the hunk says. */
  readonly old: number | undefined;
  readonly new: number | undefined;
}

/**
 * A unified diff as rows, each numbered as its hunk header says: a context
 * line in both files, a removed one in the old, an added one in the new. A
 * hunk without numbers (`@@` alone, a diff made from a call's input) numbers
 * nothing.
 */
export function diffRows(unifiedDiff: string): readonly DiffRow[] {
  let old: number | undefined;
  let next: number | undefined;
  return unifiedDiff.split("\n").map((text): DiffRow => {
    const kind = lineKind(text);
    if (kind === "hunk") {
      const numbers = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(text);
      old = numbers === null ? undefined : Number(numbers[1]);
      next = numbers === null ? undefined : Number(numbers[2]);
      return { kind, text, old: undefined, new: undefined };
    }
    const row: DiffRow = {
      kind,
      text,
      old: kind === "add" ? undefined : old,
      new: kind === "remove" ? undefined : next,
    };
    if (kind !== "add" && old !== undefined) old += 1;
    if (kind !== "remove" && next !== undefined) next += 1;
    return row;
  });
}

/** A path inside the Agent's directory, relative to it; any other, whole. */
export function shownPath(path: string, cwd: string | undefined): string {
  if (cwd === undefined || cwd === "") return path;
  const base = cwd.endsWith("/") ? cwd : `${cwd}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** The first line a diff's hunks name in the file after it, where one does. */
function firstNewLine(rows: readonly DiffRow[]): number | undefined {
  return rows.find((row) => row.new !== undefined)?.new;
}

/**
 * Each file's change: its path (relative to the Agent's directory when inside
 * it, and a link to the file at its first changed hunk) over its lines, one
 * row each, numbered where the diff says, a long line wrapping under itself
 * rather than running off to the side.
 */
export function DiffView({ files }: { readonly files: readonly FileDiff[] }) {
  const cwd = useAgentCwd();
  return (
    <div className="conversation-diff">
      {files.map((file, index) => {
        const all = diffRows(file.unifiedDiff);
        // A diff made from a call's input (`@@` alone) has no numbers to
        // give: its columns are left out rather than drawn empty, and its
        // first `@@` says nothing, so only a later one, between two hunks,
        // is kept — as the rule between them.
        const numbered = all.some(
          (row) => row.old !== undefined || row.new !== undefined,
        );
        const rows = numbered
          ? all
          : all.filter((row, at) => at > 0 || row.kind !== "hunk");
        const line = firstNewLine(rows);
        return (
          <div className="conversation-diff-file" key={`${index}:${file.path}`}>
            <div className="conversation-diff-path" title={file.path}>
              <PathLink
                candidate={{
                  path: file.path,
                  range:
                    line === undefined
                      ? undefined
                      : { kind: "line", line, column: 1 },
                }}
              >
                {shownPath(file.path, cwd)}
              </PathLink>
            </div>
            <div
              className="conversation-diff-lines"
              data-unnumbered={numbered ? undefined : ""}
            >
              {rows.map((row, at) => (
                <div
                  key={at}
                  className="conversation-diff-line"
                  data-line={row.kind}
                >
                  {numbered ? (
                    <>
                      <span
                        className="conversation-diff-number"
                        aria-hidden="true"
                      >
                        {row.old ?? ""}
                      </span>
                      <span
                        className="conversation-diff-number"
                        aria-hidden="true"
                      >
                        {row.new ?? ""}
                      </span>
                    </>
                  ) : null}
                  <span className="conversation-diff-text">
                    {!numbered && row.kind === "hunk" ? "" : row.text}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Where the page can read an image from: its own bytes, or an https URL. A
 * file on the Agent's machine, or a URL of another scheme, it does not open.
 */
export function imageUrl(image: ImageRef): string | undefined {
  switch (image.source.kind) {
    case "data":
      return `data:${image.mediaType};base64,${image.source.base64}`;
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
        Image not shown here: {image.label}
      </div>
    );
  }
  const alt = caption ?? image.label;
  const show = onOpen ?? (() => setOpen(true));
  const menu = linkMenuHandlers(
    () =>
      imageMenu({
        open: show,
        copyImage: async () => writeClipboardImage(await pngOf(url)),
        saveImage: async () =>
          saveSlideImages({
            images: [await pngOf(url)],
            name: image.label.replace(/\.[a-z0-9]+$/iu, "") || "image",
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
        aria-label={`Open ${alt}`}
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
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        const step = event.key === "ArrowRight" ? 1 : -1;
        setAt((now) => (now + step + images.length) % images.length);
      }}
    >
      <LightboxPicture key={at} src={shown.src} alt={shown.alt} />
      {images.length < 2 ? null : (
        <span className="conversation-lightbox-count" aria-live="polite">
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
          Loaded the tool <code>{part.name}</code>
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
              <div className="conversation-tool-section">Stderr</div>
              <pre className="conversation-output" data-stream="stderr">
                <code>
                  <LinkedText text={part.stderr} />
                </code>
              </pre>
            </>
          ) : null}
          {part.interrupted ? (
            <div className="conversation-output-note" data-failed="">
              Interrupted
            </div>
          ) : null}
          {part.exitCode !== undefined ? (
            <div
              className="conversation-output-note"
              data-failed={part.exitCode !== 0 || undefined}
            >
              Exit code {part.exitCode}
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
