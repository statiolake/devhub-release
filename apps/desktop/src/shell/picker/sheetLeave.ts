/**
 * Leaving a sheet whose question was answered.
 *
 * Before an answer, leaving is the question's own (`Picker`'s `onCancel`): one
 * step back, or out. After it there is nothing to go back to, and what was
 * asked for goes on (`main/shell/sheetActs.ts`): the sheet goes. So this is the
 * sheet's place to give and not each question's: `PickerApp.tsx` provides it
 * for every sheet it draws, and a picker drawn elsewhere has none.
 */

import { createContext } from "react";

export const SheetLeave = createContext<(() => void) | undefined>(undefined);
