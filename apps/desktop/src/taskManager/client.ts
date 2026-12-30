import { preloaded } from "../shell/bridge";
import type { TaskManagerApi } from "../ipc/taskManager";

declare global {
  interface Window {
    readonly devhubTaskManager?: TaskManagerApi;
  }
}

export function createTaskManagerClient(): TaskManagerApi {
  return preloaded(
    window.devhubTaskManager,
    "the Task Manager page",
    "devhubTaskManager",
  );
}
