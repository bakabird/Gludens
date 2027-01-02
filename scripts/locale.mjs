import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Setup runs before dependency installation. Keep this file standalone and
// independent of the desktop and web daemons' distinct LUDENS_HOME values.
export function readLocale(home = homedir()) {
  try {
    const value = readFileSync(join(home, ".gludens", "locale"), "utf8").trim();
    return value === "zh" || value === "en" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeLocale(value, home = homedir()) {
  if (value !== "en" && value !== "zh") throw new TypeError("Unsupported language");
  const dir = join(home, ".gludens");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, "locale-" + randomUUID());
  try {
    writeFileSync(temp, value + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, join(dir, "locale"));
  } finally {
    rmSync(temp, { force: true });
  }
}
