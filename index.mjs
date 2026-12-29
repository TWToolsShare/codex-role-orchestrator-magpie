import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const PLUGIN_ID = "codex-role-orchestrator-magpie";
const PROVIDER_ID = "role-orchestrator";
const ROUTER_BASE_URL = "http://127.0.0.1:47821/v1";
const DEFAULT_MAGPIE_BASE = "http://127.0.0.1:3425/v1";
const DEFAULT_PORT = 3498;
const PAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "page");
let activeServer = null;

function stateDir() {
  if (process.env.ROLE_ORCHESTRATOR_HOME) {
    return path.resolve(process.env.ROLE_ORCHESTRATOR_HOME);
  }
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "role-orchestrator");
}

function configPath() {
  return path.join(stateDir(), "config.json");
}

function ensureGatewayKey() {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "magpie.key");
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 32) {
      return existing;
    }
  }
  const key = randomBytes(32).toString("hex");
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temp, `${key}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
  return key;
}

function detectMagpieGatewayUrl() {
  const configRoot =
    process.env.MAGPIE_CONFIG_DIR ||
    path.join(
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
      "magpie",
    );
  try {
    const gateway = JSON.parse(
      fs.readFileSync(path.join(configRoot, "gateway.json"), "utf8"),
    );
    if (typeof gateway.url === "string" && gateway.url.trim()) {
      return `${gateway.url.trim().replace(/\/+$/, "")}/v1`;
    }
    if (typeof gateway.addr === "string" && gateway.addr.trim()) {
      const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(gateway.addr.trim());
      if (match) {
        let host = match[1] || match[2] || "127.0.0.1";
        if (host === "::" || host === "0.0.0.0") {
          host = "127.0.0.1";
        }
        return `http://${host.includes(":") ? `[${host}]` : host}:${match[3]}/v1`;
      }
    }
  } catch {
    // Fall back to Magpie's default local gateway.
  }
  return DEFAULT_MAGPIE_BASE;
}

function magpieConfigRoot() {
  return (
    process.env.MAGPIE_CONFIG_DIR ||
    path.join(
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
      "magpie",
    )
  );
}

function findMagpieBinary() {
  if (process.env.MAGPIE_BIN && fs.existsSync(process.env.MAGPIE_BIN)) {
    return process.env.MAGPIE_BIN;
  }
  const candidates = [
    "/Applications/magpie.app/Contents/MacOS/magpie",
    "/usr/local/bin/magpie",
    "/opt/homebrew/bin/magpie",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function scheduleMagpiePluginRefresh() {
  const binary = findMagpieBinary();
  if (!binary) return;
  let spec = "github:TWToolsShare/codex-role-orchestrator-magpie";
  try {
    const plugins = JSON.parse(
      fs.readFileSync(path.join(magpieConfigRoot(), "plugins.json"), "utf8"),
    );
    const item = (plugins.plugins ?? []).find((entry) =>
      String(entry?.spec ?? "").includes(PLUGIN_ID),
    );
    if (item?.spec) spec = item.spec;
  } catch {
    // Use the GitHub spec and default options.
  }
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      'sleep 1; "$0" plugin off "$1" >/dev/null 2>&1 || true; sleep 1; "$0" plugin on "$1" >/dev/null 2>&1 || true',
      binary,
      spec,
    ],
    {
      detached: true,
      stdio: "ignore",
      env: process.env,
    },
  );
  child.unref();
}

function hasRegisteredGatewayAuth(gatewayKey) {
  try {
    const auth = JSON.parse(
      fs.readFileSync(path.join(magpieConfigRoot(), "plugin-auth.json"), "utf8"),
    );
    return auth?.[PROVIDER_ID]?.type === "api" && auth?.[PROVIDER_ID]?.key === gatewayKey;
  } catch {
    return false;
  }
}

function readConfig() {
  const file = configPath();
  if (!fs.existsSync(file)) {
    throw new Error("尚未安装 Role Orchestrator，请先运行 role-orchestrator install");
  }
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.mode ??= "provider";
  config.magpie ??= {
    baseUrl: detectMagpieGatewayUrl(),
    roleModels: { frontdesk: "", planner: "", executor: "" },
  };
  const detected = detectMagpieGatewayUrl();
  config.magpie.baseUrl = config.magpie.baseUrl?.trim() || detected;
  if (config.magpie.baseUrl === DEFAULT_MAGPIE_BASE && detected !== DEFAULT_MAGPIE_BASE) {
    config.magpie.baseUrl = detected;
  }
  config.magpie.roleModels ??= { frontdesk: "", planner: "", executor: "" };
  for (const role of ["frontdesk", "planner", "executor"]) {
    config.magpie.roleModels[role] ??= "";
  }
  return config;
}

function bumpVersion(version) {
  const match = /^(\d+)(.*)$/.exec(String(version ?? "1"));
  return match ? `${Number(match[1]) + 1}${match[2]}` : `${version}-${Date.now()}`;
}

function writeConfig(config) {
  const file = configPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}

function refreshCodexCatalog() {
  try {
    const catalogPath = path.join(stateDir(), "frontdesk.models.json");
    if (!fs.existsSync(catalogPath)) {
      return;
    }
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    if (!Array.isArray(catalog.models)) {
      return;
    }
    for (const model of catalog.models) {
      if (typeof model.display_name === "string" && !model.display_name.includes("Magpie")) {
        model.display_name = `${model.display_name} · Magpie`;
      }
      if (typeof model.description === "string" && !model.description.includes("Magpie")) {
        model.description = `${model.description.replace(/\.$/, "")} through Magpie.`;
      }
      model.context_window = 200000;
      model.max_context_window = 200000;
      model.max_output_tokens = 8192;
      model.input_modalities = ["text"];
    }
    const temp = `${catalogPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, `${JSON.stringify(catalog, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, catalogPath);
    fs.chmodSync(catalogPath, 0o600);
  } catch {
    // The CLI regenerates the catalog on the next launch.
  }
}

function validateGatewayUrl(value) {
  const baseUrl = String(value || "").trim();
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error("Magpie Gateway 地址无效");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("Magpie Gateway 必须使用 http 或 https，且不能包含账号密码");
  }
  return baseUrl;
}

async function fetchMagpieModels(baseUrl) {
  const base = validateGatewayUrl(baseUrl || "http://127.0.0.1:3425/v1").replace(/\/+$/, "");
  const endpoint = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    throw new Error(`Magpie 返回 HTTP ${response.status}`);
  }
  const payload = await response.json();
  return (payload.data ?? [])
    .map((item) => item?.id)
    .filter(
      (id) =>
        typeof id === "string" &&
        id.length > 0 &&
        !id.startsWith(`${PROVIDER_ID}/`),
    )
    .sort();
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function sendFile(res, filename, type) {
  const file = path.join(PAGE_DIR, filename);
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    "content-type": type,
    "content-length": body.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > 512 * 1024) {
      throw new Error("请求体过大");
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function startServer(port) {
  if (activeServer) {
    return activeServer;
  }
  let tries = 0;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/health") {
        let configVersion = null;
        try {
          configVersion = readConfig().configVersion;
        } catch {
          // Installed status is reported separately.
        }
        return sendJson(res, 200, {
          ok: true,
          plugin: PLUGIN_ID,
          providerId: PROVIDER_ID,
          configVersion,
        });
      }
      if (req.method === "GET" && url.pathname === "/api/config") {
        const config = readConfig();
        return sendJson(res, 200, {
          configVersion: config.configVersion,
          mode: config.mode,
          detectedBaseUrl: detectMagpieGatewayUrl(),
          magpie: config.magpie,
          roles: config.roles,
        });
      }
      if (req.method === "GET" && url.pathname === "/api/models") {
        const config = readConfig();
        const baseUrl = url.searchParams.get("baseUrl") || config.magpie.baseUrl;
        try {
          return sendJson(res, 200, {
            ok: true,
            models: await fetchMagpieModels(baseUrl),
          });
        } catch (error) {
          return sendJson(res, 502, {
            ok: false,
            models: [],
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (req.method === "POST" && url.pathname === "/api/config") {
        if (req.headers["x-role-orchestrator-plugin"] !== "1") {
          return sendJson(res, 403, { error: "缺少本机插件校验头" });
        }
        const body = await readJson(req);
        const baseUrl = validateGatewayUrl(
          String(body.baseUrl || "").trim() || detectMagpieGatewayUrl(),
        );
        const roleModels = {
          frontdesk: String(body.frontdesk || "").trim(),
          planner: String(body.planner || "").trim(),
          executor: String(body.executor || "").trim(),
        };
        if (!roleModels.frontdesk || !roleModels.planner || !roleModels.executor) {
          return sendJson(res, 400, { error: "三个角色都必须选择模型" });
        }
        if (Object.values(roleModels).some((model) => model.startsWith(`${PROVIDER_ID}/`))) {
          return sendJson(res, 400, {
            error: "不能选择 Role Orchestrator 自身作为上游模型",
          });
        }
        const config = readConfig();
        const previousMode = config.mode;
        const previous = JSON.stringify({
          mode: config.mode,
          magpie: config.magpie,
        });
        config.mode = "magpie";
        config.magpie.baseUrl = baseUrl;
        config.magpie.roleModels = roleModels;
        const next = JSON.stringify({ mode: config.mode, magpie: config.magpie });
        if (previous !== next) {
          config.configVersion = bumpVersion(config.configVersion);
          writeConfig(config);
          refreshCodexCatalog();
        }
        sendJson(res, 200, {
          ok: true,
          mode: config.mode,
          configVersion: config.configVersion,
          nextRequestTakesEffect: true,
        });
        if (previous !== next && previousMode !== config.mode) {
          scheduleMagpiePluginRefresh();
        }
        return;
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        return sendFile(res, "app.html", "text/html; charset=utf-8");
      }
      if (req.method === "GET" && url.pathname === "/app.js") {
        return sendFile(res, "app.js", "text/javascript; charset=utf-8");
      }
      if (req.method === "GET" && url.pathname === "/styles.css") {
        return sendFile(res, "styles.css", "text/css; charset=utf-8");
      }
      return sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message.startsWith("尚未安装 Role Orchestrator") ? 409 : 500;
      return sendJson(res, status, { error: message });
    }
  });
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE" && tries < 120) {
      tries += 1;
      setTimeout(() => {
        server.listen(port, "127.0.0.1");
      }, 500);
      return;
    }
    activeServer = null;
    console.error(`[${PLUGIN_ID}] server error:`, error.message);
  });
  server.listen(port, "127.0.0.1", () => {
    tries = 0;
    console.log(`[${PLUGIN_ID}] listening on http://127.0.0.1:${port}`);
  });
  activeServer = server;
  return server;
}

function roleModels() {
  const specs = [
    ["auto", "Role Auto (Frontdesk)", "Frontdesk model selected by Role Orchestrator."],
    ["frontdesk", "Role Frontdesk", "Frontdesk role model."],
    ["planner", "Role Planner", "Planner role model."],
    ["executor", "Role Executor", "Executor role model."],
  ];
  return Object.fromEntries(
    specs.map(([id, name, description]) => [
      id,
      {
        id,
        name,
        description,
        api: { id, url: ROUTER_BASE_URL, npm: "@ai-sdk/openai" },
        status: "active",
        headers: {},
        options: {},
        cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        limit: { context: 200000, output: 8192 },
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: false,
          toolcall: true,
          input: { text: true, image: false, audio: false, video: false, pdf: false },
          output: { text: true, image: false, audio: false, video: false, pdf: false },
          interleaved: false,
        },
        release_date: "",
        variants: { low: {}, medium: {}, high: {} },
      },
    ]),
  );
}

function activeMode() {
  try {
    return readConfig().mode;
  } catch {
    return "provider";
  }
}

export async function RoleOrchestrator(input) {
  const gatewayKey = ensureGatewayKey();
  if (
    !hasRegisteredGatewayAuth(gatewayKey) &&
    typeof input?.client?.auth?.set === "function"
  ) {
    await input.client.auth
      .set({
        path: { id: PROVIDER_ID },
        body: {
          type: "api",
          key: gatewayKey,
          metadata: { name: "本机网关" },
        },
      })
      .catch(() => {});
  }
  return {
    async config(config) {
      config.provider ??= {};
      const previous = config.provider[PROVIDER_ID] ?? {};
      config.provider[PROVIDER_ID] = {
        ...previous,
        name: "Role Orchestrator",
        npm: "@ai-sdk/openai",
        passthrough: true,
        models: { ...(previous.models ?? {}), ...roleModels() },
      };
    },
    auth: {
      provider: PROVIDER_ID,
      methods: [],
      async loader() {
        return {
          baseURL: ROUTER_BASE_URL,
          apiKey: gatewayKey,
        };
      },
    },
    provider: {
      id: PROVIDER_ID,
      async models(provider) {
        if (activeMode() !== "magpie") {
          return {};
        }
        return {
          ...(provider?.models && typeof provider.models === "object"
            ? provider.models
            : {}),
          ...roleModels(),
        };
      },
    },
  };
}

export async function RoleOrchestratorPage(_input, options = {}) {
  const port = Number(options.servicePort ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Role Orchestrator 插件端口无效");
  }
  startServer(port);
  return {};
}
