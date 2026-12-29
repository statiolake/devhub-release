/**
 * A pane's handle (`docs/design-language.md`, "Panes, the gap, focus, the
 * handle"): what the pointer drags to re-lay the panes, with zoom and
 * close. One element in two sizes in the card's top right corner,
 * taking no height: at rest a small translucent mark, and only when the pane has
 * state (a stack, a shared page, a zoom), which takes no press; once the
 * pointer rests on that corner (`handleZone.ts`), or with the
 * keys on one of its buttons, the handle itself. It widens leftward; its
 * right edge never moves.
 *
 * Every button is a `pane` command, so the keys and `devhub pane …` do the
 * same. In a locked tab only what applies is there: zoom, and the state.
 * What its page can be asked for from here besides (`menu`) is its context
 * menu.
 */

import { IconButton } from "../components/IconButton";
import { staysIn } from "../window/focusAt";
import { keepFocus } from "../window/keyboard";
import type { PageId } from "../../model/pageId";
import { LineSign, CLOSE_SIGN } from "../components/signs";
import { useState, type CSSProperties, type ReactNode } from "react";
import type { PageLook } from "../../model/pageKinds";
import { GripGlyph } from "../components/GripGlyph";
import { Glyph } from "../components/sidebar/icons";
import { openRowMenu, type RowMenuItem } from "../components/sidebar/rowMenu";

const LAYERS = (
  <LineSign>
    <path d="M8 2.5 2.5 5.5 8 8.5l5.5-3z" />
    <path d="M2.5 8.5 8 11.5l5.5-3" />
    <path d="M2.5 11 8 14l5.5-3" />
  </LineSign>
);
const BACK = (
  <LineSign>
    <path d="M9.5 3.5 5 8l4.5 4.5" />
  </LineSign>
);
const DETACH = (
  <LineSign>
    <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
    <path d="M8 3v10" />
  </LineSign>
);
const SHARED = (
  <LineSign>
    <rect x="2.5" y="5.5" width="7" height="7" rx="1.5" />
    <path d="M6.5 5.5v-1A1.5 1.5 0 0 1 8 3h4A1.5 1.5 0 0 1 13.5 4.5v4A1.5 1.5 0 0 1 12 10h-1" />
  </LineSign>
);
/** What the mark of a tab typed into as a whole says, wherever it is drawn. */
export const BROADCASTING =
  "同時入力中: このタブのどのターミナルに入力しても、すべてのターミナルに入力されます";
/** The same where a press stops it. */
export const BROADCASTING_STOPS = `${BROADCASTING}。押すと止めます`;
/** The pane line that stops it. */
export const STOP_BROADCASTING = ["broadcast", "off"] as const;

/** Broadcast: one source, its waves going out both ways. */
export function BroadcastGlyph() {
  return (
    <LineSign>
      <circle cx="8" cy="8" r="1.2" />
      <path d="M5.4 5.4a3.7 3.7 0 0 0 0 5.2M10.6 5.4a3.7 3.7 0 0 1 0 5.2M3.3 3.5a6.4 6.4 0 0 0 0 9M12.7 3.5a6.4 6.4 0 0 1 0 9" />
    </LineSign>
  );
}
const ZOOM = (
  <LineSign>
    <path d="M9.5 3H13v3.5M6.5 13H3V9.5M13 3 9 7M3 13l4-4" />
  </LineSign>
);
const UNZOOM = (
  <LineSign>
    <path d="M13 6.5H9.5V3M3 9.5h3.5V13M9.5 6.5 13 3M6.5 9.5 3 13" />
  </LineSign>
);
const DRAG_TO_MOVE = "ドラッグして移動";

const CLOSE = <LineSign>{CLOSE_SIGN}</LineSign>;

/** The glyph of a page: its kind's, the Sidebar's where it has one, or the file tree's. */
export function PageKindGlyph({ of }: { readonly of: PageLook }) {
  if (of === "agent") return <Glyph name="conversation" />;
  // Two bubbles, the one behind seen past the one in front.
  if (of === "group")
    return (
      <LineSign>
        <path d="M3.5 6h5A1.5 1.5 0 0 1 10 7.5v2A1.5 1.5 0 0 1 8.5 11H6l-2.5 2v-2A1.5 1.5 0 0 1 2 9.5v-2A1.5 1.5 0 0 1 3.5 6Z" />
        <path d="M6 3.5A1.5 1.5 0 0 1 7.5 3h5A1.5 1.5 0 0 1 14 4.5v3A1.5 1.5 0 0 1 12.5 9" />
      </LineSign>
    );
  // A tree's rows: a stem, and what hangs from it.
  if (of === "fileTree")
    return (
      <LineSign>
        <path d="M2.5 3.5h5M4.5 3.5v9H7M4.5 8H7M9 8h4.5M9 12.5h4.5" />
      </LineSign>
    );
  if (of === "board") return <Glyph name="orchestrator" />;
  if (of === "editor")
    return (
      <LineSign>
        <path d="M4 2.5h5.5L12 5v8.5H4z" />
        <path d="M6 8h4M6 10.5h4" />
      </LineSign>
    );
  if (of === "browser")
    return (
      <LineSign>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M2.5 8h11M8 2.5c2 2 2 9 0 11M8 2.5c-2 2-2 9 0 11" />
      </LineSign>
    );
  if (of === "page")
    return (
      <LineSign>
        <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
        <path d="M2.5 6h11" />
      </LineSign>
    );
  return <Glyph name="terminal" />;
}

/**
 * Where a pane's handle is asked for: the handle's own grip, in the
 * card's top right corner, where the open handle has it. It is only looked
 * at: a press before the handle has opened goes to the page.
 */
export function HandleGrip({
  style,
  shown,
}: {
  readonly style: CSSProperties;
  readonly shown: boolean;
}) {
  return (
    <span
      className="pane-grip"
      data-shown={shown ? "" : undefined}
      style={style}
      aria-hidden="true"
    >
      <GripGlyph />
    </span>
  );
}

export interface PaneHandleProps {
  readonly pane: PageId;
  readonly style: CSSProperties;
  /** It was asked for from the card's corner (`handleZone.ts`). */
  readonly near: boolean;
  /** The glyph of the page beneath the one shown, when the pane is a stack. */
  readonly beneath: PageLook | undefined;
  /** The page has panes in several tabs. */
  readonly shared: boolean;
  readonly zoomed: boolean;
  /**
   * It receives its tab's broadcast: what is typed in any terminal of the
   * tab is typed here too. Said at rest; a press turns the broadcast off.
   */
  readonly broadcast: boolean;
  /** Its tab is locked: no grip, no close, no detach. */
  readonly locked: boolean;
  /** It is one of two bound panes: closing it closes both. */
  readonly bound: boolean;
  /** The pane is being dragged by its grip: the handle stays open. */
  readonly dragged: boolean;
  readonly act: (words: readonly string[]) => void;
  /** What a right-click on it offers. Absent: nothing. */
  readonly menu?: readonly RowMenuItem[];
  /** A press on the grip: the drag's start (`PaneApp.tsx`). */
  readonly onGrip?: (event: React.PointerEvent<HTMLElement>) => void;
}

export function PaneHandle({
  pane,
  style,
  near,
  beneath,
  shared,
  zoomed,
  broadcast,
  locked,
  bound,
  dragged,
  act,
  menu,
  onGrip,
}: PaneHandleProps) {
  const stack = beneath !== undefined;
  // The handle is open once asked for, under the pointer, with the keys on one of
  // its buttons, and while its pane is dragged: said once, here
  // (`data-open`), and the sheet draws the two forms from it.
  const [under, setUnder] = useState(false);
  const [keyed, setKeyed] = useState(false);
  const open = near || dragged || under || keyed;
  const button = (
    name: string,
    title: string,
    glyph: ReactNode,
    words: readonly string[],
    more: Record<string, string | undefined> = {},
  ) => (
    <IconButton
      small
      className="pane-handle-button"
      label={title}
      data-act={name}
      {...more}
      onPress={() => {
        act(words);
      }}
    >
      {glyph}
    </IconButton>
  );
  return (
    <div
      className="pane-handle"
      data-pane={pane}
      data-open={open ? "" : undefined}
      data-stateless={
        !stack && !shared && !zoomed && !broadcast ? "" : undefined
      }
      style={style}
      onMouseDown={keepFocus}
      onContextMenu={
        menu === undefined || menu.length === 0
          ? undefined
          : (event) => {
              event.preventDefault();
              openRowMenu(menu, { x: event.clientX, y: event.clientY });
            }
      }
      onPointerEnter={() => {
        setUnder(true);
      }}
      onPointerLeave={() => {
        setUnder(false);
      }}
      onFocus={() => {
        setKeyed(true);
      }}
      onBlur={(event) => {
        if (!staysIn(event.currentTarget, event)) setKeyed(false);
      }}
    >
      {stack ? (
        <span
          className="pane-handle-mark pane-handle-stack"
          data-says=""
          role="img"
          aria-label="重なったページ"
          title="下に別のページがあります"
        >
          {LAYERS}
          <span className="pane-handle-beneath">
            <PageKindGlyph of={beneath} />
          </span>
        </span>
      ) : null}
      {/* Only the page on top leaves: what is beneath is not asked to end. */}
      {stack
        ? button("back", "下のページに戻る", BACK, ["close", pane, "--top"])
        : null}
      {stack && !locked
        ? button("detach", "右のペーンに切り離す", DETACH, ["detach", pane])
        : null}
      {shared ? (
        <span
          className="pane-handle-mark"
          data-says=""
          role="img"
          aria-label="共有ページ"
          title="ほかのタブにも表示されるページ"
        >
          {SHARED}
        </span>
      ) : null}
      {broadcast
        ? button(
            "broadcast",
            BROADCASTING_STOPS,
            <BroadcastGlyph />,
            STOP_BROADCASTING,
            { "data-says": "", "data-tone": "warning", "aria-pressed": "true" },
          )
        : null}
      {button(
        "zoom",
        zoomed ? "ズームを解除" : "ズーム",
        zoomed ? UNZOOM : ZOOM,
        ["zoom", pane],
        zoomed ? { "data-says": "", "aria-pressed": "true" } : {},
      )}
      {locked
        ? null
        : button("close", bound ? "2 つとも閉じる" : "閉じる", CLOSE, [
            "close",
            pane,
          ])}
      {/* Last, at the edge the handle widens from: where the grip is
          at rest, so the pointer that opened the handle is on it already. */}
      {locked || onGrip === undefined ? null : (
        <span
          className="pane-handle-grip"
          role="img"
          aria-label={DRAG_TO_MOVE}
          title={bound ? "ドラッグして 2 つとも移動" : DRAG_TO_MOVE}
          onPointerDown={onGrip}
        >
          <GripGlyph />
        </span>
      )}
    </div>
  );
}
