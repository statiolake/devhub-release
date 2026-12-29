/**
 * What a conversation's pane can ask of its Agent, bound to the one Agent: every
 * call the bridge can make for it, those that show at once going by its outbox.
 */

import type { FilePlace } from "../../model/editorFileAt";
import type { AgentId } from "../../model/ids";
import type { RefObject } from "react";
import { goalLine, type GoalRequest } from "../../model/goal";
import { draftIn, type DraftLeft, type DraftPart } from "../../model/draft";
import type { BrowserOpener } from "../../model/fileOpeners";
import { agentSurfaceKey } from "../../ipc/terminal";
import type {
  SentImage,
  PendingId,
  SettingName,
} from "../../model/conversation";
import { agentAsks } from "../conversation/agentAsks";
import type { ConversationActions } from "../conversation/ConversationContext";
import { pageActions } from "../conversation/pageActions";
import type { Outbox } from "../conversation/outbox";
import { draftPicturePlace } from "../draftPictures";
import { draftPlaceOf } from "../draftReport";
import { shellBridge } from "../window/bridge";

export function agentCalls({
  agentId,
  outbox,
  filesHere,
  gone,
  reportFailure,
  openResume,
  openMcp,
}: {
  readonly agentId: AgentId;
  readonly outbox: Outbox;
  /** Its files are this Mac's, and open in a browser too. */
  readonly filesHere: boolean;
  /** Its Agent has ended: main knows nothing of it any more. */
  readonly gone: RefObject<boolean>;
  readonly reportFailure: (error: unknown) => void;
  /** `/resume` and `/mcp`: the pane's own. */
  readonly openResume: () => void;
  readonly openMcp: () => void;
}): ConversationActions {
  const bridge = shellBridge();
  const { startEditingPending, stopEditingPending, editPending } =
    bridge.conversation;
  const { removePending, sendPendingNow } = bridge.conversation;
  return {
    ...pageActions(),
    ...agentAsks(bridge.conversation, agentId),
    openLink: (url: string, where?: BrowserOpener) =>
      bridge.openLink(url, { agentId }, where),
    send: (text: string, images: readonly SentImage[], left: DraftLeft) =>
      outbox.send(text, images, left),
    startEditingPending: (pending: PendingId) =>
      outbox.held(pending, () => startEditingPending(agentId, pending)),
    stopEditingPending: (pending: PendingId) =>
      outbox.held(pending, () => stopEditingPending(agentId, pending)),
    editPending: (pending: PendingId, text: string) =>
      outbox.held(pending, () => editPending(agentId, pending, text)),
    removePending: (pending: PendingId) =>
      outbox.held(pending, () => removePending(agentId, pending)),
    sendPendingNow: (pending: PendingId) =>
      outbox.held(pending, () => sendPendingNow(agentId, pending)),
    interrupt: () =>
      outbox.control("stop", () => bridge.conversation.interrupt(agentId)),
    goal: (
      request: GoalRequest,
      how: Parameters<ConversationActions["goal"]>[1],
    ) => {
      const ask = () => bridge.conversation.goal(agentId, request);
      return how === "typed" ? outbox.goal(goalLine(request), ask) : ask();
    },
    setSetting: (setting: SettingName, id: string) =>
      outbox.control(setting, () =>
        bridge.conversation.setSetting(agentId, setting, id),
      ),
    openResume,
    openMcp,
    restart: () => bridge.conversation.restartSession(agentId),
    draft: (part?: DraftPart) => draftPlaceOf(draftIn(agentId, part)),
    draftPictures: draftPicturePlace({ kind: "agent", agentId }),
    resolvePaths: async (cwd: string | undefined, paths: readonly string[]) => {
      // Main knows nothing of an Agent that is gone, asked before or after:
      // no word is made a link.
      const none = paths.map(() => null);
      if (gone.current) return none;
      try {
        return await bridge.conversation.resolvePaths(agentId, cwd, paths);
      } catch (error: unknown) {
        if (gone.current) return none;
        throw error;
      }
    },
    openFile: (path: string, range: FilePlace | undefined) =>
      bridge.conversation.openFile(agentId, path, range),
    glanceFile: (path: string, range: FilePlace | undefined) =>
      bridge.conversation.openFile(agentId, path, range, true),
    glanceLink: (url: string) =>
      bridge.openTerminalLink(
        agentSurfaceKey(agentId),
        { kind: "url", url },
        true,
      ),
    ...(filesHere
      ? {
          openFileIn: (path: string, where: BrowserOpener) =>
            bridge.openFileInBrowser(path, where, { agentId }),
        }
      : {}),
    reportFailure,
    voice: bridge.voice,
  };
}
