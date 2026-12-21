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
 * fixed layer over the whole window, in the float layer, a browser page
 * included (the pages are stills while it is up, `window/floats.ts`).
 */

import { PickerProvider } from "./PickerContext";
import { shellBridge } from "../window/bridge";
import type { ModalRequest, OpenModal } from "../../ipc/contract";
import { useMemo, useState } from "react";
import {
  PickerResume,
  awaitResumed,
  pickerClosed,
  takeResumed,
  type PickerStood,
} from "./resume";
import { bellAnchor } from "../components/shell/TitleBar";
import { WorkspacePicker } from "../components/shell/WorkspacePicker";
import { AgentPicker } from "./AgentPicker";
import { IssueAssignmentPicker } from "./IssueAssignmentPicker";
import { AgentRename } from "./AgentRename";
import { InjectionReview } from "./InjectionReview";
import { CloseConfirmation } from "./CloseConfirmation";
import { WorktreeClose } from "./WorktreeClose";
import { TabPicker } from "./TabPicker";
import { AgentActions } from "./AgentActions";
import { ChordHelp } from "./ChordHelp";
import { QuickPick } from "./QuickPick";
import { RecentlyClosed } from "./RecentlyClosed";
import { NotificationHistory } from "./NotificationHistory";
import { ThemePicker } from "./ThemePicker";
import { VoiceConsentPicker } from "../voice/VoiceConsent";
import { TrustReview } from "./TrustReview";
import { CookieImport } from "./CookieImport";

/**
 * The pickers the resume key reopens, and how each is opened: the lists a
 * person opens to go somewhere. The choice of the first kind is taken here
 * in the window, so the same request opens it; the others are answered in
 * main, so their command is run again. A question (a quick pick, a
 * dialog) is not one: closed, its asker was answered.
 */
function reopener(request: ModalRequest): (() => void) | undefined {
  switch (request.kind) {
    case "tab-picker":
    case "workspace-picker":
    case "agent-picker":
    case "agent-actions":
      return () => {
        void shellBridge().openModal(request);
      };
    case "recently-closed":
      return () => {
        void shellBridge().runCommandLine("open_recently_closed");
      };
    case "notification-history":
      return () => {
        void shellBridge().runCommandLine("open_notification_history");
      };
    case "theme-preview":
      return () => {
        void shellBridge().runCommandLine("preview_color_theme");
      };
    default:
      return undefined;
  }
}

/** How each open picker stands: what the resume key reopens it with. */
const standing = new Map<string, PickerStood>();

/** Take one modal off screen, with the answer if it asked for one. */
function closeModal(modal: OpenModal, response?: number | string): void {
  const { id, request } = modal;
  const reopen = reopener(request);
  const stood = standing.get(id);
  standing.delete(id);
  if (reopen !== undefined)
    pickerClosed(() => {
      if (stood !== undefined) awaitResumed(request.kind, stood);
      reopen();
    });
  void shellBridge().closeModal(id, response);
}

function Modal({ modal }: { readonly modal: OpenModal }) {
  const { id, request } = modal;
  // Its first draw takes what a reopening left for it.
  const [initial] = useState(() =>
    reopener(request) === undefined ? undefined : takeResumed(request.kind),
  );
  const resume = useMemo(
    () => ({
      initial,
      report: (stood: PickerStood) => {
        standing.set(id, stood);
      },
    }),
    [id, initial],
  );
  return (
    <PickerResume.Provider value={resume}>
      <Opened modal={modal} />
    </PickerResume.Provider>
  );
}

function Opened({ modal }: { readonly modal: OpenModal }) {
  const { id, request } = modal;
  const close = (_id: string, response?: number | string) => {
    closeModal(modal, response);
  };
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
        <AgentPicker
          workspaceId={request.workspaceId}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "issue-assignment":
      return (
        <IssueAssignmentPicker
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "agent-rename":
      return (
        <AgentRename
          agentId={request.agentId}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "injection-review":
      return (
        <InjectionReview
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
        <TabPicker
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "agent-actions":
      return (
        <AgentActions
          agentId={request.agentId}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "worktree-close":
      return (
        <WorktreeClose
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
        <ChordHelp
          rows={request.rows}
          onDismiss={() => {
            close(id);
          }}
        />
      );
    case "quick-pick":
      return (
        <QuickPick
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
        <ThemePicker
          rows={request.rows}
          current={request.current}
          onDismiss={(chosen) => {
            close(id, chosen);
          }}
        />
      );
    case "recently-closed":
      return (
        <RecentlyClosed
          rows={request.rows}
          onDismiss={(chosen) => {
            close(id, chosen);
          }}
        />
      );
    case "notification-history":
      return (
        <NotificationHistory
          rows={request.rows}
          {...(request.confirmed === undefined
            ? {}
            : { confirmed: request.confirmed })}
          {...(request.atBell === true ? bellAnchor() : {})}
          onDismiss={(chosen) => {
            close(id, chosen);
          }}
        />
      );
    case "trust-review":
      return (
        <TrustReview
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
    case "cookie-import":
      return (
        <CookieImport
          source={request.source}
          sites={request.sites}
          keyNote={request.keyNote}
          onImport={(choice) => {
            // Main closes the sheet once it has the answer.
            void shellBridge().answerCookieImport(request.importId, choice);
          }}
          onCancel={() => {
            close(id);
          }}
        />
      );
    case "close-confirmation":
      return (
        <CloseConfirmation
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
