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

import { SERVERS_GIVE } from "../../model/languageServerStanding";
import { grouped } from "../../model/amounts";
import { SeverityMark } from "../../shell/components/SeverityMark";
import { UNSAVED_LABEL } from "./picker/Picker";
import { UNTRUSTED_WORD, TRUST_HEADING } from "../../model/trust";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import {
  registerStatus,
  type StatusItem,
} from "../../shell/statusBar/registry";
import { CommandLine } from "./CommandLine";
import { SearchGlyph } from "../../shell/components/shell/PickerParts";
import { diagnostics as listDiagnostics } from "../core/ex/commands/diagnostics";
import { ADD_SERVER, SERVER_INFO } from "../core/languageFeatures";
import { placeWords } from "../core/search";
import type { EditorController } from "./controller";
import type { StatusBarFacts as StatusBarState, StatusLine } from "./frames";
import { Float } from "./Float";
import { floatArea } from "./pageFloat";
import { SERVER_ITEM_STATES, type ServerItemState } from "./hostStanding";
import { EditorQuestion } from "./Question";
import type { WindowChrome } from "./pageChrome";
import type { EditorMountOptions } from "./mount";

/**
 * An extension's page as a status item's card (`ServerItem.page`): drawn by
 * the window's document on the Workspace's port (`DrawStatusPage`).
 */
export type DrawStatusPage = (repository: string, title: string) => ReactNode;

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
  readonly statusKey?: EditorMountOptions["statusKey"];
  /** A server's page over its word; absent, the word runs `:lsp info`. */
  readonly pageCard?: DrawStatusPage;
}) {
  const chrome = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
  const run = (line: string) => {
    controller.line.runLine(line);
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
              askTrust={(folder) => {
                controller.askFolderTrust(folder);
              }}
              onCommand={(command) => {
                controller.runStatusCommand(command);
              }}
              pageCard={pageCard}
            />
          ))}
      {chrome.question !== undefined && chrome.area !== undefined ? (
        <EditorQuestion area={chrome.area} question={chrome.question} />
      ) : null}
      {chrome.awaited === undefined ? null : (
        <CommandLine
          key={chrome.lineSerial}
          kind={chrome.awaited}
          start={chrome.lineStart}
          note={chrome.lineNote}
          context={controller.line.lineContext(chrome.awaited)}
        />
      )}
      {chrome.float === undefined ? null : (
        <Float
          parts={chrome.float.parts}
          anchor={chrome.float.anchor}
          area={floatArea(chrome.page, chrome.float)}
          prefer={chrome.float.prefer}
          focused={chrome.float.focused}
          ports={controller.floatPorts}
          onFocus={() => {
            controller.float.focus();
          }}
          onClose={() => {
            controller.float.close();
          }}
          onPass={(keys) => {
            controller.float.pass(keys);
          }}
        />
      )}
    </>
  );
}

/** A server's state as its item's icon (`macos.css` `.mac-icon-*`, `SeverityMark`). */
const SERVER_ICONS: Readonly<Record<ServerItemState, ReactNode>> = {
  serving: <span className="mac-icon mac-icon-check" />,
  busy: <span className="mac-spinner" />,
  off: <span className="mac-icon mac-icon-circle-slash" />,
  warning: <SeverityMark level="warning" />,
  error: <SeverityMark level="error" />,
};

/** A server's state in words, for its accessible name and tooltip. */
const SERVER_STATE_LABELS: Readonly<Record<ServerItemState, string>> = {
  serving: "実行中",
  busy: "処理中",
  off: "オフ",
  warning: "警告",
  error: "エラー",
};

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
  status: StatusLine & Partial<StatusBarState>,
  /** Runs a command line, as typed after `:`. */
  run: (line: string) => void,
  /** Runs a bound command (`ext:<owner/repo>:<id>`): a server's part's. */
  onCommand: (command: string) => void,
  /** Asks the person whether the folder waited for is trusted (`StatusBar.untrusted`). */
  askTrust: (folder: string | null) => void,
  /** A server's extension's page, as the card over its word. */
  pageCard?: DrawStatusPage,
): readonly StatusItem[] {
  const flags = [...(status.modified ? [UNSAVED_LABEL] : []), ...status.flags];
  const left: StatusItem[] = [
    // What has no modes (the file tree, a preview) starts with what it is.
    status.mode === undefined
      ? {
          id: "editor.page",
          side: "left",
          order: 0,
          text: status.name,
          tooltip: status.name,
        }
      : {
          id: "editor.mode",
          side: "left",
          order: 0,
          mode: true,
          text: status.mode,
          tooltip: `モード: ${status.mode}`,
        },
    // The buffer's name is the window's path line's (`pathLine.ts`), said once; what the bar adds is what holds of it.
    ...(flags.length === 0
      ? []
      : [
          {
            id: "editor.flags",
            side: "left" as const,
            order: 3,
            text: flags.join(" · "),
            tooltip: `${status.name}: ${flags.join("、")}`,
          },
        ]),
    ...(status.file === undefined
      ? []
      : [
          {
            id: "editor.file",
            side: "left" as const,
            order: 3.5,
            tone: "warning" as const,
            icon: <SeverityMark level="warning" />,
            text: status.file.text,
            tooltip: `${status.file.detail}（クリックで選択肢を表示）`,
            press: status.file.press,
          },
        ]),
  ];
  const right: StatusItem[] = [];
  // From the outer (right) edge inwards.
  let order = 0;
  const add = (item: Omit<StatusItem, "side" | "order">) => {
    right.push({ ...item, side: "right", order: order++ });
  };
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
  if (status.untrusted !== undefined) {
    const { reason: why, folder } = status.untrusted;
    left.push({
      id: "editor.untrusted",
      side: "left",
      order: 6,
      icon: <SeverityMark level="warning" />,
      tone: "warning",
      text: UNTRUSTED_WORD,
      tooltip: `${why}（クリックで${TRUST_HEADING}）`,
      press: () => {
        askTrust(folder);
      },
    });
  }
  if (status.diagnostics !== undefined) {
    const diagnostics = status.diagnostics;
    const press = () => {
      run(listDiagnostics.name);
    };
    left.push(
      {
        id: "editor.errors",
        side: "left",
        order: 4,
        icon: <SeverityMark level="error" />,
        tone: "error",
        count: diagnostics.errors,
        tooltip: `${diagnostics.detail}（:${listDiagnostics.name}）`,
        press,
      },
      {
        id: "editor.warnings",
        side: "left",
        order: 5,
        icon: <SeverityMark level="warning" />,
        tone: "warning",
        count: diagnostics.warnings,
        tooltip: `${diagnostics.detail}（:${listDiagnostics.name}）`,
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
    SERVER_ITEM_STATES.find((state) =>
      folded.some((one) => one.state === state),
    ) ?? "serving";
  const toneOf = (state: ServerItemState) =>
    state === "error" || state === "warning" ? { tone: state } : {};
  if (folded.length > 0)
    add({
      id: "editor.servers",
      icon: SERVER_ICONS[worst],
      ...toneOf(worst),
      text: `言語サーバー ${String(folded.length)}`,
      tooltip: `言語サーバー ${String(folded.length)}: ${SERVER_STATE_LABELS[worst]}。${servers?.detail ?? ""}（:${SERVER_INFO}）`,
      press: () => {
        run(SERVER_INFO);
      },
    });
  for (const one of [...items].reverse()) {
    const command = one.command;
    const card =
      one.page === undefined ? undefined : pageCard?.(one.page, one.name);
    const said = `${one.name}: ${SERVER_STATE_LABELS[one.state]}。${one.detail}`;
    add({
      id: `editor.server.${one.name}`,
      icon: SERVER_ICONS[one.state],
      ...toneOf(one.state),
      text: one.name,
      ...(card !== undefined
        ? { tooltip: said, card }
        : {
            tooltip:
              command === undefined ? `${said}（:${SERVER_INFO}）` : said,
            press: () => {
              if (command === undefined) run(SERVER_INFO);
              else onCommand(command);
            },
          }),
    });
  }
  if (status.addable !== undefined)
    add({
      id: "editor.addServer",
      icon: <span className="mac-icon mac-icon-circle-slash" />,
      text: "言語サーバーなし",
      tooltip: `${status.language} の${SERVERS_GIVE}は使えません。クリックで設定を開き、${status.addable} を追加できます（:${ADD_SERVER}）`,
      press: () => {
        run(ADD_SERVER);
      },
    });
  if (status.language !== undefined)
    add({
      id: "editor.language",
      text: status.language,
      ...(servers === undefined
        ? { tooltip: `言語: ${status.language}` }
        : {
            ...(servers.problems
              ? {
                  tone: "warning" as const,
                  icon: <SeverityMark level="warning" />,
                }
              : {}),
            tooltip: `${servers.detail}（:${SERVER_INFO}）`,
            press: () => {
              run(SERVER_INFO);
            },
          }),
    });
  if (status.eol !== undefined)
    add({ id: "editor.eol", text: status.eol, tooltip: `改行: ${status.eol}` });
  if (status.encoding !== undefined)
    add({
      id: "editor.encoding",
      text: status.encoding,
      tooltip: `エンコーディング: ${status.encoding}`,
    });
  if (status.indent !== undefined)
    add({ id: "editor.indent", text: status.indent, tooltip: status.indent });
  if (status.position !== undefined)
    add({
      id: "editor.position",
      text: status.position,
      tooltip: status.position,
    });
  if (status.search !== undefined) {
    const { pattern, index, total } = status.search;
    add({
      id: "editor.search",
      icon: <SearchGlyph />,
      text: placeWords(status.search),
      tooltip:
        index === 0
          ? `「${pattern}」: ${grouped(total)} 件。カーソルはどの一致よりも前にあります`
          : `「${pattern}」: ${grouped(total)} 件中 ${grouped(index)} 件目`,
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
  askTrust,
  pageCard,
}: {
  readonly page: string;
  readonly status: WindowChrome["status"];
  readonly run: (line: string) => void;
  readonly onCommand: (command: string) => void;
  readonly askTrust: (folder: string | null) => void;
  readonly pageCard: DrawStatusPage | undefined;
}) {
  useEffect(() => {
    registerStatus(
      page,
      statusItems(status, run, onCommand, askTrust, pageCard),
    );
  });
  useEffect(
    () => () => {
      registerStatus(page, []);
    },
    [page],
  );
  return null;
}
