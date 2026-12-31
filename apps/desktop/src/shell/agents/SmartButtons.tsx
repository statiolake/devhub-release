/**
 * Smart Buttons: what an idle GUI Agent's pane offers to say next, and where
 * the row of them stands (`docs/agent-gui.md`, "Smart Buttons" and "Automatic
 * actions").
 *
 * There is no git run here and no GitHub call: a button is a sentence the
 * person would otherwise type, and what the Agent does with it is its own
 * business.
 */

import { AskButton } from "../components/AskButton";
import { ownPixels } from "../cssZoom";
import { repositoryOf } from "../../model/workspaceRepository";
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
import { AutomaticMenu, firesWhen } from "./AutomaticMenu";
import { followDrag, useGiveUp, takesHold } from "../window/pointerDrag";

/**
 * How the row meets the composer it stands on: inset from its right edge past
 * its rounded corner, and `--space-2` clear of its top.
 */
export const SPACING = { inset: 16, gap: 8 } as const;

/** How far an arrow key moves the box, in pixels. */
const KEY_STEP = 8;

export interface SmartButtonsProps {
  readonly agent: AgentWire;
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
  const repository = repositoryOf(repositoryStatus, agent.workspaceId);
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
  readonly automatic: readonly AgentActionWire[];
}) {
  const runAgentAction = useAgentsPart("runAgentAction");
  const dispatch = useAgentsPart("dispatch");
  const offered = lines.filter((line) => line.active);
  const ticked = agent.automaticActions ?? [];
  const [menuOpen, setMenuOpen] = useState(false);
  const own = useRef<HTMLDivElement | null>(null);
  const present = usePresence(lines);
  const look = useMetrics(own, agent, present.length + (menuOpen ? 1 : 0));
  const waiting = look?.kind === "waiting";
  const metrics = look?.kind === "measured" ? look.measured : undefined;
  // Set only by a drop, double-click or key move: the one time the box's
  // position is allowed to glide. Never on mount, page switch or resize.
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  // Gives up the press under way (`window/pointerDrag.ts`).
  const giveUp = useGiveUp();
  /** Where a drag has the box, from its first move until main has it there. */
  const [dragTo, setDragTo] = useState<SmartButtonsSpot>();
  useSnapGlide(own);

  const fallback = defaultSpot(SPACING);
  const offsetOf = (spot: SmartButtonsSpot): SmartButtonsOffset =>
    metrics === undefined
      ? // Before the first measurement — the one render that precedes the
        // layout effect, never painted — the pane's corner.
        spot.kind === "anchored"
        ? { right: 0, bottom: 0 }
        : spot
      : clampOffset(
          spotOffset(spot, metrics, SPACING),
          metrics.pane,
          metrics.box,
        );
  const put = stored ?? fallback;
  const rest = metrics === undefined ? put : restingSpot(put, metrics);
  useRoom(
    own,
    rest.kind === "anchored" && rest.edge === "top"
      ? metrics === undefined
        ? undefined
        : metrics.box.height + SPACING.gap
      : 0,
  );
  const shownSpot = dragTo ?? rest;
  const drawn = offsetOf(shownSpot);
  const snapped = (offset: SmartButtonsOffset): SmartButtonsSpot =>
    metrics === undefined
      ? { kind: "free", ...offset }
      : snapSpot(offset, metrics, SPACING);
  const place = (spot: SmartButtonsSpot | undefined) => {
    setSettling(true);
    clearTimeout(settleTimer.current);
    // As long as the glide onto the spot takes (`smartButtons.css`).
    settleTimer.current = setTimeout(
      () => setSettling(false),
      motionMs("--motion-slow"),
    );
    return dispatch({
      kind: "place_smart_buttons",
      ...(spot === undefined || sameSpot(spot, fallback) ? {} : { spot }),
    });
  };
  const now = useRef({ metrics, snapped, place });
  now.current = { metrics, snapped, place };
  const anchored = shownSpot.kind === "anchored" ? shownSpot.edge : undefined;
  const setAutomatic = (actionId: string, on: boolean) =>
    dispatch({
      kind: "set_automatic_action",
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
      {...(dragTo === undefined ? {} : { "data-dragging": "" })}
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
        if (!takesHold(event)) return;
        // The Auto panel's switches are its own; nothing in it moves the box.
        if ((event.target as Element).closest(".smart-buttons-menu")) return;
        const row = event.currentTarget;
        // From where it is drawn: a drop main has not answered yet is there.
        const from = drawn;
        const { clientX, clientY } = event;
        let to: SmartButtonsSpot | undefined;
        giveUp.current?.();
        giveUp.current = followDrag(event.nativeEvent, {
          on: (event.target as Element).closest("button") ?? row,
          moved: (at) => {
            const { metrics, snapped } = now.current;
            if (metrics === undefined) return;
            const by = {
              x: ownPixels(row, at.clientX - clientX),
              y: ownPixels(row, at.clientY - clientY),
            };
            to = snapped(draggedOffset(from, by, metrics.pane, metrics.box));
            setDragTo(to);
          },
          ended: (how) => {
            giveUp.current = undefined;
            if (to === undefined) return;
            if (how !== "let-go") {
              // Over without a drop: the box goes back to where it rests.
              setDragTo(undefined);
              return;
            }
            // Held where it was dropped until main's snapshot says so, then
            // drawn from the snapshot; a refusal goes to the page's root and
            // the box goes back to where main still has it.
            const dropped = to;
            void now.current
              .place(dropped)
              // A drag begun meanwhile has the box: it stays that one's.
              .finally(() =>
                setDragTo((at) => (at === dropped ? undefined : at)),
              );
          },
        });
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
          snapped(draggedOffset(drawn, step, metrics.pane, metrics.box)),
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
        const when = firesWhen(action.trigger);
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
            {/* Main looks at the repository before it is said: pressed again
                meanwhile, it would be said twice. */}
            <AskButton
              className="smart-button"
              data-size="small"
              ask={() =>
                active ? runAgentAction(agent.id, action.id) : Promise.resolve()
              }
              {...(active
                ? {
                    title: `${action.displayName} — ${agent.name} に送信${on ? "（自動: 自動でも送信）" : ""}`,
                  }
                : {
                    "aria-disabled": true,
                    "data-waiting": "",
                    title: `${action.displayName} — 条件が成り立つと ${agent.name} に自動で送信${when === undefined ? "" : `（${when}）`}`,
                  })}
            >
              <span className="smart-button-words">{action.displayName}</span>
            </AskButton>
          </div>
        );
      })}
    </div>
  );
}
