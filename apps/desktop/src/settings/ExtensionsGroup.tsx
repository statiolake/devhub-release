/**
 * Settings ▸ Extensions: each extension `settings.toml` declares, its state
 * as main has it (`ExtensionsSettingsApi.status`), and the presses that are
 * the only way one is installed, allowed, updated or started again
 * (`docs/editor-extensions.md`, "Packaging, versions, updates"):
 *
 * - **Install** (or Update to the declared tag) fetches, verifies and locks
 *   it, then shows what it asks for, part by part, with **Allow**: nothing
 *   runs until that is pressed.
 * - **Update** of a newer release does the same, and Allow writes the new
 *   `version` into the draft, which the window saves like any setting.
 * - **Retry** repeats a press that failed, or starts afresh a part that
 *   failed past the restart rule.
 *
 * A press always shows that it is working, then the new state or the
 * refusal's own sentence beside the row it was pressed on.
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
 * The first rows are what is on this Mac (`status("known")`), so they come
 * at once; asking GitHub for newer releases follows and only adds
 * "available". Until the first rows come the screen is already this one:
 * the same cards, each saying in its state line that its state and what it
 * asks for are being read, filled in place.
 */

import { BusyGlyph } from "../shell/components/BusyGlyph";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsConfig } from "../ipc/settings";
import {
  extensionMismatch,
  type ExtensionAskWire,
  type ExtensionStatusWire,
  type ExtensionsSettingsApi,
  type UpdateAsk,
} from "../ipc/extensions";
import { Group, Row } from "./controls";
import { failureWords } from "../shell/failure";

/** When an installed, allowed extension starts: its manifest's `activation`. */
function startWords(activation: readonly string[] | undefined): string {
  if (activation?.includes("startup") === true) return "DevHub の起動時に起動";
  const languages = (activation ?? []).flatMap((event) =>
    event.startsWith("language:") ? [event.slice("language:".length)] : [],
  );
  return languages.length === 0
    ? "使ったときに起動"
    : `${languages.join("、")} のファイルを開いたときに起動`;
}

/** What a row's state says, in a few words. */
export function stateWords(row: ExtensionStatusWire): string {
  switch (row.state) {
    case "not-installed":
      return row.installedTag === undefined
        ? "未インストール"
        : `${row.installedTag} がインストール済み（設定では ${row.version}）`;
    case "not-allowed":
      return "インストール済み・未許可のため実行されない";
    case "installed":
      if (!row.enabled) return "インストール済み・許可済み・オフ";
      switch (row.runtime?.state) {
        case "running":
          return "実行中";
        case "failed":
          return "失敗";
        default:
          return `インストール済み・許可済み・${startWords(row.activation)}`;
      }
    case "damaged":
      return "破損";
    case "older-api":
      return "API が古い";
    case "newer-api":
      return "API が新しい";
    case "not-in-settings":
      return "インストール済み、設定になし";
  }
}

/**
 * A row that does not match the settings, as the block above the list
 * says it: a chip for what is wrong, and what its press will do.
 */
export function mismatchWords(
  row: Pick<ExtensionStatusWire, "state" | "version" | "installedTag">,
): { readonly chip: string; readonly action: string } | undefined {
  switch (row.state) {
    case "not-installed":
      return row.installedTag === undefined
        ? {
            chip: "未インストール",
            action: `${row.version} をインストールして許可`,
          }
        : {
            chip: `版が異なる: ${row.installedTag} → ${row.version}`,
            action: `${row.version} に更新して許可`,
          };
    case "damaged":
      return {
        chip: "破損",
        action: `${row.version} を再インストールして許可`,
      };
    case "not-allowed":
      return { chip: "許可が必要", action: `${row.version} を許可` };
    default:
      return undefined;
  }
}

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

/** One extension's line under Install / update all, as the press goes. */
type SyncStep =
  | { readonly kind: "waiting" }
  | { readonly kind: "working"; readonly words: string }
  | {
      readonly kind: "done";
      readonly tag: string;
      readonly asks: readonly ExtensionAskWire[];
    }
  | { readonly kind: "failed"; readonly message: string };

/** What Install / update all was pressed on: each one, with why, as it was then. */
interface SyncItem {
  readonly repository: string;
  readonly tag: string;
  /** What was wrong and what the press does, as `mismatchWords` said it. */
  readonly chip: string;
  readonly action: string;
  /** Installed at that tag already: Allow alone. */
  readonly allowOnly: boolean;
}

/** A press under way: its words while it works. */
interface Work {
  readonly words: string;
}

/** A press that failed: its sentence, and the same press again. */
interface Failed {
  readonly message: string;
  readonly again: () => void;
}

/** A tag installed by a press here, waiting on its Allow. */
interface Confirm {
  readonly tag: string;
  readonly title: string;
  readonly asks: readonly ExtensionAskWire[];
  /** Allow writes this tag into the draft (an Update to a newer release). */
  readonly writesVersion: boolean;
  /** Installed by a press now, so "Not now" can put it away. */
  readonly fresh: boolean;
}

/** One key of a per-row record set, or taken away with `undefined`. */
function set<T>(
  setter: (
    change: (previous: Readonly<Record<string, T>>) => Record<string, T>,
  ) => void,
  name: string,
  value: T | undefined,
): void {
  setter((previous) => {
    const next = { ...previous };
    if (value === undefined) delete next[name];
    else next[name] = value;
    return next;
  });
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
      <summary>
        <span className="mac-twisty" aria-hidden="true" />
        {`権限（${counts}）`}
      </summary>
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
  saved,
  update,
  api,
}: {
  readonly config: SettingsConfig;
  /** What is saved: the rows are asked again when it changes. */
  readonly saved?: SettingsConfig["extensions"];
  readonly update: (next: SettingsConfig) => void;
  readonly api: ExtensionsSettingsApi | undefined;
}) {
  const [rows, setRows] = useState<readonly ExtensionStatusWire[]>();
  const [listFailure, setListFailure] = useState<string>();
  const [work, setWork] = useState<Readonly<Record<string, Work>>>({});
  const [failed, setFailed] = useState<Readonly<Record<string, Failed>>>({});
  const [confirm, setConfirm] = useState<Readonly<Record<string, Confirm>>>({});
  const [sync, setSync] = useState<{
    readonly items: readonly SyncItem[];
    readonly steps: Readonly<Record<string, SyncStep>>;
    readonly running: boolean;
  }>();
  // The draft is the latest config, for a press that settles after an edit.
  const latest = useRef(config);
  latest.current = config;

  const savedKey = JSON.stringify(saved ?? null);
  const asked = useRef(false);
  useEffect(() => {
    if (api === undefined) return;
    let live = true;
    const read = (updates: UpdateAsk) =>
      api.status(updates).then(
        (next) => {
          if (!live) return;
          setRows(next);
          setListFailure(undefined);
        },
        (error: unknown) => {
          if (live) setListFailure(failureWords(error));
        },
      );
    // Opening the window asks GitHub again, as the design has it, but the
    // rows do not wait on it: what is on this Mac comes first, and the
    // answer only adds "available". A save reads this Mac again.
    if (asked.current) void read("daily");
    else void read("known").then(() => read("now"));
    asked.current = true;
    return () => {
      live = false;
    };
  }, [api, savedKey]);

  /** Runs a press: working words now, then its result, or its failure with Retry. */
  const press = useCallback(
    <T,>(
      name: string,
      words: string,
      run: () => Promise<T>,
      done: (result: T) => void,
    ) => {
      const attempt = () => {
        set(setWork, name, { words });
        set<Failed>(setFailed, name, undefined);
        run().then(
          (result) => {
            set<Work>(setWork, name, undefined);
            done(result);
          },
          (error: unknown) => {
            set<Work>(setWork, name, undefined);
            set(setFailed, name, {
              message: failureWords(error),
              again: attempt,
            });
          },
        );
      };
      attempt();
    },
    [],
  );

  const install = (name: string, tag: string, writesVersion: boolean) => {
    if (api === undefined) return;
    press(
      name,
      `${tag} をインストール中…`,
      () => api.install(name, tag),
      (installed) => {
        set(setConfirm, name, {
          tag: installed.tag,
          title: installed.title,
          asks: installed.asks,
          writesVersion,
          fresh: true,
        });
      },
    );
  };

  const allow = (name: string, ask: Confirm) => {
    if (api === undefined) return;
    press(
      name,
      `${ask.tag} を許可中…`,
      () => api.allow(name, ask.tag),
      (next) => {
        set<Confirm>(setConfirm, name, undefined);
        setRows(next);
        const current = latest.current;
        const extension = current.extensions[name];
        if (
          ask.writesVersion &&
          extension !== undefined &&
          extension.version !== ask.tag
        ) {
          update({
            ...current,
            extensions: {
              ...current.extensions,
              [name]: { ...extension, version: ask.tag },
            },
          });
        }
      },
    );
  };

  const retry = (name: string) => {
    if (api === undefined) return;
    press(name, "再起動中…", () => api.retry(name), setRows);
  };

  const notNow = (name: string) => {
    set<Confirm>(setConfirm, name, undefined);
    if (api === undefined) return;
    api.status("daily").then(setRows, (error: unknown) => {
      setListFailure(failureWords(error));
    });
  };

  const status = (name: string) => rows?.find((row) => row.repository === name);
  const mismatchOf = (name: string) => {
    const row = status(name);
    return row === undefined ||
      config.extensions[name] === undefined ||
      extensionMismatch(row) === undefined
      ? undefined
      : mismatchWords(row);
  };
  // What does not match the settings first, then the rest, each in the
  // settings' order.
  const configured = Object.entries(config.extensions).sort(
    ([a], [b]) =>
      Number(mismatchOf(a) === undefined) - Number(mismatchOf(b) === undefined),
  );
  // What does not match now: the block is level-triggered on this, so once
  // everything matches (a press here, or the settings changed) it is gone.
  const pending: readonly SyncItem[] = configured.flatMap(([name]) => {
    const row = status(name);
    const words = mismatchOf(name);
    return row === undefined || words === undefined
      ? []
      : [
          {
            repository: name,
            tag: row.version,
            ...words,
            allowOnly: row.state === "not-allowed",
          },
        ];
  });
  const notInSettings = (rows ?? []).filter(
    (row) => row.state === "not-in-settings",
  );

  /** Install / update all: each in turn, install then allow, the steps in place. */
  const syncAll = () => {
    if (api === undefined) return;
    const items = pending;
    const steps: Record<string, SyncStep> = {};
    for (const item of items) steps[item.repository] = { kind: "waiting" };
    setSync({ items, steps, running: true });
    const step = (name: string, next: SyncStep) => {
      setSync((now) =>
        now === undefined
          ? now
          : { ...now, steps: { ...now.steps, [name]: next } },
      );
    };
    void (async () => {
      for (const item of items) {
        const name = item.repository;
        try {
          let asks: readonly ExtensionAskWire[] | undefined;
          if (!item.allowOnly) {
            step(name, {
              kind: "working",
              words: `${item.tag} をインストール中…`,
            });
            asks = (await api.install(name, item.tag)).asks;
          }
          step(name, { kind: "working", words: `${item.tag} を許可中…` });
          const next = await api.allow(name, item.tag);
          setRows(next);
          asks ??=
            next.find((row) => row.repository === name)?.asks ?? undefined;
          step(name, { kind: "done", tag: item.tag, asks: asks ?? [] });
        } catch (error: unknown) {
          step(name, { kind: "failed", message: failureWords(error) });
        }
      }
      setSync((now) => (now === undefined ? now : { ...now, running: false }));
      api.status("daily").then(setRows, (error: unknown) => {
        setListFailure(failureWords(error));
      });
    })();
  };
  // While the press runs, what it was pressed on (each with its step, a
  // finished one too); after it, only what still does not match, a failed
  // one with its sentence.
  const running = sync?.running === true;
  const syncItems = running ? (sync?.items ?? []) : pending;
  const doneCount = Object.values(sync?.steps ?? {}).filter(
    (step) => step.kind === "done" || step.kind === "failed",
  ).length;

  return (
    <Group
      heading="拡張機能"
      note={
        'settings.toml の [extensions."owner/repo"] version = "…" で宣言する。'
      }
    >
      {syncItems.length === 0 ? null : (
        <div className="sf-extension-sync" data-extension-sync="">
          <div className="sf-extension-sync-head">
            <p className="sf-extension-sync-title">
              {running
                ? `settings.toml の指定に合わせています（${String(Math.min(doneCount + 1, syncItems.length))} / ${String(syncItems.length)} 件目）`
                : `settings.toml の指定と異なる拡張機能が ${String(syncItems.length)} 件あります`}
            </p>
            <button
              type="button"
              className="mac-button"
              data-kind="primary"
              data-busy={running ? "" : undefined}
              aria-busy={running || undefined}
              disabled={running}
              aria-describedby="sf-extension-sync-why"
              onClick={syncAll}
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
            {syncItems.map((item) => {
              const step = sync?.steps[item.repository];
              const now = mismatchOf(item.repository);
              const known =
                step?.kind === "done"
                  ? step.asks
                  : status(item.repository)?.asks;
              return (
                <li
                  key={item.repository}
                  className="sf-extension-sync-row"
                  data-sync-item={item.repository}
                >
                  <div className="sf-extension-sync-line">
                    <RepositoryName repository={item.repository} />
                    {now === undefined ? null : (
                      <span className="mac-badge" data-tone="attention">
                        {now.chip}
                      </span>
                    )}
                  </div>
                  <p className="sf-extension-sync-what mac-caption">
                    {step === undefined ? (
                      (now?.action ?? item.action)
                    ) : step.kind === "waiting" ? (
                      `待機中: ${item.action}`
                    ) : step.kind === "working" ? (
                      <span role="status">
                        <span className="mac-spinner" aria-hidden="true" />{" "}
                        {step.words}
                      </span>
                    ) : step.kind === "done" ? (
                      <span className="sf-extension-done">
                        {`${step.tag} をインストールして許可しました`}
                      </span>
                    ) : (
                      <span className="picker-note-failure" role="alert">
                        {step.message}
                      </span>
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
        <Row label="なし">
          <span className="mac-caption">拡張機能は宣言されていません。</span>
        </Row>
      ) : null}
      {configured.map(([name, extension]) => {
        const row = status(name);
        const doing = work[name];
        const failure = failed[name];
        const busy = doing !== undefined;
        const title = row?.title ?? name;
        // What waits on Allow: a tag just installed here, else the declared
        // version installed and not allowed.
        const waiting: Confirm | undefined =
          confirm[name] ??
          (row?.state === "not-allowed" &&
          row.version === extension.version &&
          row.asks !== undefined
            ? {
                tag: row.version,
                title,
                asks: row.asks,
                writesVersion: false,
                fresh: false,
              }
            : undefined);
        const installable =
          waiting === undefined &&
          row !== undefined &&
          row.version === extension.version &&
          (row.state === "not-installed" || row.state === "damaged");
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
                  update({
                    ...config,
                    extensions: {
                      ...config.extensions,
                      [name]: { ...extension, enabled: event.target.checked },
                    },
                  });
                }}
              />
            </div>
            {rows === undefined ? (
              listFailure === undefined ? (
                <p className="sf-extension-state mac-caption" role="status">
                  <span className="mac-spinner" aria-hidden="true" />{" "}
                  状態と権限を読み込み中…
                </p>
              ) : null
            ) : row === undefined ? null : (
              <p className="sf-extension-state mac-caption">
                {stateWords(row)}
              </p>
            )}
            {installable ? (
              <div className="sf-extension-actions">
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    install(name, extension.version, false);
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
                      allow(name, waiting);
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
                        notNow(name);
                      }}
                    >
                      今はしない
                    </button>
                  ) : null}
                  <span className="mac-caption">
                    {waiting.writesVersion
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
                    if (tag !== undefined) install(name, tag, true);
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
                    retry(name);
                  }}
                >
                  再試行
                </button>
                {row.runtime.message === undefined ? null : (
                  <p className="sf-extension-field-help mac-caption">
                    {row.runtime.message}
                  </p>
                )}
              </div>
            ) : null}
            {doing !== undefined ? (
              <p className="mac-caption" role="status">
                <span className="mac-spinner" aria-hidden="true" />{" "}
                {doing.words}
              </p>
            ) : null}
            {failure !== undefined ? (
              <div className="sf-extension-actions">
                <p className="picker-note-failure" role="alert">
                  {failure.message}
                </p>
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={failure.again}
                >
                  再試行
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
        </Row>
      )}
    </Group>
  );
}
