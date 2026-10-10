#!/usr/bin/env node
/**
 * Manage the local production server without terminating arbitrary port owners.
 * The worker imports Nitro in-process and exposes a private loopback control
 * endpoint. Stop requires matching the random token, pid and workspace; a stale
 * pid file can never result in signalling a recycled, unrelated process.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { projectRoot } from "./with-app-env.mjs";

const ROOT = projectRoot();
const RUNTIME_DIR = join(ROOT, ".local");
const STATE_FILE = join(RUNTIME_DIR, "server.json");
const LOG_FILE = join(RUNTIME_DIR, "server.log");
const ENTRY = join(ROOT, ".output/server/index.mjs");
const SELF = join(ROOT, "scripts/local-server.mjs");
const HOST = "127.0.0.1";
const PORT = Number(process.env.LOCAL_PORT || 8080);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readState() {
  try {
    const state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (state.root !== ROOT || !Number.isInteger(state.pid) || state.pid < 2 ||
        !Number.isInteger(state.controlPort) || state.controlPort < 1 || state.controlPort > 65535 ||
        !Number.isInteger(state.port) || state.port < 1 || state.port > 65535 ||
        typeof state.token !== "string" || state.token.length < 32) return null;
    return state;
  } catch { return null; }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

async function control(state, action = "status") {
  try {
    const response = await fetch(`http://${HOST}:${state.controlPort}/${action}`, {
      method: action === "stop" ? "POST" : "GET",
      headers: { authorization: `Bearer ${state.token}` },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;
    const result = await response.json();
    return result.pid === state.pid && result.root === ROOT && result.token === state.token ? result : null;
  } catch { return null; }
}

function clearOwnState(token) {
  if (readState()?.token === token) rmSync(STATE_FILE, { force: true });
}

async function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = createTcpServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, HOST, () => probe.close(() => resolve(true)));
  });
}

async function healthy(port) {
  try {
    const response = await fetch(`http://${HOST}:${port}/`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch { return false; }
}

function openBrowser(port) {
  const url = `http://${HOST}:${port}/`;
  // This fixed URL contains no user-controlled shell syntax.
  const [command, args] = process.platform === "win32"
    ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => console.log(`[local-server] Open ${url} in your browser.`));
  child.unref();
}

async function stop() {
  const state = readState();
  if (!state) {
    console.log("[local-server] No managed local server is recorded.");
    return;
  }
  if (!(await control(state))) {
    if (!isAlive(state.pid)) {
      clearOwnState(state.token);
      console.log("[local-server] Removed an expired server record.");
      return;
    }
    throw new Error("Recorded process did not prove ownership. No process was terminated.");
  }
  if (!(await control(state, "stop"))) throw new Error("The managed server did not acknowledge shutdown.");
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (!isAlive(state.pid)) {
      clearOwnState(state.token);
      console.log("[local-server] Stopped.");
      return;
    }
    await pause(100);
  }
  throw new Error("The managed server acknowledged shutdown but has not exited.");
}

async function start(shouldOpen) {
  const previous = readState();
  if (previous && await control(previous)) {
    if (!(await healthy(previous.port))) throw new Error(`The managed server is running but unhealthy. See ${LOG_FILE}`);
    console.log(`[local-server] Already running at http://${HOST}:${previous.port}/`);
    if (shouldOpen) openBrowser(previous.port);
    return;
  }
  if (previous && isAlive(previous.pid)) throw new Error("An unverified server record exists. No process was changed.");
  if (!existsSync(ENTRY)) throw new Error("Local build is missing. Run npm run local:build first.");
  if (!(await portIsFree(PORT))) throw new Error(`Port ${PORT} is already in use. Its owner was left running.`);
  mkdirSync(RUNTIME_DIR, { recursive: true });
  const token = randomUUID();
  const log = openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, [SELF, "_serve"], {
    cwd: ROOT,
    env: { ...process.env, LOCAL_SERVER_TOKEN: token, LOCAL_PORT: String(PORT) },
    detached: true,
    windowsHide: true,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  let failure = null;
  child.on("error", (error) => { failure = error.message; });
  child.on("exit", (code) => { failure = `Server exited with code ${code}.`; });
  child.unref();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (failure) throw new Error(`${failure} See ${LOG_FILE}`);
    const state = readState();
    if (state?.token === token && await control(state) && await healthy(PORT)) {
      console.log(`[local-server] Running at http://${HOST}:${PORT}/ (pid ${state.pid})`);
      if (shouldOpen) openBrowser(PORT);
      return;
    }
    await pause(200);
  }
  const state = readState();
  if (state?.token === token) await control(state, "stop");
  throw new Error(`Server did not become healthy. See ${LOG_FILE}`);
}

async function serve() {
  const token = process.env.LOCAL_SERVER_TOKEN;
  if (!token || token.length < 32) throw new Error("Private server worker requires a launch token.");
  process.env.NITRO_HOST = HOST;
  process.env.NITRO_PORT = String(PORT);
  process.env.NODE_ENV = "production";
  // Ignore inherited TLS configuration: local launch is always plain loopback HTTP.
  delete process.env.NITRO_SSL_CERT;
  delete process.env.NITRO_SSL_KEY;
  const controlServer = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end();
      return;
    }
    if (!((request.url === "/status" && request.method === "GET") ||
          (request.url === "/stop" && request.method === "POST"))) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ pid: process.pid, root: ROOT, token }));
    if (request.url === "/stop") {
      setTimeout(() => process.exit(0), 100);
    }
  });
  await new Promise((resolve, reject) => {
    controlServer.once("error", reject);
    controlServer.listen(0, HOST, resolve);
  });
  const state = { pid: process.pid, root: ROOT, token, port: PORT, controlPort: controlServer.address().port };
  writeFileSync(STATE_FILE, JSON.stringify(state), { mode: 0o600 });
  process.on("exit", () => clearOwnState(token));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  await import(pathToFileURL(ENTRY).href);
  // Unsupervised or failed starts must not leave a control-only worker behind.
  const readyDeadline = Date.now() + 30000;
  while (Date.now() < readyDeadline) {
    if (await healthy(PORT)) return;
    await pause(250);
  }
  throw new Error("Production server did not become healthy within 30 seconds.");
}

try {
  if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error("LOCAL_PORT must be an integer from 1024 to 65535.");
  const [action = "start", ...options] = process.argv.slice(2);
  if (options.some((option) => option !== "--open")) throw new Error("Unknown option.");
  if (action === "_serve") await serve();
  else if (action === "start") await start(options.includes("--open"));
  else if (action === "stop") await stop();
  else if (action === "restart") { await stop(); await start(options.includes("--open")); }
  else if (action === "status") {
    const state = readState();
    console.log(state && await control(state)
      ? `[local-server] Running at http://${HOST}:${state.port}/`
      : "[local-server] Not running.");
  } else throw new Error("Usage: node scripts/local-server.mjs start|stop|restart|status [--open]");
} catch (error) {
  console.error(`[local-server] ${error.message}`);
  process.exitCode = 1;
  if (process.argv[2] === "_serve") process.exit(1);
}
