/**
 * A setting written into a settings file (`main/extensionHosts/workspaceSettings.ts`):
 * a module of its own, since the hosts read settings and write none.
 */

import { failureText } from "./failure.js";
import type { JsonValue } from "./jsonValue.js";
import { Refusal } from "./refusal.js";
import { updateTomlDocument } from "./tomlDocument.js";
import { parseTomlValue } from "./tomlSource.js";
import type { TomlValue } from "./tomlValue.js";
import { placed, whyNoSetting } from "./workspaceSettings.js";

/**
 * `source`, the text of the settings file `file` (TOML), with the setting `key`
 * (dotted, an API's name for it: its dots are tables) set to `value`, or
 * removed when `undefined`; comments and layout kept.
 */
export function settingWritten(
  source: string,
  file: string,
  key: string,
  value: JsonValue | undefined,
): string {
  let raw: Record<string, TomlValue>;
  try {
    raw = parseTomlValue(source) as Record<string, TomlValue>;
  } catch (failure: unknown) {
    const said = `${file} が TOML として読めないため、${key} を書き込みませんでした`;
    throw new Refusal(
      `${said}: ${failureText(failure)}`,
      `${said}。ファイルを直してから、もう一度試してください。`,
    );
  }
  const path = key.split(".");
  const why = whyNoSetting(path);
  if (why !== undefined) throw new Refusal(`${key} ${why}`);
  return updateTomlDocument(
    source,
    placed(raw, path, value === undefined ? undefined : tomlValue(value, key)),
    file,
  );
}

function tomlValue(value: JsonValue, key: string): TomlValue {
  if (value === null)
    throw new Refusal(
      `${key} を null にはできません。TOML には null がありません (消すときは undefined にします)`,
    );
  if (Array.isArray(value))
    return value.map((one: JsonValue) => tomlValue(one, key));
  if (typeof value !== "object") return value;
  const out: Record<string, TomlValue> = {};
  for (const [name, one] of Object.entries(value)) {
    const at = `${key}.${name}`;
    if (name === "__proto__")
      throw new Refusal(`${at} ${whyNoSetting([name])!}`);
    out[name] = tomlValue(one, at);
  }
  return out;
}
