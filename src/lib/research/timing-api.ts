import { createServerFn } from "@tanstack/react-start";
import { timingStatus, timingJournal } from "./timing-view.server";

export const fetchTiming = createServerFn({method:"POST"}).handler(()=>timingStatus());
export const fetchTimingJournal = createServerFn({method:"POST"}).handler(()=>timingJournal());
