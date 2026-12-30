/** To the style and to what reads the page. */
export const busyMarks = (busy: boolean) => ({
  "data-busy": busy ? "" : undefined,
  "aria-busy": busy || undefined,
});
