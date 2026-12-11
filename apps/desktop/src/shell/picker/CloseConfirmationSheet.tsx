/**
 * "Close this workspace?", "Stop this agent?" and "Continue this agent in a
 * terminal?", drawn on the modal layer.
 *
 * The question is raised by whatever the person clicked in the App Shell page,
 * answered here, and carried out by main. The sheet adopts the confirmation
 * into this page's own model client, so the retry-on-failure and
 * replaced-confirmation rules are the ones the provider already has rather
 * than a second copy of them living in a component.
 *
 * **Two answers, so two rows.** It was an alert with two buttons, which made a
 * confirmation the one kind of question in DevHub with a keyboard of its own:
 * Return meant "the rightmost button" rather than "the row I am on", and the
 * safe answer was the one furthest from the default. A confirmation is a list
 * with as many rows as there are answers and the safe one first — see
 * `Picker`'s docstring — so Cancel leads, Return takes it, and Escape means
 * what Cancel means. The picker draws that row (`cancelRow`), and it is the
 * sheet's only Cancel.
 *
 * What was going to be closed used to be a table under the message. It is the
 * note under the list now, which is the same place in the sheet and the same
 * sentence: these are facts about the question, not answers to it, and they
 * are the whole reason a person hesitates over this one.
 *
 * A close that fails is not swallowed and not silently retried: the
 * confirmation stays — the provider keeps it, because a failed request has not
 * consumed main's one-shot operation — and the sheet re-asks with the failure
 * written under the list. The picker locks onto the row it took, so re-asking
 * is remounting it, exactly as in `AgentRenameSheet`.
 */

import { useEffect, useState } from "react";
import { usePicker } from "./PickerContext";
import { Picker } from "../components/shell/Picker";
import type {
  CloseDiagnosticWire,
  CloseResourceWire,
  ConfirmationPurposeWire,
  UnsavedEditorsWire,
} from "../../ipc/appShell";
import type { ModalRequest } from "../../ipc/contract";

export type CloseConfirmationRequest = Extract<
  ModalRequest,
  { kind: "close-confirmation" }
>;

function closeResourceStatus(resource: CloseResourceWire): string {
  switch (resource.kind) {
    case "clean":
      return "準備完了";
    case "busy":
      return `${String(resource.count)} 件処理中`;
    case "unknown":
      return diagnosticStatus(resource.diagnostic);
  }
}

function diagnosticStatus(diagnostic: CloseDiagnosticWire): string {
  switch (diagnostic) {
    case "root_missing":
      return "確認できない: ワークスペースのルートが見つからない";
    case "root_inaccessible":
      return "確認できない: ワークスペースのルートにアクセスできない";
    case "close_agents_unknown":
      return "エージェントを確認できない";
    case "close_terminal_unknown":
      return "ターミナルの状態を確認できない";
    case "close_editor_unknown":
      return "エディタの状態を確認できない";
    case "close_editor_starting":
      return "確認できない: エディタが起動中";
    case "close_editor_unresponsive":
      return "確認できない: エディタが応答しない";
    case "close_editor_vetoed":
      return "エディタに未保存の変更あり";
    case "cleanup_failed":
      return "後片付けの状態を確認できない";
    case "runtime_unavailable":
      return "確認できない: ランタイムを使用不可";
    case "editor_restart_exhausted":
      return "確認できない: エディタが停止を繰り返した";
    case "editor_unavailable":
      return "確認できない: エディタを起動できなかった";
  }
}

/**
 * The status a row shows, with the reason in it when there is one.
 *
 * The category on its own was not enough for a Workspace on another machine:
 * "Could not verify terminal state" said nothing about which machine, and
 * nothing about whether it was refusing DevHub or simply not there.
 */
function closeResourceText(resource: CloseResourceWire): string {
  const status = closeResourceStatus(resource);
  if (resource.kind !== "unknown" || resource.reason === undefined) {
    return status;
  }
  return `${status} — ${resource.reason}`;
}

/** How many tab names the sheet spells out before it says how many more. */
const UNSAVED_TABS_SHOWN = 5;

/**
 * What the unsaved editors row says, or nothing when there are none.
 *
 * Confirming discards them, so the row names the tabs rather than counting
 * them: "3 busy" is not enough to decide whether losing them is fine. Not
 * being able to read the editor is said as that, never drawn as clean —
 * closing discards whatever is there either way.
 */
function unsavedEditorsText(unsaved: UnsavedEditorsWire): string | undefined {
  switch (unsaved.kind) {
    case "clean":
      return undefined;
    case "unsaved": {
      const shown = unsaved.tabs.slice(0, UNSAVED_TABS_SHOWN).join(", ");
      const more = unsaved.tabs.length - UNSAVED_TABS_SHOWN;
      return more > 0 ? `${shown}、ほか ${String(more)} 件` : shown;
    }
    case "unknown": {
      const status = `未保存のファイルの有無を読み取れない: ${diagnosticStatus(unsaved.diagnostic)}`;
      return unsaved.reason === undefined
        ? status
        : `${status} — ${unsaved.reason}`;
    }
  }
}

/**
 * What the worktree row says, or nothing when the folder stays.
 *
 * A clean worktree with unsaved editors stops at this sheet and nowhere else,
 * so this is the only place the person learns the folder goes with the close.
 */
function worktreeText(
  worktree: Extract<
    ConfirmationPurposeWire,
    { kind: "workspace_close" }
  >["worktree"],
): string | undefined {
  switch (worktree) {
    case "keep":
      return undefined;
    case "remove":
    case "remove-anyway":
      return "フォルダはディスクから削除される";
  }
}

/**
 * What the three terminal rows are called: the programs running in a terminal,
 * and the panes and windows beyond the first. Said together as "Terminals" when
 * one fact covers all three (`collapsed`).
 */
const TERMINAL_ROWS = [
  "ターミナルで実行中のプログラム",
  "分割したターミナルペイン",
  "追加のターミナルウィンドウ",
] as const;

/**
 * The rows to draw, with rows that are the same fact drawn once.
 *
 * Three resources live behind one tmux, so one unreachable machine produced
 * three identical lines — "Terminal processes / Terminal panes / Terminal
 * windows — Could not verify terminal state" — which reads as three problems
 * and is one. Neighbouring rows whose status is word-for-word the same are
 * therefore joined under their labels, in the order they were listed. Rows
 * that genuinely differ are untouched, because they are genuinely different.
 */
function collapsed(
  rows: readonly (readonly [string, string])[],
): readonly (readonly [string, string])[] {
  const joined: (readonly [string, string])[] = [];
  for (const [label, text] of rows) {
    const previous = joined.at(-1);
    if (previous && previous[1] === text) {
      joined[joined.length - 1] = [`${previous[0]}, ${label}`, text];
      continue;
    }
    joined.push([label, text]);
  }
  return joined.map(([label, text]) =>
    label === TERMINAL_ROWS.join(", ") ? ["ターミナル", text] : [label, text],
  );
}

/** The row that does the thing being asked about. */
const CONFIRM = "devhub:confirm";

export interface CloseConfirmationSheetProps {
  readonly request: CloseConfirmationRequest;
  readonly onDismiss: () => void;
}

export function CloseConfirmationSheet({
  request,
  onDismiss,
}: CloseConfirmationSheetProps) {
  const {
    state,
    pendingConfirmation,
    confirmPending,
    dismissCloseConfirmation,
    adoptConfirmation,
  } = usePicker();

  /**
   * Whether this page's model client has taken the confirmation on yet.
   *
   * Adoption is a state change in the provider, so it cannot be visible in the
   * commit that asks for it: on the frame this sheet mounts there is no
   * pending confirmation, and reading that as "somebody answered it" made
   * every confirmation close its own modal the instant it opened — the layer
   * stayed up for a moment with nothing drawn on it and the question was
   * gone (`.spike/agents-09-stop-confirmation.png`).
   */
  const [taken, setTaken] = useState(false);

  useEffect(() => {
    adoptConfirmation({
      confirmationId: request.confirmationId,
      purpose: request.purpose,
    });
    setTaken(true);
  }, [adoptConfirmation, request]);

  // The confirmation is gone — answered, or replaced by main — so the modal
  // that exists to ask it is gone too. One rule, wherever it was settled.
  useEffect(() => {
    if (taken && !pendingConfirmation) onDismiss();
  }, [onDismiss, pendingConfirmation, taken]);

  // One purpose, and everything about the question comes out of it. The
  // provider's copy wins while it has one, because main can replace a
  // confirmation while this sheet stands and the replacement is the current
  // question; the request is what to draw on the frame before adoption lands.
  const purpose = pendingConfirmation?.purpose ?? request.purpose;
  const agentId =
    purpose.kind === "workspace_close" ? undefined : purpose.agentId;
  /**
   * Every Agent there is, or nothing when this page does not know yet.
   *
   * The picker's projection can still be in flight while the sheet mounts
   * (a window's document drawn again after a crash, say). "I have not been told" is not "the
   * Agent is gone", and only the second of those may settle a question.
   */
  const agents =
    state.status === "ready"
      ? state.snapshot.workspaces.flatMap((workspace) => workspace.agents)
      : undefined;
  const agent = agents?.find((candidate) => candidate.id === agentId);
  const agentGone = agentId !== undefined && agents !== undefined && !agent;

  // An Agent that exits on its own takes its confirmation with it in main.
  // The question stops being asked the moment its subject is gone.
  useEffect(() => {
    if (agentGone) dismissCloseConfirmation();
  }, [agentGone, dismissCloseConfirmation]);

  if (agentGone) return null;

  const inspection =
    purpose.kind === "workspace_close" ? purpose.inspection : undefined;
  const resources: readonly (readonly [string, CloseResourceWire])[] =
    inspection
      ? [
          ["エージェント", inspection.agents],
          [TERMINAL_ROWS[0], inspection.terminalProcesses],
          [TERMINAL_ROWS[1], inspection.terminalPanes],
          [TERMINAL_ROWS[2], inspection.terminalWindows],
        ]
      : [];
  const unsaved = inspection
    ? unsavedEditorsText(inspection.unsavedEditors)
    : undefined;
  const removedFolder =
    purpose.kind === "workspace_close"
      ? worktreeText(purpose.worktree)
      : undefined;
  const diagnostics: readonly (readonly [string, string])[] = [
    ...resources
      .filter(([, resource]) => resource.kind !== "clean")
      .map(
        ([label, resource]) => [label, closeResourceText(resource)] as const,
      ),
    ...(unsaved === undefined ? [] : [["未保存のファイル", unsaved] as const]),
    ...(removedFolder === undefined
      ? []
      : [["ワークツリー", removedFolder] as const]),
  ];

  const words = questionWords(purpose, agent?.displayName, unsaved);

  return (
    <Picker
      title={words.title}
      question={words.question}
      cancelRow={{ detail: words.cancel }}
      items={[
        {
          id: CONFIRM,
          label: words.confirm,
          detail: words.confirmDetail,
        },
      ]}
      note={
        diagnostics.length === 0 ? undefined : (
          <ul className="mac-detail-list">
            {collapsed(diagnostics).map(([label, text]) => (
              <li key={label}>
                <span>{label}</span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )
      }
      // Answered is over, done or failed: the effect above takes the modal
      // off screen once the confirmation is gone, and a failure is the
      // page's root's to say (`confirmPending`).
      onChoose={() => void confirmPending()}
      onCancel={dismissCloseConfirmation}
    />
  );
}

/**
 * Everything the sheet says, for one purpose: the question, its two answers,
 * and what it asks the answers under. The Agent's name is drawn as
 * soon as it is known; waiting for it would mean drawing nothing at all on
 * the frame the layer goes up.
 */
function questionWords(
  purpose: ConfirmationPurposeWire,
  agentName: string | undefined,
  unsaved: string | undefined,
): {
  readonly title: string;
  readonly question: string;
  readonly cancel: string;
  readonly confirm: string;
  readonly confirmDetail: string;
} {
  switch (purpose.kind) {
    case "workspace_close":
      return {
        title: `「${purpose.inspection.workspaceLabel}」を閉じますか？`,
        question:
          "このワークスペースには開いているリソースがあります。閉じるとそれらも閉じます。",
        cancel: "ワークスペースを開いたままにする。",
        confirm: "ワークスペースを閉じる",
        confirmDetail:
          unsaved === undefined
            ? "以下のものもすべて閉じます。"
            : "以下のものもすべて閉じます。未保存の変更は破棄されます。",
      };
    case "agent_stop":
      return {
        title:
          agentName === undefined
            ? "このエージェントを停止しますか？"
            : `「${agentName}」を停止しますか？`,
        question:
          "エージェントのランタイムを停止します。後片付けに失敗した場合は再試行できます。",
        cancel: "エージェントを実行したままにする。",
        confirm: "エージェントを停止",
        confirmDetail:
          "ランタイムが停止します。後片付けに失敗した場合は再試行できます。",
      };
    case "agent_continue": {
      const where = purpose.presentation === "tui" ? "ターミナル" : "GUI";
      return {
        title:
          agentName === undefined
            ? `このエージェントを${where}で続けますか？`
            : `「${agentName}」を${where}で続けますか？`,
        question:
          "待機中ではありません。CLI を停止し、新しいエージェントでセッションを再開します: 実行中のターン、回答待ちの質問、起動したサブエージェントやバックグラウンドタスクも一緒に停止します。",
        cancel: "エージェントを実行したままにする。",
        confirm:
          purpose.presentation === "tui"
            ? "ターミナルで続ける"
            : "GUI で続ける",
        confirmDetail: `新しいエージェントが${where}でセッションを再開し、それが動き出した時点でこのエージェントは停止します。`,
      };
    }
    case "agent_restart":
      return {
        title:
          agentName === undefined
            ? "このエージェントのセッションを再起動しますか？"
            : `「${agentName}」のセッションを再起動しますか？`,
        question:
          "待機中ではありません。CLI を停止し、同じセッションで再起動します: 実行中のターン、回答待ちの質問、起動したサブエージェントやバックグラウンドタスクも一緒に停止します。",
        cancel: "エージェントを実行したままにする。",
        confirm: "セッションを再起動",
        confirmDetail:
          "会話はそのまま残り、CLI は MCP サーバーに再接続して設定を読み直します。",
      };
  }
}
