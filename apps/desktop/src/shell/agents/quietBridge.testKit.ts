import type { ShellBridge } from "../../ipc/contract";
import type { Answers } from "../../model/fake.testKit";
import { shellBridgeOf } from "../bridge.testKit";

const quiet = () => () => undefined;

/**
 * The main window's bridge as the board uses it: main tells it nothing (no
 * projection comes, so what reads one, a key's name, has none), no draft has
 * a picture, no path is a file and there is no dictation, but for `own`'s members.
 */
export const boardBridge = (own: Answers<ShellBridge> = {}): ShellBridge =>
  shellBridgeOf({
    onSnapshot: quiet,
    onDraftElsewhere: quiet,
    onDraftPictures: quiet,
    onOpenOrchestratorRequest: quiet,
    onOpenOrchestratorMemory: quiet,
    saveDraft: () => Promise.resolve(true),
    getDraftPictures: () => Promise.resolve([]),
    addDraftPicture: () => Promise.resolve(null),
    dropDraftPicture: () => Promise.resolve(),
    conversation: { resolvePaths: () => Promise.resolve([]) },
    resolveEscalationPaths: () => Promise.resolve([]),
    readEscalationEmbed: () => Promise.resolve(null),
    escalationEmbedSignature: () => Promise.resolve(null),
    voice: undefined,
    ...own,
  });
