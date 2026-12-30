export function readyWhen(drawn: () => boolean): void {
  if (drawn()) document.body.dataset["ready"] = "1";
  else
    setTimeout(() => {
      readyWhen(drawn);
    }, 20);
}
