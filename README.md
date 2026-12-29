# codex-role-orchestrator-magpie

Magpie 插件：在 Magpie 窗口里配置 Codex Role Orchestrator 的三个角色使用哪些 Magpie 模型。

## 安装

```bash
# 推荐：直接从 GitHub 安装
magpie plugin add github:TWToolsShare/codex-role-orchestrator-magpie

# 本地开发时也可以直接装目录
magpie plugin add /path/to/codex-role-orchestrator/magpie-plugin
```

或在 Magpie 的插件页面选择“添加插件”，填本地路径。

安装后，在 Magpie 的 Plugins 侧栏打开 **Role Orchestrator / 角色编排**：

1. 从 Magpie 读取当前可用模型和路由组；
2. 选择 Frontdesk、Planner、Executor 使用的模型；
3. 保存，配置会切换到 Magpie 模式；
4. 保存后下一次请求立即生效。Magpie 的模型列表会提供 `role-orchestrator/role-auto`、`role-orchestrator/role-frontdesk`、`role-orchestrator/role-planner`、`role-orchestrator/role-executor`，在 Codex 模型选择器里直接选择即可。

API Key、订阅和模型路由仍由 Magpie 管理。没有 Magpie 时，请在 Codex Role Orchestrator 的本地 Web 配置页使用“独立 Provider 模式”。
