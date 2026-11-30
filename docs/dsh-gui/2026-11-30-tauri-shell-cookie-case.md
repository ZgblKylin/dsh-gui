# Tauri 远程连接面板 401：外壳会话 cookie 被小写化（2026-11-30）

## 症状

dsh-gui（Tauri 外壳）打开连接对话框的「SSH」卡片时报：

```
✗ SSH 连接 — 读取桌面连接配置失败：HTTP/1.1 401 Unauthorized: unauthorized
```

本机 `~/.ssh/config` 的 SSH 主机不显示。外壳自己的 loopback HTTP 调用（远程连接面板的
`/desktop-tabs/api/*`、`/remote-api/*`、更新日志）都被 401 拒绝；同一 harness 上的 webview
页面不受影响，因为页面自己在导航里完成 `?token=` → 303 → `Set-Cookie` 握手，cookie 由
WebView2 的 cookie jar 保存。

## 根因

外壳启动时用 `fetch_session_cookie` 把 launch token 换成会话 cookie。该函数把整条响应头
`to_ascii_lowercase()` 后再取 `set-cookie:` 之后的部分，于是存进 `HarnessSlot.cookie` 的
`name=value` 整体变成小写，后续请求的 `Cookie:` 头也整体小写。

harness 的会话 cookie 两边都区分大小写：名称是 `dsh-auth-` 加 authority 的 base64url
SHA-256，值及其签名同为 base64url。`browser-auth.ts` 按名称精确查找 cookie 再验签，
小写名称查不到，请求被 `webserver` 判为 401 `unauthorized`。

`remote_tabs`、`remote_ssh_hosts`、`remote_wsl_hosts` 都在浏览器认证门禁之后，因此连接
卡片的第一步 `remote_tabs` 就失败，SSH 主机列表没有机会加载。

## 修复

`src-tauri/src/main.rs`：

- `fetch_session_cookie` 改用 `session_cookie_from_head`；字段名以
  `eq_ignore_ascii_case("set-cookie")` 匹配，`name=value` 原样返回，不改动大小写。
- harness 就绪但未换到会话 cookie 且 URL 带 token 时，`.dsh/gui/gui.log` 会写入一条记录，
  握手失败在日志中可见。

## 验证

- 新增单测 `session_cookie_keeps_its_case`：混合大小写的 `Set-Cookie` 原样取出，字段名
  大小写不敏感，缺少该字段时返回 `None`。
- `cargo test --manifest-path src-tauri/Cargo.toml`：78 个用例全部通过。
- 对运行中的 harness（`127.0.0.1:3080`）实测：同一 authority 下，小写化的 cookie 请求
  `/desktop-tabs/api/connections` 得到 `401 unauthorized`；正确大小写的 cookie 请求
  `/desktop-tabs/api/tabs` 与 `/desktop-tabs/api/ssh-hosts` 均返回 200，主机列表完整。

## 重新构建

改动只在外壳：退出正在运行的 dsh-gui，执行 `npm run build:exe`（release 构建，跳过
harness 安装），再启动。
