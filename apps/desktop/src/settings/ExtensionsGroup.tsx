/**
 * Settings ▸ Extensions: each extension `settings.toml` declares, its state
 * as main has it, and the presses that are the only way one is installed,
 * allowed, updated or started again (`docs/extensions.md`, "Packaging,
 * versions, updates"):
 *
 * - **Install** (or Update to the declared tag) fetches, verifies and locks
 *   it, then shows what it asks for, part by part, with **Allow**: nothing
 *   runs until that is pressed.
 * - **Update** of a newer release does the same, and once it is allowed
 *   `settings.toml` names the new `version`.
 * - **Retry** repeats a press that failed, or starts afresh a part that
 *   failed past the restart rule.
 *
 * A press asks main for one thing. Main runs its steps and tells how far it
 * is (`ExtensionsWire.pressed`), which is drawn on the row it was pressed on:
 * that it is working, then the new state or why not. The window holds none of
 * it, so it may be closed meanwhile and shows how it stands when it is opened.
 *
 * What does not match the settings (`extensionMismatch`: not installed,
 * another tag installed, not allowed) is listed first, with why, under one
 * **Install / update all**, which installs and allows each in turn, its
 * progress and result in place: DevHub's start opens this screen while there
 * is any. The block follows the rows, not the press: once a row matches it
 * leaves the block (when the press has finished), and once all match the
 * block is gone. Each extension is then one card (name, version, switch,
 * state, what it asks for). Installed extensions the
 * settings do not name are listed last.
 *
 * The first rows are what is on this Mac, so they come at once; GitHub is
 * asked for newer releases as the screen opens (`look`) and its answer only
 * adds "available". Until the first rows come the screen is already this one:
 * the same cards, each saying in its state line that its state and what it
 * asks for are being read, filled in place.
 */

import { BusyGlyph } from "../shell/components/BusyGlyph";
import { Fold } from "../shell/components/Fold";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { useCallback, useEffect, useState } from "react";
import type { Config } from "../model/config";
import { setTo } from "../model/settingsChange";
import type {
  ExtensionAskWire,
  ExtensionPress,
  ExtensionPressedWire,
  ExtensionsSettingsApi,
  ExtensionsWire,
  PressOf,
} from "../ipc/extensions";
import {
  extensionMismatch,
  extensionNeeds,
  extensionStateWords,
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
import type { ApplyEdits } from "./SettingRow";
import { RETRY_LABEL } from "../model/noticeWords";
import { failureLine } from "../model/failure";
import type { Readout } from "../ipc/failure";
import { failureWords } from "../shell/failure";

/** How an extension comes to be here. */
const DECLARED =
  'settings.toml の [extensions."owner/repo"] version = "…" で宣言する。';

/** `owner/` muted, `repo` stressed: the name never cut at its start. */
function RepositoryName({ repository }: { readonly repository: string }) {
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
interface Confirm {
  readonly tag: string;
  readonly title: string;
  readonly asks: readonly ExtensionAskWire[];
  /** Newer than the settings name: once allowed, they name it. */
  readonly newer: boolean;
  /** Installed by a press now, so "Not now" can put it away. */
  readonly fresh: boolean;
}

const isUnderWay = (pressed: ExtensionPressedWire | undefined): boolean =>
  pressed?.stands === "waiting" || pressed?.stands === "working";

/** What a press under way is doing. */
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
 * What a version asks for, part by part, behind one disclosure
 * ("権限（ui 6・machine 3）"): the same in the block above the list, in an
 * extension's own card and above its Allow.
 */
export function Asks({
  asks,
  open = false,
}: {
  readonly asks: readonly ExtensionAskWire[];
  readonly open?: boolean;
}) {
  const counts = asks
    .map((ask) => `${ask.role} ${String(ask.items.length)}`)
    .join("・");
  return (
    <details className="sf-extension-asks" open={open}>
      <Fold>{`権限（${counts}）`}</Fold>
      {asks.map((ask) => (
        <div key={ask.role} className="sf-extension-part">
          <p className="sf-extension-role">{ask.role}</p>
          <ul>
            {ask.items.map((item) => (
              <li key={item.text}>
                {item.text}
                {item.capability === undefined ? null : (
                  <code className="sf-extension-capability">
                    {item.capability}
                  </code>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </details>
  );
}

export function ExtensionsGroup({
  config,
  change,
  api,
}: {
  readonly config: Config;
  readonly change: ApplyEdits;
  readonly api: ExtensionsSettingsApi | undefined;
}) {
  const [heard, setHeard] = useState<ExtensionsWire>();
  const [listFailure, setListFailure] = useState<string>();
  const hear = useCallback((read: Readout<ExtensionsWire>) => {
    if ("unread" in read) {
      setListFailure(failureLine(read.unread));
      return;
    }
    setHeard(read.value);
    setListFailure(undefined);
  }, []);
  const said = (asked: Promise<void>) => {
    asked.catch((error: unknown) => {
      setListFailure(failureWords(error));
    });
  };
  const look = useCallback(() => {
    api?.look().catch((error: unknown) => {
      setListFailure(failureWords(error));
    });
  }, [api]);
  useEffect(() => {
    const stop = api?.onExtensions(hear);
    look();
    return stop;
  }, [api, hear, look]);

  const rows = heard?.rows;
  const pressedOn = (name: string) => heard?.pressed[name];
  const press = (...presses: readonly PressOf[]) => {
    if (api !== undefined) said(api.press(presses));
  };
  const pressOne = (repository: string, one: ExtensionPress) => {
    press({ repository, press: one });
  };

  const status = (name: string) => rows?.find((row) => row.repository === name);
  const mismatchOf = (name: string) => {
    const row = status(name);
    return row === undefined || config.extensions[name] === undefined
      ? undefined
      : extensionMismatch(row);
  };
  // What does not match the settings first, then the rest, each in the
  // settings' order.
  const configured = Object.entries(config.extensions).sort(
    ([a], [b]) =>
      Number(mismatchOf(a) === undefined) - Number(mismatchOf(b) === undefined),
  );
  // What does not match now: the block is level-triggered on this, so once
  // everything matches (a press here, or the settings changed) it is gone.
  const pending = configured.flatMap(([name]) => {
    const row = status(name);
    return row === undefined || mismatchOf(name) === undefined
      ? []
      : [{ repository: name, tag: row.version }];
  });
  const notInSettings = (rows ?? []).filter(
    (row) => row.state === "not-in-settings",
  );

  /** Install / update all, of what is listed under it. */
  const matchAll = () => {
    press(
      ...pending.map(({ repository, tag }) => ({
        repository,
        press: { kind: "match" as const, tag },
      })),
    );
  };
  // While it runs, what it was pressed on (each with how far it is, a
  // finished one too); after it, only what still does not match, a failed
  // one with why.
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
                ? `settings.toml の指定に合わせています（${String(Math.min(doneCount + 1, matchItems.length))} / ${String(matchItems.length)} 件目）`
                : `settings.toml の指定と異なる拡張機能が ${String(matchItems.length)} 件あります`}
            </p>
            <button
              type="button"
              className="mac-button"
              data-kind="primary"
              data-busy={running ? "" : undefined}
              aria-busy={running || undefined}
              disabled={running}
              aria-describedby="sf-extension-sync-why"
              onClick={matchAll}
            >
              <BusyGlyph>すべてインストール／更新</BusyGlyph>
            </button>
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
            : row !== undefined &&
                extensionNeeds(row.state) === "allow" &&
                row.version === extension.version &&
                row.asks !== undefined
              ? {
                  tag: row.version,
                  title,
                  asks: row.asks,
                  newer: false,
                  fresh: false,
                }
              : undefined;
        const installable =
          waiting === undefined &&
          row !== undefined &&
          row.version === extension.version &&
          extensionNeeds(row.state) === "install";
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
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    pressOne(name, {
                      kind: "install",
                      tag: extension.version,
                    });
                  }}
                >
                  {row?.state === "damaged"
                    ? `${extension.version} を再インストール`
                    : row?.installedTag === undefined
                      ? `${extension.version} をインストール`
                      : `${extension.version} に更新`}
                </button>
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
                  <button
                    type="button"
                    className="mac-button"
                    data-kind="primary"
                    disabled={busy}
                    onClick={() => {
                      pressOne(name, {
                        kind: "allow",
                        tag: waiting.tag,
                        newer: waiting.newer,
                      });
                    }}
                  >
                    {`${waiting.tag} を許可`}
                  </button>
                  {waiting.fresh ? (
                    <button
                      type="button"
                      className="mac-button"
                      disabled={busy}
                      onClick={() => {
                        if (api !== undefined) said(api.putAway(name));
                      }}
                    >
                      今はしない
                    </button>
                  ) : null}
                  <span className="mac-caption">
                    {waiting.newer
                      ? `許可するとロックに記録し、settings.toml に version = "${waiting.tag}" を設定します。`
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
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    const tag = row.available;
                    if (tag !== undefined)
                      pressOne(name, { kind: "install", tag, newer: true });
                  }}
                >
                  更新
                </button>
              </div>
            ) : null}
            {row?.runtime?.state === "failed" ? (
              <div className="sf-extension-actions">
                <span className="mac-caption">一部が失敗しました。</span>
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    pressOne(name, { kind: "restart" });
                  }}
                >
                  {RETRY_LABEL}
                </button>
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
            {row.version}: 設定になし。settings.toml の [extensions]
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

/**
 * Settings ▸ Extensions: each extension `settings.toml` declares, its state,
 * and the presses that install, allow, update and retry it. The file stays
 * the declaration; nothing is installed or allowed but here.
 */
export function ExtensionsSection({
  config,
  change,
  extensions,
}: {
  readonly config: Config;
  readonly change: ApplyEdits;
  readonly extensions?: ExtensionsSettingsApi;
}) {
  useSettingShown("extensions");
  return (
    <Form reset={<ResetLink />}>
      <ExtensionsGroup config={config} change={change} api={extensions} />
    </Form>
  );
}
