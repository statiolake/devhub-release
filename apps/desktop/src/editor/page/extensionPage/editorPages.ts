/**
 * The Editor's extension pages (`editor` placement, XT6): each `page`
 * buffer of the session is a page of the Editor page's surface
 * (`surface.ts`), by the buffer's number. A loaded page buffer is open (a
 * restart draws it again: "Starting…" until its part answers); one gone or
 * unloaded is closed; one in a window of the current tab page is shown
 * (`onDidShow`), the rest hidden.
 *
 * `:ext open {name}` opens one: the broker names the extension (its name or
 * repository, `ext/info`), and its page buffer goes in a vertical split at
 * the far left (`openPage`). `:ext` itself is here: `:ext info {name}` (a
 * table of its parts and where they run, from the broker) and `:ext log
 * {name}` (its call log, a list buffer in a split below, like `:lsp log`).
 *
 * Each installed extension's own command (`command.ex`, XT5) is one
 * `defineEx` made from the manifests main gave the page at start
 * (`extensionCommandEntries`): `:Docker stop api` runs its subcommand, the
 * broker starting the command's part if need be; `:Docker` alone opens its
 * page; Tab completes the subcommands and then the part's own answers.
 */

import { DEADLINE_MS, type Pending } from "../../core/pending";
import { defineEx, type ExEntry } from "../../core/registry";
import type { BufferNumber, Session } from "../../session/model";
import { addList } from "../../session/buffers";
import { currentWindowId, isFailed } from "../../session/model";
import { openPage } from "../../session/open";
import { splitWindow } from "../../session/windows";
import type { ExContext } from "../../core/context";
import type {
  ExtensionCommandWire,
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

const SUBCOMMANDS = ["open", "info", "log"] as const;

/** An extension's page, in the Editor (`:ext open`, and its `:Name` alone). */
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

/** `:ext info`: the extension's parts, where each runs and what it may do. */
function showInfo(after: ExContext, info: ExtensionInfoWire): void {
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
  after.table(
    {
      title,
      columns: header.map((label) => ({ label })),
      rows: rows.map((row) => ({
        cells: row.map((text, at) =>
          at === 1 || at === 3 || at === 6 ? { text, dim: true } : text,
        ),
      })),
    },
    [
      title,
      header.join("  "),
      ...rows.map((row) => row.join("  ")),
      ...grants.map((g) => `grant ${g}`),
    ].join("\n"),
  );
}

/** `:ext log`: the extension's call log, a list buffer below the current window. */
function showLog(
  after: ExContext,
  name: string,
  lines: readonly string[],
): void {
  const session = after.session.state;
  const from = currentWindowId(session);
  const added = addList(session, {
    title: `Extension log: ${name}`,
    text:
      lines.length === 0 ? `(${name} has logged nothing)` : lines.join("\n"),
    from,
  });
  const step = splitWindow(added.session, {
    side: "below",
    window: from,
    buffer: added.buffer,
  });
  if (isFailed(step)) {
    after.error(step.error ?? "the log could not be shown");
    return;
  }
  after.session.apply(step);
}

/** `:ext open|info|log {name}`. */
export function extCommand(pages: EditorPages): ExEntry {
  return defineEx({
    name: "ext",
    bar: true,
    args: "required",
    run(ctx, command) {
      const [sub, name, ...rest] = command.args.trim().split(/\s+/u);
      if (!(SUBCOMMANDS as readonly (string | undefined)[]).includes(sub)) {
        ctx.error(
          `E492: Not an editor command: ext ${sub ?? ""} (open, info or log)`,
        );
        return;
      }
      if (name === undefined || rest.length > 0) {
        ctx.error("E471: Argument required: the extension's name");
        return;
      }
      const wait = { deadlineMs: DEADLINE_MS.short };
      if (sub === "log") {
        ctx.awaitResult(
          asking("extension log", () => pages.surface.log(name)),
          (after, lines) => {
            showLog(after, name, lines);
          },
          wait,
        );
        return;
      }
      ctx.awaitResult(
        asking("extension", () => pages.surface.info(name)),
        sub === "info" ? showInfo : showPage,
        wait,
      );
    },
  });
}

/** One `defineEx` per extension that has a command: `:Name sub args…`. */
export function extensionCommandEntries(
  pages: EditorPages,
  commands: readonly ExtensionCommandWire[],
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
