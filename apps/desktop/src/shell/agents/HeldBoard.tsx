/**
 * The Orchestrator's board, drawn from the document's Model: the board reads
 * the whole snapshot (`OrchestratorScreen.tsx`), so this is the one view
 * that is drawn again with every snapshot, and it is drawn only on the
 * Orchestrator's row.
 */

import { useModel } from "../model/documentModel";
import { OrchestratorBoard } from "./OrchestratorScreen";

export function HeldBoard({ shown = true }: { readonly shown?: boolean }) {
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  if (snapshot === undefined) return null;
  return <OrchestratorBoard snapshot={snapshot} shown={shown} />;
}
