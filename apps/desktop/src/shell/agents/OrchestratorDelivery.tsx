/**
 * The board header's mode control (full · saving · off), and, on hover or
 * focus, a card with why the mode is as it is: saving entered by itself,
 * the nightly switch. Nothing waits to be delivered — there is no queue —
 * so the card has no delivery to show. The card is the GitHub pill's
 * (`OrchestratorGitHub.tsx`).
 */

import { useRef, type KeyboardEvent } from "react";
import type {
  OrchestratorBoardWire,
  OrchestratorModeWire,
} from "../../ipc/contract";
import { clockTime, useHoverCard } from "./OrchestratorGitHub";
import { PopupOpen } from "../popups";

/** The three modes, in the control's order, with what each one does. */
export const MODES: readonly {
  readonly mode: OrchestratorModeWire;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    mode: "full",
    label: "Full",
    hint: "Full: each event goes at once, to a leader turn of its own.",
  },
  {
    mode: "saving",
    label: "Saving",
    hint: "Saving: full with lower concurrency — at most 2 leader turns and 2 running tasks at once. Everything else is as in full.",
  },
  {
    mode: "off",
    label: "Off",
    hint: "Off: only your words go. Nothing else is sent or kept for later: what still stands is sent when you turn it back on. GitHub is not polled. Every launch starts off.",
  },
];

/** Why saving is on, when the usage readout turned it on: one quiet line. */
export function autoSavingWords(
  auto: OrchestratorBoardWire["autoSaving"],
): string | undefined {
  if (auto === undefined) return undefined;
  const cli =
    auto.cli === "claude"
      ? "Claude"
      : auto.cli === "codex"
        ? "Codex"
        : auto.cli;
  const resets =
    auto.resetsAt === undefined
      ? "when the window resets"
      : `when it resets at ${clockTime(auto.resetsAt)}`;
  return `Saving by itself: ${cli} ${auto.window} at ${String(Math.round(auto.usedPercent))}% (${String(auto.threshold)}% or more). Back to full ${resets}.`;
}

/**
 * The nightly switch, as the mode control says it: when it turned the mode
 * off (the note beside the control), and when it next will (the card).
 */
export function autoOffWords(auto: OrchestratorBoardWire["autoOff"]): {
  readonly note?: string;
  readonly next?: string;
} {
  return {
    ...(auto?.at === undefined
      ? {}
      : { note: `${clockTime(auto.at)} に自動で Off` }),
    ...(auto?.nextAt === undefined
      ? {}
      : {
          next: `Off by itself at ${clockTime(auto.nextAt)} (auto_off), and every hour after it in the night window. Turning it back on lasts until the next hour.`,
        }),
  };
}

export function ModeControl({
  board,
  onChoose,
}: {
  readonly board: OrchestratorBoardWire;
  readonly onChoose: (mode: OrchestratorModeWire) => void;
}) {
  const { shown, wrap } = useHoverCard();
  const current: OrchestratorModeWire = board.mode ?? "off";
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const auto = autoSavingWords(board.autoSaving);
  const night = autoOffWords(board.autoOff);
  // A radio group: one tab stop, the arrows move the choice and the focus.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    const index = MODES.findIndex((one) => one.mode === current);
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? MODES.length - 1
          : step === 0
            ? undefined
            : (index + step + MODES.length) % MODES.length;
    if (to === undefined) return;
    event.preventDefault();
    buttons.current[to]?.focus();
    onChoose(MODES[to]!.mode);
  };
  // The card says only why the mode is as it is: with nothing to say, none.
  const card = auto !== undefined || night.next !== undefined;
  return (
    <span className="orchestrator-delivery-wrap" {...wrap}>
      <div
        className="orchestrator-mode"
        role="radiogroup"
        aria-label="Orchestrator mode"
        aria-describedby={auto === undefined ? undefined : "orchestrator-auto"}
        data-mode={current}
        onKeyDown={onKeyDown}
      >
        {MODES.map((one, index) => (
          <button
            key={one.mode}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            className="orchestrator-mode-option"
            data-mode={one.mode}
            aria-checked={one.mode === current}
            aria-expanded={one.mode === current && card ? shown : undefined}
            aria-controls={card ? "orchestrator-delivery-card" : undefined}
            tabIndex={one.mode === current ? 0 : -1}
            title={one.hint}
            onClick={() => {
              if (one.mode !== current) onChoose(one.mode);
            }}
          >
            {one.mode === current ? (
              <span className="orchestrator-mode-dot" aria-hidden="true" />
            ) : null}
            {one.label}
          </button>
        ))}
      </div>
      {auto === undefined ? null : (
        <span id="orchestrator-auto" className="orchestrator-mode-auto">
          auto
        </span>
      )}
      {night.note === undefined ? null : (
        <span className="orchestrator-mode-auto" data-auto-off="">
          {night.note}
        </span>
      )}
      {shown && card ? (
        <div
          id="orchestrator-delivery-card"
          className="orchestrator-github-card orchestrator-delivery-card"
          role="dialog"
          aria-label="Orchestrator mode"
        >
          <PopupOpen />
          {auto === undefined ? null : (
            <div className="orchestrator-github-line">{auto}</div>
          )}
          {night.next === undefined ? null : (
            <div className="orchestrator-github-line">{night.next}</div>
          )}
        </div>
      ) : null}
    </span>
  );
}
