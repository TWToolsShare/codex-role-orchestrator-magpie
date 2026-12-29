const status = document.getElementById("status");
const retry = document.getElementById("retry");

function readRuntime(port) {
  return new Promise((resolve) => {
    const script = document.createElement("script");
    globalThis.roleOrchestratorRuntime = undefined;
    script.src = `runtime-${port}.js?check=${Date.now()}`;
    script.onload = () => {
      script.remove();
      resolve(globalThis.roleOrchestratorRuntime || null);
    };
    script.onerror = () => {
      script.remove();
      resolve(null);
    };
    document.head.append(script);
  });
}

async function waitForRuntime(port) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const runtime = await readRuntime(port);
    if (runtime?.ready && runtime.port === port) {
      return true;
    }
    status.textContent =
      attempt < 3
        ? "正在启动本地服务…"
        : `正在等待本地服务就绪（${attempt + 1}）…`;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function connect() {
  try {
    const theme = await window.magpie.ready;
    const options = (await window.magpie.options.get()) || {};
    const port = options.servicePort ?? 3498;
    const ready = await waitForRuntime(port);
    if (!ready) {
      throw new Error("本地服务未就绪，请稍后点击重试");
    }
    const service =
      typeof window.magpie.service === "string"
        ? window.magpie.service
        : window.magpie.service?.url;
    if (service) {
      const target = globalThis.roleOrchestratorTarget({
        host: location.hostname,
        service,
        port,
      });
      if (!target.pathname.endsWith("/")) {
        target.pathname += "/";
      }
      if (theme?.dark !== undefined) {
        target.searchParams.set("theme", theme.dark ? "dark" : "light");
      }
      status.textContent = "正在打开角色编排…";
      location.replace(target.href);
      return;
    }
    const target = globalThis.roleOrchestratorTarget({
      host: location.hostname,
      service: window.magpie.service,
      port,
    });
    if (!target.pathname.endsWith("/")) {
      target.pathname += "/";
    }
    if (theme?.dark !== undefined) {
      target.searchParams.set("theme", theme.dark ? "dark" : "light");
    }
    status.textContent = "正在打开角色编排…";
    location.replace(target.href);
  } catch (error) {
    status.textContent = error?.message ?? String(error);
    retry.hidden = false;
  }
}

retry.addEventListener("click", connect);
connect();
