/**
 * A picture, page or deck of an answer, opened large: an overlay over the
 * Agents page, the rest dimmed behind it.
 *
 * What opens it is the drawing itself — a click on a picture (a diagram, a
 * chart, an SVG, an embedded image) or on a slide, or the header's enlarge
 * button for a page, whose frame takes its own clicks. A picture is fitted to
 * the window; a click on it shows it at its own size, scrolling inside the
 * overlay to pan, and a click again fits it. A page is the same sandboxed
 * frame, large; a deck is the slide viewer, large, ←/→ still flipping.
 *
 * It is above everything in the window's content area: in its own page over
 * the whole view, and — where another view is laid over this page's, as the
 * conversation beside the Orchestrator's board is — with this page's view
 * stacked over that one while it is open (`lightboxLayer.ts`).
 *
 * Esc, the close button or a click outside the content closes it, and the
 * focus goes back where it was at once, while it fades. It arrives the way a
 * popover does (a fade and a small scale, `picker-popover-in` on the
 * motion tokens), and without motion when the person asks for less.
 */

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { leavesBy } from "../components/shell/leavesBy";
import { floatLayer } from "../window/floats";
import { motionMs } from "../motion";
import { CloseIcon } from "./icons";
import { lightboxOpened } from "./lightboxLayer";

export function Lightbox({
  label,
  onClose,
  onKeyDown,
  children,
}: {
  /** What is open, for the dialog's accessible name: "Mermaid diagram". */
  readonly label: string;
  readonly onClose: () => void;
  /** Keys the content answers (a deck's ←/→); Esc is the overlay's. */
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  /** Where the press of the click now ending began. */
  const pressed = useRef<EventTarget | null>(null);
  // Closed by a Back or a Forward while open, too (`closeTopLightbox`).
  const close = useRef(onClose);
  close.current = onClose;
  /** Fading, already closed for everything but the eye. */
  const [leaving, setLeaving] = useState(false);
  /** What closing gives back at once: the keys, and Back and Forward. */
  const givesBack = useRef<() => void>(() => undefined);
  const gone = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leave = () => {
    if (gone.current !== undefined) return;
    const ms = motionMs("--motion-exit");
    if (ms === 0) {
      close.current();
      return;
    }
    givesBack.current();
    setLeaving(true);
    gone.current = setTimeout(() => close.current(), ms);
  };
  const leaves = useRef(leave);
  leaves.current = leave;
  useEffect(() => {
    const before = document.activeElement;
    const closed = lightboxOpened(() => leaves.current());
    dialog.current?.focus();
    let given = false;
    const give = () => {
      if (given) return;
      given = true;
      closed();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
    givesBack.current = give;
    return () => {
      clearTimeout(gone.current);
      give();
    };
  }, []);
  return createPortal(
    <div
      className="conversation-lightbox"
      data-lightbox=""
      data-leaving={leaving ? "" : undefined}
      inert={leaving}
      // Its presses and clicks are its own: through the portal they would
      // bubble to the React tree it opened from (a graph popover, the
      // escalation page), and an outside-click check there must not see
      // them (`withinLightbox`). It closes on the click, not the press, so
      // the press's click cannot land on whatever is under it once gone.
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
        pressed.current = event.target;
      }}
      onClick={(event) => {
        event.stopPropagation();
        const from = pressed.current;
        pressed.current = null;
        if (from !== event.target) return;
        if (
          event.target === event.currentTarget ||
          event.target === dialog.current
        )
          leave();
      }}
    >
      <div
        ref={dialog}
        className="conversation-lightbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (leavesBy(event)) {
            leave();
            return;
          }
          onKeyDown?.(event);
        }}
      >
        {children}
        <button
          type="button"
          className="mac-icon-button conversation-copy conversation-lightbox-close"
          data-size="small"
          aria-label="閉じる"
          title="閉じる"
          onClick={leave}
        >
          <CloseIcon />
        </button>
      </div>
    </div>,
    floatLayer(document),
  );
}

/**
 * A picture filling the window — enlarged past its own size when the window
 * is the larger (the person: 「拡大画像、100%以上になってもいいので画面全体
 * に」) — and a click shows it at its own pixels, scrolled to pan, and back.
 * Its size is the one given, else its own once it has loaded.
 */
export function LightboxPicture({
  src,
  alt,
  width,
  height,
}: {
  readonly src: string;
  readonly alt: string;
  readonly width?: number;
  readonly height?: number;
}) {
  const [actual, setActual] = useState(false);
  const [natural, setNatural] = useState<
    { readonly width: number; readonly height: number } | undefined
  >(undefined);
  const size =
    width !== undefined && height !== undefined ? { width, height } : natural;
  return (
    <div
      className="conversation-lightbox-stage"
      data-actual={actual || undefined}
    >
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        // Fitted: as large as the window lets it be, its own shape kept;
        // at its own size, that size.
        style={
          !actual && size !== undefined && size.height > 0
            ? {
                width: `min(calc(100vw - 64px), calc((100vh - 64px) * ${size.width / size.height}))`,
              }
            : undefined
        }
        onLoad={(event) => {
          const image = event.currentTarget;
          if (image.naturalWidth > 0 && image.naturalHeight > 0)
            setNatural({
              width: image.naturalWidth,
              height: image.naturalHeight,
            });
        }}
        draggable={false}
        title={actual ? "ウインドウに合わせる" : "実際のサイズ"}
        onClick={() => setActual((shown) => !shown)}
      />
    </div>
  );
}

/**
 * Whether an event's target is inside an open lightbox: a document-level
 * outside-click check (a popover's, a menu's) ignores those, since the
 * lightbox, portalled to the body, is outside every layer under it.
 */
export function withinLightbox(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest("[data-lightbox]") !== null
  );
}

/** Whether a click on a drawing should open it: a plain click, not a selection. */
export function opensLightbox(event: {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}): boolean {
  const selection = window.getSelection();
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    (selection === null || selection.isCollapsed)
  );
}
