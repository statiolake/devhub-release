import { displayKeys } from "../../../model/keyNotation";

/** A button's tooltip: its label and the key that does the same; none where it has no key. */
export function actionTitle(action: {
  readonly label: string;
  readonly key?: string;
}): string | undefined {
  return action.key === undefined
    ? undefined
    : `${action.label}（${displayKeys(action.key)}）`;
}
