/**
 * The transcript's lines that are nobody's message: a command the CLI ran
 * itself, a compaction, the end of a turn that did not complete.
 */

import { commandPrinted } from "../../model/conversation";
import { GO_ON_LABEL } from "../../model/noticeWords";
import type {
  CommandEntry,
  CompactionEntry,
  TurnEndEntry,
} from "../../model/conversation";
import { tokenCount } from "../../model/amounts";
import { failureSaid } from "../../model/providerWords";
import { useGoOn } from "./ConversationContext";
import { CopyDetail } from "./CopyDetail";

export function CommandView({ entry }: { readonly entry: CommandEntry }) {
  const printed = commandPrinted(entry);
  return (
    <div
      className="conversation-command"
      data-failed={entry.failed || undefined}
    >
      <code className="conversation-command-line">
        {entry.line ?? "コマンドの出力"}
      </code>
      {printed !== undefined ? (
        <pre className="conversation-command-output">
          <code>{printed}</code>
        </pre>
      ) : null}
    </div>
  );
}

/** Who asked for a compaction; a word DevHub does not know is the CLI's own. */
const COMPACTED_BY: Readonly<Record<string, string>> = {
  manual: "手動",
  auto: "自動",
};

export function CompactionView({ entry }: { readonly entry: CompactionEntry }) {
  const facts = [
    entry.trigger === undefined
      ? undefined
      : (COMPACTED_BY[entry.trigger] ?? entry.trigger),
    entry.preTokens === undefined
      ? undefined
      : entry.postTokens === undefined
        ? `${tokenCount(entry.preTokens)} トークンから`
        : `${tokenCount(entry.preTokens)} トークンから ${tokenCount(entry.postTokens)} トークンへ`,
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

/**
 * A turn that did not complete, and why.
 *
 * A turn that completed says nothing: the Agent's last words already end it.
 *
 * The one the conversation stands at says when DevHub will go on by itself too:
 * its notice (`limitResumeNotice`) is put away long before a limit resets.
 */
const OUTCOME_LABELS: Readonly<
  Record<Exclude<TurnEndEntry["outcome"], "completed">, string>
> = {
  interrupted: "ターンを中断",
  failed: "ターンが失敗",
};

export function TurnEndView({
  entry,
  outcome,
}: {
  readonly entry: TurnEndEntry;
  readonly outcome: keyof typeof OUTCOME_LABELS;
}) {
  const goes = useGoOn();
  const said =
    entry.detail === undefined || entry.detail === ""
      ? undefined
      : failureSaid(entry.detail);
  return (
    <>
      <div
        className="conversation-turn-end"
        data-outcome={outcome}
        role="separator"
      >
        <div className="conversation-turn-end-facts">
          {OUTCOME_LABELS[outcome]}
        </div>
        {said?.words === undefined ? null : (
          <div className="conversation-turn-end-detail">{said.words}</div>
        )}
        {goes?.from !== entry.id || goes.byItself === undefined ? null : (
          <div className="conversation-turn-end-detail">{goes.byItself}</div>
        )}
      </div>
      {/* Beside the separator: what is in one is not a control. */}
      {goes?.from !== entry.id ? null : (
        <button
          type="button"
          className="mac-button conversation-go-on"
          data-size="small"
          onClick={goes.goOn}
        >
          {GO_ON_LABEL}
        </button>
      )}
      {said?.raw === undefined ? null : <CopyDetail detail={said.raw} />}
    </>
  );
}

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
