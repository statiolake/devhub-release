/**
 * What DevHub draws around the Monaco editors (`docs/editor.md` "The
 * chrome"): in the line of VS Code, never of a terminal. Each window's
 * status line in its frame, at its place in the Workspace's tree (the
 * current one's the whole status bar); the command line while `:` `/` `?`
 * is typed (`CommandLine.tsx`, drawn where every command line is:
 * `lineLayer.ts`), the message line over the current window's bottom
 * (Vim's last line, which fades) and a command's question
 * (`Question.tsx`). The tabs, the places' titles and the borders between
 * them are the tree's (`PaneApp`), the same for every kind of pane. A
 * command's output of more than one line is no chrome: it is a buffer in a
 * window (`session/output.ts`). An error is none of these: it is DevHub's
 * notice (`notices.ts`). All of it is in DevHub's UI font; the editors
 * themselves are the controller's, outside React.
 */

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import {
  clearStatus,
  registerStatus,
  type StatusItem,
} from "../../shell/statusBar/registry";
import { CommandLine, SearchGlyph } from "./CommandLine";
import type { EditorController } from "./controller";
import {
  CONFLICT_FLAG,
  type StatusBar as StatusBarState,
  type StatusLine,
} from "./frames";
import { Float } from "./Float";
import type { ServerItemState } from "./hosts";
import { Question } from "./Question";

/**
 * An extension's page as a status item's card (`ServerItem.page`): drawn by
 * the window's document on the Workspace's port (`StatusPageCard`).
 */
export type StatusPageCard = (repository: string, title: string) => ReactNode;

export function Chrome({
  controller,
  statusKey,
  pageCard,
}: {
  readonly controller: EditorController;
  /**
   * The key a window's status items are registered under: its page's in
   * the window's document (`shell/statusBar/registry.ts`). Absent where
   * there is no status bar (a test, a preview).
   */
  readonly statusKey?: (window: number) => string;
  /** A server's page over its word; absent, the word runs `:lsp info`. */
  readonly pageCard?: StatusPageCard;
}) {
  const chrome = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome(),
  );
  const run = (line: string) => {
    controller.runLine(line);
  };
  return (
    <>
      {statusKey === undefined
        ? null
        : chrome.windows.map((one) => (
            <WindowStatus
              key={one.window}
              page={statusKey(one.window)}
              status={one.status}
              run={run}
              onCommand={(command) => {
                controller.runStatusCommand(command);
              }}
              pageCard={pageCard}
            />
          ))}
      {chrome.question !== undefined && chrome.area !== undefined ? (
        <Question area={chrome.area} question={chrome.question} />
      ) : null}
      {chrome.awaited === undefined ? null : (
        <CommandLine
          key={chrome.lineSerial}
          kind={chrome.awaited}
          start={chrome.lineStart}
          note={chrome.lineNote}
          context={controller.lineContext(chrome.awaited)}
        />
      )}
      {chrome.float === undefined ? null : (
        <Float
          parts={chrome.float.parts}
          anchor={chrome.float.anchor}
          area={chrome.page}
          prefer={chrome.float.prefer}
          focused={chrome.float.focused}
          ports={controller.floatPorts}
          onFocus={() => {
            controller.focusFloat();
          }}
          onClose={() => {
            controller.closeFloat();
          }}
        />
      )}
    </>
  );
}

/** A server's state as its item's icon (`macos.css` `.mac-icon-*`, `.mac-severity-*`). */
const SERVER_ICONS: Readonly<Record<ServerItemState, string>> = {
  serving: "mac-icon mac-icon-check",
  busy: "mac-spinner",
  off: "mac-icon mac-icon-circle-slash",
  warning: "mac-severity mac-severity-warning",
  error: "mac-severity mac-severity-error",
};

/** A server's state in words, for its accessible name and tooltip. */
const SERVER_STATE_LABELS: Readonly<Record<ServerItemState, string>> = {
  serving: "実行中",
  busy: "処理中",
  off: "オフ",
  warning: "警告",
  error: "エラー",
};

/** The worst of some states, for the one item that stands for many servers. */
const STATE_RANK: readonly ServerItemState[] = [
  "error",
  "warning",
  "busy",
  "off",
  "serving",
];

/** More servers than this are one item (`言語サーバー 3`), not one each;
 *  a server whose part declares a command is always its own item. */
const SERVER_ITEMS_MAX = 2;

/**
 * What a window says in the window's status bar (`docs/design-language.md`,
 * "Status bar"; `shell/statusBar/registry.ts`): its mode first on the
 * left, then the file; the cursors, the position, the file's facts and the
 * language's servers on the right. Each item is an icon and a word or a
 * count; a state is its icon and tone, never a sentence. An item that has
 * more to say says it in its tooltip and opens it when pressed — the same
 * command line it runs (`lsp info`, `diagnostics`, a part's own), so the
 * keys and the `devhub` CLI reach it by name.
 */
export function statusItems(
  line: StatusLine | StatusBarState,
  /** Runs a command line, as typed after `:`. */
  run: (line: string) => void,
  /** Runs a bound command (`ext:<owner/repo>:<id>`): a server's part's. */
  onCommand: (command: string) => void,
  /** A server's extension's page, as the card over its word. */
  pageCard?: StatusPageCard,
): readonly StatusItem[] {
  const status = "language" in line ? line : undefined;
  const flags = [...(line.modified ? ["変更あり"] : []), ...line.flags];
  const left: StatusItem[] = [
    {
      id: "editor.mode",
      side: "left",
      order: 0,
      mode: true,
      text: line.mode,
      tooltip: `モード: ${line.mode}`,
    },
    // The buffer's name is the window's path line's (`controller.ts`,
    // `writePath`), said once; what the bar adds is what holds of it.
    ...(flags.length === 0
      ? []
      : [
          {
            id: "editor.flags",
            side: "left" as const,
            order: 3,
            text: flags.join(" · "),
            ...(line.flags.includes(CONFLICT_FLAG)
              ? {
                  tone: "warning" as const,
                  icon: <span className="mac-severity mac-severity-warning" />,
                }
              : {}),
            tooltip: `${line.name}: ${flags.join("、")}`,
          },
        ]),
  ];
  const right: StatusItem[] = [];
  // From the outer (right) edge inwards.
  let order = 0;
  const add = (item: Omit<StatusItem, "side" | "order">) => {
    right.push({ ...item, side: "right", order: order++ });
  };
  if (status === undefined) {
    add({ id: "editor.position", text: line.position, tooltip: line.position });
    return [...left, ...right];
  }
  if (status.recording !== undefined)
    left.push({
      id: "editor.recording",
      side: "left",
      order: 1,
      icon: <span className="mac-icon mac-icon-record" />,
      tone: "warning",
      text: status.recording,
      tooltip: status.recording,
    });
  if (status.waiting !== undefined)
    left.push({
      id: "editor.waiting",
      side: "left",
      order: 2,
      icon: <span className="mac-spinner" />,
      text: status.waiting,
      tooltip: `${status.waiting} を待機中。Ctrl+C でキャンセル。待機中に入力したキーは応答の後に実行します。`,
    });
  if (status.diagnostics !== undefined) {
    const diagnostics = status.diagnostics;
    const press = () => {
      run("diagnostics");
    };
    left.push(
      {
        id: "editor.errors",
        side: "left",
        order: 4,
        icon: <span className="mac-severity mac-severity-error" />,
        tone: "error",
        count: diagnostics.errors,
        tooltip: `${diagnostics.detail}（:diagnostics）`,
        press,
      },
      {
        id: "editor.warnings",
        side: "left",
        order: 5,
        icon: <span className="mac-severity mac-severity-warning" />,
        tone: "warning",
        count: diagnostics.warnings,
        tooltip: `${diagnostics.detail}（:diagnostics）`,
        press,
      },
    );
  }
  const servers = status.servers;
  const all = servers?.items ?? [];
  // A server whose word does something of its own (a command, a page) is
  // an item of its own, never folded.
  const own = (one: (typeof all)[number]) =>
    one.command !== undefined || one.page !== undefined;
  const commanded = all.filter(own);
  const rest = all.filter((one) => !own(one));
  const items = rest.length <= SERVER_ITEMS_MAX ? all : commanded;
  const folded = rest.length <= SERVER_ITEMS_MAX ? [] : rest;
  const worst =
    STATE_RANK.find((state) => folded.some((one) => one.state === state)) ??
    "serving";
  const toneOf = (state: ServerItemState) =>
    state === "error" || state === "warning" ? { tone: state } : {};
  if (folded.length > 0)
    add({
      id: "editor.servers",
      icon: <span className={SERVER_ICONS[worst]} />,
      ...toneOf(worst),
      text: `言語サーバー ${String(folded.length)}`,
      tooltip: `言語サーバー ${String(folded.length)}: ${SERVER_STATE_LABELS[worst]}。${servers?.detail ?? ""}（:lsp info）`,
      press: () => {
        run("lsp info");
      },
    });
  for (const one of [...items].reverse()) {
    const command = one.command;
    const card =
      one.page === undefined ? undefined : pageCard?.(one.page, one.name);
    const said = `${one.name}: ${SERVER_STATE_LABELS[one.state]}。${one.detail}`;
    add({
      id: `editor.server.${one.name}`,
      icon: <span className={SERVER_ICONS[one.state]} />,
      ...toneOf(one.state),
      text: one.name,
      ...(card !== undefined
        ? { tooltip: said, card }
        : {
            tooltip: command === undefined ? `${said}（:lsp info）` : said,
            press: () => {
              if (command === undefined) run("lsp info");
              else onCommand(command);
            },
          }),
    });
  }
  add({
    id: "editor.language",
    text: status.language,
    ...(servers === undefined
      ? { tooltip: `言語: ${status.language}` }
      : {
          ...(servers.problems
            ? {
                tone: "warning" as const,
                icon: <span className="mac-severity mac-severity-warning" />,
              }
            : {}),
          tooltip: `${servers.detail}（:lsp info）`,
          press: () => {
            run("lsp info");
          },
        }),
  });
  add({ id: "editor.eol", text: status.eol, tooltip: `改行: ${status.eol}` });
  add({
    id: "editor.encoding",
    text: status.encoding,
    tooltip: `エンコーディング: ${status.encoding}`,
  });
  add({ id: "editor.indent", text: status.indent, tooltip: status.indent });
  add({
    id: "editor.position",
    text: status.position,
    tooltip: status.position,
  });
  if (status.search !== undefined) {
    const { pattern, index, total } = status.search;
    add({
      id: "editor.search",
      icon: <SearchGlyph backward={false} />,
      text: `${String(index)}/${String(total)}`,
      tooltip:
        index === 0
          ? `「${pattern}」: ${String(total)} 件。カーソルはどの一致よりも前にあります`
          : `「${pattern}」: ${String(total)} 件中 ${String(index)} 件目`,
    });
  }
  if (status.cursors !== undefined)
    add({
      id: "editor.cursors",
      text: status.cursors,
      tooltip: status.cursors,
    });
  if (status.largeFile !== undefined)
    add({
      id: "editor.large",
      text: status.largeFile.label,
      tooltip: status.largeFile.detail,
    });
  if (status.hosts !== undefined)
    add({
      id: "editor.hosts",
      icon: <span className="mac-icon mac-icon-plug" />,
      tone: "warning",
      text: status.hosts.label,
      tooltip: status.hosts.detail,
    });
  return [...left, ...right];
}

/** One window's items, registered under its page while it is drawn. */
function WindowStatus({
  page,
  status,
  run,
  onCommand,
  pageCard,
}: {
  readonly page: string;
  readonly status: StatusLine | StatusBarState;
  readonly run: (line: string) => void;
  readonly onCommand: (command: string) => void;
  readonly pageCard: StatusPageCard | undefined;
}) {
  useEffect(() => {
    registerStatus(page, statusItems(status, run, onCommand, pageCard));
  });
  useEffect(
    () => () => {
      clearStatus(page);
    },
    [page],
  );
  return null;
}
