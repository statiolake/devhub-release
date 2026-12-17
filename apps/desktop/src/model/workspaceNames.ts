/**
 * A Workspace by what a command line calls it: its id (or four or more of
 * its first characters), its name, its folder, `scratch`, or
 * `orchestrator`. A name spelled as a path (absolute here: `./x`, `../x`
 * and `~/x` are made absolute where they are typed, `expandWorkspacePath`)
 * is only ever a folder, never a name. One reading for every command that takes one
 * (`devhub --tell … --workspace`, `pane`, `term`).
 */

export interface NamedWorkspace {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  /** `local`, or `ssh:<host>`. */
  readonly machine: string;
  readonly scratch: boolean;
  readonly orchestrator?: boolean;
}

/**
 * The one Workspace `name` names among `all`; throws, saying why, when it
 * names none or several. A folder is one on `machine` (the asking command's)
 * when that is known: `/srv/app` typed on a host is not this Mac's.
 */
export function findWorkspace<W extends NamedWorkspace>(
  all: readonly W[],
  name: string,
  machine: string | undefined,
): W {
  if (name === "scratch") {
    const scratch = all.find((workspace) => workspace.scratch);
    if (scratch) return scratch;
  }
  if (name === "orchestrator") {
    const own = all.find((workspace) => workspace.orchestrator === true);
    if (own) return own;
  }
  const trimmed = name.length > 1 ? name.replace(/\/+$/, "") : name;
  const exact = all.filter(
    (workspace) =>
      workspace.id === name ||
      (workspace.root === trimmed &&
        (machine === undefined || workspace.machine === machine)) ||
      workspace.name === name,
  );
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1)
    throw new Error(
      `${JSON.stringify(name)} は ${String(exact.length)} 個のワークスペースに当たります。id で指定してください: ${exact.map((workspace) => workspace.id).join(", ")}。`,
    );
  const prefixed = all.filter(
    (workspace) => name.length >= 4 && workspace.id.startsWith(name),
  );
  if (prefixed.length === 1) return prefixed[0]!;
  // Spelled as a path: it names that folder, which no Workspace has open.
  // (`agent new`, `session list` and `agent resume` take such a folder as it
  // is and never get here; this is a command that acts on an open one.)
  if (trimmed.startsWith("/"))
    throw new Error(
      `${machine === undefined ? "" : `${machine} で `}${trimmed} を開いているワークスペースはありません。これは開いているものに対して働くので、先に開くか (devhub --tell workspace open ${trimmed})、'devhub --tell workspace list' で開いているものを確かめてください。`,
    );
  throw new Error(
    `${JSON.stringify(name)} という開いたワークスペースはありません。ワークスペースの id (か、その先頭 4 文字以上) でも名前でもなく、scratch でも orchestrator でもありません。'devhub --tell workspace list' で確かめてください。フォルダのパス (絶対パス、./x、../x、~/x) も使えますが、${JSON.stringify(name)} はその書き方になっていません。`,
  );
}
