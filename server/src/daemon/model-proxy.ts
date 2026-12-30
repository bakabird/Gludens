import { execFile } from "node:child_process";
import { isIPv6 } from "node:net";
import { promisify } from "node:util";

async function systemProxySettings(): Promise<string> {
  if (process.platform !== "darwin") return "";
  try {
    const { stdout } = await promisify(execFile)("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8", timeout: 1500,
    });
    return stdout;
  } catch {
    return "";
  }
}

// Host jobs are long-lived, so read current settings for each new host rather
// than caching them for the entire desktop daemon lifetime.
export async function resolveModelProxyEnv(
  env: NodeJS.ProcessEnv = process.env,
  readSystem = systemProxySettings,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY"]) {
    const value = env[key]?.trim() || env[key.toLowerCase()]?.trim();
    if (value) result[key] = value;
  }
  const exclusions = new Set((env.NO_PROXY || env.no_proxy || "").split(/[,\s]+/).filter(Boolean));
  if (!result.HTTP_PROXY && !result.HTTPS_PROXY) {
    const raw = await readSystem();
    const settings = new Map<string, string>();
    for (const [, key, value] of raw.matchAll(/^\s*(HTTPS?(?:Enable|Proxy|Port)) : (\S+)\s*$/gm)) {
      settings.set(key, value);
    }
    for (const protocol of ["HTTP", "HTTPS"]) {
      if (settings.get(protocol + "Enable") !== "1") continue;
      const host = settings.get(protocol + "Proxy");
      const port = Number(settings.get(protocol + "Port"));
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535) continue;
      const address = isIPv6(host) ? `[${host}]` : host;
      if (!isIPv6(host) && !/^[a-zA-Z0-9_.-]+$/.test(host)) continue;
      // macOS HTTPSProxy means an HTTP CONNECT proxy for HTTPS destinations.
      result[protocol + "_PROXY"] = `http://${address}:${port}`;
    }
    const exceptions = raw.match(/ExceptionsList : <array> \{([^}]*)\}/)?.[1] ?? "";
    for (const [, host] of exceptions.matchAll(/^\s*\d+ : (\S+)/gm)) {
      exclusions.add(host.replace(/^\*\./, "."));
    }
  }
  if (result.HTTP_PROXY || result.HTTPS_PROXY || exclusions.size) {
    for (const local of ["localhost", "127.0.0.1", "::1", "[::1]"]) exclusions.add(local);
    result.NO_PROXY = [...exclusions].join(",");
  }
  return result;
}
