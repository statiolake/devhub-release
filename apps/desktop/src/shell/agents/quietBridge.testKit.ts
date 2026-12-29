/**
 * What the board listens to of main, with nothing told: the part of
 * `window.devhub` a test of the board stands in. No projection comes either,
 * so what reads it (a key's name) has none.
 */
const quiet = () => () => undefined;

export const QUIET = {
  onSnapshot: quiet,
  onDraftElsewhere: quiet,
  onDraftPictures: quiet,
  onOpenOrchestratorRequest: quiet,
  onOpenOrchestratorMemory: quiet,
};
