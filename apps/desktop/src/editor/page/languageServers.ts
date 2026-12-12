/**
 * The page's side of the LSP client: what a server asks of the
 * client, carried out here (`PageServerPorts`), and `:lsp` over the hosts
 * (`LspHost`, the core's port).
 *
 * - `window/showMessage`: an error or a warning is DevHub's notice
 *   (`ServersTarget.report`); the rest is the status bar's message.
 * - `window/showMessageRequest` is DevHub's quick pick: its actions as rows.
 * - `window/showDocument`: a file opens in the current window at the
 *   selection's start, a container file as one; any other URI opens
 *   as a link clicked in this Workspace does (main's `openLink`: a web page
 *   in its own browser, another scheme by the system). Copilot's sign-in
 *   page comes this way. A failure is said, and the server told `false`.
 * - `workspace/applyEdit` goes to the edit applier (`workspaceEdit.ts`,
 *   the edit applier); a refusal is said, with the server's label for the edit.
 * - `:lsp trace [name]` shows the LSP trace (`lspTrace/`) in a split below
 *   the current window, or goes to the window showing it; `name`'s alone.
 */

import type { QuickPickRequestWire } from "../../ipc/contract";
import type { LspApplied, LspInfo } from "../../ipc/extensionHost";
import type { FileDiagnostics, LspHost, LspServerRow } from "../core/context";
import {
  sortDiagnostics,
  type Diagnostic,
  type FileRef,
  type WorkspaceEdit,
} from "../core/languageFeatures";
import { showLspTrace } from "../session/lspTrace";
import { isFailed, type Session, type Step } from "../session/model";
import { openPath } from "../session/open";
import type { PageHosts, PageServerPorts } from "./hosts";
import type { LspTraceStore } from "./lspTrace/store";
import { errorNotice, type EditorNotice } from "./notices";

/** What this needs of the controller. */
export interface ServersTarget {
  readonly session: Session;
  apply(step: Step): void;
  /** A message in the status bar: never an error. */
  say(text: string): void;
  /** An error or a warning, to DevHub's notices (`notices.ts`). */
  report(notice: EditorNotice): void;
  ask(request: QuickPickRequestWire): Promise<number | string>;
  focus(): void;
  /** The edit applier on the page's own path: the failure in words, or `undefined`. */
  applyEdit(edit: WorkspaceEdit): Promise<string | undefined>;
  /** A link opened as one clicked in this Workspace (main's `openLink`). */
  openLink(url: string): Promise<void>;
  /** The extensions' diagnostics (`editor.diagnostics`), by machine path. */
  extensionDiagnostics(): ReadonlyMap<string, readonly Diagnostic[]>;
}

export function pageServerPorts(target: ServersTarget): PageServerPorts {
  return {
    message: ({ server, severity, text }) => {
      if (severity === "error" || severity === "warning")
        target.report({ summary: `${server}: ${text}` });
      else target.say(`${server}: ${text}`);
    },
    ask: async ({ server, text, actions }) => {
      if (actions.length === 0) {
        target.say(`${server}: ${text}`);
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
            target.report({
              summary: `${server} が ${shown.uri} を開くよう求めました: ${failure instanceof Error ? failure.message : String(failure)}`,
            });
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
        if (step.error !== undefined) target.report(errorNotice(step.error));
        return Promise.resolve(false);
      }
      if (takeFocus) target.focus();
      return Promise.resolve(true);
    },
    applyEdit: async ({ server, label, edit }): Promise<LspApplied> => {
      // The host converted it (`convert.ts` `workspaceEditOf`): the core's shape.
      const failure = await target.applyEdit(edit as unknown as WorkspaceEdit);
      if (failure === undefined) return { applied: true };
      target.report({
        summary: `${server}${label === undefined ? "" : ` (${label})`}: ${failure}`,
      });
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

/**
 * The servers' diagnostics of every file joined with the extensions',
 * each file's sorted, the files by where they are (`machine` before
 * `toolchain`) and then by path.
 */
export function joinFileDiagnostics(
  servers: readonly FileDiagnostics[],
  extensions: ReadonlyMap<string, readonly Diagnostic[]>,
): FileDiagnostics[] {
  const byFile = new Map<string, FileDiagnostics>();
  const add = (file: FileRef, items: readonly Diagnostic[]) => {
    const key = `${file.on}\u0000${file.path}`;
    const known = byFile.get(key);
    byFile.set(key, {
      file,
      diagnostics: [...(known?.diagnostics ?? []), ...items],
    });
  };
  for (const one of servers) add(one.file, one.diagnostics);
  for (const [path, items] of extensions) add({ on: "machine", path }, items);
  return [...byFile.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, one]) => ({
      file: one.file,
      diagnostics: sortDiagnostics(one.diagnostics),
    }));
}

export function lspHost(
  hosts: PageHosts,
  target: ServersTarget,
  trace: LspTraceStore,
): LspHost {
  return {
    diagnostics: async () =>
      joinFileDiagnostics(
        await hosts.allDiagnostics(),
        target.extensionDiagnostics(),
      ),
    info: async () => serverRows(await hosts.info()),
    restart: (name) => hosts.act("lsp/restart", name ?? null),
    stop: (name) => hosts.act("lsp/stop", name ?? null),
    trace: (name) => {
      if (name !== undefined) hosts.knowsServer(name);
      trace.ask(name);
      const step = showLspTrace(target.session);
      target.apply(step);
      if (isFailed(step))
        throw new Error(step.error ?? "the LSP trace could not be shown");
      return Promise.resolve();
    },
  };
}
