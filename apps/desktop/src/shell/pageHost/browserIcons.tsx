/**
 * The browser's icons: its pane's, and the hand of the take-over, which a
 * page's overlay (`pageOverlay/`) offers as well.
 */

import {
  LineSign,
  CLOSE_SIGN,
  FOLDER_SIGN,
  HISTORY_SIGN,
  PENCIL_SIGN,
  PLUS_SIGN,
} from "../components/signs";
import type { BrowserContainer } from "../../model/browserContainer";

/** The take-over's: a hand. */
export const Hand = () => (
  <LineSign>
    <path d="M5 8V3.8a1 1 0 0 1 2 0V7m0-3.7a1 1 0 0 1 2 0V7m0-2.8a1 1 0 0 1 2 0V8m0-2a1 1 0 0 1 2 0v4a4.5 4.5 0 0 1-8.2 2.6L3 9.8a1 1 0 0 1 1.6-1.2L5 9" />
  </LineSign>
);

export const HistoryChevron = ({ back }: { readonly back?: boolean }) => (
  <LineSign>{back ? HISTORY_SIGN.back : HISTORY_SIGN.forward}</LineSign>
);

export const Cross = () => <LineSign>{CLOSE_SIGN}</LineSign>;

export const Reload = () => (
  <LineSign>
    <path d="M12.5 8a4.5 4.5 0 1 1-1.3-3.2" />
    <path d="M12.5 3v2.5H10" />
  </LineSign>
);

const SPEAKER = <path d="M8 3.5v9L5 10H2.5V6H5Z" />;

export const Sounding = () => (
  <LineSign>
    {SPEAKER}
    <path d="M10.3 6a2.8 2.8 0 0 1 0 4M12 4.2a5.4 5.4 0 0 1 0 7.6" />
  </LineSign>
);

export const Muted = () => (
  <LineSign>
    {SPEAKER}
    <path d="m10.5 6.3 3.4 3.4M13.9 6.3l-3.4 3.4" />
  </LineSign>
);

export const External = () => (
  <LineSign>
    <path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5" />
    <path d="M11 9.5v2.5a.5.5 0 0 1-.5.5h-6.5a.5.5 0 0 1-.5-.5V5.5a.5.5 0 0 1 .5-.5H6.5" />
  </LineSign>
);

export const Plus = () => <LineSign>{PLUS_SIGN}</LineSign>;

/** The split button's: smaller than a chevron, pointing down at its menu. */
export const Caret = () => (
  <LineSign>
    <path d="m5 6.5 3 3 3-3" />
  </LineSign>
);

const Mask = () => (
  <LineSign>
    <path d="M2.5 6.5c1.8-.6 3.6-.9 5.5-.9s3.7.3 5.5.9c0 2.4-1 4-2.6 4-1.2 0-1.6-1.1-2.9-1.1S6.3 10.5 5.1 10.5c-1.6 0-2.6-1.6-2.6-4Z" />
  </LineSign>
);

/** A folder's local files' container: the folder, not a mask. */
const Folder = () => <LineSign>{FOLDER_SIGN}</LineSign>;

/** The glyph of a tab's container that is not the full session. */
export function ContainerGlyph({
  container,
}: {
  readonly container: BrowserContainer;
}) {
  return container.kind === "local" ? <Folder /> : <Mask />;
}

/** The element picker's: a pointer over a box. */
export const Pick = () => (
  <LineSign>
    <path d="M6.5 13.5h-3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v3" />
    <path d="m8 8 6 2.2-2.6.9-.9 2.6Z" />
  </LineSign>
);

/** A few words written with an answer. */
export const Pencil = () => <LineSign>{PENCIL_SIGN}</LineSign>;

export const Give = () => (
  <LineSign>
    <path d="M3 8h9M9 4.5 12.5 8 9 11.5" />
  </LineSign>
);
