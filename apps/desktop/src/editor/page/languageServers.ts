/**
 * The page's side of the LSP client (`docs/language-servers.md`): what a server
 * asks of the client, and `:lsp` over the hosts.
 */

import { LSP_TRACE_NAME } from "../../model/editorSession";
import { byCodeUnit } from "../../model/nameOrder";
import { rangeStart } from "../core/types";
import type { LspApplied } from "../../ipc/extensionHost";
import { failureText } from "../../model/failure";
import type { LspHost, LspInfoView } from "../core/context";
import { fileKey, machineFile, type FileRef } from "../../model/workspaceFile";
import {
  type FileDiagnostics,
  sortDiagnostics,
  type Diagnostic,
} from "../../model/languageRequests";
import { showLspTrace } from "../session/lspTrace";
import { isFailed } from "../session/model";
import { openOutside, type OutsideOpener } from "./openOutside";
import type { PageHosts, PageServerPorts } from "./hosts";
import type { LspTraceStore } from "./lspTrace/store";
import { Refusal } from "../../model/refusal";
import type { EditorController, EditorPagePorts } from "./controller";
import type { ExtensionDiagnostics } from "./diagnostics";

/** Undefined: cancelled, or words typed. */
export const rowChosen = (
  answer: number | string,
  rows: readonly unknown[],
): number | undefined =>
  typeof answer === "number" && answer >= 0 && answer < rows.length
    ? answer
    : undefined;

export interface ServersTarget
  extends OutsideOpener,
    Pick<EditorController, "apply" | "runStep" | "say" | "report" | "focus">,
    Pick<EditorPagePorts, "ask" | "openLink"> {
  readonly applyEdit: EditorController["applyWorkspaceEdit"];
  readonly extensionDiagnostics: ExtensionDiagnostics["files"];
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
 * The files are sorted by where they are (`machine` before `toolchain`) and
 * then by path.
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
  /** Opens Settings at the server to add for a language. */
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
        throw new Refusal(
          step.error?.words ?? `${LSP_TRACE_NAME}を表示できませんでした`,
        );
      return Promise.resolve();
    },
  };
}
