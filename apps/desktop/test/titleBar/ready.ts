/** Says the page is drawn (`harness/page.mjs`) once `drawn` holds of it. */
export function readyWhen(drawn: () => boolean): void {
  if (drawn()) document.body.dataset["ready"] = "1";
  else
    setTimeout(() => {
      readyWhen(drawn);
    }, 20);
}
