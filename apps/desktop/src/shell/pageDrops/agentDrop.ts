/**
 * How an Agent's page takes files, and the Orchestrator's
 * (`docs/page-drops.md`, "Each page, with files").
 */

import type { WorkspaceId } from "../../model/ids";
import type { ShellBridge } from "../../ipc/contract";
import { isPictureType } from "../../model/pictures";
import {
  takingInput,
  insertFiles,
  insertPaths,
  type FilesDrag,
  type FilesDropped,
  type Taking,
} from "./registry";
import { baseName } from "../../model/pathNames";

export interface AgentDropPorts {
  readonly workspaceId: WorkspaceId | undefined;
  readonly bridge: Pick<ShellBridge, "placeDroppedFiles">;
}

export function agentFiles(
  ports: AgentDropPorts,
): Taking<FilesDrag, FilesDropped> {
  return {
    over: insertFiles.over,
    take: async (drop) => {
      const paths = drop.entries.map((one) => one.path);
      if (drop.source === "tree") {
        insertPaths(drop, paths);
        return;
      }
      const found = takingInput(drop);
      const files = drop.entries.flatMap((one) =>
        one.file === undefined ? [] : [one.file],
      );
      const pictures =
        files.length === drop.entries.length &&
        files.every((file) => isPictureType(file.type));
      const attach = found.input.attach;
      const placed = await ports.bridge.placeDroppedFiles(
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
                `${baseName(one.from ?? "")} → ${baseName(one.path)}（同じ名前がありました）`,
            ),
          ];
          if (placed.failed.length > 0)
            drop.say({
              level: "error",
              summary: `${placed.done.length === 0 ? "" : `${String(placed.failed.length)} 個は`}ワークツリーにコピーできませんでした`,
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
