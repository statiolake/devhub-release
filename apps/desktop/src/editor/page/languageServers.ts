/**
 * The page's side of the LSP client: what a server asks of the
 * client, carried out here (`PageServerPorts`), and `:lsp` over the hosts
 * (`LspHost`, the core's port).
 *
 * - `window/showMessage`: an error or a warning is DevHub's notice
 *   (`ServersTarget.report`); the rest is the status bar's message.
 * - `window/showMessageRequest` is DevHub's quick pick: its actions as rows.
 * - `window/showDocument`: a file opens in the Editor window last used
 *   (`openOutside`), at the selection's start, a container file as one, a
 *   jump there; the keys move only with `takeFocus`. Any other URI opens
 *   as a link clicked in this Workspace does (main's `openLink`: a web page
 *   in its own browser, another scheme by the system). Copilot's sign-in
 *   page comes this way. A failure is said, and the server told `false`.
 * - `workspace/applyEdit` goes to the edit applier (`workspaceEdit.ts`,
 *   the edit applier); a refusal is said, with the server's label for the edit.
 * - `:lsp trace [name]` shows the LSP trace (`lspTrace/`) in a split below
 *   the current window, or goes to the window showing it; `name`'s alone.
 */

import { byCodeUnit } from "../../model/nameOrder";
import { rangeStart } from "../core/types";
import type { QuickPickRequestWire } from "../../ipc/quickPick";
import type { LspApplied } from "../../ipc/extensionHost";
import { failureText } from "../../model/failure";
import type { FileDiagnostics, LspHost, LspInfoView } from "../core/context";
import { fileKey, machineFile, type FileRef } from "../../model/workspaceFile";
import {
  sortDiagnostics,
  type Diagnostic,
  type WorkspaceEdit,
} from "../../model/languageRequests";
import { showLspTrace } from "../session/lspTrace";
import { isFailed, type Session, type SessionStep } from "../session/model";
import { openOutside, type OutsideOpener } from "./openOutside";
import type { PageHosts, PageServerPorts } from "./hosts";
import type { LspTraceStore } from "./lspTrace/store";
import type { Notice } from "../../model/notice";
import { Refusal } from "../../model/refusal";

/** What this needs of the controller. */
/** The row of `rows` a quick pick's answer is; undefined: cancelled, or words typed. */
export const rowChosen = (
  answer: number | string,
  rows: readonly unknown[],
): number | undefined =>
  typeof answer === "number" && answer >= 0 && answer < rows.length
    ? answer
    : undefined;

export interface ServersTarget extends OutsideOpener {
  readonly session: Session;
  apply(step: SessionStep): void;
  /** A step carried out, or its error said. */
  runStep(step: SessionStep): void;
  /** A message in the status bar: never an error. */
  say(text: string): void;
  /** An error or a warning, to DevHub's notices (`notices.ts`). */
  report(notice: Notice): void;
  ask(request: QuickPickRequestWire): Promise<number | string>;
  focus(): void;
  /** The edit applier on the page's own path: the failure in words, or `undefined`. */
  applyEdit(edit: WorkspaceEdit): Promise<string | undefined>;
  /** A link opened as one clicked in this Workspace (main's `openLink`). */
  openLink(url: string): Promise<void>;
  /** The extensions' diagnostics (`editor.diagnostics`), by machine path. */
  extensionDiagnostics(): ReadonlyMap<string, readonly Diagnostic[]>;
  /** `:lsp info` for the current buffer (`HostStanding.view`). */
  lspInfo(): LspInfoView;
}

export function pageServerPorts(target: ServersTarget): PageServerPorts {
  return {
    message: ({ server, severity, text }) => {
      // The server's words are the sentence; whose they are is under it.
      // Only its error is a failure; what else it says is one line.
      if (severity === "error" || severity === "warning")
        target.report({
          ...(severity === "warning" ? { level: "info" as const } : {}),
          summary: text,
          detail: `言語サーバー ${server} からの通知です。`,
        });
      else target.say(text);
    },
    ask: async ({ server, text, actions }) => {
      if (actions.length === 0) {
        target.say(text);
        return null;
      }
      const answer = await target.ask({
        title: server,
        question: text,
        rows: actions.map((label) => ({ label })),
      });
      return rowChosen(answer, actions) ?? null;
    },
    showDocument: ({ server, target: shown, selection, takeFocus }) => {
      if (shown.kind === "external") {
        return target.openLink(shown.uri).then(
          () => true,
          (failure: unknown) => {
            target.report({
              summary: `言語サーバー ${server} が求めたリンクを開けませんでした。`,
              detail: shown.uri,
              technical: failureText(failure),
            });
            return false;
          },
        );
      }
      // From outside the windows, as `gd` would: in the Editor window last
      // used (the one that asked, when it has the keys), a jump there
      // (`openOutside`). The keys move only when the server asks.
      const current = target.session.current;
      const step = openOutside(target, {
        file: shown.file,
        ...(current === undefined ? {} : { beside: current }),
        focus: takeFocus,
        ...(selection === undefined
          ? {}
          : {
              at: rangeStart(selection),
            }),
      });
      target.runStep(step);
      if (isFailed(step)) return Promise.resolve(false);
      if (takeFocus) target.focus();
      return Promise.resolve(true);
    },
    applyEdit: async ({ server, label, edit }): Promise<LspApplied> => {
      const failure = await target.applyEdit(edit);
      if (failure === undefined) return { applied: true };
      target.report({
        summary: `言語サーバー ${server} の編集を適用できませんでした。`,
        ...(label === undefined ? {} : { detail: label }),
        technical: failure,
      });
      return { applied: false, failureReason: failure };
    },
  };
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
    const key = fileKey(file);
    const known = byFile.get(key);
    byFile.set(key, {
      file,
      diagnostics: [...(known?.diagnostics ?? []), ...items],
    });
  };
  for (const one of servers) add(one.file, one.diagnostics);
  for (const [path, items] of extensions) add(machineFile(path), items);
  return [...byFile.entries()]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([, one]) => ({
      file: one.file,
      diagnostics: sortDiagnostics(one.diagnostics),
    }));
}

export function lspHost(
  hosts: PageHosts,
  target: ServersTarget,
  trace: LspTraceStore,
  /** Settings, at the server to add for a language (`EditorPagePorts`). */
  add: (language: string) => Promise<void>,
): LspHost {
  return {
    diagnostics: async () =>
      joinFileDiagnostics(
        await hosts.allDiagnostics(),
        target.extensionDiagnostics(),
      ),
    info: () => target.lspInfo(),
    add,
    restart: (name) => hosts.act("lsp/restart", name ?? null),
    stop: (name) => hosts.act("lsp/stop", name ?? null),
    trace: (name) => {
      if (name !== undefined) hosts.knowsServer(name);
      trace.ask(name);
      const step = showLspTrace(target.session);
      target.apply(step);
      if (isFailed(step))
        throw new Refusal(step.error ?? "LSP トレースを表示できませんでした");
      return Promise.resolve();
    },
  };
}
