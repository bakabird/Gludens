import { createInterface } from "node:readline";
import { discoverAuthStorage, ModelRegistry, Settings } from "@oh-my-pi/pi-coding-agent";
import { runTerminalOAuthLogin } from "@oh-my-pi/pi-coding-agent/cli/oauth-terminal";
import { ModelsConfigFile } from "@oh-my-pi/pi-coding-agent/config/models-config";
import { getOAuthProviders, streamSimple, type AuthStorage } from "@oh-my-pi/pi-ai";
import { authPolicyFor } from "@oh-my-pi/pi-catalog/compat/auth";
import { listAvailableOmpModels, ompSettingsOverrides, resolveOmpImageModel } from "./models.ts";
import { imageProbe, type SetupCatalog } from "./setup.ts";

async function catalogFor(auth: AuthStorage, registry: ModelRegistry): Promise<SetupCatalog> {
  // No provider refresh or model invocation during setup discovery. Do not
  // offer a built-in name if a user override could route it to another host.
  const config = ModelsConfigFile.tryLoad();
  if (config.status === "error") throw new Error("无法解析 OMP 模型设置。");
  const overridden = new Set(Object.keys(config.value?.providers ?? {}));
  const catalog = await listAvailableOmpModels({ home: process.env.LUDENS_HOME, modelRegistry: registry });
  const ids = catalog.providers.map(p => p.id).filter(id => {
    const policy = authPolicyFor(id);
    return policy && !policy.disabled && !overridden.has(id) && !auth.keys.keyless(id);
  });
  const accounts = getOAuthProviders().filter(p => {
    const kind = authPolicyFor(p.id)?.login?.kind;
    return p.available && ids.includes(p.id) && (!p.storeCredentialsAs || p.storeCredentialsAs === p.id)
      && (kind === "oauth-code" || kind === "device-code");
  }).map(p => p.id);
  const keys = ids.filter(id =>
    !auth.credentials.has(id) && (["openai", "anthropic", "google", "openrouter"].includes(id)
      || authPolicyFor(id)?.login?.kind === "api-key"));
  const models = catalog.models.filter(m => m.authenticated && ids.includes(m.provider)
    && registry.hasConcreteAuth(m.provider)).map(m => m.fullId);
  return { models, accounts, keys };
}

async function testModel(registry: ModelRegistry, selector: string) {
  const model = resolveOmpImageModel(registry, selector);
  // These transports bypass the SDK's fetch hook and its single-request guard.
  if (model.api === "bedrock-converse-stream" || model.api === "cursor-agent") throw new Error("不支持单次测试。");
  const auth = await registry.getApiKeyAndHeaders(model);
  if (!auth.ok) throw new Error("无法使用模型凭据。");
  const { context, options } = imageProbe(fetch);
  const stream = streamSimple({ ...model, preferWebsockets: false }, context, {
    ...options, apiKey: auth.apiKey, headers: auth.headers,
  });
  const result = await stream.result();
  if (result.stopReason !== "stop" || !result.content.some(p => p.type === "text" && p.text.trim())) {
    throw new Error("模型未正常响应。");
  }
}

async function main(action: string, name: string) {
  const settings = Settings.isolated(ompSettingsOverrides({}));
  const auth = await discoverAuthStorage(undefined, { settings });
  try {
    const registry = new ModelRegistry(auth, undefined, { settings, ignoreLocalModelConfig: true });
    const catalog = await catalogFor(auth, registry);
    if (action === "catalog") {
      await Bun.write(Bun.stdout, JSON.stringify(catalog));
    } else if (action === "login" && catalog.accounts.includes(name)) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        if (!await runTerminalOAuthLogin(rl, auth, name, { openBrowser: true })) throw new Error("登录未完成。");
      } finally {
        rl.close();
      }
    } else if (action === "key" && catalog.keys.includes(name)) {
      const key = (await Bun.stdin.text()).trim();
      // OMP interprets !... as a shell command. The wizard accepts literal keys only.
      if (!key || key.startsWith("!") || /[\x00-\x1f\x7f]/.test(key)) throw new Error("无效的密钥。");
      // Some OMP login rules validate API keys by generating a completion.
      // Save through OMP directly so only the explicit test can spend tokens.
      await auth.credentials.upsert(name, { type: "api_key", key, source: "login" });
    } else if (action === "test" && catalog.models.includes(name)) {
      await testModel(registry, name);
    } else {
      throw new Error("无效的服务商或模型。");
    }
  } finally {
    auth.close();
  }
}

if (import.meta.main) {
  main(process.argv[2], process.argv[3]).then(() => process.exit(0), () => process.exit(1));
}
