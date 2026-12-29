/**
 * The settings file, owned: loaded, reloaded and written over the revision
 * it was read at.
 */

import { sha256Hex } from "./sha256.js";
import { isMissing } from "./isMissing.js";
import { resetTakes, withDefault, type ResetRows } from "./settingsReset.js";
import { readFile } from "node:fs/promises";
import { parseConfigText, type Config, defaultConfig } from "./config.js";
import {
  ConfigError,
  type ConfigDiagnostic,
  isProblemAt,
} from "./configError.js";
import type { ConfigPaths } from "./configPaths.js";
import {
  type ConfigReading,
  type LeftOut,
  readConfig,
} from "./configReading.js";
import { ONLY_THOSE_WRITTEN } from "./configTables/agentProfiles.js";
import { CONFIG_SCHEMA_VERSION } from "./configTables/index.js";
import { changedText } from "./configWriting.js";
import { failureText, plainReason } from "./failure.js";
import { isLink, writePersonFile, LINK_LEFT_ALONE } from "./personFile.js";
import { activeProfile } from "./profile.js";
import { Refusal } from "./refusal.js";
import { spelled, type TomlPath } from "./tomlPath.js";
import { utf8Of, withoutMark } from "./utf8.js";

function decodeUtf8(bytes: Buffer): string {
  const text = utf8Of(bytes);
  if (text === undefined) throw new ConfigError({ code: "invalid_utf8" });
  return withoutMark(text);
}

/**
 * The identity of the settings' text (`ConfigStore.readToWrite`). A save carries the revision it was
 * started from, so an edit made in another window (or in an editor) is a
 * refusal rather than a silent overwrite.
 */
export type ContentRevision = string;

export function contentRevision(bytes: Buffer | string): ContentRevision {
  return sha256Hex(bytes);
}

/**
 * A file read (`readConfig`), at a revision of it: its problems belong to
 * this revision, and stand while these bytes do. None: the file is used whole.
 */
export interface LoadedConfig extends ConfigReading {
  readonly revision: ContentRevision;
}

type ReloadOutcome =
  | { readonly kind: "unchanged"; readonly revision: ContentRevision }
  | { readonly kind: "changed"; readonly loaded: LoadedConfig };

/** The file not read: the system's reason, where it is one the person can act on. */
function notRead(error: unknown): ConfigError {
  const said = failureText(error);
  const plain = plainReason(said);
  return new ConfigError(
    { code: "io", ...(plain === said ? {} : { hint: plain }) },
    { cause: error },
  );
}

/** Whether `error`, met reading the settings (`notRead`, `notSaved`), is that there is no file. */
export function isNoSettingsFile(error: unknown): boolean {
  return error instanceof ConfigError && isMissing(error.cause);
}

/** A write of `file` that failed as it was read or written: why, and what the person does. */
function notSaved(
  file: string,
  act: "read" | "write",
  error: unknown,
): ConfigError {
  const [failed, check] =
    act === "read"
      ? ["読み込めませんでした", "ファイルを読めるか"]
      : [
          "書き込めませんでした",
          "ファイルとそのフォルダに書き込めるか、空き容量があるか",
        ];
  return new ConfigError(
    {
      code: "io",
      hint: `${file} を${failed}（${plainReason(failureText(error))}）。ファイルは元のままです。${check}を確かめてから、もう一度行ってください。`,
    },
    { cause: error },
  );
}

/** Where the keys the problems at `paths` can have taken out are (`LeftOut.deletes`). */
function placesAt(
  leftOut: readonly LeftOut[],
  paths: readonly TomlPath[],
): readonly TomlPath[] {
  return paths.flatMap((path) => {
    const deletes = leftOut
      .filter(({ problem }) => isProblemAt(problem, path))
      .flatMap((one) => one.deletes);
    if (deletes.length === 0)
      throw new Error(
        `nothing left out at ${spelled(path)} is a key of its own`,
      );
    return deletes;
  });
}

/**
 * The file DevHub makes where there is none: no setting, as the person has
 * changed none, and what a person who opens it needs to know to add one.
 */
const firstFile =
  (): string => `# DevHub の設定。ここに書いたキーだけが効き、書いていないキーは既定のまま。
# 設定ウインドウで変えたものもここに入る（コメントと並びはそのまま残る）。
# キーの一覧と既定の値: ターミナルで ${activeProfile().cliCommandName} --tell skill --config
# [[agent_profiles]] は${ONLY_THOSE_WRITTEN}
version = ${String(CONFIG_SCHEMA_VERSION)}
`;

/**
 * The one owner of DevHub's settings file in this process.
 *
 * `load` adopts it; `reload` adopts a newer one, or keeps the
 * last good config and records the diagnostic; `change` writes it atomically and
 * only over the revision it was given, so an edit made outside DevHub is never
 * silently overwritten.
 */
export class ConfigStore {
  private active: LoadedConfig | undefined;
  private diagnostic: ConfigDiagnostic | undefined;

  constructor(readonly paths: ConfigPaths) {}

  async load(): Promise<LoadedConfig> {
    return this.recorded(() => this.loadOnce());
  }

  /**
   * What reads the file: a refusal is the last problem (`lastDiagnostic`),
   * which the Settings page shows, and is still the caller's to decide on.
   */
  private async recorded<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof ConfigError) this.diagnostic = error.diagnostic;
      throw error;
    }
  }

  private async loadOnce(): Promise<LoadedConfig> {
    let text: string;
    try {
      text = await this.read();
    } catch (error) {
      if (!isNoSettingsFile(error)) throw error;
      // A link whose target is not there (a dotfiles folder not mounted
      // yet) is a file that cannot be read now, not a first launch: writing
      // the defaults would put a file in the link's place for good.
      if (await isLink(this.paths.file))
        throw new ConfigError({
          code: "io",
          hint: `リンク先のファイルがないため読み込めませんでした。${LINK_LEFT_ALONE}リンク先が読めるようになったら、設定ウインドウの再読み込みか DevHub の再起動で読み込みます。`,
        });
      text = firstFile();
      await this.write(text);
    }
    const loaded = this.decode(text);
    this.active = loaded;
    this.diagnostic = undefined;
    return loaded;
  }

  /**
   * The file as it is now, read and decoded, against what was last adopted:
   * the same bytes, or a candidate. Reading adopts nothing: what DevHub runs
   * on moves only by `adopt` (or a save of DevHub's own), so an edit made
   * outside DevHub waits for the person (`RunningSettings.check`).
   */
  async peek(): Promise<ReloadOutcome> {
    return this.recorded(() => this.peekOnce());
  }

  private async peekOnce(): Promise<ReloadOutcome> {
    const text = await this.read();
    const revision = contentRevision(text);
    if (this.active?.revision === revision) {
      // Back to the bytes last accepted: whatever was wrong is not now.
      this.diagnostic = undefined;
      return { kind: "unchanged", revision };
    }
    const loaded = this.decode(text);
    this.diagnostic = undefined;
    return { kind: "changed", loaded };
  }

  /** `loaded` (a `peek`'s candidate) is the file DevHub runs on from now on. */
  adopt(loaded: LoadedConfig): void {
    this.active = loaded;
    this.diagnostic = undefined;
  }

  current(): LoadedConfig | undefined {
    return this.active;
  }

  lastDiagnostic(): ConfigDiagnostic | undefined {
    return this.diagnostic;
  }

  /**
   * Refuse, as a save would, while the file does not read at all. For what
   * acts before it saves (a socket move).
   */
  checkWritable(): void {
    if (this.diagnostic !== undefined) throw new ConfigError(this.diagnostic);
  }

  /**
   * Write the settings down as `edit` has them, over what the file says.
   *
   * Written over the document that is there, not in place of it: the file keeps
   * its comments, its grouping and its order, only the spans whose values
   * changed are rewritten, and no key the person left out is filled in. Nor is
   * an entry DevHub leaves out touched, unless what is saved gives its key a
   * value.
   *
   * `chosen` are the keys, each the `path` of a problem with a value in force
   * (`ConfigDiagnostic.now`), that the person gives that value: it is written
   * in place of the one that cannot be read, though it changes nothing in
   * force.
   */
  change(
    expectedRevision: ContentRevision,
    edit: (written: Config) => Config,
    chosen: readonly TomlPath[] = [],
  ): Promise<LoadedConfig> {
    return this.rewritten(expectedRevision, edit, {
      chosen: (leftOut) => placesAt(leftOut, chosen),
    });
  }

  /** The one way DevHub changes the settings in the file (`changedText`). */
  private async rewritten(
    expectedRevision: ContentRevision,
    change: (written: Config) => Config,
    leftOut: Parameters<typeof changedText>[2],
  ): Promise<LoadedConfig> {
    const text = await this.readToWrite();
    const actual = contentRevision(text);
    if (actual !== expectedRevision) {
      throw new ConfigError({ code: "conflict" });
    }
    const output = changedText(text, change, leftOut);
    const loaded = this.decode(output);
    await this.write(output, actual);
    this.active = loaded;
    this.diagnostic = undefined;
    return loaded;
  }

  /**
   * The file's text `from`, rewritten by DevHub itself as `to`: a save of
   * text, for what rewrites keys the settings refuse (`secrets migrate`).
   */
  async rewrite(from: string, to: string): Promise<void> {
    await this.write(to, contentRevision(from));
  }

  /**
   * Put the settings a page of Settings has rows for back to DevHub's
   * defaults (`settingsReset.ts`); everything else the file says stays. It is
   * an ordinary save with some of the values replaced, so there is one path
   * that writes settings and one place that decides what a refused value does;
   * and a key the file has keeps its place, with the default in it. What
   * DevHub leaves out of those settings goes: what is there after a reset is
   * what DevHub comes with, and the person is told what goes before they
   * answer.
   */
  resetRows(
    expectedRevision: ContentRevision,
    rows: ResetRows,
  ): Promise<LoadedConfig> {
    const defaults = defaultConfig();
    return this.rewritten(
      expectedRevision,
      (written) =>
        rows.reduce(
          (config, row) => withDefault(config, defaults, row),
          written,
        ),
      {
        deleted: (leftOut) =>
          leftOut
            .flatMap(({ places }) => places)
            .filter((place) => resetTakes(rows, place)),
      },
    );
  }

  /**
   * Take out of the file what the problem at `path` is about, one that says it
   * can be (`ConfigDiagnostic.deletes`): a write that changes no setting
   * DevHub has read.
   */
  deleteLeftOut(
    expectedRevision: ContentRevision,
    path: TomlPath,
  ): Promise<LoadedConfig> {
    return this.rewritten(expectedRevision, (written) => written, {
      deleted: (leftOut) => placesAt(leftOut, [path]),
    });
  }

  /**
   * The file as text, without an editor's byte order mark: what a revision is
   * of. A missing file is the `ENOENT` io error.
   */
  private async read(): Promise<string> {
    try {
      return decodeUtf8(await readFile(this.paths.file));
    } catch (error) {
      throw error instanceof ConfigError ? error : notRead(error);
    }
  }

  /** The file as text (`read`), to be written over: a failure is that of the write. */
  async readToWrite(): Promise<string> {
    try {
      return await this.read();
    } catch (error) {
      throw error instanceof ConfigError && error.code === "io"
        ? notSaved(this.paths.file, "read", error.cause)
        : error;
    }
  }

  private decode(text: string): LoadedConfig {
    const reading = readConfig(parseConfigText(text));
    return {
      config: reading.config,
      revision: contentRevision(text),
      problems: reading.problems,
    };
  }

  /**
   * `text` as the file, whole or not at all (`writePersonFile`): over the
   * revision it was made from, when it was made from one.
   */
  private async write(
    text: string,
    expectedRevision?: ContentRevision,
  ): Promise<void> {
    if (expectedRevision !== undefined) {
      const actual = contentRevision(await this.readToWrite());
      if (actual !== expectedRevision) {
        throw new ConfigError({ code: "conflict" });
      }
    }
    try {
      await writePersonFile(this.paths.file, text);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw notSaved(this.paths.file, "write", error);
    }
  }
}
