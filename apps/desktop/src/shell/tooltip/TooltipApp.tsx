/**
 * The tooltip a Sidebar row raises: one box with a list of facts in it,
 * drawn in the window's document beside the row.
 *
 * Over everything (`--z-tooltip`), and against the *window*, not the
 * Sidebar's column, so the sentence runs out over the editor the way a
 * tooltip is supposed to: where it goes is `tooltipRect`'s
 * (`model/windowLayout.ts`), given the row's rectangle the row said
 * (`tooltipState.ts`) and the size the box came out here. The box wraps to
 * the room `tooltipRoom` leaves and stops at its height rather than growing
 * past the window.
 *
 * The pointer on the box is the row's tooltip held: the row's leave is only
 * a release (`releaseTooltip`), and arriving here keeps it up.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Lingers } from "../motion";
import { shellBridge } from "../window/bridge";
import { toAppError } from "../failure";
import { isGitHubPage } from "../githubPage";
import {
  setTooltipSize,
  tooltipPlacement,
  tooltipPointerIs,
  tooltipRequest,
  watchTooltip,
} from "./tooltipState";
import type { Size } from "../../model/geometry";
import { tooltipRect, tooltipRoom } from "../../model/windowLayout";
import { Glyph } from "../components/sidebar/icons";
import { StatusPicture } from "../components/StatusMark";
import { useCopied } from "../components/shell/copying";
import type { TooltipFactLine, TooltipMeterLine } from "./lines";
import { RETRY_LABEL } from "../../model/noticeWords";
import { REGISTER_SECRET } from "../../model/secretRef";
import { resetsIn, resetTime } from "../resetTime";
import { usageShareWords } from "../../model/usage";
import { usageLevel } from "../usageLevel";

/** One that follows another within this appears with no fade. */
const FOLLOWS_MS = 300;

/**
 * One of the box's links, followed.
 *
 * `preventDefault` because the window's document is never navigating
 * anywhere: following the link in place would replace DevHub with GitHub's
 * page. The URL leaves through main, the
 * way every link DevHub draws does, and only when it is a GitHub page — the
 * three places a row's facts name — whatever the line arrived carrying.
 */
function useFollow(): (
  href: string,
  event: { preventDefault(): void },
) => void {
  return useCallback((href, event) => {
    event.preventDefault();
    if (!isGitHubPage(href)) return;
    void shellBridge()
      .openLink(href)
      // What began here is raised and never drawn here: the box has no room
      // for a failure, so it goes to where the window draws failures. A click that quietly did nothing is the failure this catch
      // exists to prevent.
      .catch((error: unknown) => shellBridge().raiseFailure(toAppError(error)));
  }, []);
}

/** The box's size, as it is drawn, for `tooltipRect`; and whether it is cut short. */
function useMeasure(drawn: unknown): (element: HTMLElement | null) => void {
  const element = useRef<HTMLElement | null>(null);
  const measure = useCallback((next: HTMLElement | null) => {
    element.current = next;
  }, []);
  useEffect(() => {
    const node = element.current;
    if (!node || drawn === undefined) return;
    let live = true;
    const take = () => {
      if (!live || !node.isConnected) return;
      const capped = node.scrollHeight > node.clientHeight + 1;
      if (node.hasAttribute("data-capped") !== capped) {
        node.toggleAttribute("data-capped", capped);
      }
      const box = node.getBoundingClientRect();
      setTooltipSize({ width: box.width, height: box.height });
    };
    const resized = new ResizeObserver(take);
    resized.observe(node);
    const changed = new MutationObserver(take);
    changed.observe(node, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    void document.fonts?.ready.then(take);
    take();
    return () => {
      live = false;
      resized.disconnect();
      changed.disconnect();
    };
  }, [drawn]);
  return measure;
}

export function TooltipApp({
  windowSize,
  column,
}: {
  /** The window's content size. */
  readonly windowSize: Size;
  /** The Sidebar's visible trailing edge (`sidebarTrailingEdge`). */
  readonly column: number;
}) {
  const request = useSyncExternalStore(watchTooltip, tooltipRequest);
  const placement = useSyncExternalStore(watchTooltip, tooltipPlacement);
  const measure = useMeasure(request);
  const follow = useFollow();
  const hidden = useRef<number | undefined>(undefined);
  const instant = useRef(false);
  const shown = useRef(false);
  if (shown.current !== (request !== undefined)) {
    shown.current = request !== undefined;
    if (request === undefined) hidden.current = performance.now();
    else
      instant.current =
        hidden.current !== undefined &&
        performance.now() - hidden.current < FOLLOWS_MS;
  }
  if (request === undefined) return <Lingers>{null}</Lingers>;
  const { lines } = request;
  const room = tooltipRoom(windowSize);
  // Laid out where it cannot be seen until it has a size: how a sentence
  // wraps is the one thing only a laid-out box knows.
  const rect =
    placement === undefined
      ? undefined
      : tooltipRect(windowSize, placement, column);
  // Not `role="tooltip"`, and hidden from the accessibility tree outright:
  // the row's own accessible name is these same facts in words
  // (`rowDescription.ts` composes both), so a reader announced them as the
  // row was reached. Exposing them again would read the row twice, once as
  // itself and once as its own tooltip.
  return (
    <Lingers>
      <div
        className="mac-float tooltip-box"
        data-shape="code"
        data-instant={instant.current ? "" : undefined}
        // Except where it holds something to act on that the row does not: the
        // API part's button that registers its key, or reads it once more, which
        // a reader must be able to reach.
        aria-hidden={
          lines.some((line) => line.kind === "meter" && meterAct(line))
            ? undefined
            : "true"
        }
        ref={measure}
        data-placed={rect === undefined ? undefined : ""}
        // The most the box may be: the window less its margins. The box wraps
        // to this width and stops at this height, so what is measured is what
        // fits (`tooltipRoom`).
        style={{
          left: `${rect?.x ?? 0}px`,
          top: `${rect?.y ?? 0}px`,
          maxWidth: `min(var(--tooltip-max-width), ${room.width}px)`,
          maxHeight: `${room.height}px`,
        }}
        onPointerEnter={() => tooltipPointerIs(true)}
        onPointerLeave={() => tooltipPointerIs(false)}
      >
        {lines.map((line, index) =>
          // The lines of one tooltip have no identity of their own: they are a
          // row's facts in a fixed order, and a row that changes is a new list
          // from top to bottom. The index is the identity.
          line.kind === "meter" ? (
            <MeterLine key={index} line={line} now={Date.now()} />
          ) : (
            <FactLine key={index} line={line} follow={follow} />
          ),
        )}
      </div>
    </Lingers>
  );
}

function FactLine({
  line,
  follow,
}: {
  readonly line: TooltipFactLine;
  readonly follow: (href: string, event: { preventDefault(): void }) => void;
}) {
  const { icon, status } = line;
  const href =
    line.href !== undefined && isGitHubPage(line.href) ? line.href : undefined;
  return (
    <div
      className={`tooltip-line${line.style ? ` is-${line.style}` : ""}`}
      data-tone={line.tone}
    >
      {/* A line with no mark starts at the box's edge: the name and the
          path are the heading, and a heading indented past an empty
          column reads as a gap nobody meant. The marked facts below it
          keep their column. */}
      {/* The mark names itself on the element that draws it, so the
          colour a mark wears is a rule about that mark rather than a
          colour composed with the fact. One
          place decides what an open Issue's green is: this stylesheet,
          out of the same tokens the row's own marks light up with. */}
      {status !== undefined ? (
        <span className="tooltip-line-mark">
          <StatusPicture status={status} />
        </span>
      ) : icon ? (
        <span className="tooltip-line-mark" data-mark={icon}>
          <Glyph name={icon} />
        </span>
      ) : null}
      {/* Everything after the mark is one run of text, so a path's copy
          button flows in it like a character: it follows the path, wraps
          with it, and the qualifier carries on after it on the same line.
          The mark keeps its column; the words do not have columns. */}
      <span className="tooltip-line-body">
        {/* A fact that names a page is the link to it — the repository, the
            Issue, the pull request. The row's own marks have no hover of
            their own, so this box is where they are followed. Everything
            else is words. */}
        {href === undefined ? (
          <span className="tooltip-line-text">
            {withCopy(line.text, line.copy, line.text)}
          </span>
        ) : (
          <a
            className="tooltip-line-text tooltip-line-link"
            href={href}
            // Out of the tab order, because the box is out of the
            // accessibility tree; the box never holds the keyboard anyway.
            tabIndex={-1}
            onClick={(event) => follow(href, event)}
          >
            {line.text}
          </a>
        )}
        {/* A link's copy button is outside the link, so a click on it copies
            rather than follows. Nothing sends both today. */}
        {href !== undefined && line.copy !== undefined ? (
          <CopyPath path={line.copy} />
        ) : null}
        {/* Subdued words after the fact, on its line: where a Workspace is,
            beside its name; what a worktree was cut from, beside its path —
            with that path's own button right after the path. */}
        {line.qualifier === undefined || line.qualifier === "" ? null : (
          <>
            {" "}
            <span className="tooltip-line-qualifier">
              {withCopy(
                line.qualifier,
                line.qualifierCopy,
                line.qualifierCopyAfter,
              )}
            </span>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * Words with a path's copy button in them, right after the path.
 *
 * The button is an inline element in the text, like an emoji: it follows the
 * last character of the path and wraps with it. What keeps the two together
 * is a `nowrap` run holding the path's last character, the button and
 * whatever closes the words straight after it with no space (the bracket of
 * `(worktree of ~/src/widget)`), so the button can never begin a line on its
 * own and a bracket can never be left behind it. Only that much is held
 * together: a path is one long word, and holding all of it would push it past
 * the box's edge instead of letting it wrap.
 *
 * `after` is how the path is written in `text`; the button follows its last
 * occurrence. Absent or not found, it follows the whole text.
 */
function withCopy(
  text: string,
  copy: string | undefined,
  after: string | undefined,
): ReactNode {
  if (copy === undefined) return text;
  const at = after === undefined || after === "" ? -1 : text.lastIndexOf(after);
  const end = at < 0 ? text.length : at + after!.length;
  const rest = text.slice(end);
  // Held with the button only when it closes the words — no space in it.
  const held = /\s/u.test(rest) ? "" : rest;
  const free = held === "" ? rest : "";
  const chars = Array.from(text.slice(0, end));
  const last = chars.pop() ?? "";
  return (
    <>
      {chars.join("")}
      <span className="tooltip-copy-join">
        {last}
        <CopyPath path={copy} />
        {held}
      </span>
      {free}
    </>
  );
}

/**
 * A quiet button in the words of a path that puts its absolute form on the
 * clipboard: the small icon button, set in the line like a character of the
 * text, so it wraps with it (`withCopy`).
 *
 * It has no tooltip of its own — nothing small in DevHub's tooltips raises
 * one. A click copies through
 * main (`writeClipboard`); once the write lands the mark is a check for a
 * moment (`useCopied`), in place. A write that failed is raised, never confirmed. The
 * box stays up while the pointer is in it (`tooltipState.ts`), so this can
 * be reached.
 */
function CopyPath({ path }: { readonly path: string }) {
  const [copied, sayCopied] = useCopied<true>();
  return (
    <button
      type="button"
      className="mac-icon-button tooltip-copy"
      data-size="small"
      // Out of the tab order: the box is out of the accessibility tree and
      // never holds the keyboard.
      tabIndex={-1}
      data-copied={copied || undefined}
      onClick={(event) => {
        event.preventDefault();
        void shellBridge()
          .writeClipboard(path)
          .then(
            () => sayCopied(true),
            (error: unknown) => shellBridge().raiseFailure(toAppError(error)),
          );
      }}
    >
      <Glyph name={copied ? "copied" : "copy"} />
    </button>
  );
}

/**
 * A measure of use, as a labelled bar: what is measured and how much of it is
 * used on one line, the bar under it, and when it starts again under that.
 *
 * The words about time are worked out here, as the box is drawn, from this
 * page's clock (see `TooltipMeterLine`). A reading whose reset has passed
 * is history — what was used then, with nothing newer reported — and the
 * meter says so, its bar and number in the ink of what is unavailable, rather
 * than showing an old number as the present one. The bar's colour follows `usageLevel`, the rule every
 * usage meter in DevHub keeps.
 */
function MeterLine({
  line,
  now,
}: {
  readonly line: TooltipMeterLine;
  readonly now: number;
}) {
  const stale = line.resetsAt !== undefined && line.resetsAt <= now;
  const used = line.loading === true ? undefined : line.usedPercent;
  const act = meterAct(line);
  return (
    <div
      className="tooltip-meter"
      // History is not a warning: what was near its limit then is not now.
      data-level={stale ? "calm" : usageLevel(used)}
      data-stale={stale || undefined}
      data-loading={line.loading === true || undefined}
      data-estimate={line.estimate === true || undefined}
      title={line.explain}
    >
      <div className="tooltip-meter-head">
        <span className="tooltip-meter-label">{line.label}</span>
        <span
          className="tooltip-meter-value"
          data-unknown={used === undefined || undefined}
        >
          {line.loading === true
            ? "…"
            : used === undefined && line.note !== undefined
              ? // The note says why there is none.
                "—"
              : usageShareWords(used, line)}
        </span>
      </div>
      <div
        className="tooltip-meter-track"
        role={line.explain === undefined ? undefined : "img"}
        aria-label={line.explain}
      >
        <div
          className="tooltip-meter-fill"
          style={{ width: `${Math.min(Math.max(used ?? 0, 0), 100)}%` }}
        />
      </div>
      <div className="tooltip-meter-reset">
        {line.note ?? resetWords(line.resetsAt, now)}
        {act === undefined ? null : (
          <>
            {" "}
            <button
              type="button"
              className="tooltip-meter-act"
              onClick={() => {
                act
                  .run()
                  .catch((error: unknown) =>
                    shellBridge().raiseFailure(toAppError(error)),
                  );
              }}
            >
              {act.label}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** The button after a meter's words: what the person does about the API part's key. */
function meterAct(
  line: TooltipMeterLine,
): { readonly label: string; readonly run: () => Promise<void> } | undefined {
  const { register, readAgain } = line;
  if (register !== undefined)
    return {
      label: REGISTER_SECRET,
      run: () => shellBridge().registerSecret({ ref: register }),
    };
  return readAgain === undefined
    ? undefined
    : { label: RETRY_LABEL, run: () => shellBridge().readApiKeyAgain() };
}

function resetWords(resetsAt: number | undefined, now: number): string {
  if (resetsAt === undefined) return "リセット時刻の報告なし";
  const at = resetTime(resetsAt, now);
  return resetsAt <= now
    ? `${at} にリセット · 以降の報告なし`
    : `リセットまで${resetsIn(resetsAt, now)} · ${at}`;
}
