/**
 * The parts more than one kind of Sidebar row is made of: what selects it,
 * its `+`, its mark.
 */

import { IconButton } from "../IconButton";
import type { WorkspaceId } from "../../../model/ids";
import type { ReactElement, ReactNode } from "react";
import type { AgentProfilesWire, ContextWire } from "../../../ipc/appShell";
import { shellBridge } from "../../window/bridge";
import { Glyph, type GlyphName } from "./icons";
import { useRowContext } from "./rowContext";

/**
 * What selects a row: the one control its words are in, and the row's stop in
 * the tree's walk. Its hit area is the whole row
 * (`.sidebar-context-button::after`), so a click on the row's mark is a click
 * on it.
 */
export function RowSelect({
  treeItemId,
  context,
  selected,
  label,
  disabled = false,
  glyph,
  workspaceId,
  issueTitled = false,
  children,
}: {
  /** The row's id in the tree's walk (`sourceOfTreeItem`). */
  readonly treeItemId: string;
  /** What choosing the row selects. */
  readonly context: ContextWire;
  readonly selected: boolean;
  /** What the row says, for whoever is not reading it. */
  readonly label: string;
  /**
   * `disabled` and not merely un-clickable: the arrow-key walk is over
   * `[data-tree-item-id]:not([disabled])`, so this is also what takes the row
   * out of the keyboard's path instead of leaving a stop that goes nowhere.
   */
  readonly disabled?: boolean;
  /**
   * The row's own mark. Beside the button, and in the rail inside it: there
   * the words are off and the mark *is* the entry, which is what makes the
   * rail the row with its words taken off.
   */
  readonly glyph?: ReactElement;
  readonly workspaceId?: WorkspaceId;
  /** The row's Issue takes its branch's place. */
  readonly issueTitled?: boolean;
  readonly children: ReactNode;
}) {
  const { selectRow, collapsed } = useRowContext();
  return (
    <>
      {collapsed ? null : glyph}
      <button
        className={`sidebar-context-button${issueTitled ? " has-issue-title" : ""}`}
        type="button"
        data-workspace-id={workspaceId}
        data-tree-item-id={treeItemId}
        disabled={disabled}
        tabIndex={selected && !disabled ? 0 : -1}
        aria-current={selected ? "page" : undefined}
        aria-label={label}
        onClick={(event) =>
          selectRow(event, { type: "select_context", context })
        }
      >
        {collapsed ? glyph : null}
        {children}
      </button>
    </>
  );
}

/** `+` on a row: an Agent started in its Workspace, its profile asked first. */
export function CreateAgentButton({
  workspaceId,
  where,
}: {
  readonly workspaceId: WorkspaceId;
  /** What the row is called. */
  readonly where: string;
}) {
  const { availability, profiles } = useRowContext().agentProfiles;
  return (
    <IconButton
      small
      className="row-action-button"
      // Why it is off, or that the profiles behind it need attention, is in
      // its name and nowhere on hover: the button has no tooltip of its own
      // (no small control in a row does).
      label={`${where} にエージェントを作成${createAgentCaveat(availability, profiles.length)}`}
      tip={null}
      disabled={availability === "unavailable" || profiles.length === 0}
      onPress={() => {
        void shellBridge().openModal({ kind: "agent-picker", workspaceId });
      }}
    >
      <Glyph name="plus" />
    </IconButton>
  );
}

/**
 * What New Agent's accessible name adds to its name: that it is
 * off, and why, or that the profiles behind it need attention.
 */
function createAgentCaveat(
  availability: AgentProfilesWire["availability"],
  enabledProfiles: number,
): string {
  const reason =
    availability === "degraded"
      ? "エージェントプロファイルに要対応の問題あり"
      : enabledProfiles === 0
        ? "有効なエージェントプロファイルなし"
        : undefined;
  if (availability === "unavailable" || enabledProfiles === 0)
    return reason === undefined ? "、使用不可" : `、使用不可: ${reason}`;
  return reason === undefined ? "" : `、${reason}`;
}

/**
 * A Workspace's leading mark: its folder glyph, or the digit that selects it
 * while the chord prefix is armed. Inert — a click on it is a click on the row,
 * whose select button's hit area covers it.
 */
export function WorkspaceGlyph({
  glyphName,
  digit,
}: {
  /** While the chord prefix is armed: the digit that selects this row. */
  readonly digit?: number | undefined;
  readonly glyphName: GlyphName;
}) {
  return (
    <span className="row-glyph" aria-hidden="true">
      {digit === undefined ? (
        <Glyph name={glyphName} />
      ) : (
        <span className="row-glyph-digit" data-chord-digit={digit}>
          {digit}
        </span>
      )}
    </span>
  );
}
