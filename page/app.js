const baseUrlInput = document.getElementById("baseUrl");
const frontdesk = document.getElementById("frontdesk");
const planner = document.getElementById("planner");
const executor = document.getElementById("executor");
const refreshButton = document.getElementById("refresh");
const saveButton = document.getElementById("save");
const modelCount = document.getElementById("modelCount");
const message = document.getElementById("message");
const modeBadge = document.getElementById("modeBadge");

let models = [];
let config = null;

function derivedRoleModel(role) {
  const primary = config?.roles?.[role]?.primary;
  if (typeof primary !== "string") return "";
  const separator = primary.indexOf("/");
  if (separator < 0) return "";
  const candidate = primary.slice(separator + 1);
  return models.includes(candidate) ? candidate : "";
}

function showMessage(text, kind = "success") {
  message.textContent = text;
  message.className = `message ${kind}`;
  message.hidden = false;
}

function fillSelect(select, selected) {
  const current = selected || "";
  const known = models.includes(current);
  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "请选择 Magpie 模型或路由组";
  select.append(placeholder);
  if (current && !known) {
    const extra = document.createElement("option");
    extra.value = current;
    extra.textContent = `${current}（当前未列出）`;
    select.append(extra);
  }
  for (const model of models) {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = model;
    select.append(option);
  }
  select.value = current;
}

async function loadConfig() {
  const response = await fetch("/api/config", { cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  config = data;
  if (modeBadge) {
    modeBadge.textContent =
      data.mode === "magpie" ? "当前：Magpie 模式" : "当前：独立 Provider 模式";
  }
  baseUrlInput.value = data.magpie.baseUrl || data.detectedBaseUrl || "";
  fillSelect(frontdesk, data.magpie.roleModels.frontdesk);
  fillSelect(planner, data.magpie.roleModels.planner);
  fillSelect(executor, data.magpie.roleModels.executor);
}

async function loadModels() {
  refreshButton.disabled = true;
  modelCount.textContent = "读取中…";
  try {
    const baseUrl = baseUrlInput.value.trim() || "http://127.0.0.1:3425/v1";
    const response = await fetch(
      `/api/models?baseUrl=${encodeURIComponent(baseUrl)}`,
      { cache: "no-store" },
    );
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }
    models = data.models || [];
    modelCount.textContent = `已读取 ${models.length} 个模型`;
    fillSelect(
      frontdesk,
      frontdesk.value ||
        config?.magpie.roleModels.frontdesk ||
        derivedRoleModel("frontdesk"),
    );
    fillSelect(
      planner,
      planner.value ||
        config?.magpie.roleModels.planner ||
        derivedRoleModel("planner"),
    );
    fillSelect(
      executor,
      executor.value ||
        config?.magpie.roleModels.executor ||
        derivedRoleModel("executor"),
    );
  } catch (error) {
    modelCount.textContent = "";
    showMessage(`读取 Magpie 模型失败：${error.message}`, "error");
  } finally {
    refreshButton.disabled = false;
  }
}

async function save() {
  saveButton.disabled = true;
  try {
    const response = await fetch("/api/config", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-role-orchestrator-plugin": "1",
      },
      body: JSON.stringify({
        baseUrl: baseUrlInput.value.trim(),
        frontdesk: frontdesk.value,
        planner: planner.value,
        executor: executor.value,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    showMessage(
      `已保存（配置版本 ${data.configVersion}）。下一次请求会使用新的角色映射。`,
      "success",
    );
  } catch (error) {
    showMessage(`保存失败：${error.message}`, "error");
  } finally {
    saveButton.disabled = false;
  }
}

async function initialize() {
  try {
    await loadConfig();
    await loadModels();
  } catch (error) {
    showMessage(error.message, "error");
  }
}

refreshButton.addEventListener("click", loadModels);
saveButton.addEventListener("click", save);
initialize();
