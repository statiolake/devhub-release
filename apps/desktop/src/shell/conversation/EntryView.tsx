/**
 * One entry of a transcript, and — for a tool call — everything under it.
 *
 * Every entry is memoized on its own object. The fold replaces only the entries
 * an event touches, and `entryTree` keeps each parent's list of children when
 * none of them changed, so a delta redraws the answer it grew and leaves the
 * other two thousand where they are.
 */

import { useDisclosure } from "./useDisclosure";
import { Notice } from "./Notice";
import { useWithin } from "./ConversationContext";
import { WorkflowCard } from "./WorkflowCard";
import {
  createContext,
  memo,
  useCallback,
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
  type TurnEndEntry,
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
import { SubagentMessage, SubagentPrompt } from "./SubagentMessage";
import { SubagentCardActions, SubagentElsewhere } from "./SubagentCard";
import { useSubagentPlace } from "./subagentLayout";
import { DenialLine, ReadableView, ToolBody, ToolSummary } from "./ToolCall";
import { AnswerView, UserView } from "./UserView";
import { AssistantView } from "./AssistantView";
import { CopyDetail } from "./CopyDetail";
import { CommandView, CompactionView, TurnEndView } from "./TranscriptLines";

/**
 * The entry tree the surface draws, as a store: with the tree itself in a
 * context, a new one each frame would make React look through the whole
 * transcript for its readers.
 */
export const EntryTreeContext = createContext<EntryTreeStore | undefined>(
  undefined,
);

export function useEntryTreeStore(tree: EntryTree): EntryTreeStore {
  const [store] = useState(() => new EntryTreeStore(tree));
  store.set(tree);
  useLayoutEffect(() => store.publish(), [store, tree]);
  return store;
}

interface ToolPart {
  readonly childEntries: readonly TranscriptEntry[];
  readonly requests: readonly PendingRequest[];
  readonly planShown: boolean;
  readonly backgroundable: boolean;
}

function useToolPart(id: EntryId): ToolPart {
  const store = useWithin(EntryTreeContext, "a tool call");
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

/**
 * The deepest level that still indents: a deep tree must not walk off the side
 * of the pane.
 */
const MAX_INDENT = 3;

const ToolView = memo(function ToolView({
  entry,
  childEntries,
  requests,
  depth,
  planShown,
  backgroundable,
}: ToolPart & {
  readonly entry: ToolEntry;
  readonly depth: number;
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
          document, so the find bar finds it and opens the entry it is in. */}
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
              <code className="mac-flag">{spawns.model}</code>
            ) : null}
            <SubagentCardActions entry={{ ...entry, spawns }} />
          </summary>
          {/* Its work is drawn in one place at a time (`SubagentPanes`). */}
          {place === "inline" ? (
            <div
              className="conversation-subagent-entries"
              data-indented={depth + 1 >= MAX_INDENT ? "full" : undefined}
            >
              <SubagentPrompt prompt={spawns.prompt} />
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
 * The lookup apart from the drawing: a tool call looks its part up when the
 * tree says it changed, and draws only when what it drew has.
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
    <Notice level={entry.level} text={entry.text}>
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
      {entry.detail !== undefined ? <CopyDetail detail={entry.detail} /> : null}
    </Notice>
  );
}

type DrawnEntry =
  | Exclude<TranscriptEntry, TurnEndEntry>
  | (TurnEndEntry & {
      readonly outcome: Exclude<TurnEndEntry["outcome"], "completed">;
    });

/**
 * Whether the entry draws anything. A completed turn's end is not drawn at
 * all — not even as an empty entry, which would still take the gap between
 * entries (see `TurnEndView`).
 */
export function isDrawn(entry: TranscriptEntry): entry is DrawnEntry {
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

function entryBody(entry: DrawnEntry, depth: number) {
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
      return <TurnEndView entry={entry} outcome={entry.outcome} />;
  }
}
