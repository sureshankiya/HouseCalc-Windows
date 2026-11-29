// Adds the housecalc server to Claude Desktop's config with absolute paths, keeping every other entry.
// Run: bun run mcp:install            (then restart Claude Desktop)
//      bun mcp/install-desktop.ts <config.json>   (explicit config file)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function configPath(): string {
  if (process.argv[2]) return process.argv[2];
  if (process.platform === "win32") {
    // Microsoft Store builds of Claude Desktop read a virtualized AppData folder instead of %APPDATA%.
    const pkgs = join(process.env.LOCALAPPDATA ?? "", "Packages");
    const store = existsSync(pkgs) ? readdirSync(pkgs).find((d) => d.startsWith("Claude_")) : undefined;
    if (store) return join(pkgs, store, "LocalCache", "Roaming", "Claude", "claude_desktop_config.json");
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
  return join(homedir(), ".config", "Claude", "claude_desktop_config.json");
}

const file = configPath();
let config: { mcpServers?: Record<string, unknown> } = {};
if (existsSync(file)) {
  const text = readFileSync(file, "utf8");
  try {
    config = text.trim() ? JSON.parse(text) : {};
  } catch {
    // never overwrite a config we cannot read: the user's other servers would be lost
    console.error(`${file} is not valid JSON — fix or delete it, then run again. Nothing was changed.`);
    process.exit(1);
  }
}
config.mcpServers = {
  ...config.mcpServers,
  housecalc: { command: process.execPath, args: [join(import.meta.dirname, "server.ts")] },
};
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
console.log(`housecalc added to ${file}\nRestart Claude Desktop (quit it from the tray icon, then reopen).`);
