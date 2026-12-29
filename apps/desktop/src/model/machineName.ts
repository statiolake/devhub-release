/**
 * What a machine is called, and how a sentence names it. The names are the
 * fact each runtime holds (`Runtime.names`); every piece of a sentence is
 * made from them here, in each of its languages.
 */

import { joined } from "./japaneseSpacing.js";
import { hostPlatform, type Platform } from "./keyNotation.js";
import { sshHostOf, type MachineId } from "./machineId.js";
import { sshHostWords } from "./location.js";

/**
 * What shows files outside DevHub, with what is said around it
 * (`fileManager("で表示")`): Finder on a Mac, elsewhere no one program.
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

/** What a machine is called: `{}` is this machine. */
export interface MachineNames {
  /** The host, as DevHub reaches it (`build-box`); absent on this machine. */
  readonly host?: string;
  /** The container on it, where it is one. */
  readonly container?: string;
}

/**
 * A machine in a list of several, each on a line of its own: a host with how
 * it is reached, and this one with the name its system has, where known.
 */
export function machineLabel(machine: MachineId, hostname = ""): string {
  const host = sshHostOf(machine);
  if (host !== undefined) return sshHostWords(host);
  return `${machineCalled({})}${hostname === "" ? "" : `（${hostname}）`}`;
}

/** A container by its name, in a sentence of the person's. */
export const containerCalled = (name: string): string => `コンテナ ${name}`;

/**
 * A machine, named for a Japanese sentence: `""` for this machine, `<host>` for
 * a host, `<host> のコンテナ <name>` for a container.
 */
export function machineName({ host, container }: MachineNames): string {
  if (container === undefined) return host ?? "";
  return `${host === undefined ? "" : `${host} の`}${containerCalled(container)}`;
}

/**
 * A machine, where a sentence is about it, with what follows its name: this
 * one too, by the one name it has (`docs/ui-glossary.md`).
 */
export function machineCalled(names: MachineNames, after = ""): string {
  const name = machineName(names);
  return name === ""
    ? `このマシン${after}`
    : `${name}${after === "" ? "" : ` ${after}`}`;
}

/**
 * A machine, put before what is there in a Japanese sentence: `""` for this
 * Mac, else its name (`machineName`) and `の ` (`で ` for where something was
 * done, `に ` for where something is). So a sentence reads `test-host の ~/.devhub/secrets に置けませんでした`.
 * Before a word in Japanese the two are put together by `joined`.
 */
export function machinePrefix(
  names: MachineNames,
  particle: "の" | "で" | "に" = "の",
): string {
  const name = machineName(names);
  return name === "" ? "" : `${name} ${particle} `;
}

/**
 * A machine, as a note after words that are not DevHub's (a program's own
 * line) or a whole sentence: `""` for this machine, else `（<its name>）`.
 */
export function machineNote(names: MachineNames): string {
  const name = machineName(names);
  return name === "" ? "" : `（${name}）`;
}

/**
 * A machine, put after what is there in an English sentence (a log's, an
 * Agent's): `""` for this machine, ` on <host>` for a host, ` in the container
 * <name> on <host>` for a container.
 */
export function machineWhere({ host, container }: MachineNames): string {
  return `${container === undefined ? "" : ` in the container ${container}`}${host === undefined ? "" : ` on ${host}`}`;
}
