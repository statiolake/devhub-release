/**
 * A subagent's work drawn outside its card: the column beside the
 * conversation, and the pane it fills when maximized. Which of them has it is
 * `subagentLayout.tsx`'s.
 */

import { type CSSProperties, Fragment, useRef } from "react";
import { type TranscriptEntry, workState } from "../../model/conversation";
import { ChunkedEntries } from "./entryChunks";
import { NO_ENTRIES, type EntryTree } from "./entryTree";
import { useFollowScroll } from "./followScroll";
import { useFreshEntries } from "./freshEntries";
import { ArrowLeftIcon, CloseIcon, MaximizeIcon } from "./icons";
import {
  type MeasuredPane,
  MIN_COLUMN_PX,
  MIN_CONVERSATION_PX,
  SASH_STEP_PX,
  sashesOf,
  weightOf,
  withDefaultWidth,
  withEqualHeights,
  withFold,
  withSashMoved,
  withWidth,
} from "./subagentColumn";
import { Divider } from "../components/Divider";
import {
  StatusMark,
  workMark,
  type SaidStatus,
} from "../components/StatusMark";
import { workNote } from "./workNote";
import { SubagentMessage } from "./SubagentMessage";
import { STOPPED_WORD } from "../../model/stoppedAgent";
import {
  type Subagent,
  type SubagentEntry,
  useSubagentPlacement,
} from "./subagentLayout";
import { IconAction } from "./SubagentCard";

/**
 * What a subagent's header says of how far it is. Of an Agent that has
 * ended, only that: how its work came out is its conversation's to say, not
 * a mark's.
 */
function progressOf(entry: Subagent): {
  readonly mark: SaidStatus | undefined;
  readonly note: string | undefined;
} {
  switch (entry.kind) {
    case "tool":
      return { mark: workMark(workState(entry)), note: workNote(entry) };
    case "agent":
      return entry.ended ? { mark: undefined, note: STOPPED_WORD } : entry;
    // Each question says how far it is.
    case "aside":
      return { mark: undefined, note: undefined };
  }
}

/**
 * A subagent's own transcript, in a pane of its own: the column's, or the
 * whole view's when maximized. Every pane has this one header: ← back to the
 * conversation on its left when it fills the pane; a fold on its left and
 * Maximize on its right when it is in the column. Folded, a column's pane is
 * only its header, and pressing the header unfolds it. Its message box goes
 * where its work is drawn, so it is here, under the transcript, and not in
 * the card.
 */
export function SubagentPane({
  entry,
  place,
  hidden,
  tree,
  style,
}: {
  readonly entry: Subagent;
  readonly place: "beside" | "maximized";
  /** The conversation is not on view. */
  readonly hidden: boolean;
  readonly tree: EntryTree;
  readonly style?: CSSProperties;
}) {
  const layout = useSubagentPlacement();
  const folded = place === "beside" && layout.column.folded.has(entry.id);
  const { spawns } = entry;
  const model = entry.kind === "tool" ? entry.spawns.model : undefined;
  const { mark, note } = progressOf(entry);
  const fold = (value: boolean) =>
    layout.changeColumn((state) => withFold(state, entry.id, value));
  return (
    <section
      className="conversation-subagent-pane"
      data-place={place}
      data-state={spawns.state}
      data-folded={folded || undefined}
      data-view={entry.id}
      aria-label={
        entry.kind === "aside"
          ? spawns.label
          : `サブエージェント: ${spawns.label}`
      }
      style={style}
    >
      <header
        className="conversation-subagent-pane-header"
        onClick={place === "beside" ? () => fold(!folded) : undefined}
      >
        {place === "maximized" ? (
          <IconAction
            label="会話に戻る"
            tip="会話に戻る"
            onPress={() => layout.maximize(undefined)}
          >
            <ArrowLeftIcon />
          </IconAction>
        ) : (
          <IconAction
            label={`${spawns.label} を${folded ? "展開" : "折りたたむ"}`}
            tip={folded ? "展開" : "折りたたむ"}
            expanded={!folded}
            onPress={() => fold(!folded)}
          >
            <span className="mac-twisty" aria-hidden="true" />
          </IconAction>
        )}
        {mark === undefined ? null : <StatusMark {...mark} />}
        <span className="conversation-subagent-label">{spawns.label}</span>
        {model ? (
          <span className="conversation-subagent-model">{model}</span>
        ) : null}
        {note === undefined ? null : (
          <span
            className="conversation-subagent-state"
            data-status={mark?.status}
          >
            {note}
          </span>
        )}
        {entry.kind === "aside" && entry.tag !== undefined ? (
          <span className="mac-badge">{entry.tag}</span>
        ) : null}
        <div className="conversation-subagent-actions">
          {entry.kind === "aside" ? entry.acts : null}
          {place === "beside" ? (
            <IconAction
              label={`${spawns.label} を最大化`}
              tip="ペーン全体に表示"
              onPress={() => layout.maximize(entry.id)}
            >
              <MaximizeIcon />
            </IconAction>
          ) : null}
          {entry.kind === "aside" && place === "beside" ? (
            <IconAction
              label={`${spawns.label} を閉じる`}
              tip="閉じる"
              onPress={entry.close}
            >
              <CloseIcon />
            </IconAction>
          ) : null}
        </div>
      </header>
      {entry.kind === "agent" ? (
        entry.conversation(hidden || folded, entry.ended)
      ) : entry.kind === "aside" ? (
        entry.body(hidden || folded)
      ) : (
        <SubagentEntries
          entry={entry}
          tree={tree}
          folded={folded}
          hidden={hidden}
        />
      )}
    </section>
  );
}

/**
 * What a vendor's subagent was asked and did: its entries of this
 * transcript. It follows new output as the conversation does.
 */
function SubagentEntries({
  entry,
  tree,
  folded,
  hidden,
}: {
  readonly entry: SubagentEntry;
  readonly tree: EntryTree;
  readonly folded: boolean;
  /** The conversation is not on view. */
  readonly hidden: boolean;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const children: readonly TranscriptEntry[] =
    tree.children.get(entry.id) ?? NO_ENTRIES;
  const unseen = hidden || folded;
  const arrivals = useFreshEntries(content, tree);
  useFollowScroll({
    scroller,
    content,
    hidden: unseen,
    revision: tree,
    arrivals,
  });
  const { prompt } = entry.spawns;
  return (
    <>
      <div className="conversation-scroll" ref={scroller} hidden={folded}>
        <div className="conversation-follow">
          <div
            className="conversation-transcript conversation-selectable"
            ref={content}
          >
            {prompt ? (
              <div className="conversation-subagent-prompt">{prompt}</div>
            ) : null}
            <ChunkedEntries
              entries={children}
              hidden={unseen}
              openAt={undefined}
            />
          </div>
        </div>
      </div>
      {folded ? null : <SubagentMessage entry={entry} />}
    </>
  );
}

/**
 * A divider the arrow keys step too and a double-click puts back: the
 * column's edge, or the line between two of its panes. `onTake` measures the
 * sizes as they are and is given how far to move from them.
 */
function Sash({
  label,
  orientation,
  onTake,
  onReset,
}: {
  readonly label: string;
  /** Vertical: it moves left and right. Horizontal: up and down. */
  readonly orientation: "vertical" | "horizontal";
  readonly onTake: () => (delta: number) => void;
  readonly onReset: () => void;
}) {
  const [back, forth] =
    orientation === "vertical"
      ? ["ArrowLeft", "ArrowRight"]
      : ["ArrowUp", "ArrowDown"];
  return (
    <Divider
      className="conversation-sash"
      axis={orientation === "vertical" ? "row" : "column"}
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      tabIndex={0}
      take={() => ({ to: onTake() })}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step =
          event.key === back
            ? -SASH_STEP_PX
            : event.key === forth
              ? SASH_STEP_PX
              : undefined;
        if (step === undefined) return;
        event.preventDefault();
        onTake()(step);
      }}
    />
  );
}

/**
 * The column beside the conversation: one pane per listed subagent, stacked,
 * with a sash on its edge and one between each two open panes.
 */
export function SubagentColumn({
  tree,
  hidden,
}: {
  readonly tree: EntryTree;
  /** The conversation is not on view. */
  readonly hidden: boolean;
}) {
  const { beside, column, changeColumn } = useSubagentPlacement();
  const aside = useRef<HTMLElement>(null);
  if (beside.length === 0) return null;

  const open = beside.map((entry) => !column.folded.has(entry.id));
  const openPanes = beside.filter((_, index) => open[index]);
  const sashes = sashesOf(open);

  const heightsNow = (): readonly MeasuredPane[] =>
    openPanes.map((entry) => ({
      id: entry.id,
      height:
        aside.current
          ?.querySelector(`[data-view="${CSS.escape(entry.id)}"]`)
          ?.getBoundingClientRect().height ?? 0,
    }));

  return (
    <aside
      ref={aside}
      className="conversation-subagent-column"
      aria-label="サブエージェント"
      style={
        {
          "--subagent-column-least": `${MIN_COLUMN_PX}px`,
          "--subagent-conversation-least": `${MIN_CONVERSATION_PX}px`,
          ...(column.width === undefined
            ? {}
            : { "--subagent-column-width": `${column.width}px` }),
        } as CSSProperties
      }
    >
      <Sash
        label="サブエージェント列の幅を変更"
        orientation="vertical"
        onTake={() => {
          const width = aside.current?.getBoundingClientRect().width ?? 0;
          return (delta) => {
            const across =
              aside.current?.parentElement?.getBoundingClientRect().width ?? 0;
            // The sash is on the column's left: moving left widens it.
            changeColumn((state) => withWidth(state, width - delta, across));
          };
        }}
        onReset={() => changeColumn(withDefaultWidth)}
      />
      {beside.map((entry, index) => {
        const sash = sashes.find((each) => each.before === index);
        return (
          <Fragment key={entry.id}>
            {sash ? (
              <Sash
                label={`${paneLabel(openPanes, sash.above)} と ${paneLabel(openPanes, sash.below)} の大きさを変更`}
                orientation="horizontal"
                onTake={() => {
                  const heights = heightsNow();
                  return (delta) => {
                    changeColumn((state) =>
                      withSashMoved(
                        state,
                        heights,
                        sash.above,
                        sash.below,
                        delta,
                      ),
                    );
                  };
                }}
                onReset={() => changeColumn(withEqualHeights)}
              />
            ) : null}
            <SubagentPane
              entry={entry}
              place="beside"
              hidden={hidden}
              tree={tree}
              style={
                open[index]
                  ? { flexGrow: weightOf(column, entry.id) }
                  : undefined
              }
            />
          </Fragment>
        );
      })}
    </aside>
  );
}

function paneLabel(panes: readonly Subagent[], index: number): string {
  const pane = panes[index];
  if (!pane) throw new Error(`no open pane ${index} in the column`);
  return pane.spawns.label;
}
