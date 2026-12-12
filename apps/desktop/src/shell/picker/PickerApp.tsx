/**
 * The modal layer: everything DevHub stops to ask, over every region of
 * the window's document (`--z-sheet`), on one dim.
 *
 * Main owns the set that is open (`onModals`, `main/shell/modals.ts`); the
 * document draws it and says when each one is done (`closeModal`, and the
 * sheets' own invokes: the workspace picker, the project and Issue flows,
 * the SSH hosts, the agent actions, the worktree close, the injection
 * review). Each sheet is drawn from the same projections the regions read.
 * While one is open, main puts the keyboard on this layer
 * (`keyboardChild`), and nothing under it takes a click: the dim is a
 * fixed layer over the whole window, a page's webview included.
 */

import { PickerProvider } from "./PickerContext";
import { shellBridge } from "../window/bridge";
import type { OpenModal } from "../../ipc/contract";
import { bellAnchor } from "../components/shell/TitleBar";
import { WorkspacePicker } from "../components/shell/WorkspacePicker";
import { AgentPickerSheet } from "./AgentPickerSheet";
import { IssueAssignmentSheet } from "./IssueAssignmentSheet";
import { AgentRenameSheet } from "./AgentRenameSheet";
import { InjectionReviewSheet } from "./InjectionReviewSheet";
import { CloseConfirmationSheet } from "./CloseConfirmationSheet";
import { WorktreeCloseSheet } from "./WorktreeCloseSheet";
import { TabPickerSheet } from "./TabPickerSheet";
import { AgentActionsSheet } from "./AgentActionsSheet";
import { ChordHelpSheet } from "./ChordHelpSheet";
import { CommandLineSheet } from "./CommandLineSheet";
import { QuickPickSheet } from "./QuickPickSheet";
import { RecentlyClosedSheet } from "./RecentlyClosedSheet";
import { NotificationHistorySheet } from "./NotificationHistorySheet";
import { ThemePreviewSheet } from "./ThemePreviewSheet";
import { VoiceConsentPicker } from "../voice/VoiceConsent";
import { TrustReviewSheet } from "./TrustReviewSheet";

/** Take one modal off screen, with the answer if it asked for one. */
function close(id: string, response?: number | string): void {
  void shellBridge().closeModal(id, response);
}

function Modal({ modal }: { readonly modal: OpenModal }) {
  const { id, request } = modal;
  switch (request.kind) {
    case "workspace-picker":
      return (
        <WorkspacePicker
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "agent-picker":
      return (
        <AgentPickerSheet
          workspaceId={request.workspaceId}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "issue-assignment":
      return (
        <IssueAssignmentSheet
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "agent-rename":
      return (
        <AgentRenameSheet
          agentId={request.agentId}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "injection-review":
      return (
        <InjectionReviewSheet
          agentId={request.agentId}
          injectionId={request.injectionId}
          actionName={request.actionName}
          text={request.text}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "tab-picker":
      return (
        <TabPickerSheet
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "agent-actions":
      return (
        <AgentActionsSheet
          agentId={request.agentId}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "worktree-close":
      return (
        <WorktreeCloseSheet
          workspaceId={request.workspaceId}
          label={request.label}
          root={request.root}
          branch={request.branch}
          dirty={request.dirty}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "chord-help":
      return (
        <ChordHelpSheet
          rows={request.rows}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "command-line":
      return (
        <CommandLineSheet
          entries={request.entries}
          history={request.history}
          start={request.start}
          note={request.note}
          onDismiss={(line) => {
            close(id, line);
          }}
        />
      );
    case "quick-pick":
      return (
        <QuickPickSheet
          request={request}
          onDismiss={(answer) => {
            close(id, answer);
          }}
        />
      );
    case "voice-consent":
      return (
        <VoiceConsentPicker
          consent={request.consent}
          onDownload={() => {
            close(id, 0);
          }}
          onCancel={() => {
            close(id, -1);
          }}
        />
      );
    case "theme-preview":
      return (
        <ThemePreviewSheet
          rows={request.rows}
          current={request.current}
          onDismiss={(chosen) => {
            close(id, chosen);
          }}
        />
      );
    case "recently-closed":
      return (
        <RecentlyClosedSheet
          rows={request.rows}
          onDismiss={(chosen) => {
            close(id, chosen);
          }}
        />
      );
    case "notification-history":
      return (
        <NotificationHistorySheet
          rows={request.rows}
          {...(request.atBell === true ? bellAnchor() : {})}
          onDismiss={(chosen) => {
            close(id, chosen);
          }}
        />
      );
    case "trust-review":
      return (
        <TrustReviewSheet
          review={request.review}
          onTrust={(checked) => {
            // Main closes the sheet once it has the answer.
            void shellBridge().answerTrust(request.review.batchId, checked);
          }}
          onCancel={() => {
            close(id);
          }}
        />
      );
    case "close-confirmation":
      return (
        <CloseConfirmationSheet
          request={request}
          onDismiss={() => {
            close(id);
          }}
        />
      );
  }
}

function ModalLayer({ modals }: { readonly modals: readonly OpenModal[] }) {
  return (
    <>
      {modals.map((modal) => (
        <Modal key={modal.id} modal={modal} />
      ))}
    </>
  );
}

/** Every modal open, newest last, over every region (`--z-sheet`). */
export function PickerApp({
  modals,
}: {
  readonly modals: readonly OpenModal[];
}) {
  return (
    <PickerProvider>
      <ModalLayer modals={modals} />
    </PickerProvider>
  );
}
