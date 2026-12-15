/**
 * An Editor's word on its extensions.
 *
 * The command line's `Extension: Show Info of …` and `Show Log of …` rows
 * come here as `EditorController.showExtension`: each its command's
 * output buffer (`session/output.ts`), the info
 * (`extension_info:<owner/repo>`: the extension's parts and where they
 * run, from the broker) and the call log (`extension_log:<owner/repo>`).
 *
 * An Editor extension (`"editor": true`) may add an ex command
 * (`command.ex`): one `defineEx` made from the manifests main gave the
 * page at start (`extensionCommandEntries`): `:Docker stop api` runs its
 * subcommand, the broker starting the command's part if need be; `:Docker`
 * alone opens its page as `show_page:<owner/repo>` does, a pane right of
 * the focused one (`docs/decisions/layout.md`); Tab completes the subcommands and then the part's
 * own answers. No other extension has an ex command.
 */

import { DEADLINE_MS, type Pending } from "../../core/pending";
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

/** The broker's word, as something the engine waits for. */
function asking<T>(what: string, ask: () => Promise<T>): Pending<T> {
  let asked: Promise<T> | undefined;
  return {
    server: "DevHub",
    what,
    get settled() {
      asked ??= ask();
      return asked;
    },
    cancel: () => undefined,
  };
}

/** An extension's parts, where each runs and what it may do: the text of its info output. */
export function extensionInfoText(info: ExtensionInfoWire): string {
  const rows = info.parts.flatMap((part) => {
    const approved =
      part.approved === null
        ? "未確認"
        : part.approved.length === 0
          ? "nothing"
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
          cells(one.place, one.state, one.workspace ?? "-", one.message ?? ""),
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
    ...grants.map((g) => `grant ${g}`),
  ].join("\n");
}

/** An extension's call log as its output buffer's text (`extension_log:`). */
export function extensionLogText(
  name: string,
  lines: readonly string[],
): string {
  return lines.length === 0 ? `(${name} のログはありません)` : lines.join("\n");
}

/**
 * One `defineEx` per extension that has a command: `:Name sub args…`.
 * `showPage` is `show_page:<owner/repo>`, run by main.
 */
export function extensionCommandEntries(
  surface: PageSurface,
  commands: readonly EditorCommandWire[],
  showPage: (repository: string) => Promise<void>,
): ExEntry[] {
  return commands.map((one) =>
    defineEx({
      name: one.ex,
      title: extensionCommandTitle(one.name),
      english: extensionCommandEnglish(one.name),
      args: "raw",
      complete: "extension",
      run(ctx, command) {
        const words = command.args
          .trim()
          .split(/\s+/u)
          .filter((w) => w !== "");
        if (words.length === 0) {
          // No subcommand: its page, if it has one; else the part says what it has.
          ctx.awaitResult(
            asking(one.name, async () => {
              const info = await surface.info(one.repository);
              if (info.page === null) await surface.run(one.repository, []);
              else await showPage(one.repository);
              return info;
            }),
            (after, info) => {
              if (info.page === null)
                after.error(`${info.name} にはページがありません`);
            },
            { deadlineMs: DEADLINE_MS.long },
          );
          return;
        }
        ctx.awaitResult(
          asking(`${one.ex} ${words[0] ?? ""}`, () =>
            surface.run(one.repository, words),
          ),
          () => undefined,
          // The part may start, and its approval wait on the person.
          { deadlineMs: DEADLINE_MS.long * 20 },
        );
      },
    }),
  );
}
