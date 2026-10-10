#!/usr/bin/env node
/** Produce a standalone Node build without changing the Vercel default. */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { projectRoot, exitStatusFromChild } from "./with-app-env.mjs";

const child = spawn(process.execPath, [join(projectRoot(), "scripts/with-app-env.mjs"), "vite", "build"], {
  cwd: projectRoot(),
  env: { ...process.env, NITRO_PRESET: "node-server" },
  stdio: "inherit",
  windowsHide: true,
});
child.on("error", (error) => {
  console.error(`[local-build] ${error.message}`);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = exitStatusFromChild(code, signal);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
