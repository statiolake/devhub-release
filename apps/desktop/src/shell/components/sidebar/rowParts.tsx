/** The parts more than one kind of Sidebar row is made of. */

import { IconButton } from "../IconButton";
import type { WorkspaceId } from "../../../model/ids";
import type { ReactElement, ReactNode } from "react";
import type { AgentProfilesWire, ContextWire } from "../../../ipc/appShell";
import { shellBridge } from "../../window/bridge";
import { Glyph, type GlyphName } from "./icons";
import { useRowContext } from "./rowContext";

/**
 * The one control a row's words are in. Its hit area is the whole row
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
  /** In the tree's walk (`sourceOfTreeItem`). */
  readonly treeItemId: string;
  readonly context: ContextWire;
  readonly selected: boolean;
  /** For whoever is not reading the row. */
  readonly label: string;
  /**
   * `disabled` and not merely un-clickable: the arrow-key walk is over
   * `[data-tree-item-id]:not([disabled])`, so this also takes the row out of
   * the keyboard's path.
   */
  readonly disabled?: boolean;
  /**
   * Beside the button, and in the rail inside it: there the words are off and
   * the mark *is* the entry.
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
          selectRow(event, { kind: "select_context", context })
        }
      >
        {collapsed ? glyph : null}
        {children}
      </button>
    </>
  );
}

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
