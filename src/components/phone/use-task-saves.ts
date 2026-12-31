"use client";

import { useCallback, useState } from "react";
import { api } from "@/lib/client-api";
import { OrderedSaves } from "@/lib/ordered-saves";
import { taskKey } from "@/lib/phone-tasks";

export function useTaskSaves() {
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [saves] = useState(() => new OrderedSaves<boolean>());

  const save = useCallback(
    async (meetingId: string, taskId: string, value: boolean): Promise<"saved" | "replaced"> => {
      const key = taskKey(meetingId, taskId);
      setChanged((current) => new Map(current).set(key, value));
      const outcome = await saves.save(key, value, () => api(`/api/meetings/${meetingId}/tasks/${taskId}`, { method: "PUT", body: { done: value } }));
      if (outcome.kind !== "failed") return outcome.kind;
      setChanged((current) => {
        const next = new Map(current);
        if (outcome.lastSaved === undefined) next.delete(key);
        else next.set(key, outcome.lastSaved);
        return next;
      });
      throw outcome.error;
    },
    [saves],
  );

  return { changed, save };
}
