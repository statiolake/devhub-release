/**
 * A picture whose room is taken before it is decoded (docs/motion.md, "Reserved
 * space for late content"): at its size where that can be read off its bytes
 * (`pictureSizeOfUrl`), else in a box of a fixed shape (`boxed`).
 */

import { type Size, hasNoArea } from "../../model/geometry";
import { clamp } from "../../model/clamp";
import { useMemo, useState, type ComponentPropsWithRef } from "react";
import { pictureSizeOfUrl } from "./imageSize";

export interface PictureSource {
  readonly src: string;
  readonly alt: string;
}

export const BOX_RATIO = 4 / 3;

/**
 * The box's shape once the picture's is known: deepened by a taller picture, at
 * most to a square, never widened, so that what is above and beside it does not
 * move.
 */
export function boxRatio(size: Size | undefined): number {
  if (size === undefined) return BOX_RATIO;
  return clamp(size.width / size.height, 1, BOX_RATIO);
}

/** The size `image` was drawn at, once it has loaded; none for one that has no size of its own. */
export function naturalSizeOf(image: HTMLImageElement): Size | undefined {
  const size = { width: image.naturalWidth, height: image.naturalHeight };
  return hasNoArea(size) ? undefined : size;
}

export function Picture({
  src,
  alt,
  boxed,
  className,
  title,
  onClick,
  press,
  onError,
}: Pick<PictureSource, "alt"> & {
  readonly src: PictureSource["src"] | undefined;
  /**
   * Drawn in the fixed box even when its size can be read: a picture that
   * was a box while its file was read stays one, so arriving is not a jump.
   */
  readonly boxed: boolean;
  readonly className?: string;
  readonly title?: string;
  readonly onClick?: ComponentPropsWithRef<"span">["onClick"];
  /** What makes its box a control of its own (`OpenPicture`). */
  readonly press?: ComponentPropsWithRef<"span">;
  /** It did not load: what stands for it is the caller's to say. */
  readonly onError?: () => void;
}) {
  const known = useMemo(
    () => (src === undefined ? undefined : pictureSizeOfUrl(src)),
    [src],
  );
  // A picture from the web says its size only once it has loaded.
  const [loaded, setLoaded] = useState<Size | undefined>(undefined);
  const extra = className === undefined ? "" : ` ${className}`;
  if (!boxed && known !== undefined && src !== undefined) {
    return (
      <img
        className={`conversation-picture${extra}`}
        src={src}
        alt={alt}
        title={title}
        width={known.width}
        height={known.height}
        draggable={false}
        onClick={onClick}
      />
    );
  }
  return (
    <span
      className={`conversation-picture-box${extra}`}
      style={{ aspectRatio: String(boxRatio(known ?? loaded)) }}
      title={title}
      onClick={onClick}
      {...press}
      aria-busy={src === undefined ? true : undefined}
    >
      {src === undefined ? null : (
        <img
          src={src}
          alt={alt}
          draggable={false}
          onError={onError}
          onLoad={(event) => {
            if (known === undefined)
              setLoaded(naturalSizeOf(event.currentTarget));
          }}
        />
      )}
    </span>
  );
}
