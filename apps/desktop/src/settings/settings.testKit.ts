import { nextMoment } from "../model/waiting.testKit";
/**
 * A Settings window with a transport that answers, for the tests.
 *
 * The saves are the whole point: what leaves the window is what DevHub is being
 * asked to write, so a keystroke that never becomes a save can never be
 * refused, and a control that saves something the person did not choose is a
 * bug no screenshot would show.
 *
 * The transport keeps the config it was last asked to save, so the window sees
 * what a real one would — a snapshot that reflects the write.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { ConfigError, type ConfigDiagnostic } from "../model/configError";
import { namedFailure } from "../model/failure";
import { withDefault } from "../model/settingsReset";
import { type SettingsChange, withEdits } from "../model/settingsChange";
import type {
  SettingsSnapshotWire,
  SettingsAnswer,
  SettingsApi,
  SettingsRead,
} from "../ipc/settings";
import { spelled } from "../model/tomlPath";
import { type Config, defaultConfig } from "../model/config";
import { DEFAULT_ACTION_ID } from "../model/agentActions";
import { fakeOf } from "../model/fake.testKit";
import { SettingsApp } from "./SettingsApp";

/** The window on `client`, drawn and gone to the section called `section`. */
export async function openSettings(
  client: SettingsApi,
  section: string,
): Promise<void> {
  render(createElement(SettingsApp, { client }));
  fireEvent.click(await screen.findByRole("tab", { name: section }));
}

export function testConfig(patch: Partial<Config> = {}): Config {
  const fresh = defaultConfig();
  return {
    ...fresh,
    appearance: {
      ...fresh.appearance,
      terminal_font_family: "SF Mono",
      terminal_line_height: 1.2,
      terminal_margin: 4,
    },
    keybindings: [],
    agent_profiles: [],
    // Of those DevHub ships, the one on an Issue: a test adds beside it.
    agent_actions: fresh.agent_actions.filter(
      ({ id }) => id === DEFAULT_ACTION_ID,
    ),
    ...patch,
  };
}

const RESOLVED = { kind: "command_name" as const, value: "x" };

export function testSnapshot(
  config: Config,
  agentPrograms: SettingsSnapshotWire["runtime"]["agentPrograms"] = {},
): SettingsSnapshotWire {
  return {
    config,
    runtime: {
      resolved: {
        shell: RESOLVED,
        git: RESOLVED,
        op: RESOLVED,
        tmux: RESOLVED,
      },
      agentPrograms,
      loginEnvironment: "Imported from /bin/zsh.",
    },
    diagnostics: {
      runId: "session",
      previousExit: "clean",
    },
    leftOut: [],
    unreadFiles: [],
    loosens: [],
    made: [],
  };
}

/** Main's telling of the settings to a window: as they are, and after each request of its. */
export function toldSettings(snapshot: () => SettingsSnapshotWire) {
  const listeners = new Set<(read: SettingsRead) => void>();
  let revision = 0;
  const read = (): SettingsRead => ({ revision, value: snapshot() });
  return {
    onSnapshot: (listener: (read: SettingsRead) => void) => {
      listeners.add(listener);
      queueMicrotask(() => {
        if (listeners.has(listener)) listener(read());
      });
      return () => {
        listeners.delete(listener);
      };
    },
    /** Something else changed them: the window is told how things stand. */
    tell: () => {
      revision += 1;
      for (const listener of listeners) listener(read());
    },
    /** A request of the window's is done, or `refused`: its answer. */
    answer: (refused?: ConfigDiagnostic): SettingsAnswer => {
      revision += 1;
      return {
        ...read(),
        ...(refused === undefined
          ? {}
          : { refused: namedFailure(new ConfigError(refused)).wire }),
      };
    },
  };
}

/** What main makes of `config` with `change`, which may throw why it does not. */
export function changedBy(config: Config, change: SettingsChange): Config {
  switch (change.kind) {
    case "edit":
      return withEdits(config, change.edits);
    case "reset":
      return change.rows.reduce(
        (from, row) => withDefault(from, testConfig(), row),
        config,
      );
    default:
      return config;
  }
}

/** A telling the window hears nothing of. */
const quiet = () => () => undefined;

export function testClient(
  initial: Config,
  agentPrograms?: SettingsSnapshotWire["runtime"]["agentPrograms"],
): {
  /** The settings after each change it asked for. */
  readonly saves: Config[];
  /** Which keys each "reset this screen" asked main to drop. */
  readonly resets: (readonly string[])[];
  /** Which entries of the file it asked main to take out, by their path. */
  readonly deletions: string[];
  /** Which entries of the file a save gave the value in force, by their path. */
  readonly chosen: string[];
  /** What main was told of the keys being recorded, in order. */
  readonly recordings: boolean[];
  readonly client: SettingsApi;
} {
  const saves: Config[] = [];
  const resets: (readonly string[])[] = [];
  const deletions: string[] = [];
  const chosen: string[] = [];
  const recordings: boolean[] = [];
  let current = initial;
  const told = toldSettings(() => testSnapshot(current, agentPrograms));
  const done = () => Promise.resolve(told.answer());
  const client: SettingsApi = {
    onSnapshot: told.onSnapshot,
    change: (change) => {
      if (change.kind === "reset") resets.push(change.rows);
      else if (change.kind === "deleteLeftOut")
        deletions.push(spelled(change.path));
      else {
        if (change.kind === "writeInForce") chosen.push(spelled(change.path));
        current = changedBy(current, change);
        saves.push(current);
      }
      return done();
    },
    reload: () => done(),
    acceptPending: () => done(),
    recheck: () => done(),
    openLogFolder: () => Promise.resolve(),
    copyDiagnostics: () => Promise.resolve(),
    socketPreflight: () =>
      Promise.resolve({
        requestedSocketName: "devhub-other",
        state: "target_absent" as const,
        ownedSessionCount: 0,
        unknownSessionCount: 0,
      }),
    socketApply: () => done(),
    recordKeys: (recording) => {
      recordings.push(recording);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
    stays: () => Promise.resolve(),
    onShowSection: quiet,
    themes: () => new Promise(() => undefined),
    voice: fakeOf("VoiceSetupApi", { onSetup: quiet }),
    web: fakeOf("WebSignInApi", { onStatus: quiet }),
    trust: fakeOf("TrustSettingsApi", {
      onGrants: quiet,
      onUntrusted: quiet,
      onGitFolders: quiet,
    }),
    secrets: fakeOf("SecretsSettingsApi", { onSecrets: quiet }),
    extensions: fakeOf("ExtensionsSettingsApi", {
      onExtensions: quiet,
      look: () => Promise.resolve(),
    }),
  };
  return { saves, resets, deletions, chosen, recordings, client };
}

/** How long a test waits to see that nothing was saved: a change is saved as it is made. */
export const TEST_SAVE_QUIET_MS = 50;

/**
 * Main over a file, for the tests of who writes what when: a request is
 * answered only by `settle`, another writer (`write`) may be ahead of what
 * the window has heard, and an edit made outside waits to be accepted.
 */
export function fakeMain(initial: Config) {
  let config = initial;
  let outside: Config | undefined;
  let refused: (next: Config) => boolean = () => false;
  let closed = 0;
  let stayed = 0;
  let showPage: (place: string) => void = () => undefined;
  const snapshot = (): SettingsSnapshotWire => ({
    ...testSnapshot(config),
    ...(outside === undefined
      ? {}
      : { pending: { revision: "outside", lines: ["…"] } }),
  });
  const told = toldSettings(snapshot);
  const asked: (() => Promise<void>)[] = [];
  const take = (next: Config) => {
    config = next;
  };
  /** Makes `change`; why it does not, else. */
  const refusalOf = (change: SettingsChange): ConfigDiagnostic | undefined => {
    if (outside !== undefined) return { code: "conflict" };
    try {
      const next = changedBy(config, change);
      if (refused(next))
        return { code: "invalid_timeout", path: ["a", "timeout_ms"] };
      take(next);
      return undefined;
    } catch (error) {
      if (error instanceof ConfigError) return error.diagnostic;
      throw error;
    }
  };
  const client: SettingsApi = {
    ...testClient(initial).client,
    onSnapshot: told.onSnapshot,
    change: (change) =>
      new Promise((resolve) => {
        asked.push(() => {
          resolve(told.answer(refusalOf(change)));
          return Promise.resolve();
        });
      }),
    onShowSection: (listener) => {
      showPage = listener;
      return () => undefined;
    },
    close: () => {
      closed += 1;
      return Promise.resolve();
    },
    stays: () => {
      stayed += 1;
      return Promise.resolve();
    },
  };
  return {
    client,
    file: () => config,
    closed: () => closed,
    stayed: () => stayed,
    refuses: (when: (next: Config) => boolean) => {
      refused = when;
    },
    /** Every request there is is answered, and those that follow. */
    settle: async () => {
      for (;;) {
        await act(async () => {
          await nextMoment();
        });
        const next = asked.shift();
        if (next === undefined) return;
        await act(next);
      }
    },
    /** DevHub's own write of a part, which the window has not heard of. */
    write: (edit: (config: Config) => Config) =>
      act(async () => {
        take(edit(config));
      }),
    tell: () =>
      act(async () => {
        told.tell();
      }),
    /** The file is changed outside DevHub, and waits. */
    outside: (edit: (config: Config) => Config) =>
      act(async () => {
        outside = edit(config);
        told.tell();
      }),
    /** The person takes that in. */
    accept: () =>
      act(async () => {
        take(outside!);
        outside = undefined;
        told.tell();
      }),
    showPage: (place: string) =>
      act(async () => {
        showPage(place);
      }),
  };
}

/** A key with the keyboard on the list's selected entry. */
export function keyInList(key: string): void {
  const entry = within(screen.getByRole("listbox")).getByRole("option", {
    selected: true,
  });
  act(() => {
    entry.focus();
  });
  fireEvent.keyDown(entry, { key });
}
