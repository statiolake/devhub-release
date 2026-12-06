/**
 * The page's side of the LSP client: what a server asks of the
 * client, carried out here (`PageServerPorts`), and `:lsp` over the hosts
 * (`LspHost`, the core's port).
 *
 * - `window/showMessage` is a message, an error's in the error colour.
 * - `window/showMessageRequest` is DevHub's quick pick: its actions as rows.
 * - `window/showDocument`: a file opens in the current window at the
 *   selection's start, a container file as one; any other URI opens
 *   as a link clicked in this Workspace does (main's `openLink`: a web page
 *   in its own browser, another scheme by the system). Copilot's sign-in
 *   page comes this way. A failure is said, and the server told `false`.
 * - `workspace/applyEdit` goes to the edit applier (`workspaceEdit.ts`,
 *   the edit applier); a refusal is said, with the server's label for the edit.
 * - `:lsp log {name}` is a list buffer in a split below the current window,
 *   as the result list is.
 */

import type { QuickPickRequestWire } from "../../ipc/contract";
import type { LspApplied, LspInfo } from "../../ipc/extensionHost";
import type { LspHost, LspServerRow } from "../core/context";
import type { WorkspaceEdit } from "../core/languageFeatures";
import { addList } from "../session/buffers";
import {
  currentWindowId,
  isFailed,
  type Session,
  type Step,
} from "../session/model";
import { openPath } from "../session/open";
import { splitWindow } from "../session/windows";
import type { PageHosts, PageServerPorts } from "./hosts";

/** What this needs of the controller. */
export interface ServersTarget {
  readonly session: Session;
  apply(step: Step): void;
  say(text: string, error: boolean): void;
  ask(request: QuickPickRequestWire): Promise<number | string>;
  focus(): void;
  /** The edit applier on the page's own path: the failure in words, or `undefined`. */
  applyEdit(edit: WorkspaceEdit): Promise<string | undefined>;
  /** A link opened as one clicked in this Workspace (main's `openLink`). */
  openLink(url: string): Promise<void>;
}

export function pageServerPorts(target: ServersTarget): PageServerPorts {
  return {
    message: ({ server, severity, text }) => {
      target.say(`${server}: ${text}`, severity === "error");
    },
    ask: async ({ server, text, actions }) => {
      if (actions.length === 0) {
        target.say(`${server}: ${text}`, false);
        return null;
      }
      const answer = await target.ask({
        title: server,
        question: text,
        rows: actions.map((label) => ({ label })),
      });
      return typeof answer === "number" &&
        answer >= 0 &&
        answer < actions.length
        ? answer
        : null;
    },
    showDocument: ({ server, target: shown, selection, takeFocus }) => {
      if (shown.kind === "external") {
        return target.openLink(shown.uri).then(
          () => true,
          (failure: unknown) => {
            target.say(
              `${server} asked to open ${shown.uri}: ${failure instanceof Error ? failure.message : String(failure)}`,
              true,
            );
            return false;
          },
        );
      }
      const step = openPath(target.session, {
        path: shown.file.path,
        ...(shown.file.on === "toolchain" ? { on: "toolchain" as const } : {}),
        ...(selection === undefined
          ? {}
          : {
              at: {
                lineNumber: selection.startLineNumber,
                column: selection.startColumn,
              },
            }),
      });
      target.apply(step);
      if (isFailed(step)) {
        if (step.error !== undefined) target.say(step.error, true);
        return Promise.resolve(false);
      }
      if (takeFocus) target.focus();
      return Promise.resolve(true);
    },
    applyEdit: async ({ server, label, edit }): Promise<LspApplied> => {
      // The host converted it (`convert.ts` `workspaceEditOf`): the core's shape.
      const failure = await target.applyEdit(edit as unknown as WorkspaceEdit);
      if (failure === undefined) return { applied: true };
      target.say(
        `${server}${label === undefined ? "" : ` (${label})`}: ${failure}`,
        true,
      );
      return { applied: false, failureReason: failure };
    },
  };
}

/** `:lsp info`'s rows from every host's answer: one per (name, root), or the name idle. */
export function serverRows(
  answers: readonly { host: string; info: LspInfo }[],
): LspServerRow[] {
  return answers.flatMap(({ host, info }) =>
    info.servers.flatMap((server): LspServerRow[] => {
      const instances = info.instances.filter(
        (one) => one.name === server.name,
      );
      if (instances.length === 0)
        return [
          { name: server.name, host, state: "idle", documents: 0, restarts: 0 },
        ];
      return instances.map((one) => ({
        name: one.name,
        host,
        state: one.state,
        root: one.root,
        ...(one.pid === undefined ? {} : { pid: one.pid }),
        documents: one.documents.length,
        restarts: one.restarts,
        ...(one.message === undefined ? {} : { message: one.message }),
      }));
    }),
  );
}

export function lspHost(hosts: PageHosts, target: ServersTarget): LspHost {
  return {
    info: async () => serverRows(await hosts.info()),
    restart: (name) => hosts.act("lsp/restart", name ?? null),
    stop: (name) => hosts.act("lsp/stop", name ?? null),
    log: async (name) => {
      const text = await hosts.log(name);
      const s = target.session;
      const from = currentWindowId(s);
      const added = addList(s, {
        title: `LSP log: ${name}`,
        text: text === "" ? `(${name} has logged nothing)` : text,
        from,
      });
      const step = splitWindow(added.session, {
        side: "below",
        window: from,
        buffer: added.buffer,
      });
      target.apply(step);
      if (isFailed(step))
        throw new Error(step.error ?? "the log could not be shown");
    },
  };
}
