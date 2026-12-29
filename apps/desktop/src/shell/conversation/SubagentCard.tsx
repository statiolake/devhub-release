/**
 * What a subagent's card says and offers of the other places its work can be
 * drawn in (`subagentLayout.tsx`).
 */

import { IconButton } from "../components/IconButton";
import { WORK_ENDED } from "../../model/conversation";
import { ColumnIcon, MaximizeIcon } from "./icons";
import {
  type SubagentEntry,
  type SubagentPlace,
  useLayoutStore,
  useSubagentPlace,
  useSubagentsWide,
} from "./subagentLayout";

/**
 * Where else a subagent's work can go, under its card: beside the
 * conversation until it ends (a toggle, pressed while it is there), and
 * filling the pane while its work is in the card (in the column, its pane has
 * its own).
 */
export function SubagentCardActions({
  entry,
}: {
  readonly entry: SubagentEntry;
}) {
  const store = useLayoutStore();
  const wide = useSubagentsWide();
  const label = entry.spawns.label;
  const beside = useSubagentPlace(entry.id) === "beside";
  return (
    <div className="conversation-subagent-actions">
      {wide && !WORK_ENDED[entry.spawns.state] ? (
        <IconButton
          small
          onPressable
          label={`${label} を会話の横に表示`}
          tip={beside ? "会話の横に表示中: 押すとここに戻す" : "会話の横に表示"}
          pressed={beside}
          onPress={() => store.get().setBeside(entry.id, !beside)}
        >
          <ColumnIcon />
        </IconButton>
      ) : null}
      {beside ? null : (
        <IconButton
          small
          onPressable
          label={`${label} を最大化`}
          tip="このサブエージェントをペーン全体に表示"
          onPress={() => store.get().maximize(entry.id)}
        >
          <MaximizeIcon />
        </IconButton>
      )}
    </div>
  );
}

/** What a subagent's card says while its work is drawn somewhere else. */
export function SubagentElsewhere({
  place,
}: {
  readonly place: Exclude<SubagentPlace, "inline">;
}) {
  return (
    <div className="conversation-subagent-elsewhere">
      {place === "beside" ? "会話の横の列に表示中。" : "ペーン全体に表示中。"}
    </div>
  );
}
