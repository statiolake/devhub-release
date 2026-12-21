/**
 * How an Agent's page — and the Orchestrator's, whose tasks' composers are
 * the conversation's box — takes a drop (`docs/page-drops.md`): into its
 * input (its terminal, or its conversation's composer), as every page does; but
 * files from the OS are asked about first (`placeDroppedFiles`): their paths
 * as they are, or copied into the Workspace's folder and the copies' paths,
 * or — in a composer, when every file is a picture it can send — attached.
 * Rows of the file tree are the Workspace's already: their paths go in as
 * they are, unasked.
 */

import type { DropPlacementWire } from "../../ipc/contract";
import { SENDABLE_IMAGE_TYPES } from "../../model/conversation";
import {
  DropRefusal,
  inputOf,
  insertDrop,
  insertPaths,
  type PageDrop,
} from "./registry";

export interface AgentDropPorts {
  /**
   * The page's Workspace: where a copy goes, unless the input names its
   * own (`DropInput.workspaceId`). None: the copy is offered, saying why
   * it cannot be made.
   */
  readonly workspaceId: string | undefined;
  /** `ShellBridge.placeDroppedFiles`. */
  place(
    workspaceId: string | undefined,
    paths: readonly string[],
    canAttach: boolean,
  ): Promise<DropPlacementWire>;
}

function baseName(path: string): string {
  return path.replace(/\/+$/u, "").split("/").pop() ?? path;
}

export function agentDrop(ports: AgentDropPorts): PageDrop {
  return {
    over: insertDrop.over,
    take: async (drop) => {
      const paths = drop.entries.map((one) => one.path);
      if (drop.source === "tree") {
        insertPaths(drop, paths);
        return;
      }
      const found = inputOf(drop);
      if (found === undefined)
        throw new DropRefusal("このページにはパスを入れる入力欄がありません");
      const files = drop.entries.flatMap((one) =>
        one.file === undefined ? [] : [one.file],
      );
      const pictures =
        files.length === drop.entries.length &&
        files.every((file) =>
          (SENDABLE_IMAGE_TYPES as readonly string[]).includes(file.type),
        );
      const attach = found.input.attach;
      const placed = await ports.place(
        found.input.workspaceId ?? ports.workspaceId,
        paths,
        attach !== undefined && pictures,
      );
      switch (placed.kind) {
        case "cancelled":
          return;
        case "as-is":
          insertPaths(drop, paths);
          return;
        case "attach":
          if (attach === undefined)
            throw new Error("pictures were attached where none can be");
          attach(files);
          return;
        case "copied": {
          const renamed = placed.done.filter(
            (one) =>
              one.from !== undefined &&
              baseName(one.from) !== baseName(one.path),
          );
          const lines = [
            ...placed.failed.map(
              (one) => `${baseName(one.path)}: ${one.reason}`,
            ),
            ...renamed.map(
              (one) =>
                `${baseName(one.from ?? "")} → ${baseName(one.path)} (同じ名前がありました)`,
            ),
          ];
          if (placed.failed.length > 0)
            drop.say({
              level: "error",
              summary:
                placed.done.length === 0
                  ? "ワークツリーにコピーできませんでした"
                  : `${String(placed.failed.length)} 個はワークツリーにコピーできませんでした`,
              detail: lines.join("\n"),
            });
          else if (renamed.length > 0)
            drop.say({
              level: "info",
              summary:
                "同じ名前のファイルがあったため、別の名前でコピーしました",
              detail: lines.join("\n"),
            });
          if (placed.done.length > 0)
            insertPaths(
              drop,
              placed.done.map((one) => one.path),
            );
          return;
        }
      }
    },
  };
}
