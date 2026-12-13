import { createServerFn } from "@tanstack/react-start";
import { hasLocalArchive, readArchive } from "./forecast-archive.server";
import { captureUniverse, isCapturing } from "./prediction.server";

export const fetchArchive = createServerFn({ method: "POST" })
  .validator((data: { refresh: boolean }) => data?.refresh === true)
  .handler(async ({ data }) => {
    const local = hasLocalArchive();
    const saved = local && data ? await captureUniverse() : 0;
    return { local, saved, capturing: local && isCapturing(), entries: readArchive() };
  });
