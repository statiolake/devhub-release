import type { FindHears } from "../../find/engine";
import { RETRY_LABEL } from "../../../model/noticeWords";
import { commandTitle } from "../../../model/commands";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStatusItems } from "../../statusBar/registry";
import "../../grid/grid.css";
import "../terminal.css";
import "./control.css";
import { useColorScheme } from "../../appearance";
import { Failure, Waiting } from "../../components/shell/SurfaceState";
import { terminalCellFont } from "../../grid/cellFont";
import { activePalette, terminalSurfaceStyle } from "../theme";
import { createTerminalClient } from "../client";
import { ArrowDownIcon } from "../../conversation/icons";
import { FindBar } from "../../find/FindBar";
import { useFind } from "../../find/useFind";
import { Lingers } from "../../motion";
import { usePageNotices } from "../../pageNotices/registry";
import { colorsOf } from "./colors";
import { TERMINAL_MODE_NAMES, type TerminalMode } from "./scrollMode";
import { controlZStyle } from "./stacking";
import { TerminalController, type ViewConnection } from "./terminalController";
import { markKeys } from "../../window/paneKeys";
import type { TerminalSurfaceProps } from "../TerminalSurface";
import type { Wording } from "../../../model/notice";

/**
 * A terminal surface (`docs/terminal-mode.md`) as the page mounts it: its
 * frame and name, its mode in the status bar, its notices, and what is said
 * over its cells while it connects, cannot be drawn or is disconnected.
 * While its machine does not answer, that is what the pane says
 * (`MachineSilent`), and the first and the last are not said beside it.
 * The terminal in the frame is a `TerminalController`, made as the surface
 * is first shown and gone with the mount.
 *
 * Retry and every connect put the keys in the terminal when the surface is
 * on screen and nothing outside it has them.
 */
export function ControlTerminalSurface({
  surfaceKey,
  surfaceLabel,
  appearance,
  client,
  hideTitle = false,
  hidden = false,
  silent = false,
  menu,
}: TerminalSurfaceProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const boundClient = useMemo(() => client ?? createTerminalClient(), [client]);
  const dark = useColorScheme() === "dark";
  const palette = activePalette(appearance, dark);
  const colors = useMemo(() => colorsOf(palette), [palette]);
  const [connection, setConnection] = useState<ViewConnection>("connecting");
  // Its mode, first on the left of the status bar.
  const [mode, setMode] = useState<TerminalMode>("program");
  const modeName = TERMINAL_MODE_NAMES[mode];
  useStatusItems("terminal-mode", [
    {
      id: "terminal.mode",
      side: "left",
      order: 0,
      mode: true,
      text: modeName,
      tooltip:
        mode === "program"
          ? `${modeName}: キーはターミナルのプログラムへ送られます`
          : `${modeName}: キーは履歴の中を動きます（/ で検索、Esc か q で戻る）`,
    },
  ]);
  // Not at the end of its history: said over its cells, with the way back.
  const [readingBack, setReadingBack] = useState(false);
  const [error, setError] = useState<string | undefined>();
  /**
   * The attach was refused because the pty host was given up on
   * (`pty_unavailable`): the failure offers "Restart Terminals".
   */
  const [stopped, setStopped] = useState(false);
  /** Why the picture could not be drawn, while it cannot (`paint`). */
  const [drawFailure, setDrawFailure] = useState<string | undefined>();
  // What the terminal answers of a moment (a link it will not open), as its
  // page's notice (`usePageNotices`) until `READ_MS` has passed or it is
  // put away.
  const [notice, setNotice] = useState<Wording | undefined>();
  usePageNotices(
    `terminal:${surfaceKey}`,
    notice === undefined
      ? []
      : [
          {
            key: "said",
            ...notice,
            close: () => {
              setNotice(undefined);
            },
          },
        ],
    !hidden,
  );
  const [shown, setShown] = useState(!hidden);
  if (!hidden && !shown) setShown(true);
  const controllerRef = useRef<TerminalController | null>(null);
  const live = useRef({ hidden, silent, appearance, colors, menu });
  live.current = { hidden, silent, appearance, colors, menu };

  const focus = useCallback(() => {
    controllerRef.current?.focus();
  }, []);
  const find = useFind({ element: shellRef, shown: !hidden, focus });
  const startFind = useCallback(
    (hears: FindHears) => controllerRef.current?.startFind(hears),
    [],
  );
  const findAct = useRef(find.act);
  findAct.current = find.act;

  // Its cursor is filled while its pane has the keys, a hollow block
  // without them: the one answer every page's cursor reads (`paneKeys.ts`).
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    return markKeys(host);
  }, []);

  // In the commit that draws the pane, not after its paint: the keyboard is
  // placed on a new pane with its card, and a key typed then has to find
  // this input (which holds it for the view being attached), not the bare
  // region, where it would be lost.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !shown) return;
    const controller = new TerminalController(
      host,
      { surfaceKey, surfaceLabel, client: boundClient },
      live,
      {
        setConnection,
        setError,
        setStopped,
        setDrawFailure,
        setNotice,
        setMode,
        setReadingBack,
        openFind: () => {
          findAct.current("open");
        },
      },
    );
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      controller.dispose();
    };
    // The surface key and the client are the mount's identity; the rest is
    // read through `live`.
  }, [boundClient, surfaceKey, surfaceLabel, shown]);

  // In the commit that shows it: its picture is in that frame.
  useLayoutEffect(() => {
    controllerRef.current?.visible(!hidden);
  }, [hidden]);

  useLayoutEffect(() => {
    controllerRef.current?.silent(silent);
  }, [silent]);

  // In the commit that changes the window's theme.
  useLayoutEffect(() => {
    controllerRef.current?.colors(colors);
  }, [colors]);

  const fontFamily = appearance?.terminalFontFamily;
  const fontSize = appearance?.terminalFontSize;
  const lineHeight = appearance?.terminalLineHeight;
  const thicken = appearance?.terminalFontThicken;
  const cellFont = useMemo(
    () =>
      terminalCellFont({
        terminalFontFamily: fontFamily,
        terminalFontSize: fontSize,
        terminalLineHeight: lineHeight,
        terminalFontThicken: thicken,
      }),
    [fontFamily, fontSize, lineHeight, thicken],
  );
  useEffect(() => {
    controllerRef.current?.font(cellFont);
  }, [cellFont]);

  return (
    <div
      ref={shellRef}
      className="terminal-surface-shell control-terminal-shell"
      data-connection={connection}
      style={
        {
          ...terminalSurfaceStyle(palette, appearance?.terminalMargin),
          ...controlZStyle(),
          ...(palette
            ? {
                "--terminal-foreground": palette.foreground,
                // A bell is said in the theme's red (ANSI 1).
                "--terminal-ansi-red": palette.palette[1],
                "--terminal-selection": palette.selectionBackground,
                color: palette.foreground,
              }
            : {}),
        } as React.CSSProperties
      }
    >
      {!hideTitle && (
        <h1 id={`${surfaceKey}-terminal-title`} className="mac-sr-only">
          {surfaceLabel}
        </h1>
      )}
      <div
        ref={hostRef}
        className="terminal-surface control-terminal"
        role="application"
        aria-label={`${surfaceLabel} のターミナル`}
      />
      {readingBack && (
        <button
          type="button"
          className="mac-button control-latest"
          data-size="small"
          title={
            mode === "program"
              ? "最新の出力へ戻る（キーを打っても戻ります）"
              : "最新の出力へ戻る（q でも戻ります）"
          }
          onClick={() => controllerRef.current?.toEnd()}
        >
          <ArrowDownIcon />
          さかのぼり中 — 最新へ
        </button>
      )}
      <Lingers>
        {find.finding ? (
          <FindBar
            ref={find.bar}
            start={startFind}
            scope={{ key: surfaceKey, name: "ターミナルの履歴を検索中" }}
            onClose={find.close}
          />
        ) : null}
      </Lingers>
      {connection === "connecting" && !silent && (
        <Waiting label="ターミナルに接続中…" />
      )}
      {connection === "connected" && drawFailure !== undefined && (
        <Failure
          summary="ターミナルを描画できません。"
          detail="キー入力はプログラムに届きますが、表示内容は描画されません。"
          technical={drawFailure}
        />
      )}
      {connection === "disconnected" && stopped && (
        <Failure
          summary="DevHub のターミナルが停止しました。"
          detail="ターミナルを動かすプロセスが続けて何度か終了したため、再起動していません。プログラムは tmux で動き続けています: ターミナルを再起動すると再接続します。"
          {...(error === undefined ? {} : { technical: error })}
          actions={{
            primary: {
              label: commandTitle("restart_terminals"),
              run: () => {
                void boundClient.restart();
                controllerRef.current?.focus();
              },
            },
          }}
        />
      )}
      {connection === "disconnected" && !stopped && !silent && (
        <Failure
          summary="ターミナルが接続されていません。"
          {...(error === undefined ? {} : { detail: error })}
          actions={{
            primary: {
              label: RETRY_LABEL,
              run: () => {
                controllerRef.current?.retry();
                // The keys leave the button now, not once the view is there.
                controllerRef.current?.focus();
              },
            },
          }}
        />
      )}
    </div>
  );
}
