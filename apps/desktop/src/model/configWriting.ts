/**
 * The text of `settings.toml` with a change made to the settings it gives,
 * and nothing else changed.
 */

import {
  configOf,
  validateConfig,
  parseConfigText,
  configDocument,
  type Config,
} from "./config.js";
import { ConfigError, type ConfigDiagnostic } from "./configError.js";
import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import {
  holdsMore,
  readEntries,
  type LeftOut,
  isSetting,
} from "./configReading.js";
import { ruleMessage } from "./diagnosticReason.js";
import { documentToWrite } from "./documentToWrite.js";
import { keptEntries, takeOut } from "./keptEntries.js";
import {
  itemAt,
  samePath,
  spelled,
  type TomlPath,
  type TomlStep,
} from "./tomlPath.js";
import { blockLists } from "./tomlSource.js";
import { updateTomlDocument } from "./tomlDocument.js";
import type { TomlValue } from "./tomlValue.js";
import { SETTINGS_SECTION_NAMES } from "./settingsSections.js";

/**
 * The file's text with `change` made to what it literally says, its
 * comments and order kept (`updateTomlDocument`): for a rewrite of keys the
 * settings no longer accept, which `interpretConfig` would refuse
 * (`secrets migrate`). `change` says whether it changed anything; undefined
 * when it did not. Throws the `parse` ConfigError when the text is not TOML.
 */
export function rewriteConfigText(
  input: string,
  change: (document: Record<string, unknown>) => boolean,
): string | undefined {
  const document = structuredClone(parseConfigText(input));
  return change(document)
    ? updateTomlDocument(
        input,
        document as Record<string, TomlValue>,
        SETTINGS_FILE_NAME,
      )
    : undefined;
}

/**
 * The text of the file, `source`, changed to say `config`: what of it changes,
 * and what is left out, is `documentToWrite`, and the file comes back looking
 * like the one the person wrote.
 */
export function configOntoDocument(source: string, config: Config): string {
  return changedText(source, () => config);
}

/**
 * The text of the file, `source`, with the settings it gives changed as
 * `change` has it, and nothing else: an entry DevHub leaves out stays as it is
 * written (`keptEntries`), but that what `deleted` says of them goes, and that
 * those `chosen` says, each a key whose value cannot be read, have the value
 * the settings then give the key, the one in force too.
 *
 * Refused when what was asked for would take the place of more than a value
 * the person wrote (`holdsMore`), and when an entry of it is one DevHub would
 * leave out of the file it is to be: what is saved is what DevHub then runs
 * on.
 */
export function changedText(
  source: string,
  change: (written: Config) => Config,
  {
    deleted,
    chosen,
  }: {
    readonly deleted?: (leftOut: readonly LeftOut[]) => readonly TomlPath[];
    readonly chosen?: (leftOut: readonly LeftOut[]) => readonly TomlPath[];
  } = {},
): string {
  const used = parseConfigText(source);
  const blocks = blockLists(source, used);
  if (deleted !== undefined)
    takeOut(used, deleted(readEntries(structuredClone(used)).leftOut));
  const written = structuredClone(used);
  // From here on `used` is the part of it DevHub uses.
  const reading = readEntries(used);
  const config = change(reading.config);
  validateConfig(config, reading.config);
  const stated = configDocument(config);
  const { document, kept, replaced } = keptEntries({
    written,
    used,
    wanted: documentToWrite({
      written: used,
      blocks,
      // The version is not a setting: it says which DevHub's words the file
      // is in, and what DevHub writes into it is in its own. So a file of an
      // earlier one says this one's from its first save on.
      meant: {
        ...configDocument(reading.config),
        version: used["version"] as TomlValue,
      },
      wanted: stated,
      reads: (document) => {
        try {
          return configDocument(configOf(document));
        } catch (error) {
          if (error instanceof ConfigError) return undefined;
          throw error;
        }
      },
    }),
    leftOut: reading.leftOut.flatMap(({ places }) => places),
  });
  const choices = chosen?.(reading.leftOut) ?? [];
  for (const { problem, places } of reading.leftOut)
    for (const place of places)
      if (
        [...replaced, ...choices].some((one) => samePath(one, place)) &&
        holdsMore(itemAt(written, place), place)
      )
        throw contentRefusal(problem);
  // A key's own path, with no entry of a list in it: where it is in the file
  // is where it is in what the file is to be.
  for (const place of choices) {
    const value = itemAt(stated, place);
    if (!isSetting(value))
      throw new Error(`${spelled(place)} has no value in force to be written`);
    (itemAt(document, place.slice(0, -1)) as Record<TomlStep, unknown>)[
      place[place.length - 1] as TomlStep
    ] = value;
  }
  const stays = kept.filter(
    (one) => !choices.some((place) => samePath(one, place)),
  );
  const wrong = readEntries(structuredClone(document)).leftOut.find(
    ({ places }) =>
      places.some((place) => !stays.some((one) => samePath(one, place))),
  );
  if (wrong !== undefined) throw new ConfigError(wrong.problem);
  return updateTomlDocument(source, document, SETTINGS_FILE_NAME);
}

/** What was asked for would take the place of what the person wrote at `problem`, which is more than a value. */
function contentRefusal({
  path,
  entry,
  deletes,
}: ConfigDiagnostic): ConfigError {
  const at = entry ?? path ?? [];
  const what = spelled(at);
  return new ConfigError({
    code: "unread_content",
    path: at,
    hint: `${ruleMessage("unread_content")}${
      deletes === undefined
        ? `${SETTINGS_FILE_NAME} で ${what} を直すか、残したい内容を移してから削除し、もう一度保存してください。`
        : `残したい内容を移してから、設定ウインドウの「${SETTINGS_SECTION_NAMES.Advanced}」で ${what} を削除し、もう一度保存してください。`
    }`,
  });
}
