/**
 * Smart Buttons: what an idle GUI Agent's pane offers to say next.
 *
 * Commit, push, open a pull request, get a draft ready, answer review
 * comments, fix CI — the moves that come up over and over while work is under
 * way, each a sentence the person would otherwise type. A button is only ever
 * *the same act the Agent actions sheet performs*: it fills in a template the
 * person owns and queues it for the Agent (`runAgentAction`). There is no git
 * run here and no GitHub call; what the Agent does with the sentence is its
 * own business, which is the whole reason this is a message and not a
 * command. Until it goes it is among the conversation's waiting messages
 * (`QueuedMessages`), and then in the transcript — nothing here says "sent".
 *
 * **When.** Only while the Agent is idle, and only the actions whose
 * trigger's condition holds for the Workspace's repository right now — the
 * rule is `smartButtonTriggers` in `model/agentActions.ts`, read from the
 * repository status main already publishes. So a button disappears on its
 * own the moment its condition stops holding or the Agent starts working.
 * Every action under a trigger that holds is offered, unless its `button` is
 * off in Settings; the Agent actions sheet lists every action regardless.
 *
 * **Shape.** One row: the grip it is dragged by, the automatic actions' bolt, then a pill per button,
 * flush right, wrapping only when the pane is too narrow for it. No box round
 * it: what to say next is the composer's accessory, so it stands on the
 * composer's edge rather than floating over the transcript as a card.
 *
 * **Where.** On the composer's top edge, or on the panels that stand on it
 * (the Agent's goal, its loop). The box can be dragged anywhere in
 * the pane by any part of it, a button included: a press that moves past
 * `DRAG_THRESHOLD` is a drag and presses nothing, one that does
 * not is a click. From the keyboard, ⌥ and an arrow move it while anything in
 * it has focus. Within `SMART_BUTTONS_SNAP` pixels of the composer's top or
 * right edge it snaps to it and stays anchored there as that grows and moves;
 * anywhere else it is free. Main remembers where, for every GUI Agent
 * (`model/smartButtons.ts`); a double-click on the box's own ground, or
 * ⌥Home, puts it back. What is drawn is always clamped to the pane as it is
 * now, so a smaller window never hides it.
 *
 * **How it looks.** At full strength whenever it is there: outlined pills on
 * the conversation's own ground (`smartButtons.css`). It used to rest as a
 * ghost at 40%, which over a scrolled transcript read as UI half gone.
 *
 * **Automatic.** The bolt in the header opens a switch for every action that
 * may be automatic (`AUTOMATIC_TRIGGERS`), each with what makes it fire: switched
 * on, the action is sent on its own the moment its condition holds — main
 * decides when (`model/automaticActions.ts`) — for this Agent only, off until
 * switched on. A button whose action is switched on is edged in the accent
 * (the header's bolt stays the only switch); one whose condition does not hold
 * is still drawn, in its place, but not pressable (`aria-disabled`). The box is there whenever the
 * Agent has such an action, not only while a button is offered; with no
 * button offered and nothing switched on it shows only while the pane is
 * pointed at.
 */

import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { AgentWire } from "../../ipc/appShell";
import type { AgentActionWire } from "../../ipc/agentActions";
import { placeCommandOf, placeShortcuts } from "../../editor/page/personKeymap";
import { MOVE_COMMAND_IDS } from "../../model/pagePlaces";
import { isAutomaticTrigger } from "../../model/automaticActions";
import { motionMs } from "../motion";
import {
  clampOffset,
  defaultSpot,
  draggedOffset,
  isAnchoredSpot,
  restingSpot,
  sameSpot,
  type SmartButtonsOffset,
  type SmartButtonsSpot,
  snapSpot,
  spotOffset,
} from "../../model/smartButtons";
import { GripGlyph } from "../components/GripGlyph";
import { useAgentsPart } from "./AgentsContext";
import { useSnapGlide } from "./snapGlide";
import "./smartButtons.css";
import {
  type SmartButtonLine,
  smartButtonLines,
  usePresence,
} from "./smartButtonLines";
import { useMetrics, useRoom } from "./smartButtonsMetrics";
import { AutomaticMenu, FIRES_WHEN } from "./AutomaticMenu";
import { DRAG_THRESHOLD } from "../../model/hand";

/**
 * How the row meets the composer it stands on: inset from its right edge past
 * its rounded corner, and 8px (`--space-2`) clear of its top.
 */
const SPACING = { inset: 16, gap: 8 } as const;

/** How far an arrow key moves the box, in pixels. */
const KEY_STEP = 8;

interface SmartButtonsProps {
  readonly agent: AgentWire;
  /** Where main remembers the box was put, if anywhere. */
  readonly stored: SmartButtonsSpot | undefined;
}

/**
 * The box, while there is anything in it: a button on offer, or an action
 * that may be automatic. The actions arrive after the page at a start, so the
 * box is mounted with them, and measures itself as it is.
 */
export function SmartButtons({ agent, stored }: SmartButtonsProps) {
  const repositoryStatus = useAgentsPart("repositoryStatus");
  const agentActions = useAgentsPart("agentActions");
  const repository = repositoryStatus.workspaces.find(
    (entry) => entry.workspaceId === agent.workspaceId,
  );
  const lines = smartButtonLines(agent, repository, agentActions);
  const automatic = agentActions.filter((action) =>
    isAutomaticTrigger(action.trigger),
  );
  return lines.length === 0 && automatic.length === 0 ? null : (
    <SmartButtonsBox
      agent={agent}
      stored={stored}
      lines={lines}
      automatic={automatic}
    />
  );
}

function SmartButtonsBox({
  agent,
  stored,
  lines,
  automatic,
}: SmartButtonsProps & {
  readonly lines: readonly SmartButtonLine[];
  /** The actions that may be automatic: the menu's. */
  readonly automatic: readonly AgentActionWire[];
}) {
  const runAgentAction = useAgentsPart("runAgentAction");
  const dispatch = useAgentsPart("dispatch");
  const offered = lines.filter((line) => line.active);
  const ticked = agent.automaticActions ?? [];
  const [menuOpen, setMenuOpen] = useState(false);
  const own = useRef<HTMLDivElement | null>(null);
  const present = usePresence(lines);
  const measured = useMetrics(own, agent, present.length + (menuOpen ? 1 : 0));
  const waiting = measured === "waiting";
  const metrics = waiting ? undefined : measured;
  // Set only by a drop, double-click or key move: the one time the box's
  // position is allowed to glide. Never on mount, page switch or resize.
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  // Whether the press under way has moved far enough to be a drag: the click
  // it ends in is then swallowed.
  const dragged = useRef(false);
  // The press under way: the pointer that went down on the box, from its
  // down until its release, and nothing else. Only its moves, with its
  // button still held, move the box. It ends however the press ends — the
  // release, wherever in the page it lands; the press cancelled or its
  // capture lost; the page going out of sight; a context menu taking the
  // pointer; a move with no button held — so a press whose end this page did
  // not see is over, and no pointer that is only hovering can carry the box
  // off. The page losing the focus is none of these: a press beside a
  // browser's page that has the keys takes the focus and gives it back with
  // the button held (`window/pointerDrag.ts`). And
  // once dropped, the box stays where it was dropped until main answers,
  // whatever the pointer does meanwhile.
  const pressing = useRef<number | undefined>(undefined);
  const [drag, setDrag] = useState<{
    readonly pointer: { readonly x: number; readonly y: number };
    readonly from: SmartButtonsOffset;
    readonly to: SmartButtonsSpot | undefined;
  }>();
  // Mid-drag the box is exactly under the pointer; only going onto the
  // composer's edge and coming off it are animated (`snapGlide.ts`).
  useSnapGlide(own);
  /** The press is over without a drop: the box goes back to where it rests. */
  const endPress = () => {
    if (pressing.current === undefined) return;
    pressing.current = undefined;
    dragged.current = false;
    setDrag(undefined);
  };
  const endPressRef = useRef(endPress);
  endPressRef.current = endPress;
  const pressed = drag !== undefined;
  useEffect(() => {
    if (!pressed) return;
    // Bubbling, so the box's own release — which drops — is heard first.
    const end = () => endPressRef.current();
    const hidden = () => {
      if (document.visibilityState === "hidden") end();
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("contextmenu", end);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("contextmenu", end);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [pressed]);

  const fallback = defaultSpot(SPACING);
  const offsetOf = (spot: SmartButtonsSpot): SmartButtonsOffset =>
    metrics === undefined
      ? // Before the first measurement — the one render that precedes the
        // layout effect, never painted — the pane's corner.
        isAnchoredSpot(spot)
        ? { right: 0, bottom: 0 }
        : spot
      : clampOffset(
          spotOffset(spot, metrics.pane, metrics.anchor, metrics.box, SPACING),
          metrics.pane,
          metrics.box,
        );
  const put = stored ?? fallback;
  const rest =
    metrics === undefined
      ? put
      : restingSpot(put, metrics.pane, metrics.anchor, metrics.box);
  const resting = offsetOf(rest);
  useRoom(
    own,
    isAnchoredSpot(rest) && rest.anchored === "top"
      ? metrics === undefined
        ? undefined
        : metrics.box.height + SPACING.gap
      : 0,
  );
  const shownSpot = drag?.to ?? rest;
  const drawn = offsetOf(shownSpot);
  /** The spot a box at this offset belongs at, snapped if near the anchor. */
  const snapped = (offset: SmartButtonsOffset): SmartButtonsSpot =>
    metrics === undefined
      ? offset
      : snapSpot(offset, metrics.pane, metrics.anchor, metrics.box, SPACING);
  const place = (spot: SmartButtonsSpot | undefined) => {
    setSettling(true);
    clearTimeout(settleTimer.current);
    // As long as the glide onto the spot takes (`smartButtons.css`).
    settleTimer.current = setTimeout(
      () => setSettling(false),
      motionMs("--motion-slow"),
    );
    return dispatch({
      type: "place_smart_buttons",
      // Dropped on the default spot is the default spot: forgotten.
      ...(spot === undefined || sameSpot(spot, fallback) ? {} : { spot }),
    });
  };
  const anchored = isAnchoredSpot(shownSpot) ? shownSpot.anchored : undefined;
  const setAutomatic = (actionId: string, on: boolean) =>
    dispatch({
      type: "set_automatic_action",
      agentId: agent.id,
      actionId,
      automatic: on,
    });

  let arriving = 0;
  return (
    <div
      ref={own}
      className="smart-buttons"
      role="toolbar"
      aria-label="Smart Buttons"
      aria-orientation="horizontal"
      data-placed={stored === undefined ? "default" : "moved"}
      {...(anchored === undefined ? {} : { "data-anchored": anchored })}
      {...(drag?.to === undefined ? {} : { "data-dragging": "" })}
      {...(settling ? { "data-settling": "" } : {})}
      {...(offered.length === 0 && ticked.length === 0 && !menuOpen
        ? { "data-quiet": "" }
        : {})}
      {...(waiting ? { "data-waiting": "", "aria-hidden": true } : {})}
      aria-keyshortcuts={placeShortcuts("move", ...MOVE_COMMAND_IDS)}
      title="ドラッグで移動。入力欄の近くでは吸着してそこに留まる。ボタンの間をダブルクリックすると元に戻る。"
      style={{
        right: `${String(drawn.right)}px`,
        bottom: `${String(drawn.bottom)}px`,
        ...(waiting ? { visibility: "hidden" as const } : {}),
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.isPrimary === false) return;
        // The Auto panel's switches are its own; nothing in it moves the box.
        if ((event.target as Element).closest(".smart-buttons-menu")) return;
        dragged.current = false;
        pressing.current = event.pointerId;
        setDrag({
          pointer: { x: event.clientX, y: event.clientY },
          from: resting,
          to: undefined,
        });
      }}
      onPointerMove={(event) => {
        if (pressing.current !== event.pointerId) return;
        // No button held: the press ended where this view did not hear it
        // (another view took the pointer, the window lost focus). Hovering
        // never moves the box.
        if ((event.buttons & 1) === 0) {
          endPress();
          return;
        }
        if (drag === undefined || metrics === undefined) return;
        const moved = {
          x: event.clientX - drag.pointer.x,
          y: event.clientY - drag.pointer.y,
        };
        // Under the threshold the press is a click, of whatever it is on: a
        // double-click is two of those, and neither is a place to remember.
        if (
          drag.to === undefined &&
          Math.hypot(moved.x, moved.y) < DRAG_THRESHOLD
        ) {
          return;
        }
        if (drag.to === undefined) {
          // Now a drag. The pointer is the box's until it lets go — taken
          // only now, so a click is never taken from the button it is on.
          dragged.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        setDrag({
          ...drag,
          to: snapped(
            draggedOffset(drag.from, moved, metrics.pane, metrics.box),
          ),
        });
      }}
      onPointerUp={(event) => {
        if (pressing.current !== event.pointerId) return;
        pressing.current = undefined;
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        const to = drag?.to;
        if (to === undefined) {
          setDrag(undefined);
          return;
        }
        // Held where it was dropped until main's snapshot says so, then
        // drawn from the snapshot; a refusal goes to the page's root and
        // the box goes back to where main still has it.
        void place(to).finally(() => setDrag(undefined));
      }}
      onPointerCancel={endPress}
      onLostPointerCapture={endPress}
      // The click that ends a drag presses nothing, whatever it lands on.
      onClickCapture={(event) => {
        if (!dragged.current) return;
        dragged.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        // On the box's own ground: a double-click on a button is two clicks.
        if ((event.target as Element).closest("button, .smart-buttons-menu"))
          return;
        void place(undefined);
      }}
      onKeyDown={(event) => {
        const way = placeCommandOf("move", event.nativeEvent);
        if (way === undefined) return;
        if (way === "reset") {
          event.preventDefault();
          void place(undefined);
          return;
        }
        const step = {
          left: { x: -KEY_STEP, y: 0 },
          right: { x: KEY_STEP, y: 0 },
          up: { x: 0, y: -KEY_STEP },
          down: { x: 0, y: KEY_STEP },
        }[way];
        if (metrics === undefined) return;
        event.preventDefault();
        void place(
          snapped(draggedOffset(resting, step, metrics.pane, metrics.box)),
        );
      }}
    >
      <span className="smart-buttons-grip" aria-hidden="true">
        <GripGlyph />
      </span>
      {automatic.length > 0 ? (
        <div className="smart-buttons-header">
          <AutomaticMenu
            agent={agent}
            choices={automatic}
            ticked={ticked}
            open={menuOpen}
            setOpen={setMenuOpen}
            set={setAutomatic}
          />
        </div>
      ) : null}
      {present.map(({ line: { action, active }, exiting, entering }) => {
        const on = ticked.includes(action.id);
        const when = FIRES_WHEN[action.trigger];
        // Lines arriving together pop in one after another, top first.
        const order = entering ? arriving++ : 0;
        return (
          <div
            key={action.id}
            className="smart-button-line"
            {...(on ? { "data-automatic": "" } : {})}
            {...(entering
              ? {
                  "data-entering": "",
                  style: { "--smart-order": order } as CSSProperties,
                }
              : {})}
            {...(exiting ? { "data-exiting": "", "aria-hidden": true } : {})}
            {...(exiting ? { inert: true } : {})}
          >
            <button
              type="button"
              className="mac-button smart-button"
              data-size="small"
              {...(active
                ? {
                    title: `${action.displayName} — ${agent.name} に送信${on ? "（自動: 自動でも送信）" : ""}`,
                    onClick: () => {
                      void runAgentAction(agent.id, action.id);
                    },
                  }
                : {
                    "aria-disabled": true,
                    "data-waiting": "",
                    title: `${action.displayName} — 条件が成り立つと ${agent.name} に自動で送信${when === undefined ? "" : `（${when.toLowerCase()}）`}`,
                  })}
            >
              <span className="smart-button-words">{action.displayName}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
