/**
 * What the Settings window says of what is wrong with the file: what DevHub
 * runs on instead and what can be done here, around the one sentence of why
 * (`model/diagnosticReason.ts`). DevHub's name for the rule is not on the
 * screen: it is in what the notice's copy button copies
 * (`diagnosticTechnical`).
 */

import { RUNS_ON_LAST_READ } from "../model/configPermissions";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import { type SettingsDiagnosticWire } from "../ipc/settings";
import {
  diagnosticReason,
  diagnosticText,
  unknownKeyText,
} from "../model/diagnosticReason";
import { spelled } from "../model/tomlPath";

/** What a report of it needs: DevHub's name for the rule, and the key. */
export function diagnosticTechnical({
  code,
  path,
  location,
}: SettingsDiagnosticWire): string {
  return [
    code,
    path === undefined ? undefined : spelled(path),
    location === undefined
      ? undefined
      : `${String(location.line)}:${String(location.column)}`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
}

/**
 * A problem with the file itself, rather than with a change somebody made.
 *
 * The same answers, different framing: nothing was being saved, so saying
 * "that change was not saved" would name an act nobody performed. What is true
 * is that DevHub is running on the last file that parsed.
 */
export function fileDiagnosticMessage(
  diagnostic: SettingsDiagnosticWire,
): string {
  return `${SETTINGS_FILE_NAME} を読み込めません。${RUNS_ON_LAST_READ}${diagnosticText(diagnostic)}`;
}

/**
 * An entry of the file DevHub runs without, as its row in Settings says it:
 * why, and what to do. A key DevHub does not know has no effect, which is no
 * failure: that is all there is to say of it (`unknownKeyText`).
 */
export function leftOutText(leftOut: SettingsDiagnosticWire): string {
  return (
    unknownKeyText(leftOut) ??
    `${leftOut.entry === undefined ? diagnosticReason(leftOut) : diagnosticText(leftOut)}${waysOut(leftOut)}`
  );
}

/** What the person can do about a value DevHub cannot read: what its row offers. */
function waysOut({ deletes, goes, now }: SettingsDiagnosticWire): string {
  if (deletes === undefined) return `${SETTINGS_FILE_NAME} で直してください。`;
  const deleted = "削除するとデフォルトに戻ります。";
  if (goes !== undefined)
    return `ここに値を設定するには、残したい内容を移してから削除してください。${deleted}`;
  return now === undefined
    ? `正しい値を設定すると置き換わり、${deleted}`
    : `今の値は \`${now}\` です。この値に置き換えるか、ほかの値を設定すると直り、${deleted}`;
}
