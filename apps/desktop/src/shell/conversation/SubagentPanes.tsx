/**
 * A subagent's work drawn outside its card: the column beside the
 * conversation, and the pane it fills when maximized. Which of them has it is
 * `subagentLayout.tsx`'s.
 */

import type { SplitAxis } from "../../model/layoutShape";
import { ownBox } from "../cssZoom";
import { type CSSProperties, Fragment, useRef } from "react";
import { type TranscriptEntry, workState } from "../../model/conversation";
import { ChunkedEntries } from "./entryChunks";
import { NO_ENTRIES, type EntryTree } from "./entryTree";
import { FollowedTranscript, type TranscriptEnd } from "./FollowedTranscript";
import { QuoteToMain } from "./QuoteButton";
import { ArrowLeftIcon, CloseIcon, MaximizeIcon } from "./icons";
import {
  type MeasuredPane,
  MIN_COLUMN_PX,
  MIN_CONVERSATION_PX,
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
import { SubagentMessage, SubagentPrompt } from "./SubagentMessage";
import { SIDE_NAME } from "../../model/sideConversation";
import { STOPPED_WORD } from "../../model/stoppedAgent";
import {
  isSide,
  type Subagent,
  type SubagentEntry,
  useSubagentPlacement,
} from "./subagentLayout";
import { IconButton } from "../components/IconButton";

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
 * A subagent's own transcript, in a pane of its own: the column's, or the whole
 * view's when maximized (docs/agent-gui.md, "An Agent's children" says what
 * each button does). Its message box goes where its work is drawn, so it is
 * here, under the transcript, and not in the card.
 */
export function SubagentPane({
  entry,
  place,
  hidden,
  tree,
  quote,
  style,
}: {
  readonly entry: Subagent;
  readonly place: "beside" | "maximized";
  readonly hidden: boolean;
  readonly tree: EntryTree;
  /** Into the composer of the conversation it is beside. */
  readonly quote: ((words: string) => void) | undefined;
  readonly style?: CSSProperties;
}) {
  const layout = useSubagentPlacement();
  const folded = place === "beside" && layout.column.folded.has(entry.id);
  const foldTip = folded ? "展開" : "折りたたむ";
  const { spawns } = entry;
  const model = entry.kind === "tool" ? entry.spawns.model : undefined;
  const { mark, note } = progressOf(entry);
  const close =
    entry.kind === "agent"
      ? entry.end
      : entry.kind === "aside" && place === "beside"
        ? entry.close
        : undefined;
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
        entry.kind === "aside" || isSide(entry)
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
          <IconButton
            small
            onPressable
            label="会話に戻る"
            onPress={() => layout.maximize(undefined)}
          >
            <ArrowLeftIcon />
          </IconButton>
        ) : (
          <IconButton
            small
            onPressable
            label={`${spawns.label} を${foldTip}`}
            tip={foldTip}
            expanded={!folded}
            onPress={() => fold(!folded)}
          >
            <span className="mac-twisty" aria-hidden="true" />
          </IconButton>
        )}
        {mark === undefined ? null : <StatusMark {...mark} />}
        <span className="conversation-subagent-label">{spawns.label}</span>
        {model ? <code className="mac-flag">{model}</code> : null}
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
            <IconButton
              small
              onPressable
              label={`${spawns.label} を最大化`}
              tip="ペーン全体に表示"
              onPress={() => layout.maximize(entry.id)}
            >
              <MaximizeIcon />
            </IconButton>
          ) : null}
          {close === undefined ? null : (
            <IconButton
              small
              onPressable
              label={`${spawns.label} を閉じる`}
              tip={isSide(entry) ? `${SIDE_NAME}を終える` : "閉じる"}
              onPress={close}
            >
              <CloseIcon />
            </IconButton>
          )}
        </div>
      </header>
      {entry.kind === "agent" ? (
        <QuoteToMain value={isSide(entry) ? quote : undefined}>
          {entry.conversation(hidden || folded, entry.ended)}
        </QuoteToMain>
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

/** What a vendor's subagent was asked and did: its entries of this transcript. */
function SubagentEntries({
  entry,
  tree,
  folded,
  hidden,
}: {
  readonly entry: SubagentEntry;
  readonly tree: EntryTree;
  readonly folded: boolean;
  readonly hidden: boolean;
}) {
  const end = useRef<TranscriptEnd>(null);
  const children: readonly TranscriptEntry[] =
    tree.children.get(entry.id) ?? NO_ENTRIES;
  const unseen = hidden || folded;
  return (
    <>
      <FollowedTranscript
        end={end}
        revision={tree}
        hidden={unseen}
        folded={folded}
      >
        <SubagentPrompt prompt={entry.spawns.prompt} />
        <ChunkedEntries entries={children} hidden={unseen} openAt={undefined} />
      </FollowedTranscript>
      {folded ? null : (
        <SubagentMessage entry={entry} onSend={() => end.current?.jump()} />
      )}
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
  axis,
  onTake,
  onReset,
}: {
  readonly label: string;
  readonly axis: SplitAxis;
  readonly onTake: () => (delta: number) => void;
  readonly onReset: () => void;
}) {
  return (
    <Divider
      className="conversation-sash"
      axis={axis}
      aria-label={label}
      take={() => ({ to: onTake() })}
      onDoubleClick={onReset}
      onStep={(by) => {
        onTake()(by);
      }}
    />
  );
}

export function SubagentColumn({
  tree,
  quote,
  hidden,
}: {
  readonly tree: EntryTree;
  readonly quote: ((words: string) => void) | undefined;
  readonly hidden: boolean;
}) {
  const { beside, column, changeColumn } = useSubagentPlacement();
  const aside = useRef<HTMLElement>(null);
  if (beside.length === 0) return null;

  const open = beside.map((entry) => !column.folded.has(entry.id));
  const openPanes = beside.filter((_, index) => open[index]);
  const sashes = sashesOf(open);

  const heightsNow = (): readonly MeasuredPane[] =>
    openPanes.map((entry) => {
      const pane = aside.current?.querySelector(
        `[data-view="${CSS.escape(entry.id)}"]`,
      );
      return { id: entry.id, height: pane ? ownBox(pane).height : 0 };
    });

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
        axis="row"
        onTake={() => {
          const width = aside.current ? ownBox(aside.current).width : 0;
          return (delta) => {
            const row = aside.current?.parentElement;
            const across = row ? ownBox(row).width : 0;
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
                axis="column"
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
              quote={quote}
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
