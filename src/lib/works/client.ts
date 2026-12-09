import type { Session } from "@/lib/experiments/building-integration/reader";
import { WorkspaceRequestError } from "@/lib/workspace/record-read";
import type { WorksSnapshot } from "./types";

export type WorksClientCommand = {
  buildingId: string;
  accessRevision: string;
  requestId: string;
  action: "progress" | "undo" | "add";
  taskId?: string;
  expectedRevision?: number;
  progressPercent?: 0 | 25 | 50 | 75 | 100;
  eventId?: string;
  title?: string;
  requiredForBc?: boolean;
  locationIds?: string[];
};

export type WorksClientResult = {
  ok: true;
  snapshot: WorksSnapshot;
  eventId?: string;
  created?: number;
  skipped?: number;
};

export class WorksRequestError extends WorkspaceRequestError {
  constructor(message: string, status: number, public snapshot?: WorksSnapshot) {
    super(message, status);
  }
}

async function response<T>(result: Response): Promise<T> {
  const value = await result.json().catch(() => ({ error: "The server could not confirm this request. Please retry." }));
  if (!result.ok) {
    if ([401, 403].includes(result.status) && typeof window !== "undefined") {
      window.dispatchEvent(new Event("workspace-access-invalid"));
    }
    throw new WorksRequestError(value.error || "Works is unavailable. Please retry.", result.status, value.snapshot);
  }
  return value as T;
}

export async function readWorks(session: Session, buildingId: string, accessRevision: string, signal?: AbortSignal): Promise<WorksSnapshot> {
  return response<WorksSnapshot>(await fetch("/workspace/works?" + new URLSearchParams({ building: buildingId }), {
    headers: { Authorization: "Bearer " + session.access_token, "X-Workspace-Access-Revision": accessRevision },
    cache: "no-store", redirect: "error", signal,
  }));
}

export async function changeWorks(session: Session, command: WorksClientCommand, signal?: AbortSignal): Promise<WorksClientResult> {
  return response<WorksClientResult>(await fetch("/workspace/works", {
    method: "POST",
    headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json", "X-Workspace-Access-Revision": command.accessRevision },
    body: JSON.stringify(command), cache: "no-store", redirect: "error", signal,
  }));
}
