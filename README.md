# Gemini (Web) — Orca 本地静默插件 (`local.gemini-browser`)

零外部依赖的 Orca 插件，把 **网页版 Gemini (`gemini.google.com`)** 接入 Orca（与 Antigravity `agy` 5h/周额度独立）：

- **真正无感运行**：首次在电脑端弹窗登录一次 Google 账号后，登录态持久保存在 `~/.config/orca-gemini-browser/chrome-profile`。日常调用全自动在后台静默启动无头 Chrome（无窗口、无打扰），空闲 10 分钟自动优雅回收进程（0 MB 常驻内存）。
- **自动适配系统代理**：默认直接继承 Windows 系统代理（无需写死端口）；也可在 `~/.config/orca-gemini-browser/config.json` 中按需覆盖 `{"proxyServer": "http://127.0.0.1:7897"}`。
- **内置 MCP 服务器（`gemini-browser`）**：安装后自动暴露 `gemini_status`、`gemini_list_chats`、`gemini_read_chat`、`gemini_ask`，**你在手机端 Orca 对话里也能直接让 Agent 无感调用网页版 Gemini**。
- **侧栏直聊 + 一键派发**：支持 `Ctrl+Shift+G` 唤出侧栏、切换历史对话、把 Gemini 回复一键派发给当前 Orca 工作区 Agent。

## 校验与安装

```powershell
orca plugin types "C:\Users\86597\orca-plugins\gemini-browser"
orca plugin validate "C:\Users\86597\orca-plugins\gemini-browser" --json
orca plugin test "C:\Users\86597\orca-plugins\gemini-browser" --json
orca plugin check "C:\Users\86597\orca-plugins\gemini-browser" --json
orca plugin install "C:\Users\86597\orca-plugins\gemini-browser"
```
