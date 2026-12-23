/**
 * The place chip (`docs/design-language.md`, "Status, flag, place chip, item
 * link"): one primitive that names a place inside DevHub by its current
 * name and is pressed to go there. An Agent (its status mark and display
 * name), a Workspace, a file, a task or an escalation.
 *
 * The chip a conversation draws for a `devhub:` link, the Workspace and the
 * Agent in the plan's details, and a node's main Agent are this chip and
 * nothing else. Before the name stands the kind's glyph, or for an Agent
 * whose status is known its status mark. `small` is the chip inside a
 * card's line. A place that has closed is the same chip in the faint ink,
 * with no fill, and goes nowhere.
 */

import type { DevhubLinkKind } from "../../model/devhubLink";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { agentStatusWord, type AgentStatus } from "../../model/agentStatus";
import { StatusMark, agentStatus } from "./StatusMark";

/** A kind's word, for a chip's accessible name. */
export const PLACE_KIND_LABEL: Readonly<Record<DevhubLinkKind, string>> = {
  agent: "エージェント",
  workspace: "ワークスペース",
  file: "ファイル",
  task: "タスク",
  escalation: "エスカレーション",
  orchestrator: "Orchestrator",
  session: "セッション",
};

function PlaceGlyph({ kind }: { readonly kind: DevhubLinkKind }) {
  const path = (() => {
    switch (kind) {
      // A head and shoulders.
      case "agent":
      case "session":
        return (
          <>
            <circle cx="8" cy="5.5" r="2.5" />
            <path d="M3.5 13.5c.6-2.6 2.4-4 4.5-4s3.9 1.4 4.5 4" />
          </>
        );
      // A folder.
      case "workspace":
        return <path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z" />;
      // A page with a folded corner.
      case "file":
        return (
          <>
            <path d="M4 2.5h5l3 3v8H4z" />
            <path d="M9 2.5v3h3" />
          </>
        );
      // A checkbox.
      case "task":
        return (
          <>
            <rect x="3" y="3" width="10" height="10" rx="2" />
            <path d="M5.5 8.2 7.3 10l3.4-4" />
          </>
        );
      // A flag.
      case "escalation":
        return (
          <>
            <path d="M4 13.5v-11" />
            <path d="M4 3h7.5l-1.8 2.6L11.5 8.2H4" />
          </>
        );
      // Three linked nodes.
      case "orchestrator":
        return (
          <>
            <circle cx="8" cy="4" r="1.6" />
            <circle cx="4" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <path d="M7.2 5.4 4.8 10.6M8.8 5.4l2.4 5.2" />
          </>
        );
    }
  })();
  return (
    <svg
      className="mac-place-chip-glyph"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {path}
    </svg>
  );
}

export interface PlaceChipProps {
  readonly kind: DevhubLinkKind;
  /** The chip inside a card's line. */
  readonly size?: "small";
  /** An Agent's status, when known: its mark stands for the glyph. */
  readonly status?: AgentStatus | undefined;
  /** Go there. Absent: the chip is words, not a control (a node's Agent). */
  readonly onPress?: (event: MouseEvent<HTMLButtonElement>) => void;
  /** The place has closed: it goes nowhere. */
  readonly closed?: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly title?: string;
  /** Its accessible name, when the words in it are not enough. */
  readonly label?: string;
  readonly keyshortcuts?: string | undefined;
  readonly onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /** Where it leads, for what reads the chip back (`data-href`). */
  readonly href?: string;
  /** The name, and what stands beside it (`.mac-place-chip-sub`). */
  readonly children: ReactNode;
}

/**
 * Facts about the place, after its name in the chip: each is shown whole
 * or not at all, the last giving way first (`.mac-place-chip-facts`).
 * Nothing to say draws nothing.
 */
export function PlaceChipFacts({
  facts,
}: {
  readonly facts: readonly string[];
}) {
  if (facts.length === 0) return null;
  return (
    <span className="mac-place-chip-facts">
      <span className="mac-place-chip-facts-line" aria-hidden="true" />
      {facts.map((fact) => (
        <span key={fact} className="mac-place-chip-fact">
          {fact}
        </span>
      ))}
    </span>
  );
}

export function PlaceChip({
  kind,
  size,
  status,
  onPress,
  closed,
  disabled,
  busy,
  title,
  label,
  keyshortcuts,
  onContextMenu,
  onKeyDown,
  href,
  children,
}: PlaceChipProps) {
  const inside = (
    <>
      {status === undefined ? (
        <PlaceGlyph kind={kind} />
      ) : (
        <StatusMark
          status={agentStatus(status)}
          word={agentStatusWord(status)}
        />
      )}
      {children}
    </>
  );
  const shared = {
    className: "mac-place-chip",
    "data-kind": kind,
    "data-size": size,
    "data-closed": closed ? "" : undefined,
    "data-href": href,
    title,
    "aria-label": label,
  };
  if (onPress === undefined || closed) return <span {...shared}>{inside}</span>;
  return (
    <button
      type="button"
      // A link to a place in DevHub, so it has a link's hand (tokens.css).
      role="link"
      {...shared}
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-keyshortcuts={keyshortcuts}
      onClick={onPress}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      {inside}
    </button>
  );
}
