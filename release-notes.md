### 中文

- 新增六套配色，可以与自定义背景搭配使用。按钮在按压处轻微凹陷，松开后回弹。
- 模型价目表按厂商分组。搜索或筛选后，点击厂商卡片即可查看输入、缓存和输出单价。新增 Gemini Helium、Kimi K3.2 Flash 和 GPT Cyber 系列等模型。
- 供应商账本自动汇总本机调用记录，模型卡分开展示订阅和中转用量。各渠道按调用时适用的厂商公开价估算费用，旧手录数据保留在本机，不再重复计入。
- TPS 只统计有计时记录的正文输出。思考、工具调用、等待和断线期间不计时。任务详情单列思考 Token，记录不完整时显示可确认的下限。
- 等待回答的任务会留在当前队列，持续推理任务可以在长时间静默后继续更新。
- 额度连接中断后会自动重试，点击“立即刷新”可以重新连接。修复连接异常退出时可能导致的应用崩溃。
- 自动或手动检查到新版本后，可在应用内查看 GitHub 更新公告，选择立即下载或稍后更新，并查看下载速度和进度。
- 安装与卸载时显示正在处理的文件。安装器会检查目标目录，卸载仅移除应用文件。
- 从本版起，项目采用 MITNC-1.0 许可。

### English

- Choose from six color themes and keep your custom background. Buttons gently indent under the pointer and spring back on release.
- Search and filter the pricing catalog, then open a vendor card to compare input, cache and output prices. New entries include Gemini Helium, Kimi K3.2 Flash and GPT Cyber models.
- The provider ledger now reads local usage logs. Model cards separate subscription and relay usage. Cost estimates use the vendor rates in effect at the time of each call. Existing manual records stay on disk and no longer count toward totals.
- TPS uses timed text output only. Reasoning, tools, waits and disconnects are excluded. Task details show reasoning tokens separately and mark partial counts as lower bounds.
- Tasks stay in the active queue while waiting for a reply. Persistent reasoning tasks can resume after long silences.
- Quota checks retry automatically after a disconnect. Select Refresh now to reconnect immediately. Fixed a crash when the quota connection closed unexpectedly.
- Automatic and manual update checks now show GitHub release notes. Download now or defer the update, and track progress and transfer speed in the app.
- Setup and uninstall show each file as it is processed. Setup checks the destination and uninstall removes only application files.
- This release adopts the MITNC-1.0 license.

### Windows x64

- 安装版 / Setup `gpt-shirotide-2.2.0-setup-x64.exe`
- 便携版 / Portable `gpt-shirotide-2.2.0-portable-x64.exe`
- 校验文件 / SHA-256 `SHA256SUMS-v2.2.0.txt`

安装版和便携版均未进行 Windows 代码签名。下载后请核对 SHA-256。请使用独立安装目录，避免在包含个人文件的目录运行旧版卸载器。

Both builds are unsigned. Verify the SHA-256 digest after downloading. Use a dedicated installation folder. Avoid running older uninstallers in folders that contain personal files.
