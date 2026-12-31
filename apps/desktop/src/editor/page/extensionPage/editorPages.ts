/**
 * An Editor's word on its extensions: an extension's info and call log, each an
 * output buffer (`EditorController.showExtension`), and an Editor extension's
 * ex command (`docs/extensions.md`, "One `defineEx` per extension").
 */

import type { ExtensionKey } from "../../../model/extensionKey";
import { lineWords } from "../../../model/commandLine";
import { PART_START_MS } from "../../../ipc/extensionCommands";
import { uncoded } from "../../../model/vimErrors";
import { askLater, DEADLINE_MS } from "../../core/pending";
import { defineEx, type ExEntry } from "../../core/registry";
import {
  extensionCommandEnglish,
  extensionCommandTitle,
} from "../../../model/commandLineEntries";
import { columns } from "../../core/columns";
import type {
  EditorCommandWire,
  ExtensionInfoWire,
} from "../../../ipc/extensionBroker";
import type { PageSurface } from "./surface";

export function extensionInfoText(info: ExtensionInfoWire): string {
  const rows = info.parts.flatMap((part) => {
    const approved =
      part.approved === null
        ? "未確認"
        : part.approved.length === 0
          ? "なし"
          : part.approved.join(" ");
    const wants =
      part.capabilities.length === 0 ? "-" : part.capabilities.join(" ");
    const cells = (
      place: string,
      state: string,
      workspace: string,
      message: string,
    ) => [part.role, place, state, workspace, wants, approved, message];
    return part.instances.length === 0
      ? [cells("-", "未起動", "-", "")]
      : part.instances.map((one) =>
          cells(
            one.place,
            one.state,
            one.workspaceId ?? "-",
            one.message ?? "",
          ),
        );
  });
  const grants = info.grants.map(
    ([host, capabilities]) => `${host}: ${capabilities.join(" ")}`,
  );
  const header = [
    "パート",
    "場所",
    "状態",
    "ワークスペース",
    "要求",
    "許可済み",
    "メッセージ",
  ];
  return [
    `${info.title} ${info.version} (${info.name}, ${info.repository} ${info.tag})`,
    ...columns([header, ...rows]),
    ...grants.map((g) => `許可 ${g}`),
  ].join("\n");
}

export function extensionLogText(
  name: string,
  lines: readonly string[],
): string {
  return lines.length === 0
    ? `（${name} のログはありません）`
    : lines.join("\n");
}

/** `showPage` is `show_page:<owner/repo>`, run by main. */
export function extensionCommandEntries(
  surface: PageSurface,
  commands: readonly EditorCommandWire[],
  showPage: (repository: ExtensionKey) => Promise<void>,
): ExEntry[] {
  return commands.map((one) =>
    defineEx({
      name: one.ex,
      title: extensionCommandTitle(one.name),
      english: extensionCommandEnglish(one.name),
      args: "raw",
      complete: "extension",
      run(ctx, command) {
        const words = lineWords(command.args);
        if (words.length === 0) {
          // No subcommand: its page, if it has one; else the part says what it
          // has.
          ctx.awaitResult(
            askLater(one.name, async () => {
              const info = await surface.info(one.repository);
              if (info.page === null) await surface.run(one.repository, []);
              else await showPage(one.repository);
              return info;
            }),
            (after, info) => {
              if (info.page === null)
                after.error(uncoded(`${info.name} にはページがありません`));
            },
            { deadline: { kind: "after", ms: DEADLINE_MS.long } },
          );
          return;
        }
        ctx.awaitResult(
          askLater(`${one.ex} ${words[0] ?? ""}`, () =>
            surface.run(one.repository, words),
          ),
          () => undefined,
          { deadline: { kind: "after", ms: PART_START_MS } },
        );
      },
    }),
  );
}
