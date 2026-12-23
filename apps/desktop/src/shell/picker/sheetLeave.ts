/**
 * Leaving a sheet whose question was answered.
 *
 * Before an answer, leaving is the question's own (`Picker`'s `onCancel`): one
 * step back, or out. After it there is nothing to go back to: what was asked
 * for is under way, and leaving stops none of it. The sheet goes, and main
 * says how it ended (`main/shell/sheetActs.ts`). So this is the sheet's place
 * to give and not each question's: `PickerApp.tsx` provides it for every sheet
 * it draws, and a picker drawn elsewhere has none.
 */

import { createContext } from "react";

export const SheetLeave = createContext<(() => void) | undefined>(undefined);
