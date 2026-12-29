/** A whole one of what `model/elicitationForm.ts` declares, for the tests that make them. */

import type { FormField } from "./elicitationForm.js";

/** A whole `FormField`: a test names what its case is about. */
export const aFormField = (
  over: Pick<FormField, "input"> & Partial<FormField>,
): FormField => ({
  key: "list",
  label: "List",
  description: undefined,
  required: true,
  ...over,
});
