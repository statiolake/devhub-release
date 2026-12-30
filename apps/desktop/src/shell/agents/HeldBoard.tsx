/**
 * The one view drawn again with every snapshot, as the board reads the whole of
 * it (`OrchestratorScreen.tsx`); it is drawn only on the Orchestrator's row.
 */

import { useModel } from "../model/documentModel";
import { OrchestratorBoard } from "./OrchestratorScreen";

export function HeldBoard({ shown = true }: { readonly shown?: boolean }) {
  const snapshot = useModel(["snapshot"], (model) => model.snapshot);
  if (snapshot === undefined) return null;
  return <OrchestratorBoard snapshot={snapshot} shown={shown} />;
}
