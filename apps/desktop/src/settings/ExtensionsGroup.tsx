/**
 * Settings ▸ Extensions (`docs/extensions.md`, "Packaging, versions, updates").
 * The window holds none of a press: main tells how far it is
 * (`ExtensionsWire.pressed`), drawn on the row it was pressed on, so the window
 * may be closed meanwhile.
 */

import { byExtension, type ExtensionKey } from "../model/extensionKey";
import { EXTENSIONS } from "../model/configTables/extensions";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { AskButton } from "../shell/components/AskButton";
import type { ExtensionAsk } from "../model/extensions/status";
import { Fold } from "../shell/components/Fold";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { useCallback, useEffect, useState } from "react";
import { setTo } from "../model/settingsChange";
import {
  isUnderWay,
  type ExtensionPress,
  type ExtensionPressedWire,
  type ExtensionsSettingsApi,
  type ExtensionsWire,
  type PressOf,
  type ExtensionInstalledWire,
} from "../ipc/extensions";
import {
  extensionMismatch,
  extensionNeeds,
  extensionStateWords,
  extensionInstallWords,
  allowWords,
} from "../model/extensionStanding";
import {
  EmptyLine,
  Form,
  Group,
  ReadAgain,
  ResetLink,
  useSettingShown,
  Row,
} from "./controls";
import type { SettingsPartProps } from "./SettingRow";
import { NOT_NOW_LABEL, RETRY_LABEL } from "../model/noticeWords";
import { failureLine } from "../model/failure";
import type { Readout } from "../model/appError";
import { failureWords } from "../shell/failure";

const DECLARED = `${SETTINGS_FILE_NAME} の ${EXTENSIONS.header} version = "…" で宣言する。`;

function RepositoryName({ repository }: { readonly repository: ExtensionKey }) {
  const slash = repository.indexOf("/");
  return (
    <span className="sf-extension-repository" title={repository}>
      <span className="sf-extension-owner">
        {repository.slice(0, slash + 1)}
      </span>
      <strong>{repository.slice(slash + 1)}</strong>
    </span>
  );
}

/** A tag installed, waiting on its Allow. */
interface Confirm extends Omit<ExtensionInstalledWire, "repository"> {
  readonly newer: boolean;
  /** Installed by a press now, so "Not now" can put it away. */
  readonly fresh: boolean;
}

function underWayWords(pressed: ExtensionPressedWire): string {
  const tag = "tag" in pressed.press ? pressed.press.tag : "";
  if (pressed.stands !== "working") return "前の操作が終わるのを待っています…";
  switch (pressed.step) {
    case "install":
      return `${tag} をインストール中…`;
    case "allow":
      return `${tag} を許可中…`;
    case "restart":
      return "再起動中…";
  }
}

/**
 * What a version asks for, part by part, behind one disclosure ("権限（ui
 * 6・machine 3）"). However much a manifest declares, it scrolls in a place of
 * its own: the question and its answers stay beside it.
 */
export function Asks({
  asks,
  open = false,
}: {
  readonly asks: readonly ExtensionAsk[];
  readonly open?: boolean;
}) {
  const counts = asks
    .map((ask) => `${ask.role} ${String(ask.items.length)}`)
    .join("・");
  return (
    <details className="sf-extension-asks" open={open}>
      <Fold>{`権限（${counts}）`}</Fold>
      <div className="sf-extension-parts">
        {asks.map((ask) => (
          <div key={ask.role} className="sf-extension-part">
            <p className="sf-extension-role">
              {ask.role} <span className="mac-caption">{ask.runs}</span>
            </p>
            <ul>
              {ask.items.map((item, index) => (
                <li key={index}>
                  {item.text}
                  {item.capability === undefined ? null : (
                    <code className="sf-extension-capability">
                      {item.capability}
                    </code>
                  )}
                  {item.details === undefined ? null : (
                    <ul>
                      {item.details.map((detail, at) => (
                        <li key={at}>{detail}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

export function ExtensionsGroup({
  config,
  change,
  api,
}: SettingsPartProps & {
  readonly api: ExtensionsSettingsApi;
}) {
  const [heard, setHeard] = useState<ExtensionsWire>();
  const [listFailure, setListFailure] = useState<string>();
  const hear = useCallback((read: Readout<ExtensionsWire>) => {
    if (read.kind === "refused") {
      setListFailure(failureLine(read.refusal));
      return;
    }
    setHeard(read.value);
    setListFailure(undefined);
  }, []);
  const said = useCallback((asked: Promise<void>) => {
    return asked.catch((error: unknown) => {
      setListFailure(failureWords(error));
    });
  }, []);
  const look = useCallback(() => {
    void said(api.look());
  }, [api, said]);
  useEffect(() => {
    const stop = api.onExtensions(hear);
    look();
    return stop;
  }, [api, hear, look]);

  const rows = heard?.rows;
  const pressedOn = (name: string) => heard?.pressed[name];
  const press = (...presses: readonly PressOf[]) => said(api.press(presses));
  const pressOne = (repository: ExtensionKey, one: ExtensionPress) =>
    press({ repository, press: one });

  const status = (name: string) => rows?.find((row) => row.repository === name);
  const mismatchOf = (name: string) => {
    const row = status(name);
    return row === undefined || config.extensions[name] === undefined
      ? undefined
      : extensionMismatch(row);
  };
  const configured = byExtension(config.extensions).toSorted(
    ([a], [b]) =>
      Number(mismatchOf(a) === undefined) - Number(mismatchOf(b) === undefined),
  );
  // The block follows the rows, not the press: once everything matches (a press
  // here, or the settings changed) it is gone.
  const pending = configured.flatMap(([name]) => {
    const row = status(name);
    return row === undefined || mismatchOf(name) === undefined
      ? []
      : [{ repository: name, tag: row.version }];
  });
  const notInSettings = (rows ?? []).filter(
    (row) => row.state === "not-in-settings",
  );

  const matchAll = () =>
    press(
      ...pending.map(({ repository, tag }) => ({
        repository,
        press: { kind: "match" as const, tag },
      })),
    );
  // While it runs, what it was pressed on (each with how far it is, a finished
  // one too); after it, only what still does not match, a failed one with why.
  const matching = (name: string) => {
    const pressed = pressedOn(name);
    return pressed?.press.kind === "match" ? pressed : undefined;
  };
  const underMatch = configured.flatMap(([name]) =>
    matching(name) === undefined ? [] : [name],
  );
  const running = underMatch.some((name) => isUnderWay(matching(name)));
  const matchItems = running
    ? underMatch
    : pending.map(({ repository }) => repository);
  const doneCount = underMatch.filter(
    (name) => !isUnderWay(matching(name)),
  ).length;

  return (
    <Group
      heading="拡張機能"
      note={configured.length === 0 ? undefined : DECLARED}
    >
      {matchItems.length === 0 ? null : (
        <div className="sf-extension-sync" data-extension-sync="">
          <div className="sf-extension-sync-head">
            <p className="sf-extension-sync-title">
              {running
                ? `${SETTINGS_FILE_NAME} の指定に合わせています（${String(Math.min(doneCount + 1, matchItems.length))} / ${String(matchItems.length)} 件目）`
                : `${SETTINGS_FILE_NAME} の指定と異なる拡張機能が ${String(matchItems.length)} 件あります`}
            </p>
            <AskButton
              busy={running}
              data-kind="primary"
              aria-describedby="sf-extension-sync-why"
              ask={matchAll}
            >
              すべてインストール／更新
            </AskButton>
          </div>
          <p id="sf-extension-sync-why" className="mac-caption">
            {running ? (
              <span role="status">
                <span className="mac-spinner" aria-hidden="true" /> 処理中…
              </span>
            ) : null}
          </p>
          <ul className="sf-extension-sync-list">
            {matchItems.map((name) => {
              const pressed = matching(name);
              const now = mismatchOf(name);
              const known = status(name)?.asks;
              return (
                <li
                  key={name}
                  className="sf-extension-sync-row"
                  data-sync-item={name}
                >
                  <div className="sf-extension-sync-line">
                    <RepositoryName repository={name} />
                    {now === undefined ? null : (
                      <span className="mac-badge" data-tone="attention">
                        {now.chip}
                      </span>
                    )}
                  </div>
                  <p className="sf-extension-sync-what mac-caption">
                    {pressed?.stands === "waiting" ? (
                      `待機中: ${now?.action ?? ""}`
                    ) : pressed?.stands === "working" ? (
                      <span role="status">
                        <span className="mac-spinner" aria-hidden="true" />{" "}
                        {underWayWords(pressed)}
                      </span>
                    ) : pressed?.stands === "done" &&
                      pressed.press.kind === "match" ? (
                      <span className="sf-extension-done">
                        {`${pressed.press.tag} をインストールして許可しました`}
                      </span>
                    ) : pressed?.stands === "failed" ? (
                      <span className="picker-note-failure" role="alert">
                        {pressed.reason}
                      </span>
                    ) : (
                      now?.action
                    )}
                  </p>
                  {known === undefined || known.length === 0 ? null : (
                    <Asks asks={known} />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {configured.length === 0 ? (
        <EmptyLine>{`拡張機能はまだない。${DECLARED}`}</EmptyLine>
      ) : null}
      {configured.map(([name, extension]) => {
        const row = status(name);
        const pressed = pressedOn(name);
        const busy = isUnderWay(pressed);
        // One pressed with the others is said in the block above.
        const own = pressed?.press.kind === "match" ? undefined : pressed;
        const title = row?.title ?? name;
        const here = row?.version === extension.version ? row : undefined;
        // What waits on Allow: a tag just installed here, else the declared
        // version installed and not allowed.
        const waiting: Confirm | undefined =
          pressed?.stands === "asks" && pressed.press.kind === "install"
            ? {
                tag: pressed.press.tag,
                title: pressed.title,
                asks: pressed.asks,
                newer: pressed.press.newer === true,
                fresh: true,
              }
            : here !== undefined &&
                extensionNeeds(here.state) === "allow" &&
                here.asks !== undefined
              ? {
                  tag: here.version,
                  title,
                  asks: here.asks,
                  newer: false,
                  fresh: false,
                }
              : undefined;
        const installable =
          waiting === undefined &&
          here !== undefined &&
          extensionNeeds(here.state) === "install";
        return (
          <section
            key={name}
            className="sf-extension"
            data-extension={name}
            aria-label={title}
          >
            <div className="sf-extension-head">
              <div className="sf-extension-name">
                {row?.title === undefined ? (
                  <RepositoryName repository={name} />
                ) : (
                  <>
                    <span className="sf-extension-title">{row.title}</span>
                    <span className="sf-extension-owner">{name}</span>
                  </>
                )}
                <span className="sf-extension-version">
                  {extension.version}
                </span>
              </div>
              <input
                type="checkbox"
                className="mac-switch"
                aria-label={`${title} を使う`}
                checked={extension.enabled}
                onChange={(event) => {
                  change([
                    setTo(
                      ["extensions", name, "enabled"],
                      event.target.checked,
                    ),
                  ]);
                }}
              />
            </div>
            {rows === undefined ? (
              listFailure === undefined ? (
                <p className="sf-extension-state mac-caption">
                  <Waiting line label="状態と権限を読み込み中…" />
                </p>
              ) : null
            ) : row === undefined ? null : (
              <p className="sf-extension-state mac-caption">
                {extensionStateWords(row)}
              </p>
            )}
            {installable ? (
              <div className="sf-extension-actions">
                <AskButton
                  busy={busy}
                  ask={() =>
                    pressOne(name, {
                      kind: "install",
                      tag: extension.version,
                    })
                  }
                >
                  {extensionInstallWords(extension.version, row)}
                </AskButton>
              </div>
            ) : null}
            {waiting !== undefined ? (
              <div
                className="sf-extension-allow"
                role="group"
                aria-label={`${waiting.title} ${waiting.tag} の許可`}
              >
                <p>{`${waiting.title} ${waiting.tag} の要求:`}</p>
                <Asks asks={waiting.asks} open />
                <div className="sf-extension-actions">
                  <AskButton
                    busy={busy}
                    data-kind="primary"
                    ask={() =>
                      pressOne(name, {
                        kind: "allow",
                        tag: waiting.tag,
                        newer: waiting.newer,
                      })
                    }
                  >
                    {allowWords(waiting.tag)}
                  </AskButton>
                  {waiting.fresh ? (
                    <AskButton
                      disabled={busy}
                      ask={() => said(api.putAway(name))}
                    >
                      {NOT_NOW_LABEL}
                    </AskButton>
                  ) : null}
                  <span className="mac-caption">
                    {waiting.newer
                      ? `許可するとロックに記録し、${SETTINGS_FILE_NAME} に version = "${waiting.tag}" を設定します。`
                      : "許可するとこのバージョンをロックに記録します。"}
                  </span>
                </div>
              </div>
            ) : row?.asks !== undefined && row.state === "installed" ? (
              <Asks asks={row.asks} />
            ) : null}
            {row?.available !== undefined && waiting === undefined ? (
              <div className="sf-extension-actions">
                <span>{row.available} が利用可能</span>
                <AskButton
                  busy={busy}
                  ask={() =>
                    pressOne(name, {
                      kind: "install",
                      tag: row.available!,
                      newer: true,
                    })
                  }
                >
                  更新
                </AskButton>
              </div>
            ) : null}
            {row?.runtime?.state === "failed" ? (
              <div className="sf-extension-actions">
                <span className="mac-caption">一部が失敗しました。</span>
                <AskButton
                  busy={busy}
                  ask={() => pressOne(name, { kind: "restart" })}
                >
                  {RETRY_LABEL}
                </AskButton>
                {row.runtime.message === undefined ? null : (
                  <p className="sf-extension-field-help mac-caption">
                    {row.runtime.message}
                  </p>
                )}
              </div>
            ) : null}
            {own !== undefined && isUnderWay(own) ? (
              <p className="mac-caption" role="status">
                <span className="mac-spinner" aria-hidden="true" />{" "}
                {underWayWords(own)}
              </p>
            ) : null}
            {own?.stands === "failed" ? (
              <div className="sf-extension-actions">
                <p className="picker-note-failure" role="alert">
                  {own.reason}
                </p>
                <button
                  type="button"
                  className="mac-button"
                  onClick={() => {
                    pressOne(name, own.press);
                  }}
                >
                  {RETRY_LABEL}
                </button>
              </div>
            ) : null}
            {row?.updateError !== undefined ? (
              <p className="mac-caption" title={row.updateError}>
                新しいリリースを確認できませんでした: {row.updateError}
              </p>
            ) : null}
            {(row?.problems ?? []).map((problem) => (
              <p key={problem} className="picker-note-failure" role="alert">
                {problem}
              </p>
            ))}
            {(row?.remarks ?? []).map((remark) => (
              <p key={remark} className="mac-caption">
                {remark}
              </p>
            ))}
          </section>
        );
      })}
      {notInSettings.map((row) => (
        <section
          key={row.repository}
          className="sf-extension"
          aria-label={row.repository}
        >
          <div className="sf-extension-head">
            <div className="sf-extension-name">
              <RepositoryName repository={row.repository} />
              <span className="sf-extension-version">{row.version}</span>
            </div>
          </div>
          <p
            className="sf-extension-state mac-caption"
            data-not-in-settings={row.repository}
          >
            {row.version}: 設定になし。{SETTINGS_FILE_NAME} の [extensions]
            に書くまで実行されません。
          </p>
        </section>
      ))}
      {listFailure === undefined ? null : (
        <Row>
          <p className="picker-note-failure" role="alert">
            {listFailure}
          </p>
          <ReadAgain
            again={() => {
              setListFailure(undefined);
              look();
            }}
          />
        </Row>
      )}
    </Group>
  );
}

export function ExtensionsSection({
  config,
  change,
  extensions,
}: SettingsPartProps & {
  readonly extensions: ExtensionsSettingsApi;
}) {
  useSettingShown("extensions");
  return (
    <Form reset={<ResetLink />}>
      <ExtensionsGroup config={config} change={change} api={extensions} />
    </Form>
  );
}
