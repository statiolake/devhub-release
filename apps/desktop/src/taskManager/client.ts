import type { TaskManagerApi } from "../ipc/taskManager";

declare global {
  interface Window {
    readonly devhubTaskManager?: TaskManagerApi;
  }
}

/** Everything the window is for, as the preload built it. */
export function createTaskManagerClient(): TaskManagerApi {
  const api = window.devhubTaskManager;
  if (!api) {
    throw new Error(
      "the Task Manager page was loaded without its preload: window.devhubTaskManager is missing",
    );
  }
  return api;
}
