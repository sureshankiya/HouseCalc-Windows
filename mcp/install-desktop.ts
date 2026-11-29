// Adds the housecalc server to Claude Desktop's config with absolute paths, keeping every other entry.
// Run: bun run mcp:install            (then restart Claude Desktop)
//      bun mcp/install-desktop.ts <config.json>   (explicit config file)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CONFIG = "claude_desktop_config.json";
const subdirs = (dir: string, prefix: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((d) => d.toLowerCase().startsWith(prefix))
        .map((d) => join(dir, d))
    : [];

function configDirs(): string[] {
  if (process.platform === "darwin") return [join(homedir(), "Library", "Application Support", "Claude")];
  if (process.platform !== "win32") return [join(homedir(), ".config", "Claude")];
  const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  const roaming = join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Claude");
  // Desktop builds differ: Local\Claude-Data\claude_<id> (seen on Win 11), the Store package's virtual AppData, or %APPDATA%\Claude.
  const candidates = [
    ...subdirs(join(local, "Claude-Data"), "claude"),
    ...subdirs(join(local, "Packages"), "claude_").map((p) => join(p, "LocalCache", "Roaming", "Claude")),
    roaming,
  ].filter((d) => existsSync(d));
  // The folder the app really uses holds developer_settings.json; if none has it, write to every candidate.
  const live = candidates.filter((d) => existsSync(join(d, "developer_settings.json")));
  return live.length ? live : candidates.length ? candidates : [roaming];
}

const files = process.argv[2] ? [process.argv[2]] : configDirs().map((d) => join(d, CONFIG));
const entry = { command: process.execPath, args: [join(import.meta.dirname, "server.ts")] };
let failed = false;
for (const file of files) {
  let config: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8").replace(/^﻿/, "");
    try {
      config = text.trim() ? JSON.parse(text) : {};
    } catch {
      // never overwrite a config we cannot read: the user's other servers would be lost
      console.error(`${file} is not valid JSON — fix or delete it, then run again. It was not changed.`);
      failed = true;
      continue;
    }
  }
  config.mcpServers = { ...config.mcpServers, housecalc: entry };
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  console.log(`housecalc added to ${file}`);
}
console.log("Restart Claude Desktop (quit it from the tray icon, then reopen).");
if (failed) process.exit(1);
