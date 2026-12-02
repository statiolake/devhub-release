/**
 * The Editor's extension pages (`editor` placement, XT6): each `page`
 * buffer of the session is a page of the Editor page's surface
 * (`surface.ts`), by the buffer's number. A loaded page buffer is open (a
 * restart draws it again: "Starting…" until its part answers); one gone or
 * unloaded is closed; one in a window of the current tab page is shown
 * (`onDidShow`), the rest hidden.
 *
 * The palette's `Extension: Show Info of …` and `Show Log of …` rows
 * (decision 15) come here as `EditorController.showExtension`: the info as
 * a table of the extension's parts and where they run (from the broker), the
 * log as a list buffer in a split below, like `:lsp log`.
 *
 * An Editor extension (`"editor": true`) may add an ex command
 * (`command.ex`, XT5): one `defineEx` made from the manifests main gave the
 * page at start (`extensionCommandEntries`): `:Docker stop api` runs its
 * subcommand, the broker starting the command's part if need be; `:Docker`
 * alone opens its page; Tab completes the subcommands and then the part's
 * own answers. No other extension has an ex command.
 */

import { DEADLINE_MS, type Pending } from "../../core/pending";
import { defineEx, type ExEntry } from "../../core/registry";
import type { BufferNumber, Session } from "../../session/model";
import { addList } from "../../session/buffers";
import { currentWindowId } from "../../session/model";
import { openPage } from "../../session/open";
import { splitWindow } from "../../session/windows";
import type { ExContext } from "../../core/context";
import type { Table } from "../../core/table";
import type {
  EditorCommandWire,
  ExtensionInfoWire,
} from "../../../ipc/extensionBroker";
import { PageSurface, type ExtensionPage } from "./surface";

/** A page buffer's page id on the surface. */
export function pageIdOf(buffer: BufferNumber): string {
  return `b${String(buffer)}`;
}

export class EditorPages {
  readonly surface = new PageSurface({ placement: "editor" });

  /** The session changed: pages opened, closed, shown or hidden to match it. */
  sync(session: Session, shown: ReadonlySet<BufferNumber>): void {
    const wanted = new Set<string>();
    for (const entry of session.buffers.values()) {
      if (entry.kind !== "page" || entry.page === undefined || !entry.loaded)
        continue;
      const id = pageIdOf(entry.number);
      wanted.add(id);
      this.surface
        .open(id, entry.page.extension)
        .setShown(shown.has(entry.number));
    }
    for (const id of [...this.surface.pages.keys()]) {
      if (!wanted.has(id)) this.surface.close(id);
    }
  }

  /** The page a buffer shows, while it is open. */
  pageOf(buffer: BufferNumber): ExtensionPage | undefined {
    return this.surface.pages.get(pageIdOf(buffer));
  }
}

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

/** An Editor extension's page, in the Editor (its `:Name` alone). */
function showPage(after: ExContext, info: ExtensionInfoWire): void {
  if (info.page === null) {
    after.error(`${info.name} has no page`);
    return;
  }
  if (info.page.placement !== "editor") {
    after.error(
      `${info.name}'s page is a tab of the right area (Cmd+Q and its chord), not an Editor page`,
    );
    return;
  }
  after.session.apply(
    openPage(after.session.state, {
      extension: info.repository,
      title: info.page.title,
    }),
  );
}

/** An extension's parts, where each runs and what it may do, as the info message. */
export function extensionInfoMessage(info: ExtensionInfoWire): {
  readonly table: Table;
  readonly text: string;
} {
  const rows = info.parts.flatMap((part) => {
    const approved =
      part.approved === null
        ? "not asked yet"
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
      ? [cells("-", "not started", "-", "")]
      : part.instances.map((one) =>
          cells(one.place, one.state, one.workspace ?? "-", one.message ?? ""),
        );
  });
  const grants = info.grants.map(
    ([host, capabilities]) => `${host}: ${capabilities.join(" ")}`,
  );
  const title = `${info.title} ${info.version} (${info.name}, ${info.repository} ${info.tag}${info.bundled ? ", bundled" : ""})`;
  const header = [
    "Part",
    "Place",
    "State",
    "Workspace",
    "Wants",
    "Approved",
    "Message",
  ];
  return {
    table: {
      title,
      columns: header.map((label) => ({ label })),
      rows: rows.map((row) => ({
        cells: row.map((text, at) =>
          at === 1 || at === 3 || at === 6 ? { text, dim: true } : text,
        ),
      })),
    },
    text: [
      title,
      header.join("  "),
      ...rows.map((row) => row.join("  ")),
      ...grants.map((g) => `grant ${g}`),
    ].join("\n"),
  };
}

/** An extension's call log: a list buffer below the current window, or why it could not be shown. */
export function extensionLogStep(
  session: Session,
  name: string,
  lines: readonly string[],
) {
  const from = currentWindowId(session);
  const added = addList(session, {
    title: `Extension log: ${name}`,
    text:
      lines.length === 0 ? `(${name} has logged nothing)` : lines.join("\n"),
    from,
  });
  return splitWindow(added.session, {
    side: "below",
    window: from,
    buffer: added.buffer,
  });
}

/** One `defineEx` per extension that has a command: `:Name sub args…`. */
export function extensionCommandEntries(
  pages: EditorPages,
  commands: readonly EditorCommandWire[],
): ExEntry[] {
  return commands.map((one) =>
    defineEx({
      name: one.ex,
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
              const info = await pages.surface.info(one.repository);
              if (info.page === null)
                await pages.surface.run(one.repository, []);
              return info;
            }),
            showPage,
            { deadlineMs: DEADLINE_MS.long },
          );
          return;
        }
        ctx.awaitResult(
          asking(`${one.ex} ${words[0] ?? ""}`, () =>
            pages.surface.run(one.repository, words),
          ),
          () => undefined,
          // The part may start, and its approval wait on the person.
          { deadlineMs: DEADLINE_MS.long * 20 },
        );
      },
    }),
  );
}
