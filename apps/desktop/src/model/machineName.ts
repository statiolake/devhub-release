/**
 * What a machine is called, and how a sentence names it: the names are the fact
 * each runtime holds (`Runtime.names`).
 */

import { joined } from "./japaneseSpacing.js";
import { hostPlatform, type Platform } from "./keyNotation.js";
import { sshHostOf, type MachineId } from "./machineId.js";
import { sshHostWords } from "./location.js";

/**
 * What shows files outside DevHub, with what is said around it:
 * `fileManager("で表示")`.
 */
export function fileManager(
  after = "",
  before = "",
  platform: Platform = hostPlatform(),
): string {
  return joined(
    before,
    platform === "mac" ? "Finder" : "ファイルマネージャー",
    after,
  );
}

/** `{}` is this machine. */
export interface MachineNames {
  /** As DevHub reaches it (`build-box`); absent on this machine. */
  readonly host?: string;
  readonly container?: string;
}

/**
 * In a list of several, each on a line of its own: a host with how it is
 * reached, this one with the name its system has, where known.
 */
export function machineLabel(machine: MachineId, hostname = ""): string {
  const host = sshHostOf(machine);
  if (host !== undefined) return sshHostWords(host);
  return `${machineCalled({})}${hostname === "" ? "" : `（${hostname}）`}`;
}

export const containerCalled = (name: string): string => `コンテナ ${name}`;

/** For a Japanese sentence; `""` for this machine. */
export function machineName({ host, container }: MachineNames): string {
  if (container === undefined) return host ?? "";
  return `${host === undefined ? "" : `${host} の`}${containerCalled(container)}`;
}

/**
 * Where a sentence is about it, with what follows its name: this machine too,
 * by the one name it has (`docs/ui-glossary.md`).
 */
export function machineCalled(names: MachineNames, after = ""): string {
  const name = machineName(names);
  return name === ""
    ? `このマシン${after}`
    : `${name}${after === "" ? "" : ` ${after}`}`;
}

/**
 * Put before what is there in a Japanese sentence (`test-host の
 * ~/.devhub/secrets に置けませんでした`); `""` for this machine. `で` is for
 * where something was done, `に` for where something is. Before a word in
 * Japanese the two are put together by `joined`.
 */
export function machinePrefix(
  names: MachineNames,
  particle: "の" | "で" | "に" = "の",
): string {
  const name = machineName(names);
  return name === "" ? "" : `${name} ${particle} `;
}

/**
 * As a note after words that are not DevHub's (a program's own line) or a whole
 * sentence; `""` for this machine.
 */
export function machineNote(names: MachineNames): string {
  const name = machineName(names);
  return name === "" ? "" : `（${name}）`;
}

/**
 * Put after what is there in an English sentence (a log's, an Agent's); `""`
 * for this machine.
 */
export function machineWhere({ host, container }: MachineNames): string {
  return `${container === undefined ? "" : ` in the container ${container}`}${host === undefined ? "" : ` on ${host}`}`;
}
