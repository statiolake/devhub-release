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
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import {
  workState,
  type EntryId,
  type AnswerEntry,
  type AssistantBlock,
  type AssistantEntry,
  type CommandEntry,
  type CompactionEntry,
  type Denial,
  type ImageRef,
  type LimitResume,
  type NoticeEntry,
  type PendingRequest,
  type PlanStep,
  type SendingMessage,
  type SentOrigin,
  type ToolEntry,
  type TranscriptEntry,
  type TurnEndEntry,
  type UserEntry,
} from "../../model/conversation";
import { COPIED_MS, CopyButton } from "./CopyButton";
import { COPY_DETAIL_LABEL } from "../../model/noticeWords";
import { REWIND_NOTE } from "./Composer";
import {
  useConversationActions,
  useRewindMessage,
} from "./ConversationContext";
import { Clip } from "./Clip";
import { REVEAL_EVENT } from "./findInTranscript";
import { DiffView, ImageStrip, JsonView, OutputView } from "./EntryParts";
import { SkillText } from "./skillTokens";
import {
  EntryTreeStore,
  NO_ENTRIES,
  NO_REQUESTS,
  type EntryTree,
} from "./entryTree";
import { RewindIcon } from "./icons";
import { clockTime } from "../../model/clockTime";
import { Markdown } from "./Markdown";
import { EntryIssueEvidence } from "./issueHistory";
import { LinkedText } from "./LinkedText";
import { QuestionRecord, RequestCard } from "./RequestCard";
import { StatusMark, workStatus, type Status } from "../components/StatusMark";
import { workNote } from "./workNote";
import { SubagentMessage } from "./SubagentMessage";
import {
  SubagentCardActions,
  SubagentElsewhere,
  useSubagentPlace,
} from "./SubagentPanes";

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

// ---------------------------------------------------------------------------
// User

/**
 * The person's bubble, on the right: their messages, those on their way, and
 * their answers to the Agent's questions are all this one bubble. A message
 * DevHub sent for them — a template's, or the one that goes on after a usage
 * limit — says so above it.
 */
const ORIGIN_NOTES: Readonly<Record<SentOrigin, string | undefined>> = {
  person: undefined,
  injection: "テンプレートから送信",
  command: "devhub コマンドで送信",
  review: "レビュータブから送信",
  extension: "拡張機能から送信",
  orchestrator: "Orchestrator から送信",
  event: "DevHub から送信: Orchestrator のイベント",
  "fork-summary": "DevHub から送信: 配信リーダーの要約",
  "browser-comments": "ブラウザから送信: ページへのコメント",
  "after-limit": "上限のリセット後に自動送信",
  "after-stop": "停止から再開したときに自動送信",
  "auto-compact": "Prompt cache が切れる前に Compact のため自動送信",
  group: "グループから送信",
  "person-words": "DevHub から送信: マスターの言葉",
};

export function PersonBubble({
  origin,
  children,
}: {
  readonly origin: SentOrigin;
  /** What the bubble holds; none draws no bubble. */
  readonly children: ReactNode;
}) {
  const note = ORIGIN_NOTES[origin];
  return (
    <>
      {note === undefined ? null : (
        <div className="conversation-user-origin">{note}</div>
      )}
      {children === null ? null : (
        <div className="conversation-user-text">{children}</div>
      )}
    </>
  );
}

/** What "Copy" on an answer to the Agent's questions copies: each question, then its answer. */
export function answerText(entry: AnswerEntry): string {
  return entry.answers
    .map((answer) =>
      [
        answer.header === ""
          ? answer.question
          : `${answer.header}: ${answer.question}`,
        ...answerLines(answer),
      ].join("\n"),
    )
    .join("\n\n");
}

function answerLines(answer: AnswerEntry["answers"][number]): string[] {
  if (answer.secret) return ["(hidden)"];
  const lines = [
    ...answer.chosen,
    ...(answer.written === undefined ? [] : [answer.written]),
  ];
  return [
    ...(lines.length === 0 ? ["（回答なし）"] : lines),
    ...(answer.notes === undefined ? [] : [`メモ: ${answer.notes}`]),
  ];
}

/**
 * The person's answer to questions the Agent asked, as their message: each
 * question, quietly, over what was chosen or written — every option of a
 * multi-select one, and a note when there is one.
 */
function AnswerView({ entry }: { readonly entry: AnswerEntry }) {
  return (
    <div className="conversation-user" data-origin="person">
      <PersonBubble origin="person">
        {entry.answers.map((answer, index) => (
          <div key={index} className="conversation-answer">
            <div className="conversation-answer-question">
              {answer.header === "" ? null : (
                <span className="conversation-answer-header">
                  {answer.header}
                </span>
              )}
              {answer.question}
            </div>
            {answer.secret ? (
              <div className="conversation-answer-empty">非表示</div>
            ) : answer.chosen.length === 0 && answer.written === undefined ? (
              <div className="conversation-answer-empty">回答なし</div>
            ) : (
              <ul className="conversation-answer-given">
                {answer.chosen.map((label) => (
                  <li key={label}>{label}</li>
                ))}
                {answer.written === undefined ? null : (
                  <li data-written="">{answer.written}</li>
                )}
              </ul>
            )}
            {answer.notes === undefined || answer.secret ? null : (
              <div className="conversation-answer-notes">
                メモ: {answer.notes}
              </div>
            )}
          </div>
        ))}
      </PersonBubble>
      <div className="conversation-message-actions">
        <CopyButton text={answerText(entry)} label="返信をコピー" />
      </div>
    </div>
  );
}

/**
 * A message from the person: a bubble on the right, as it reads in any chat,
 * with its actions under it on hover — Copy, and Rewind on each message the
 * conversation can be taken back to before (`rewindTargets`), which asks
 * once more before it drops anything.
 */
function UserView({ entry }: { readonly entry: UserEntry }) {
  if (entry.origin === "other") return <NotFromYouView entry={entry} />;
  return <PersonMessageView entry={entry} origin={entry.origin} />;
}

/** Past this many lines, a message not from the person is folded. */
export const NOT_FROM_YOU_LINES = 8;

/**
 * A message that reached the Agent as a user message DevHub did not send:
 * not the person's bubble but a muted card on the left that says so, its
 * words as they came, folded when they run long.
 */
function NotFromYouView({ entry }: { readonly entry: UserEntry }) {
  const [unfolded, setUnfolded] = useState(false);
  const lines = entry.text.split("\n");
  const long = lines.length > NOT_FROM_YOU_LINES;
  const folded = long && !unfolded;
  // Folded, its lines past the fold are hidden, not left out: the find bar
  // reaches them, and a match there unfolds it.
  const text = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = text.current;
    if (!element) return;
    const reveal = () => setUnfolded(true);
    element.addEventListener(REVEAL_EVENT, reveal);
    return () => element.removeEventListener(REVEAL_EVENT, reveal);
  }, []);
  return (
    <div className="conversation-other" data-folded={folded || undefined}>
      <div className="conversation-other-label">
        エージェントへのメッセージ（あなたからではない）
      </div>
      {entry.text !== "" ? (
        <div ref={text} className="conversation-other-text" data-find-fold="">
          {lines.slice(0, NOT_FROM_YOU_LINES).join("\n")}
          {long ? (
            <span className="conversation-other-rest" hidden={folded}>
              {"\n" + lines.slice(NOT_FROM_YOU_LINES).join("\n")}
            </span>
          ) : null}
        </div>
      ) : null}
      <ImageStrip images={entry.images} />
      <div className="conversation-message-actions">
        {long ? (
          <button
            type="button"
            className="mac-button conversation-other-fold"
            data-kind="quiet"
            data-size="small"
            aria-expanded={!folded}
            onClick={() => setUnfolded(folded)}
          >
            {folded ? "すべて表示" : "折りたたむ"}
          </button>
        ) : null}
        <CopyButton text={entry.text} label="メッセージをコピー" />
      </div>
    </div>
  );
}

function PersonMessageView({
  entry,
  origin,
}: {
  readonly entry: UserEntry;
  readonly origin: SentOrigin;
}) {
  const { targets, rewind } = useRewindMessage();
  const { reportFailure } = useConversationActions();
  const [confirming, setConfirming] = useState(false);
  const rewindable = targets.has(entry.id);
  return (
    <div
      className="conversation-user"
      data-origin={origin}
      data-confirming={(confirming && rewindable) || undefined}
    >
      <PersonBubble origin={origin}>
        {entry.text !== "" ? <SkillText text={entry.text} /> : null}
      </PersonBubble>
      <ImageStrip images={entry.images} />
      {/* Rewind before Copy: the row stands at the right edge, so Copy,
          which is always there, keeps its place while Rewind comes and goes
          with the turn (`rewindTargets`). */}
      <div className="conversation-message-actions">
        {rewindable ? (
          <button
            type="button"
            className="mac-icon-button conversation-rewind"
            data-size="small"
            aria-label="ここまで巻き戻す"
            title="会話をこのメッセージの前まで戻す"
            onClick={() => setConfirming(true)}
          >
            <RewindIcon />
          </button>
        ) : null}
        <CopyButton text={entry.text} label="メッセージをコピー" />
      </div>
      {confirming && rewindable ? (
        <div
          className="conversation-confirm"
          role="group"
          aria-label="ここまで巻き戻す"
        >
          <span className="conversation-confirm-note">{REWIND_NOTE}</span>
          <button
            type="button"
            className="mac-button conversation-confirm-go"
            data-size="small"
            onClick={() => {
              setConfirming(false);
              void rewind(entry).catch(reportFailure);
            }}
          >
            巻き戻す
          </button>
          <button
            type="button"
            className="mac-button conversation-confirm-cancel"
            data-size="small"
            onClick={() => setConfirming(false)}
          >
            キャンセル
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Assistant

/** What "Copy" on an answer copies: its Markdown, block after block. */
export function answerSource(entry: AssistantEntry): string {
  return entry.blocks
    .flatMap((block) => (block.kind === "text" ? [block.markdown] : []))
    .join("\n\n");
}

function BlockView({
  block,
  streaming,
}: {
  readonly block: AssistantBlock;
  readonly streaming: boolean;
}) {
  switch (block.kind) {
    case "text":
      return <Markdown source={block.markdown} streaming={streaming} />;
    case "thinking":
      // Claude withholds the thinking itself and sends the block with no
      // text (only its signature): a fold with nothing inside would be drawn
      // once per message, so there is nothing to draw.
      if (block.text === "") return null;
      return (
        <details className="conversation-thinking">
          <summary>
            {streaming ? "思考中…" : "思考"}
            <span className="mac-twisty" aria-hidden="true" />
          </summary>
          <div className="conversation-thinking-text">{block.text}</div>
        </details>
      );
    case "plan":
      return <PlanChecklist steps={block.steps} />;
  }
}

const STEP_LABELS: Readonly<Record<PlanStep["status"], string>> = {
  pending: "未着手",
  in_progress: "進行中",
  completed: "完了",
};

/** The status whose mark says how a step stands. */
const STEP_MARKS: Readonly<Record<PlanStep["status"], Status>> = {
  pending: "idle",
  in_progress: "working",
  completed: "done",
};

/** A plan as a checklist: each step with the mark that says how it stands. */
function PlanChecklist({ steps }: { readonly steps: readonly PlanStep[] }) {
  return (
    <ul className="conversation-checklist">
      {steps.map((step, index) => (
        <li key={index} data-status={step.status}>
          <StatusMark
            status={STEP_MARKS[step.status]}
            word={STEP_LABELS[step.status]}
          />
          {step.text}
        </li>
      ))}
    </ul>
  );
}

function AssistantView({ entry }: { readonly entry: AssistantEntry }) {
  // The answer is copied as it is at the click: joined for each delta and
  // handed to the button, it was the whole answer read again, and the
  // button drawn again, every time the answer grew.
  const { writeClipboard } = useConversationActions();
  const latest = useRef(entry);
  latest.current = entry;
  const copyAnswer = useCallback(
    () => writeClipboard(answerSource(latest.current)),
    [writeClipboard],
  );
  // The row is there from the answer's first block of text, empty as it
  // may still be: drawn only once a word had arrived, it came a frame after
  // the text began, and moved what follows the answer down by its height.
  const answers = entry.blocks.some((block) => block.kind === "text");
  return (
    <div
      className="conversation-assistant"
      data-streaming={entry.streaming || undefined}
    >
      {entry.blocks.map((block, index) => (
        <BlockView
          key={index}
          block={block}
          // Only the last block can still be growing.
          streaming={entry.streaming && index === entry.blocks.length - 1}
        />
      ))}
      {answers ? (
        <div className="conversation-message-actions">
          <CopyButton copy={copyAnswer} label="回答をコピー" />
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tool calls and subagents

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

/** The images a call gave back, which are drawn on the call rather than folded into its output. */
function outputImages(entry: ToolEntry): readonly ImageRef[] {
  return (entry.output ?? []).flatMap((part) =>
    part.kind === "image" ? [part.image] : [],
  );
}

const ToolBody = memo(function ToolBody({
  entry,
}: {
  readonly entry: ToolEntry;
}) {
  const output = entry.output?.filter((part) => part.kind !== "image");
  return (
    <div className="conversation-tool-body">
      {entry.plan !== undefined ? (
        <>
          <div className="conversation-tool-section">計画</div>
          <PlanChecklist steps={entry.plan} />
        </>
      ) : null}
      {entry.asked !== undefined ? (
        <>
          <div className="conversation-tool-section">質問</div>
          <QuestionRecord asked={entry.asked} />
        </>
      ) : null}
      <div className="conversation-tool-section">入力</div>
      <JsonView value={entry.input} />
      {output !== undefined && output.length > 0 ? (
        <>
          <div className="conversation-tool-section">出力</div>
          <OutputView output={output} />
        </>
      ) : null}
    </div>
  );
});

/**
 * A title in the Agent's own form, `Verb: target`, split so the verb reads as
 * the row's word and the target as its detail. A title without the colon is
 * drawn whole. The colon stays in the text, so a copy reads as the Agent wrote
 * it.
 */
function ToolTitle({ title }: { readonly title: string }) {
  const colon = title.indexOf(": ");
  if (colon <= 0) {
    return <span className="conversation-tool-title">{title}</span>;
  }
  return (
    <span className="conversation-tool-title">
      <span className="conversation-tool-verb">
        {title.slice(0, colon + 1)}
      </span>{" "}
      <span className="conversation-tool-target">
        <LinkedText text={title.slice(colon + 2)} />
      </span>
    </span>
  );
}

/**
 * Moves the work a running call holds the turn on to the background, as
 * Ctrl+B does in the CLI's own terminal (the pane leaves Ctrl+B to the
 * composer): the call returns at once and the turn goes on. A plain button,
 * so Tab reaches it and Return or Space presses it. Inside the row's
 * `<summary>`, so its press is kept from folding the call open or shut.
 */
function RunInBackground({ call }: { readonly call: EntryId }) {
  const { runInBackground, reportFailure } = useConversationActions();
  return (
    <button
      type="button"
      className="mac-button conversation-tool-run-in-background"
      data-size="small"
      title="これをバックグラウンドに移してターンを続ける"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void runInBackground(call).catch(reportFailure);
      }}
    >
      バックグラウンドで実行
    </button>
  );
}

function ToolSummary({
  entry,
  backgroundable,
}: {
  readonly entry: ToolEntry;
  readonly backgroundable: boolean;
}) {
  const note = workNote(entry);
  return (
    <summary className="mac-list-row conversation-tool-summary">
      <span className="mac-twisty" aria-hidden="true" />
      <ToolTitle title={entry.title} />
      {entry.outsideSandbox ? (
        <span
          className="mac-flag conversation-tool-sandbox"
          data-tone="warning"
          title="サンドボックス外で実行"
        >
          サンドボックス外
        </span>
      ) : null}
      <span className="conversation-tool-end">
        {note === undefined ? null : (
          <span className="conversation-tool-status">{note}</span>
        )}
        {backgroundable ? <RunInBackground call={entry.id} /> : null}
        <StatusMark status={workStatus(workState(entry))} />
      </span>
    </summary>
  );
}

/**
 * A call's readable view: what it did, drawn for reading rather than as its
 * raw input and output, under its row and outside its fold — the change it
 * makes to files, the plan it set (the latest one; earlier ones stay in
 * their calls), the images it gave back. One slot for every tool, cut to a
 * height by the one `Clip`. A call with none of these has no readable view.
 */
function ReadableView({
  entry,
  planShown,
  asking,
}: {
  readonly entry: ToolEntry;
  readonly planShown: boolean;
  /** A card under it asks whether the call may run: the card draws its change. */
  readonly asking: boolean;
}) {
  const images = outputImages(entry);
  const plan = planShown ? entry.plan : undefined;
  const change = asking ? undefined : entry.change;
  if (change === undefined && plan === undefined && images.length === 0)
    return null;
  return (
    <div className="conversation-readable">
      <Clip>
        {change !== undefined ? <DiffView files={change} /> : null}
        {plan !== undefined ? <PlanChecklist steps={plan} /> : null}
        <ImageStrip images={images} />
      </Clip>
    </div>
  );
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
          className="conversation-subagent"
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
      {spawns ? <SubagentCardActions entry={{ ...entry, spawns }} /> : null}
    </div>
  );
});

/**
 * A call the CLI's own permission check refused, said on the call in one
 * quiet line — who refused it and why — with the CLI's whole account folded
 * under it.
 */
function DenialLine({ denial }: { readonly denial: Denial | undefined }) {
  if (denial === undefined) return null;
  if (denial.detail === undefined)
    return <div className="conversation-tool-denial">{denial.summary}</div>;
  return (
    <details className="conversation-tool-denial">
      <summary>{denial.summary}</summary>
      <div className="conversation-tool-denial-detail">{denial.detail}</div>
    </details>
  );
}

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

// ---------------------------------------------------------------------------
// Commands the CLI ran itself

/**
 * A slash command or shell-mode line, as one quiet line: what was typed,
 * and under it what it printed. It is the CLI's, not a message to the model.
 */
function CommandView({ entry }: { readonly entry: CommandEntry }) {
  return (
    <div
      className="conversation-command"
      data-failed={entry.failed || undefined}
    >
      <code className="conversation-command-line">
        {entry.line ?? "コマンドの出力"}
      </code>
      {entry.output !== undefined && entry.output !== "" ? (
        <pre className="conversation-command-output">
          <code>{entry.output}</code>
        </pre>
      ) : null}
    </div>
  );
}

/**
 * Where the CLI compacted the conversation: a divider across the transcript,
 * since everything above it is a summary to the model from here on.
 */
function CompactionView({ entry }: { readonly entry: CompactionEntry }) {
  const facts = [
    entry.trigger,
    entry.preTokens === undefined
      ? undefined
      : entry.postTokens === undefined
        ? `${entry.preTokens.toLocaleString("en-US")} トークンから`
        : `${entry.preTokens.toLocaleString("en-US")} トークンから ${entry.postTokens.toLocaleString("en-US")} トークンへ`,
  ].filter((fact): fact is string => fact !== undefined);
  return (
    <div className="conversation-compaction" role="separator">
      <span className="conversation-compaction-text">
        会話を Compact しました
        {facts.length > 0 ? ` · ${facts.join(" · ")}` : ""}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Notices and turn ends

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
            <summary>拒否された途中の回答（非表示）</summary>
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

/**
 * 「詳細をコピー」: what the program said of a notice, put on the clipboard for
 * a bug report. The detail itself is never drawn (`model/noticeWords.ts`).
 */
function CopyDetail({ detail }: { readonly detail: string }) {
  const { writeClipboard, reportFailure } = useConversationActions();
  const [copiedAt, setCopiedAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (copiedAt === undefined) return;
    const timer = window.setTimeout(() => setCopiedAt(undefined), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copiedAt]);
  return (
    <button
      type="button"
      className="mac-button conversation-notice-copy"
      data-size="small"
      data-kind="quiet"
      onClick={() => {
        void writeClipboard(detail).then(
          () => setCopiedAt(Date.now()),
          reportFailure,
        );
      }}
    >
      {copiedAt === undefined ? COPY_DETAIL_LABEL : "コピーしました"}
    </button>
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
 * A turn that did not complete, and why: the one turn end the transcript draws.
 *
 * A turn that completed says nothing. The Agent's last words already end it,
 * and a divider of durations, tokens and cost under every answer was ink about
 * the meter rather than the work; what a session has used is the context
 * readout under the composer and the Sidebar's rate-limit readout.
 */
const OUTCOME_LABELS: Readonly<
  Record<Exclude<TurnEndEntry["outcome"], "completed">, string>
> = {
  interrupted: "ターンを中断",
  failed: "ターンが失敗",
};

function TurnEndView({
  entry,
  outcome,
}: {
  readonly entry: TurnEndEntry;
  readonly outcome: keyof typeof OUTCOME_LABELS;
}) {
  return (
    <div
      className="conversation-turn-end"
      data-outcome={outcome}
      role="separator"
    >
      <div className="conversation-turn-end-facts">
        {OUTCOME_LABELS[outcome]}
      </div>
      {entry.detail ? (
        <div className="conversation-turn-end-detail">{entry.detail}</div>
      ) : null}
    </div>
  );
}

/**
 * A message written to the Agent that its CLI has not taken yet: the
 * person's bubble, drawn at once where the message will land, and quieter
 * until the CLI's echo puts the message itself there.
 */
export function SendingView({ message }: { readonly message: SendingMessage }) {
  return (
    <div
      className="conversation-entry"
      data-kind="user"
      data-sending=""
      data-entry-id={`sending:${message.id}`}
    >
      <div
        className="conversation-user"
        data-origin={message.origin}
        title="送信中…"
        aria-busy="true"
      >
        <PersonBubble origin={message.origin}>
          {message.text !== "" ? message.text : null}
        </PersonBubble>
        <ImageStrip images={message.images} />
        {/* The actions' row, empty and hidden: the bubble takes the room its
            echo will, so the echo replaces it without moving anything. */}
        <div className="conversation-message-actions" aria-hidden="true" />
      </div>
    </div>
  );
}

/**
 * The CLI compacting the conversation now (`Transcript.compacting`): the
 * compaction's divider, dashed and in progress, at the end of the
 * transcript, until the compaction's own divider takes its place.
 */
export function CompactingView() {
  return (
    <div
      className="conversation-entry"
      data-kind="compacting"
      data-entry-id="compacting"
    >
      <div className="conversation-compaction" data-running="" role="status">
        <span className="conversation-compaction-text">会話を Compact 中…</span>
      </div>
    </div>
  );
}

/**
 * What DevHub will do about the usage limit the conversation stopped at
 * (`Transcript.limitResume`): one quiet line at its end, as the CLI's own
 * information is, with the one thing that can be done about it — Cancel the
 * message that is to go on, or Dismiss the line that says why none will. A
 * write that failed keeps a warning's weight.
 */
export function LimitResumeView({ resume }: { readonly resume: LimitResume }) {
  const { cancelLimitResume, reportFailure } = useConversationActions();
  const [text, level, action] = limitResumeLine(resume, Date.now());
  return (
    <div
      className="conversation-entry"
      data-kind="limit-resume"
      data-entry-id="limit-resume"
    >
      <div className="conversation-notice" data-level={level}>
        <NoticeMark level={level} />
        <span className="conversation-notice-text">{text}</span>
        <button
          type="button"
          className="mac-button conversation-notice-action"
          data-size="small"
          onClick={() => void cancelLimitResume().catch(reportFailure)}
        >
          {action}
        </button>
      </div>
    </div>
  );
}

/** The line's words, its level, and what its button says. */
export function limitResumeLine(
  resume: LimitResume,
  now: number,
): readonly [string, "info" | "warning", "キャンセル" | "閉じる"] {
  switch (resume.kind) {
    case "scheduled":
      return [
        `レート制限中 — ${clockTime(resume.at, now)} に再開`,
        "info",
        "キャンセル",
      ];
    case "unscheduled":
      return [
        `レート制限中 — 自動では再開しない: ${resume.reason}`,
        "info",
        "閉じる",
      ];
    case "failed":
      return [
        `レート制限中 — 再開できませんでした: ${resume.failure}`,
        "warning",
        "閉じる",
      ];
  }
}

// ---------------------------------------------------------------------------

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
