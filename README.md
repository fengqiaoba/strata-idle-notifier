# Strata 空闲提醒

这是一个 DeepSeek Harness（DSH）插件。配置后，DSH Host 会请求 Strata 的 `GET /v1/status`。每次查询结束后等待约 3 秒再继续。检测到 `loaded: true` 且未完成请求数从忙碌恢复到 0 时，Host 会弹出一次「模型空闲，可以发送」。启动时已经空闲时，可用命令查看状态。插件只读取状态，空闲结果不预留推理位置。

## 安装和配置

1. 克隆仓库到运行 DSH 的设备，在仓库目录运行 `pnpm install --frozen-lockfile --ignore-scripts`。打开 DeepSeek Harness 的「插件 → 添加插件」，填入 DSH Host 上的仓库绝对目录。安装后可先在对话输入框运行 `/strata-idle test`，试发无需 Strata 配置的桌面通知。当前版本以 DSH `0.2.2-rc.5` 为兼容基线。
2. 在当前 DSH profile 的配置文件 `$DSH_PROFILE_DIR/cordis.patch.yml` 中加入下方条目。如果文件只有 `[]`，用示例替换整个 `[]`。已有 `strata-idle-notifier` 条目时，更新其 `config` 并保留该条目的其他字段。`baseUrl` 填平时连接 Strata 的 API Base URL，结尾为 `/v1`。支持 HTTPS，以及从 DSH Host 访问其自身的 `http://127.0.0.1:…/v1`。保存后，在未开启配置热重载的环境中重启 DSH Host。

   ```yaml
   - id: strata-idle-notifier
     config:
       baseUrl: 'https://strata.example.com/v1'
   ```

3. 把实际密钥保存到 DSH 的私有凭据存储，或者通过 DSH 的启动环境提供 `STRATA_API_KEY`。默认本机存储使用 DSH 用户目录下的 `.credentials.yaml`。文件里已经有其他 `refs` 时，只加入 `STRATA_API_KEY` 这一项。存储中的值优先于启动环境。修改启动环境后需重启 Host。

   ```yaml
   version: 1
   refs:
     STRATA_API_KEY: '<你的 Strata API Key>'
   ```

   密钥只填写在凭据存储或启动环境中。若同一个 Strata 地址已在 DSH 配置为模型服务，可在步骤 2 的 `config` 加入 `apiKeyRef`，填写该服务已保存的凭据引用名。`apiKeyRef` 默认是 `STRATA_API_KEY`。
4. 在对话输入栏底部，模型选择器左侧会显示 Strata 状态。忙碌时标签也会显示未完成请求数。输入 `/strata-idle` 可以查看详细状态，输入 `/strata-idle test` 可以试发通知。每台希望收到通知的设备都需要在本机运行 DSH 并启用插件。通过浏览器连到远程 DSH 时，通知出现在远程 DSH Host 的桌面。

Windows 使用系统气泡通知，macOS 使用系统通知中心，Linux 使用 `notify-send`（Ubuntu 可安装 `libnotify-bin`）。设备需要有可用的桌面会话。系统勿扰模式可能隐藏通知，状态仍可通过命令查看。

接口返回 HTTP 401 或 403 时，插件会等到凭据值变化后重试。调整网关策略后若密钥值未变，可重新启用插件恢复查询。遇到重定向时，请核对地址和网关权限。清空 `baseUrl` 或关闭插件可停止监测。

## 验证

在仓库目录运行 `pnpm install --ignore-scripts` 和 `pnpm test`。测试使用本机模拟服务，无需连接实际 Strata。
