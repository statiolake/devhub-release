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

import type { ModalResponse } from "../../ipc/picker";
import { PickerProvider } from "./PickerContext";
import { shellBridge } from "../window/bridge";
import type { ModalRequest, OpenModal } from "../../ipc/modals";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  PickerResume,
  awaitResumed,
  pickerClosed,
  takeResumed,
  type PickerStood,
} from "./resume";
import { SheetLeave } from "./sheetLeave";
import { bellAnchor } from "../components/shell/TitleBar";
import { WorkspacePicker } from "../components/shell/WorkspacePicker";
import { AgentPicker } from "./AgentPicker";
import { IssueAssignmentPicker } from "./IssueAssignmentPicker";
import { AgentRename } from "./AgentRename";
import { InjectionReview } from "./InjectionReview";
import { CloseConfirmation } from "./CloseConfirmation";
import { WorktreeClose } from "./WorktreeClose";
import { TabPicker } from "./TabPicker";
import { AgentActionsSheet } from "./AgentActions";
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
    case "chord-help":
      return () => {
        void shellBridge().runCommandLine("show_chord_help");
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
function closeModal(modal: OpenModal, response?: ModalResponse): void {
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
  // Closed once: a sheet that was left is answered later all the same, by what
  // it set going, and by then another may have been closed since.
  const closed = useRef(false);
  const close = useCallback(
    (response?: ModalResponse) => {
      if (closed.current) return;
      closed.current = true;
      closeModal({ id, request }, response);
    },
    [id, request],
  );
  const leave = useCallback(() => {
    close();
  }, [close]);
  return (
    <PickerResume.Provider value={resume}>
      <SheetLeave.Provider value={leave}>
        <Opened modal={modal} close={close} />
      </SheetLeave.Provider>
    </PickerResume.Provider>
  );
}

function Opened({
  modal,
  close,
}: {
  readonly modal: OpenModal;
  readonly close: (response?: ModalResponse) => void;
}) {
  const { request } = modal;
  switch (request.kind) {
    case "workspace-picker":
      return (
        <WorkspacePicker
          onDismiss={() => {
            close();
          }}
        />
      );
    case "agent-picker":
      return (
        <AgentPicker
          workspaceId={request.workspaceId}
          onDismiss={() => {
            close();
          }}
        />
      );
    case "issue-assignment":
      return (
        <IssueAssignmentPicker
          onDismiss={() => {
            close();
          }}
        />
      );
    case "agent-rename":
      return (
        <AgentRename
          agentId={request.agentId}
          onDismiss={() => {
            close();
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
            close();
          }}
        />
      );
    case "tab-picker":
      return (
        <TabPicker
          onDismiss={() => {
            close();
          }}
        />
      );
    case "agent-actions":
      return (
        <AgentActionsSheet
          agentId={request.agentId}
          onDismiss={() => {
            close();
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
            close();
          }}
        />
      );
    case "chord-help":
      return (
        <ChordHelp
          rows={request.rows}
          onDismiss={(chosen) => {
            close(chosen);
          }}
        />
      );
    case "quick-pick":
      return (
        <QuickPick
          request={request}
          onDismiss={(answer) => {
            close(answer);
          }}
        />
      );
    case "voice-consent":
      return (
        <VoiceConsentPicker
          consent={request.consent}
          onDownload={() => {
            close(0);
          }}
          onCancel={() => {
            close(-1);
          }}
        />
      );
    case "theme-preview":
      return (
        <ThemePicker
          rows={request.rows}
          current={request.current}
          onDismiss={(chosen) => {
            close(chosen);
          }}
        />
      );
    case "recently-closed":
      return (
        <RecentlyClosed
          rows={request.rows}
          onDismiss={(chosen) => {
            close(chosen);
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
            close(chosen);
          }}
        />
      );
    case "trust-review":
      return (
        <TrustReview
          review={request.review}
          // Main closes the sheet once it has the answer.
          onAnswer={(shown, checked) =>
            shellBridge().answerTrust(request.review.sheetId, shown, checked)
          }
        />
      );
    case "cookie-import":
      return (
        <CookieImport
          source={request.source}
          sites={request.sites}
          same={request.same}
          keptOut={request.keptOut}
          onImport={(choice) => {
            // Main closes the sheet once it has the answer.
            void shellBridge().answerCookieImport(request.importId, choice);
          }}
          onCancel={() => {
            close();
          }}
        />
      );
    case "close-confirmation":
      return (
        <CloseConfirmation
          request={request}
          onDismiss={() => {
            close();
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
  folderChooser = true,
}: {
  readonly modals: readonly OpenModal[];
  /** Whether the system's own dialog for a folder can be shown to who asks: not on a phone. */
  readonly folderChooser?: boolean;
}) {
  return (
    <PickerProvider folderChooser={folderChooser}>
      <ModalLayer modals={modals} />
    </PickerProvider>
  );
}
