import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PROMPT_DEFAULTS } from "./prompts.defaults.mjs";

const PLUGIN_ID = "codex-role-orchestrator-magpie";
const PROVIDER_ID = "role-orchestrator";
const ROUTER_BASE_URL = "http://127.0.0.1:47821/v1";
const GATEWAY_ACCOUNT_NAME = "本机 Role Router";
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

function hasRegisteredGatewayAuth(gatewayKey) {
  try {
    const auth = JSON.parse(
      fs.readFileSync(path.join(magpieConfigRoot(), "plugin-auth.json"), "utf8"),
    );
    return (
      auth?.[PROVIDER_ID]?.type === "api" &&
      auth?.[PROVIDER_ID]?.key === gatewayKey &&
      auth?.[PROVIDER_ID]?.accountId === GATEWAY_ACCOUNT_NAME
    );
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

const PROMPT_IDS = [
  "frontdesk.system",
  "workflow.skill",
  "planner.system",
  "executor.system",
];
const PROMPT_SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
];
const MAX_PROMPT_BYTES = 64 * 1024;
const SKILL_FRONTMATTER = `---
name: role-orchestrator
description: Use the local Role Orchestrator controller for coding tasks. Keep all clarification, confirmation and reporting inside Codex.
---

`;

function sha256Text(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}

function promptsDir() {
  return path.join(stateDir(), "prompts");
}

function promptOverridePath(id) {
  return path.join(promptsDir(), `${id}.md`);
}

function extractPlaceholders(content) {
  const names = new Set();
  for (const match of String(content).matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)) {
    if (match[1]) {
      names.add(match[1]);
    }
  }
  return [...names];
}

function validatePromptContent(id, content) {
  const definition = PROMPT_DEFAULTS[id];
  const errors = [];
  if (!definition) {
    return { ok: false, errors: [`Unknown prompt id: ${id}`] };
  }
  if (typeof content !== "string" || content.trim().length === 0) {
    return { ok: false, errors: ["提示词内容不能为空"] };
  }
  if (Buffer.byteLength(content, "utf8") > MAX_PROMPT_BYTES) {
    errors.push(`提示词超过最大长度 ${MAX_PROMPT_BYTES} 字节`);
  }
  if (content.includes("\u0000")) {
    errors.push("提示词包含非法 NUL 字符");
  }
  if (PROMPT_SECRET_PATTERNS.some((pattern) => pattern.test(content))) {
    errors.push("提示词疑似包含密钥/令牌，已拒绝保存");
  }
  const placeholders = extractPlaceholders(content);
  const allowed = new Set(definition.variables ?? []);
  const unknown = placeholders.filter((name) => !allowed.has(name));
  if (unknown.length > 0) {
    errors.push(`存在未知占位符: ${unknown.map((name) => `{{${name}}}`).join(", ")}`);
  }
  const missing = (definition.requiredVariables ?? []).filter(
    (name) => !placeholders.includes(name),
  );
  if (missing.length > 0) {
    errors.push(`缺少必需占位符: ${missing.map((name) => `{{${name}}}`).join(", ")}`);
  }
  return { ok: errors.length === 0, errors };
}

function getEffectivePrompt(id) {
  const definition = PROMPT_DEFAULTS[id];
  const defaultValue = definition?.content ?? "";
  const defaultSha = sha256Text(defaultValue);
  const file = promptOverridePath(id);
  if (!fs.existsSync(file)) {
    return {
      id,
      content: defaultValue,
      customized: false,
      valid: true,
      errors: [],
      sha256: defaultSha,
      effectiveSha256: defaultSha,
      defaultSha256: defaultSha,
      updatedAt: null,
      warning: null,
    };
  }
  const raw = fs.readFileSync(file, "utf8");
  const validation = validatePromptContent(id, raw);
  const updatedAt = fs.statSync(file).mtime.toISOString();
  if (!validation.ok) {
    return {
      id,
      content: raw,
      customized: true,
      valid: false,
      errors: validation.errors,
      sha256: sha256Text(raw),
      effectiveSha256: defaultSha,
      defaultSha256: defaultSha,
      updatedAt,
      warning: `覆盖文件无效，已回退默认值: ${validation.errors.join("; ")}`,
    };
  }
  return {
    id,
    content: raw,
    customized: true,
    valid: true,
    errors: [],
    sha256: sha256Text(raw),
    effectiveSha256: sha256Text(raw),
    defaultSha256: defaultSha,
    updatedAt,
    warning: null,
  };
}

function listPromptAssets() {
  return PROMPT_IDS.filter((id) => PROMPT_DEFAULTS[id]).map((id) => {
    const definition = PROMPT_DEFAULTS[id];
    const effective = getEffectivePrompt(id);
    return {
      id,
      label: definition.label,
      scope: definition.scope,
      description: definition.description,
      variables: definition.variables ?? [],
      requiredVariables: definition.requiredVariables ?? [],
      effectiveAt: definition.effectiveAt,
      content: effective.content,
      defaultContent: definition.content,
      customized: effective.customized,
      valid: effective.valid,
      errors: effective.errors,
      sha256: effective.sha256,
      effectiveSha256: effective.effectiveSha256,
      defaultSha256: effective.defaultSha256,
      updatedAt: effective.updatedAt,
    };
  });
}

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temp, content, { mode: 0o600 });
  fs.renameSync(temp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort permission hardening.
  }
}

function syncPromptEffects() {
  const prompts = Object.fromEntries(
    PROMPT_IDS.filter((id) => PROMPT_DEFAULTS[id]).map((id) => {
      const effective = getEffectivePrompt(id);
      const content = effective.valid
        ? effective.content
        : PROMPT_DEFAULTS[id].content;
      return [
        id,
        {
          content,
          sha256: sha256Text(content),
          customized: effective.customized,
          warning: effective.warning,
        },
      ];
    }),
  );
  writeFileAtomic(
    path.join(promptsDir(), "effective.json"),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), prompts }, null, 2)}\n`,
  );
  const catalogPath = path.join(stateDir(), "frontdesk.models.json");
  if (fs.existsSync(catalogPath)) {
    try {
      const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
      if (Array.isArray(catalog.models)) {
        const frontdeskInstructions = `${prompts["frontdesk.system"].content.trim()}\n\n${prompts["workflow.skill"].content.trim()}`;
        for (const model of catalog.models) {
          if (model?.slug === "role/auto" || model?.slug === "role/frontdesk") {
            model.base_instructions = frontdeskInstructions;
          } else if (model?.slug === "role/planner") {
            model.base_instructions =
              "You are the Planner role for Codex Role Orchestrator. Follow the Planner task prompt supplied in the task input and return only the structured JSON Plan matching the provided schema.";
          } else if (model?.slug === "role/executor") {
            model.base_instructions =
              "You are the Executor role for Codex Role Orchestrator. Follow the approved TaskPacket supplied in the task input and return only the structured JSON WorkerResult matching the provided schema.";
          }
        }
        writeFileAtomic(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
      }
    } catch {
      // Best-effort catalog refresh; Web sync is authoritative in standalone mode.
    }
  }
  const skillMarkdown = `${SKILL_FRONTMATTER}${prompts["workflow.skill"].content.trim()}\n`;
  const generatedSkill = path.join(
    stateDir(),
    "generated",
    "marketplace",
    "plugins",
    "codex-role-orchestrator",
    "skills",
    "role-orchestrator",
    "SKILL.md",
  );
  if (fs.existsSync(path.join(stateDir(), "generated", "marketplace"))) {
    writeFileAtomic(generatedSkill, skillMarkdown);
  }
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const cacheRoot = path.join(
    codexHome,
    "plugins",
    "cache",
    "role-orchestrator-local",
    "codex-role-orchestrator",
  );
  if (fs.existsSync(cacheRoot)) {
    for (const version of fs.readdirSync(cacheRoot)) {
      const cachedSkill = path.join(
        cacheRoot,
        version,
        "skills",
        "role-orchestrator",
        "SKILL.md",
      );
      if (fs.existsSync(cachedSkill)) {
        writeFileAtomic(cachedSkill, skillMarkdown);
      }
    }
  }
}

function savePromptOverride(id, content, expectedSha256) {
  const current = getEffectivePrompt(id);
  if (
    typeof expectedSha256 === "string" &&
    expectedSha256.length > 0 &&
    current.sha256 !== expectedSha256
  ) {
    return { conflict: true, current };
  }
  const validation = validatePromptContent(id, content);
  if (!validation.ok) {
    return { error: validation.errors.join("; ") };
  }
  const file = promptOverridePath(id);
  fs.mkdirSync(promptsDir(), { recursive: true, mode: 0o700 });
  fs.chmodSync(promptsDir(), 0o700);
  if (fs.existsSync(file)) {
    const backupDir = path.join(promptsDir(), ".backups");
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = path.join(backupDir, `${id}-${stamp}.md`);
    fs.copyFileSync(file, backup);
    fs.chmodSync(backup, 0o600);
    const backupFiles = fs
      .readdirSync(backupDir)
      .filter((name) => name.startsWith(`${id}-`) && name.endsWith(".md"))
      .sort();
    for (const stale of backupFiles.slice(0, Math.max(0, backupFiles.length - 5))) {
      fs.rmSync(path.join(backupDir, stale), { force: true });
    }
  }
  writeFileAtomic(file, content);
  syncPromptEffects();
  return { asset: listPromptAssets().find((asset) => asset.id === id) };
}

function resetPromptOverride(id) {
  const file = promptOverridePath(id);
  if (fs.existsSync(file)) {
    fs.rmSync(file, { force: true });
  }
  syncPromptEffects();
  return { asset: listPromptAssets().find((asset) => asset.id === id) };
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
  const runtimeFile = path.join(
    process.env.ROLE_ORCHESTRATOR_RUNTIME_DIR || PAGE_DIR,
    `runtime-${port}.js`,
  );
  const publishRuntime = (ready) => {
    try {
      const content = `globalThis.roleOrchestratorRuntime = ${JSON.stringify({
        ready,
        port,
      })};\n`;
      if (
        !fs.existsSync(runtimeFile) ||
        fs.readFileSync(runtimeFile, "utf8") !== content
      ) {
        fs.writeFileSync(runtimeFile, content);
      }
    } catch {
      // The page also retries if the runtime marker cannot be written.
    }
  };
  publishRuntime(false);
  const server = http.createServer(async (req, res) => {
    try {
      console.log(
        `[${PLUGIN_ID}] ${req.method} ${req.url} origin=${req.headers.origin ?? "-"}`,
      );
      if (req.headers.origin === "null") {
        res.setHeader("access-control-allow-origin", "null");
        res.setHeader("vary", "Origin");
        res.setHeader("access-control-allow-methods", "GET, POST, PUT, OPTIONS");
        res.setHeader(
          "access-control-allow-headers",
          "content-type, x-role-orchestrator-plugin",
        );
      }
      if (req.method === "OPTIONS" && req.headers.origin === "null") {
        res.writeHead(204);
        res.end();
        return;
      }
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
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/prompts") {
        return sendJson(res, 200, { assets: listPromptAssets() });
      }
      const promptMatch = url.pathname.match(
        /^\/api\/prompts\/([^/]+)(?:\/(reset))?$/,
      );
      if (promptMatch?.[1]) {
        const id = decodeURIComponent(promptMatch[1]);
        const isReset = promptMatch[2] === "reset";
        if (!PROMPT_IDS.includes(id)) {
          return sendJson(res, 404, { error: `Unknown prompt id: ${id}` });
        }
        if (req.method === "GET" && !isReset) {
          return sendJson(res, 200, {
            asset: listPromptAssets().find((asset) => asset.id === id),
          });
        }
        if (req.headers["x-role-orchestrator-plugin"] !== "1") {
          return sendJson(res, 403, { error: "缺少本机插件校验头" });
        }
        if (req.method === "PUT" && !isReset) {
          const body = await readJson(req);
          if (typeof body.content !== "string") {
            return sendJson(res, 400, { error: "content must be a string" });
          }
          const result = savePromptOverride(
            id,
            body.content,
            typeof body.expectedSha256 === "string" ? body.expectedSha256 : "",
          );
          if (result.conflict) {
            return sendJson(res, 409, {
              error: "提示词已被其他窗口修改，请刷新后再保存",
              asset: listPromptAssets().find((asset) => asset.id === id),
            });
          }
          if (result.error) {
            return sendJson(res, 400, { error: result.error });
          }
          return sendJson(res, 200, {
            asset: result.asset,
            nextRequestTakesEffect: true,
            effectiveAt: result.asset?.effectiveAt ?? null,
          });
        }
        if (req.method === "POST" && isReset) {
          const result = resetPromptOverride(id);
          return sendJson(res, 200, {
            asset: result.asset,
            nextRequestTakesEffect: true,
            effectiveAt: result.asset?.effectiveAt ?? null,
          });
        }
        return sendJson(res, 405, { error: "Method not allowed" });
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
      publishRuntime(false);
      setTimeout(() => {
        server.listen(port, "127.0.0.1");
      }, 500);
      return;
    }
    activeServer = null;
    publishRuntime(false);
    console.error(`[${PLUGIN_ID}] server error:`, error.message);
  });
  server.listen(port, "127.0.0.1", () => {
    tries = 0;
    publishRuntime(true);
    console.log(`[${PLUGIN_ID}] listening on http://127.0.0.1:${port}`);
  });
  server.on("close", () => {
    if (activeServer === server) {
      activeServer = null;
    }
  });
  activeServer = server;
  return server;
}

export function startRoleOrchestratorPageServer(port) {
  return startServer(port);
}

function roleModels() {
  const specs = [
    ["role-auto", "Role Auto (Frontdesk)", "Frontdesk model selected by Role Orchestrator."],
    ["role-frontdesk", "Role Frontdesk", "Frontdesk role model."],
    ["role-planner", "Role Planner", "Planner role model."],
    ["role-executor", "Role Executor", "Executor role model."],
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
          accountId: GATEWAY_ACCOUNT_NAME,
          metadata: { name: GATEWAY_ACCOUNT_NAME },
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
