/**
 * The signs every surface draws alike, each one drawing on a 16-unit box. How
 * thick is the mark's it stands in (`LineSign`), in the ink around it.
 */

import type { ReactNode, SVGProps } from "react";

/**
 * A sign drawn in lines: the box, the ink and the ends every one has. What a
 * list or a window sets by its CSS (`.mac-list-glyph svg`) is over these.
 */
export function LineSign({
  children,
  ...rest
}: { readonly children: ReactNode } & Pick<
  SVGProps<SVGSVGElement>,
  "className" | "width" | "height" | "strokeWidth"
>) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** A folder, closed. */
export const FOLDER_SIGN = <path d="M1.5 3.5h4L7 5h7.5v7.5h-13z" />;

/** A file: a page with a folded corner. */
export const FILE_SIGN = (
  <>
    <path d="M3.5 1.5h6l3 3v10h-9z" />
    <path d="M9.5 1.5v3h3" />
  </>
);

/** Something is added. */
export const PLUS_SIGN = <path d="M8 3.5v9M3.5 8h9" />;

/** This is closed, or taken away. */
export const CLOSE_SIGN = <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />;

/** What opens, or the next and the one before, by where it points. */
export const CHEVRON_SIGN = {
  up: <path d="M4.5 9.75 8 6.25l3.5 3.5" />,
  down: <path d="M4.5 6.25 8 9.75l3.5-3.5" />,
  left: <path d="M9.75 4.5 6.25 8l3.5 3.5" />,
  right: <path d="M6.25 4.5 9.75 8l-3.5 3.5" />,
};

/** Back and forward through where one was. */
export const HISTORY_SIGN = {
  back: <path d="M10 3.5 5.5 8l4.5 4.5" />,
  forward: <path d="M6 3.5 10.5 8 6 12.5" />,
};
