/**
 * A manifest as data, checked: every problem at its JSON path, in words the
 * person reads. What each field is, `manifestShape.ts` declares; here are
 * the rules between fields. Nothing of an extension is run for it.
 */

import { Place } from "../place.js";
import type {
  Capability,
  PartRole,
} from "../../../../../packages/extension-api/devhub.js";
import { failureText } from "../failure.js";
import { type ExtensionManifest, PART_ROLES, rolesOf } from "./manifest.js";
import { manifest, NO_SUCH_PART, otherApiSentence } from "./manifestShape.js";
import {
  Findings,
  type ManifestProblem,
  type Partly,
  type ShapeOf,
  saidTwice,
} from "./shape.js";

export type ManifestResult =
  | {
      readonly ok: true;
      readonly manifest: ExtensionManifest;
      /** The keys it has that nothing reads any more. */
      readonly unread: readonly ManifestProblem[];
    }
  | { readonly ok: false; readonly problems: readonly ManifestProblem[] };

/**
 * Among `problems`: the manifest is written for another extension API,
 * that problem; what else is wrong is of that API, so it is not said.
 */
export function otherApi(
  problems: readonly ManifestProblem[],
): ManifestProblem | undefined {
  return problems.find((problem) => problem.path === "apiVersion");
}

/**
 * What is wrong with `subject`'s manifest (`owner/repo v1.2.0`), in words the
 * person reads: written for another extension API, that alone, with what to
 * do (what else is wrong is of that API); else each problem.
 */
export function manifestRefusal(
  problems: readonly ManifestProblem[],
  subject: string,
): string {
  const api = otherApi(problems);
  if (api?.api !== undefined) return otherApiSentence(subject, api.api);
  return `${subject}: ${describeProblems(api === undefined ? problems : [api])}`;
}

/** The manifest as it was read: with a problem in it, anything may be missing. */
type Read = Partly<ShapeOf<typeof manifest>>;

type Rule = (read: Read, found: Findings) => void;

const PARTS = Place.of("parts");
const SETTINGS = Place.of("settings");

/** Its parts, in the roles' order, each with its path. */
const partsOf = (read: Read) =>
  PART_ROLES.flatMap((role) => {
    const part = read.parts?.[role];
    return part === undefined ? [] : [{ role, part, at: PARTS.at(role) }];
  });

/** Every server of every part, with its path. */
const serversOf = (read: Read) =>
  partsOf(read).flatMap(({ role, part, at }) =>
    (part.servers ?? []).map((server, index) => ({
      role,
      server,
      at: at.at("servers").item(index),
    })),
  );

/** What reaches this Mac is declared with its capability, and the capability with it. */
const hostReach: Rule = (read, found) => {
  for (const { part, at } of partsOf(read)) {
    const { host, capabilities = [] } = part;
    const reaches: readonly [Capability, "fs" | "exec" | "net", boolean][] = [
      [
        "host.fs",
        "fs",
        [...(host?.fs?.read ?? []), ...(host?.fs?.write ?? [])].length > 0,
      ],
      ["host.exec", "exec", (host?.exec ?? []).length > 0],
      ["host.net", "net", (host?.net ?? []).length > 0],
    ];
    for (const [capability, key, declared] of reaches) {
      if (
        capabilities.includes(capability) === declared ||
        found.refused(at.at("host"))
      )
        continue;
      found.refuse(
        at.at("host").at(key),
        declared
          ? `"${capability}" が届く先を宣言していますが、このパートは "${capability}" を宣言していません`
          : `"${capability}" が届くのはここで宣言したものだけですが、何も宣言されていません`,
      );
    }
    if (capabilities.includes("languages") && (part.servers ?? []).length === 0)
      found.refuse(
        at.at("capabilities"),
        `"languages" が届くのはこのパート自身のサーバーですが、サーバーを 1 つも宣言していません`,
      );
  }
};

/** A server is a program or a package, and has an id of its own. */
const servers: Rule = (read, found) => {
  const roleOf = new Map<string, PartRole>();
  for (const { role, server, at } of serversOf(read)) {
    if (server.version !== undefined && server.package === undefined)
      found.refuse(at.at("version"), "package も指定してください");
    if (
      server.command?.length === 0 &&
      server.package === undefined &&
      !found.refused(at.at("command"))
    )
      found.refuse(at.at("command"), "実行するプログラムを指定してください");
    if (server.id === undefined) continue;
    const other = roleOf.get(server.id);
    if (other !== undefined)
      found.refuse(
        Place.of("parts").at(role).at("servers"),
        `サーバー "${server.id}" は ${other} パートでも宣言されています`,
      );
    roleOf.set(server.id, role);
  }
};

/** A page is drawn by the `ui` part, which declares it; and one that does has a page. */
const page: Rule = (read, found) => {
  const ui = read.parts?.ui;
  const draws = ui?.capabilities?.includes("page") === true;
  if (read.page === undefined) {
    if (draws)
      found.refuse(
        Place.of("parts").at("ui").at("capabilities"),
        `"page" を宣言していますが、マニフェストに page がありません`,
      );
  } else if (ui === undefined)
    found.refuse(
      Place.of("page"),
      "ページを描くのは ui パートですが、ui パートがありません",
    );
  else if (!draws)
    found.refuse(
      Place.of("parts").at("ui").at("capabilities"),
      `ページには ui パートの 機能 "page" が必要です`,
    );
};

/** A command's part is there, its ex command an Editor extension's, and each id and key one entry's. */
const command: Rule = (read, found) => {
  const { command } = read;
  if (command === undefined) return;
  if (command.ex !== undefined && read.editor !== true)
    found.refuse(
      Place.of("command").at("ex"),
      'ex コマンドを足せるのはエディタの拡張機能（"editor": true）だけです。command.palette を使ってください',
    );
  if (command.part !== undefined && read.parts?.[command.part] === undefined)
    found.refuse(
      Place.of("command").at("part"),
      `${command.part} パートを指定していますが、そのパートはありません`,
    );
  const ids = new Set<string>();
  const lists = ["palette", "task", "fileTree"] as const;
  for (const list of lists)
    command[list]?.forEach(({ id }, index) => {
      if (id === undefined) return;
      if (ids.has(id))
        found.refuse(
          Place.of("command").at(list).item(index).at("id"),
          `${id} はこのマニフェストの ${lists.map((each) => `command.${each}`).join("、")} のどれかで既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです`,
        );
      ids.add(id);
    });
  const keys = new Set<string>();
  command.task?.forEach(({ key }, index) => {
    if (key === undefined) return;
    if (keys.has(key))
      found.refuse(
        Place.of("command").at("task").item(index).at("key"),
        `${key} は既に別の command.task の項目のキーです`,
      );
    keys.add(key);
  });
};

/** A secret's slot is one part's, which declares `secrets`; and one that does has a slot. */
const secrets: Rule = (read, found) => {
  const slots = new Set<string>();
  read.secrets?.forEach(({ slot, part }, index) => {
    const at = Place.of("secrets").item(index);
    const owner = part && read.parts?.[part];
    if (part !== undefined && owner === undefined)
      found.refuse(at.at("part"), NO_SUCH_PART);
    if (owner?.capabilities?.includes("secrets") === false)
      found.refuse(
        at.at("part"),
        `${String(part)} パートは "secrets" を宣言していません`,
      );
    if (slot === undefined) return;
    if (slots.has(slot)) found.refuse(at.at("slot"), saidTwice(slot));
    slots.add(slot);
  });
  for (const { role, part, at } of partsOf(read))
    if (
      part.capabilities?.includes("secrets") === true &&
      read.secrets?.some((one) => one.part === role) !== true
    )
      found.refuse(
        at.at("capabilities"),
        `"secrets" を宣言していますが、${role} パートを指定するスロットがありません`,
      );
};

/** What a server names of the rest of the manifest is there. */
const serverNames: Rule = (read, found) => {
  const { settings = {} } = read;
  for (const { server, at } of serversOf(read)) {
    const { enabledBy, statusCommand, statusPage } = server;
    // Its gate: one of the extension's own boolean settings.
    if (enabledBy !== undefined && !found.refused(SETTINGS.at(enabledBy))) {
      const gate = Object.hasOwn(settings, enabledBy)
        ? settings[enabledBy]
        : undefined;
      if (gate === undefined)
        found.refuse(
          at.at("enabledBy"),
          `${JSON.stringify(enabledBy)} を指定していますが、この拡張機能の設定ではありません`,
        );
      else if (gate.schema?.type !== "boolean")
        found.refuse(
          at.at("enabledBy"),
          `${enabledBy} を指定していますが、boolean の設定ではありません`,
        );
    }
    // Its status command: one of the extension's palette entries.
    if (
      statusCommand !== undefined &&
      read.command?.palette?.some(({ id }) => id === statusCommand) !== true
    )
      found.refuse(
        at.at("statusCommand"),
        `${JSON.stringify(statusCommand)} を指定していますが、この拡張機能の command.palette の id ではありません`,
      );
    // Its word opens the extension's page, or runs a command: one.
    if (statusPage !== true) continue;
    if (statusCommand !== undefined)
      found.refuse(
        at.at("statusPage"),
        "statusCommand と同時には指定できません。ステータスバーの語を押したときの動作はどちらか 1 つです",
      );
    if (read.page === undefined)
      found.refuse(
        at.at("statusPage"),
        "この拡張機能には page がありません。ステータスバーの上に開くページを page で宣言してください",
      );
  }
};

const RULES = [hostReach, servers, page, command, secrets, serverNames];

/**
 * Checks a manifest (`docs/extensions.md`, "What an extension is"). Every
 * problem is reported, not only the first.
 */
export function validateManifest(value: unknown): ManifestResult {
  const found = new Findings();
  const read = manifest.read(value, Place.of(""), found);
  if (read !== undefined) for (const rule of RULES) rule(read, found);
  if (read === undefined || found.problems.length > 0)
    return { ok: false, problems: found.problems };
  const { command: declared, ...rest } = read;
  // Not in the manifest: the `ui` part's, else the first's, and there is one.
  const first = rolesOf(read)[0];
  return {
    ok: true,
    manifest: {
      ...rest,
      ...(declared === undefined
        ? {}
        : { command: { ...declared, part: declared.part ?? first! } }),
    },
    unread: found.unread,
  };
}

/** `manifest.json`'s text, as `validateManifest` takes it. */
export function parseManifest(text: string): ManifestResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      problems: [
        {
          path: "",
          message: `JSON として読めません: ${failureText(error)}`,
        },
      ],
    };
  }
  return validateManifest(value);
}

/** The problems as one message per line, `path: message`. */
export function describeProblems(problems: readonly ManifestProblem[]): string {
  return problems
    .map((p) =>
      p.path === "" ? `マニフェスト: ${p.message}` : `${p.path}: ${p.message}`,
    )
    .join("\n");
}
