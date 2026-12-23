/**
 * One entry of a transcript, and — for a tool call — everything under it.
 *
 * One component draws an entry wherever it stands: at the top level, or
 * inside a subagent inside a subagent. Depth is only an indentation, and the
 * indentation stops growing at the third level so a deep tree does not walk
 * off the side of the pane.
 *
 * Every entry is memoized on its own object. The fold replaces only the
 * entries an event touches, and `entryTree` keeps each parent's list of
 * children when none of them changed, so a delta redraws the answer it grew
 * and leaves the other two thousand where they are.
 */

import { WorkflowCard } from "./WorkflowCard";
import {
  createContext,
  memo,
  type SyntheticEvent,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type EntryId,
  type NoticeEntry,
  type PendingRequest,
  type ToolEntry,
  type TranscriptEntry,
  workState,
} from "../../model/conversation";
import {
  EntryTreeStore,
  NO_ENTRIES,
  NO_REQUESTS,
  type EntryTree,
} from "./entryTree";
import { Fold } from "../components/Fold";
import { EntryIssueEvidence } from "./issueHistory";
import { RequestCard } from "./RequestCard";
import { SubagentMessage } from "./SubagentMessage";
import { SubagentCardActions, SubagentElsewhere } from "./SubagentCard";
import { useSubagentPlace } from "./subagentLayout";
import { DenialLine, ReadableView, ToolBody, ToolSummary } from "./ToolCall";
import { AnswerView, UserView } from "./UserView";
import { AssistantView } from "./AssistantView";
import { CopyDetail } from "./CopyDetail";
import { CommandView, CompactionView, TurnEndView } from "./TranscriptLines";

/**
 * The entry tree the surface draws, which every tool call reads its own
 * children and requests from: a store (`EntryTreeStore`), not the tree
 * itself in a context, so a new tree each frame does not make React look
 * through the whole transcript for its readers, nor draw every tool call
 * again to look its children up — only those whose part of it changed are
 * told, and draw again.
 */
export const EntryTreeContext = createContext<EntryTreeStore | undefined>(
  undefined,
);

/** The store for `tree`, kept for the caller's life and published on each commit. */
export function useEntryTreeStore(tree: EntryTree): EntryTreeStore {
  const [store] = useState(() => new EntryTreeStore(tree));
  store.set(tree);
  useLayoutEffect(() => store.publish(), [store, tree]);
  return store;
}

/** A tool call's part of the tree: its children, its requests, whether it shows the plan. */
interface ToolPart {
  readonly childEntries: readonly TranscriptEntry[];
  readonly requests: readonly PendingRequest[];
  readonly planShown: boolean;
  /** The turn waits on the call's work, which the CLI can move to the background. */
  readonly backgroundable: boolean;
}

function useToolPart(id: EntryId): ToolPart {
  const store = useContext(EntryTreeContext);
  if (!store) {
    throw new Error("a tool call was drawn outside a ConversationSurface");
  }
  const last = useRef<ToolPart | undefined>(undefined);
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(id, listener),
    [store, id],
  );
  const read = useCallback((): ToolPart => {
    const tree = store.get();
    const childEntries = tree.children.get(id) ?? NO_ENTRIES;
    const requests = tree.requests.get(id) ?? NO_REQUESTS;
    const planShown = tree.latestPlan === id;
    const backgroundable = tree.foreground.has(id);
    const before = last.current;
    if (
      before?.childEntries === childEntries &&
      before.requests === requests &&
      before.planShown === planShown &&
      before.backgroundable === backgroundable
    ) {
      return before;
    }
    const part = { childEntries, requests, planShown, backgroundable };
    last.current = part;
    return part;
  }, [store, id]);
  return useSyncExternalStore(subscribe, read);
}

/** The deepest level that still indents. */
const MAX_INDENT = 3;

/**
 * A `<details>` whose default follows a condition until the person toggles
 * it. A subagent is open while it runs and closes when it finishes; once the
 * person has opened or closed it, their choice stands.
 */
function useDisclosure(openByDefault: boolean) {
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  const open = chosen ?? openByDefault;
  return {
    open,
    onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => {
      const now = event.currentTarget.open;
      if (now !== open) setChosen(now);
    },
  };
}

const ToolView = memo(function ToolView({
  entry,
  childEntries,
  requests,
  depth,
  planShown,
  backgroundable,
}: {
  readonly entry: ToolEntry;
  readonly childEntries: readonly TranscriptEntry[];
  readonly requests: readonly PendingRequest[];
  readonly depth: number;
  /** Its plan is the Agent's latest, drawn unfolded. */
  readonly planShown: boolean;
  /** The turn waits on its work, which the CLI can move to the background. */
  readonly backgroundable: boolean;
}) {
  const spawns = entry.spawns;
  const subagent = useDisclosure(spawns?.state === "running");
  const place = useSubagentPlace(entry.id);
  return (
    <div
      className="conversation-tool-entry"
      data-status={workState(entry)}
      data-sandbox={entry.outsideSandbox ? "off" : undefined}
    >
      {/* Folded until asked for: output is most of a transcript's bulk, and
          a closed `<details>` keeps it out of layout. It is still in the
          document, so Cmd+F finds it and opens the entry it is in. */}
      <details className="conversation-tool">
        <ToolSummary entry={entry} backgroundable={backgroundable} />
        <ToolBody entry={entry} />
      </details>
      <ReadableView
        entry={entry}
        planShown={planShown}
        asking={requests.length > 0}
      />
      {entry.workflow !== undefined ? (
        <WorkflowCard run={entry.workflow} />
      ) : entry.background?.summary ? (
        // How a background task the call started ended, in the CLI's one
        // line; how it stands is the call's own mark.
        <div
          className="conversation-tool-background"
          data-state={entry.background.state}
        >
          {entry.background.summary}
        </div>
      ) : null}
      <DenialLine denial={entry.denial} />
      {requests.map((request) => (
        <RequestCard key={request.id} request={request} />
      ))}
      {spawns ? (
        <details
          className="mac-card conversation-subagent"
          data-state={spawns.state}
          data-place={place}
          open={subagent.open}
          onToggle={subagent.onToggle}
        >
          <summary className="mac-list-row conversation-subagent-summary">
            <span className="mac-twisty" aria-hidden="true" />
            <span className="conversation-subagent-label">{spawns.label}</span>
            {spawns.model ? (
              <span className="conversation-subagent-model">
                {spawns.model}
              </span>
            ) : null}
            {/* Where its work can be drawn instead: at the head row's
                trailing end, not on a row of their own under the card. */}
            <SubagentCardActions entry={{ ...entry, spawns }} />
          </summary>
          {/* Its work is drawn in one place at a time (`SubagentPanes`):
              here, unless it is in the column or filling the pane. */}
          {place === "inline" ? (
            <div
              className="conversation-subagent-entries"
              data-indent={Math.min(depth + 1, MAX_INDENT)}
            >
              {spawns.prompt ? (
                <div className="conversation-subagent-prompt">
                  {spawns.prompt}
                </div>
              ) : null}
              {childEntries.map((child) => (
                <EntryView key={child.id} entry={child} depth={depth + 1} />
              ))}
              <SubagentMessage entry={entry} />
            </div>
          ) : (
            <SubagentElsewhere place={place} />
          )}
        </details>
      ) : null}
    </div>
  );
});

/**
 * Looks up the tool call's own children and requests, and hands them down as
 * props: the lookup runs whenever the tree is committed (`EntryTreeContext`),
 * and the drawing only when what it drew has changed.
 */
function ToolEntryView({
  entry,
  depth,
}: {
  readonly entry: ToolEntry;
  readonly depth: number;
}) {
  const { childEntries, requests, planShown, backgroundable } = useToolPart(
    entry.id,
  );
  return (
    <ToolView
      entry={entry}
      childEntries={childEntries}
      requests={requests}
      depth={depth}
      planShown={planShown}
      backgroundable={backgroundable}
    />
  );
}

function NoticeView({ entry }: { readonly entry: NoticeEntry }) {
  return (
    <div
      className="conversation-notice"
      data-level={entry.level}
      role={entry.level === "error" ? "alert" : undefined}
    >
      <NoticeMark level={entry.level} />
      <div className="conversation-notice-body">
        <div className="conversation-notice-text">{entry.text}</div>
        {entry.quoted !== undefined ? (
          <blockquote className="conversation-notice-quoted">
            {entry.quoted}
          </blockquote>
        ) : null}
        {entry.folded !== undefined && entry.folded.length > 0 ? (
          <details className="conversation-notice-folded">
            <Fold>拒否された途中の回答（非表示）</Fold>
            <div className="conversation-notice-folded-entries">
              {entry.folded.map((each) => (
                <EntryView key={each.id} entry={each} depth={1} />
              ))}
            </div>
          </details>
        ) : null}
        {entry.detail !== undefined ? (
          <CopyDetail detail={entry.detail} />
        ) : null}
      </div>
    </div>
  );
}

/** A warning's or an error's mark; what is only said has none. */
function NoticeMark({ level }: { readonly level: NoticeEntry["level"] }) {
  if (level === "info") return null;
  return (
    <span
      className={`conversation-notice-mark mac-severity mac-severity-${level}`}
      aria-hidden="true"
    />
  );
}

/**
 * Whether the entry draws anything. A completed turn's end is not drawn at
 * all — not even as an empty entry, which would still take the gap between
 * entries (see `TurnEndView`).
 */
export function isDrawn(entry: TranscriptEntry): boolean {
  return !(entry.kind === "turn-end" && entry.outcome === "completed");
}

export const EntryView = memo(function EntryView({
  entry,
  depth,
}: {
  readonly entry: TranscriptEntry;
  readonly depth: number;
}) {
  if (!isDrawn(entry)) return null;
  return (
    <div
      className="conversation-entry"
      data-kind={entry.kind}
      data-entry-id={entry.id}
    >
      <EntryIssueEvidence id={entry.id}>
        {entryBody(entry, depth)}
      </EntryIssueEvidence>
    </div>
  );
});

function entryBody(entry: TranscriptEntry, depth: number) {
  switch (entry.kind) {
    case "user":
      return <UserView entry={entry} />;
    case "answer":
      return <AnswerView entry={entry} />;
    case "assistant":
      return <AssistantView entry={entry} />;
    case "tool":
      return <ToolEntryView entry={entry} depth={depth} />;
    case "command":
      return <CommandView entry={entry} />;
    case "compaction":
      return <CompactionView entry={entry} />;
    case "notice":
      return <NoticeView entry={entry} />;
    case "turn-end":
      return entry.outcome === "completed" ? null : (
        <TurnEndView entry={entry} outcome={entry.outcome} />
      );
  }
}
