import { createServerFn } from "@tanstack/react-start";
import { calibrationStatus, calibrationJournal } from "./calibration-view.server";

export const fetchCalibration = createServerFn({ method: "POST" }).handler(() => calibrationStatus());
export const fetchCalibrationJournal = createServerFn({ method: "POST" }).handler(() => calibrationJournal());
