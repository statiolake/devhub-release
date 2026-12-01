/**
 * Settings ▸ Editor ▸ Extensions: each configured and bundled extension, its
 * state, what its manifest says about the person's settings, and "v1.3.0
 * available" with an Update button (`docs/editor-extensions.md`,
 * "Packaging, versions, updates"). Update fetches and locks the new tag
 * (`ExtensionsSettingsApi.install`) and then writes `version` into the draft,
 * which Save writes like any other setting: nothing updates by itself.
 */

import { useCallback, useEffect, useState } from "react";
import type { SettingsConfig } from "../ipc/settings";
import type {
  ExtensionStatusWire,
  ExtensionsSettingsApi,
} from "../ipc/extensions";
import { Group, Row, SwitchRow } from "./controls";

const STATE_WORDS: Readonly<Record<ExtensionStatusWire["state"], string>> = {
  installed: "installed",
  "not-installed": "not installed",
  bundled: "bundled with DevHub",
  damaged: "damaged",
};

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ExtensionsGroup({
  config,
  update,
  api,
}: {
  readonly config: SettingsConfig;
  readonly update: (next: SettingsConfig) => void;
  readonly api: ExtensionsSettingsApi | undefined;
}) {
  const [rows, setRows] = useState<readonly ExtensionStatusWire[]>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState<string>();

  useEffect(() => {
    if (api === undefined) return;
    let live = true;
    // Opening the window asks GitHub again, as the design has it.
    api.status(true).then(
      (next) => {
        if (live) setRows(next);
      },
      (error: unknown) => {
        if (live) setFailure(reasonOf(error));
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  const install = useCallback(
    (repository: string, tag: string, then?: () => void) => {
      if (api === undefined) return;
      setBusy(repository);
      setFailure(undefined);
      api.install(repository, tag).then(
        (next) => {
          setRows(next);
          setBusy(undefined);
          then?.();
        },
        (error: unknown) => {
          // The refusal's own sentence, where it was asked for.
          setFailure(reasonOf(error));
          setBusy(undefined);
        },
      );
    },
    [api],
  );

  const configured = Object.entries(config.extensions);
  const status = (name: string) =>
    rows?.find((row) => row.repository === name && row.state !== "bundled");
  const bundled = (rows ?? []).filter((row) => row.state === "bundled");

  return (
    <Group
      heading="Extensions"
      note={
        'Each is a GitHub repository at a release tag, as [extensions."owner/repo"] in settings.toml. Nothing updates by itself.'
      }
    >
      {configured.length === 0 && bundled.length === 0 ? (
        <Row label="None">
          <span className="mac-caption">No extension is set up.</span>
        </Row>
      ) : null}
      {bundled.map((row) => (
        <Row
          key={`bundled:${row.repository}`}
          label={row.title ?? row.repository}
          help={`${row.repository} ${row.version}, ${STATE_WORDS.bundled}.`}
        >
          <span className="mac-caption">always on</span>
        </Row>
      ))}
      {configured.map(([name, extension]) => {
        const row = status(name);
        const working = busy === name;
        return (
          <div key={name}>
            <SwitchRow
              label={row?.title ?? name}
              help={`${name} ${extension.version}${
                row === undefined ? "" : `, ${STATE_WORDS[row.state]}`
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
            {row?.state === "not-installed" || row?.state === "damaged" ? (
              <Row>
                <button
                  type="button"
                  className="mac-button"
                  disabled={working}
                  onClick={() => {
                    install(name, extension.version);
                  }}
                >
                  {working ? "Installing…" : `Install ${extension.version}`}
                </button>
              </Row>
            ) : null}
            {row?.available !== undefined ? (
              <Row help="Fetched and locked now; the new version is written when you save.">
                <span>{row.available} available</span>{" "}
                <button
                  type="button"
                  className="mac-button"
                  disabled={working}
                  onClick={() => {
                    const tag = row.available;
                    if (tag === undefined) return;
                    install(name, tag, () => {
                      update({
                        ...config,
                        extensions: {
                          ...config.extensions,
                          [name]: { ...extension, version: tag },
                        },
                      });
                    });
                  }}
                >
                  {working ? "Updating…" : "Update"}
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
      {failure === undefined ? null : (
        <Row>
          <p className="picker-note-failure" role="alert">
            {failure}
          </p>
        </Row>
      )}
    </Group>
  );
}
