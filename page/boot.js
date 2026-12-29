const status = document.getElementById("status");
const retry = document.getElementById("retry");

async function connect() {
  try {
    const theme = await window.magpie.ready;
    const options = (await window.magpie.options.get()) || {};
    const port = options.servicePort ?? 3498;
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
