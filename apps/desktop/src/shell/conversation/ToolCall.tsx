/**
 * What a tool call's row and its fold say. The call itself is `ToolView`
 * (`EntryView.tsx`).
 */

import { AskButton } from "../components/AskButton";
import {
  type Denial,
  type EntryId,
  type ImageRef,
  type ToolEntry,
  workState,
} from "../../model/conversation";
import { memo } from "react";
import { QuestionRecord } from "./QuestionRecord";
import { FileDiffs } from "./DiffFile";
import { ImageStrip, JsonView, OutputView } from "./EntryParts";
import { LinkedText } from "./LinkedText";
import { useAgentCwd, useConversationActions } from "./ConversationContext";
import { PathLink } from "./pathLinks";
import { PathLabel } from "../components/shell/PathLabel";
import { toolCallWords } from "../../model/toolCallWords";
import { workNote } from "./workNote";
import { Fold } from "../components/Fold";
import { StatusMark, workMark } from "../components/StatusMark";
import { Clip } from "./Clip";
import { PlanChecklist } from "./AssistantView";
import { Markdown } from "./Markdown";

/** The images a call gave back, which are drawn on the call rather than folded into its output. */
function outputImages(entry: ToolEntry): readonly ImageRef[] {
  return (entry.output ?? []).flatMap((part) =>
    part.kind === "image" ? [part.image] : [],
  );
}

export const ToolBody = memo(function ToolBody({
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
 * The colon stays in the text, so a copy reads as the Agent wrote it. A path
 * gives way at its head: the file's name stays.
 */
function ToolTitle({ entry }: { readonly entry: ToolEntry }) {
  const cwd = useAgentCwd();
  const { verb, target, path } = toolCallWords(entry, cwd);
  if (verb === undefined)
    return <span className="conversation-tool-title">{target}</span>;
  return (
    <span
      className="conversation-tool-title"
      data-path={path === undefined ? undefined : ""}
    >
      <span className="conversation-tool-verb">{verb}:</span>{" "}
      <code className="conversation-tool-target">
        {path === undefined ? (
          <LinkedText text={target} />
        ) : (
          <PathLink candidate={{ path, range: undefined }}>
            <PathLabel path={target} whole={path} />
          </PathLink>
        )}
      </code>
    </span>
  );
}

/**
 * Moves the work a running call holds the turn on to the background
 * (docs/agent-gui.md, "Run in Background"). Inside the row's `<summary>`, so
 * its press is kept from folding the call open or shut.
 */
function RunInBackground({ callId: call }: { readonly callId: EntryId }) {
  const { runInBackground, reportFailure } = useConversationActions();
  return (
    <AskButton
      className="conversation-tool-run-in-background"
      data-size="small"
      title="これをバックグラウンドに移してターンを続ける"
      ask={() => runInBackground(call)}
      failed={reportFailure}
    >
      バックグラウンドで実行
    </AskButton>
  );
}

export function ToolSummary({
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
      <ToolTitle entry={entry} />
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
        {backgroundable ? <RunInBackground callId={entry.id} /> : null}
        <StatusMark {...workMark(workState(entry))} />
      </span>
    </summary>
  );
}

/**
 * A call's readable view (docs/agent-gui.md, "What you can do in the GUI, and
 * what you can't"). Of a plan set in steps only the latest is drawn; earlier
 * ones stay in their calls.
 */
export function ReadableView({
  entry,
  planShown,
  asking,
}: {
  readonly entry: ToolEntry;
  readonly planShown: boolean;
  /** A card under it asks whether the call may run: the card draws its change, or the plan it would go on with. */
  readonly asking: boolean;
}) {
  const images = outputImages(entry);
  const plan = planShown ? entry.plan : undefined;
  const change = asking ? undefined : entry.change;
  const prose =
    !asking && entry.target?.as === "document" ? entry.target.text : undefined;
  if (
    change === undefined &&
    plan === undefined &&
    prose === undefined &&
    images.length === 0
  )
    return null;
  return (
    <div className="conversation-readable">
      <Clip>
        {change !== undefined ? <FileDiffs files={change} /> : null}
        {plan !== undefined ? <PlanChecklist steps={plan} /> : null}
        {prose !== undefined ? (
          <Markdown source={prose} streaming={false} />
        ) : null}
        <ImageStrip images={images} />
      </Clip>
    </div>
  );
}

/**
 * Why a call was refused, in one quiet line, with the whole account folded
 * under it.
 */
export function DenialLine({
  denial,
}: {
  readonly denial: Denial | undefined;
}) {
  if (denial === undefined) return null;
  if (denial.detail === undefined)
    return <div className="conversation-tool-denial">{denial.summary}</div>;
  return (
    <details className="conversation-tool-denial">
      <Fold>{denial.summary}</Fold>
      <div className="conversation-tool-denial-detail">{denial.detail}</div>
    </details>
  );
}
