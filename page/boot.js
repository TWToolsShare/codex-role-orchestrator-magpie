const status = document.getElementById("status");
const retry = document.getElementById("retry");
let navTimer = null;

function openWhenReady(target) {
  let attempts = 0;
  const open = () => {
    attempts += 1;
    status.textContent =
      attempts === 1
        ? "正在打开角色编排…"
        : `正在等待本地服务启动并重试（${attempts}）…`;
    location.replace(target.href);
    if (attempts < 90) {
      navTimer = setTimeout(open, 1000);
    }
  };
  open();
}

async function connect() {
  if (navTimer) {
    clearTimeout(navTimer);
    navTimer = null;
  }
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
      openWhenReady(target);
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
    openWhenReady(target);
  } catch (error) {
    status.textContent = error?.message ?? String(error);
    retry.hidden = false;
  }
}

retry.addEventListener("click", connect);
connect();
