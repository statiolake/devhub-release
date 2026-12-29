/**
 * A diagram, as a PNG for the clipboard.
 *
 * The picture is an SVG drawn for pasting (`pictureForCopy`, in
 * `COPY_THEME`); it is loaded as an image — where nothing in it runs or
 * fetches — and painted on a canvas, transparent or filled with a ground, at
 * twice its size or the screen's pixel ratio if that is more, so a paste into
 * a document is sharp on a Retina display, with a margin around it. A side past
 * `MAX_CANVAS_SIDE` lowers the scale instead.
 *
 * The bytes go to main (`writeClipboardImage`), which writes the image: the
 * page's own clipboard is gated on the view having the focus.
 */

import { dataUrlOf } from "../../model/bytes";
import type { Size } from "../../model/geometry";
import { screenDensity } from "../cssZoom";
import { namedFailure } from "../../model/failure";
import { svgDataUrl } from "./diagramSvg";
import { Refusal } from "../../model/refusal";
import { fromBase64 } from "../../model/base64";

export const MAX_CANVAS_SIDE = 8192;
/** Room around the picture, in CSS pixels, so a paste does not crop it to its ink. */
export const PNG_MARGIN = 16;

/** The scale a picture of `size` is rasterised at. */
export function rasterScale(
  size: Size,
  pixelRatio: number,
  margin: number = PNG_MARGIN,
): number {
  const wanted = Math.max(2, pixelRatio || 1);
  const side = Math.max(size.width, size.height) + 2 * margin;
  return Math.min(wanted, MAX_CANVAS_SIDE / side);
}

/**
 * `svg` at `size`, on `background` (none: transparent), as PNG bytes, with
 * `margin` CSS pixels around it (none for a slide, which is its own page).
 */
export async function svgToPng(
  svg: string,
  size: Size,
  background: string | undefined,
  pixelRatio: number = screenDensity(),
  margin: number = PNG_MARGIN,
): Promise<Uint8Array> {
  return pngOfPicture(svgDataUrl(svg), () => {
    const scale = rasterScale(size, pixelRatio, margin);
    return {
      width: size.width * scale,
      height: size.height * scale,
      room: margin * scale,
      background,
    };
  });
}

/** How a picture is painted, in the canvas's pixels. */
interface Painted extends Size {
  /** Room around it. */
  readonly room: number;
  /** What is under it (none: transparent). */
  readonly background: string | undefined;
}

/**
 * The picture at `src`, loaded and painted `as` said of it, as PNG bytes. A
 * failure is thrown as its wire (`NamedFailure`): the preload it goes through
 * (`Making`, `ipc/clipboard.ts`) carries only an error's message.
 */
export async function pngOfPicture(
  src: string,
  as: (image: HTMLImageElement) => Painted,
): Promise<Uint8Array> {
  try {
    const image = new Image();
    image.decoding = "async";
    image.src = src;
    await image.decode();
    const { width, height, room, background } = as(image);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width + 2 * room));
    canvas.height = Math.max(1, Math.round(height + 2 * room));
    const context = canvas.getContext("2d");
    if (context === null) throw new Refusal("描画先のキャンバスがありません。");
    if (background !== undefined) {
      context.fillStyle = background;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.drawImage(image, room, room, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (blob === null)
      throw new Refusal(
        `${canvas.width} × ${canvas.height} の PNG を作れませんでした。`,
      );
    return new Uint8Array(await blob.arrayBuffer());
  } catch (error) {
    throw namedFailure(
      error instanceof Refusal
        ? error
        : new Refusal("画像を PNG にできませんでした。", undefined, {
            cause: error,
          }),
    );
  }
}

/**
 * The image at `url` (a `data:` URL) as PNG bytes: its own, when it is a PNG
 * already; an animation's first frame. An SVG, which has no pixels of its
 * own, is painted as sharp as a diagram is.
 */
export async function pngOf(url: string): Promise<Uint8Array> {
  const data = dataUrlOf(url);
  if (data?.base64 === true && data.mediaType === "image/png") {
    return fromBase64(data.body);
  }
  return pngOfPicture(url, ({ naturalWidth: width, naturalHeight: height }) => {
    const scale =
      data?.mediaType === "image/svg+xml"
        ? rasterScale({ width, height }, screenDensity(), 0)
        : 1;
    return {
      width: width * scale,
      height: height * scale,
      room: 0,
      background: undefined,
    };
  });
}
