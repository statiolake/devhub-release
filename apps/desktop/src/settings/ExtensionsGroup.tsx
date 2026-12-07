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
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsConfig } from "../ipc/settings";
import type {
  ExtensionAskWire,
  ExtensionStatusWire,
  ExtensionsSettingsApi,
} from "../ipc/extensions";
import { Group, Row, SwitchRow } from "./controls";
import { failureWords } from "../shell/failure";

/** What a row's state says, in a few words. */
export function stateWords(row: ExtensionStatusWire): string {
  switch (row.state) {
    case "not-installed":
      return row.installedTag === undefined
        ? "not installed"
        : `${row.installedTag} is installed; the settings name ${row.version}`;
    case "not-allowed":
      return "installed, not allowed yet: it does not run";
    case "installed":
      if (!row.enabled) return "installed and allowed, turned off";
      switch (row.runtime?.state) {
        case "running":
          return "running";
        case "failed":
          return "failed";
        default:
          return "installed and allowed; starts when used";
      }
    case "damaged":
      return "damaged";
    case "other-api":
      return "written for another extension API (needs a new release)";
  }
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

function Asks({ asks }: { readonly asks: readonly ExtensionAskWire[] }) {
  return (
    <ul className="sf-extension-asks">
      {asks.map((ask) => (
        <li key={ask.role}>
          <strong>{ask.role}</strong>: {ask.items.join("; ")}
        </li>
      ))}
    </ul>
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
  // The draft is the latest config, for a press that settles after an edit.
  const latest = useRef(config);
  latest.current = config;

  const savedKey = JSON.stringify(saved ?? null);
  const asked = useRef(false);
  useEffect(() => {
    if (api === undefined) return;
    let live = true;
    // Opening the window asks GitHub again, as the design has it; a save
    // only reads what is on this Mac again.
    const refresh = !asked.current;
    asked.current = true;
    api.status(refresh).then(
      (next) => {
        if (!live) return;
        setRows(next);
        setListFailure(undefined);
      },
      (error: unknown) => {
        if (live) setListFailure(failureWords(error));
      },
    );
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
      `Installing ${tag}…`,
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
      `Allowing ${ask.tag}…`,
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
    press(name, "Starting it again…", () => api.retry(name), setRows);
  };

  const notNow = (name: string) => {
    set<Confirm>(setConfirm, name, undefined);
    if (api === undefined) return;
    api.status(false).then(setRows, (error: unknown) => {
      setListFailure(failureWords(error));
    });
  };

  const configured = Object.entries(config.extensions);
  const status = (name: string) => rows?.find((row) => row.repository === name);

  return (
    <Group
      heading="Extensions"
      note={
        'Each is a GitHub repository at a release tag, declared as [extensions."owner/repo"] version = "…" in settings.toml. Nothing is installed, allowed or updated but by a button here.'
      }
    >
      {configured.length === 0 ? (
        <Row label="None">
          <span className="mac-caption">No extension is declared.</span>
        </Row>
      ) : null}
      {configured.map(([name, extension]) => {
        const row = status(name);
        const doing = work[name];
        const failure = failed[name];
        const busy = doing !== undefined;
        // What waits on Allow: a tag just installed here, else the declared
        // version installed and not allowed.
        const waiting: Confirm | undefined =
          confirm[name] ??
          (row?.state === "not-allowed" &&
          row.version === extension.version &&
          row.asks !== undefined
            ? {
                tag: row.version,
                title: row.title ?? name,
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
          <div key={name} data-extension={name}>
            <SwitchRow
              label={row?.title ?? name}
              help={`${name} ${extension.version}${
                row === undefined ? "" : `: ${stateWords(row)}`
              }.`}
              checked={extension.enabled}
              onChange={(enabled) => {
                update({
                  ...config,
                  extensions: {
                    ...config.extensions,
                    [name]: { ...extension, enabled },
                  },
                });
              }}
            />
            {installable ? (
              <Row help="Downloads the release with your gh, checks it against its attestation, and shows what it asks for before it runs.">
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    install(name, extension.version, false);
                  }}
                >
                  {row?.state === "damaged"
                    ? `Install ${extension.version} again`
                    : row?.installedTag === undefined
                      ? `Install ${extension.version}`
                      : `Update to ${extension.version}`}
                </button>
              </Row>
            ) : null}
            {waiting !== undefined ? (
              <Row
                help={
                  waiting.writesVersion
                    ? `Allow records this in the lock and sets version = "${waiting.tag}" in settings.toml.`
                    : "Allow records this in the lock for this version; a version that asks for more waits for Allow again."
                }
              >
                <div className="sf-extension-allow" role="group">
                  <p>{`${waiting.title} ${waiting.tag} asks for:`}</p>
                  <Asks asks={waiting.asks} />
                  <button
                    type="button"
                    className="mac-button"
                    disabled={busy}
                    onClick={() => {
                      allow(name, waiting);
                    }}
                  >
                    {`Allow ${waiting.tag}`}
                  </button>
                  {waiting.fresh ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="mac-button"
                        disabled={busy}
                        onClick={() => {
                          notNow(name);
                        }}
                      >
                        Not now
                      </button>
                    </>
                  ) : null}
                </div>
              </Row>
            ) : null}
            {row?.available !== undefined && waiting === undefined ? (
              <Row help="Installs it and shows what it asks for; Allow then sets the new version.">
                <span>{row.available} available</span>{" "}
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    const tag = row.available;
                    if (tag !== undefined) install(name, tag, true);
                  }}
                >
                  Update
                </button>
              </Row>
            ) : null}
            {row?.runtime?.state === "failed" ? (
              <Row help={row.runtime.message}>
                <span className="mac-caption">A part of it failed.</span>{" "}
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={() => {
                    retry(name);
                  }}
                >
                  Retry
                </button>
              </Row>
            ) : null}
            {doing !== undefined ? (
              <Row>
                <span className="mac-caption" role="status">
                  <span className="mac-spinner" aria-hidden="true" />{" "}
                  {doing.words}
                </span>
              </Row>
            ) : null}
            {failure !== undefined ? (
              <Row>
                <p className="picker-note-failure" role="alert">
                  {failure.message}
                </p>
                <button
                  type="button"
                  className="mac-button"
                  disabled={busy}
                  onClick={failure.again}
                >
                  Retry
                </button>
              </Row>
            ) : null}
            {row?.updateError !== undefined ? (
              <Row help={row.updateError}>
                <span className="mac-caption">
                  Could not look for a newer release.
                </span>
              </Row>
            ) : null}
            {(row?.problems ?? []).map((problem) => (
              <Row key={problem}>
                <p className="picker-note-failure" role="alert">
                  {problem}
                </p>
              </Row>
            ))}
          </div>
        );
      })}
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
