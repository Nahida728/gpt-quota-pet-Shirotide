# GPT-白汐 / GPT-Shirotide

<p align="center"><img src="src/renderer/assets/shirotide-icon.png" width="112" height="112" alt="GPT-Shirotide"></p>
<p align="center">Codex 额度工作台与白龙桌宠 · A white-dragon companion for your Codex workspace</p>

[![Release](https://img.shields.io/github/v/release/Nahida728/gpt-quota-pet-Shirotide?include_prereleases)](https://github.com/Nahida728/gpt-quota-pet-Shirotide/releases)
![Windows x64](https://img.shields.io/badge/Windows-x64-0078D4)
[![MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-0a7fa0)](LICENSE)

[下载 2.2.0 正式版](https://github.com/Nahida728/gpt-quota-pet-Shirotide/releases/tag/v2.2.0) · [更新日志](CHANGELOG.md) · [问题反馈](https://github.com/Nahida728/gpt-quota-pet-Shirotide/issues) · [English](README.en.md)

GPT-白汐是一款 Windows x64 Electron 应用，汇总 Codex 额度、任务、Token 用量和 API 等价费用。收起工作台后，白龙小宠物留在桌面，可以捏捏、拖动、甩出，也能查看五小时和一周额度。

**2.2.0 正式版** 新增按厂商分类的模型价目表、自动同步的供应商账本和六套主题。更新时可以先读中英文公告，再决定何时下载。

## 实机截图

以下画面来自 2.0.0-rc.2 Windows x64 实际运行版本。

![GPT-白汐主窗口](docs/screenshots/workspace-zh.png)

<p align="center"><img src="docs/screenshots/pet-zh.png" width="280" alt="桌宠与五小时、一周额度气泡"></p>

## 功能

| 页面 | 内容 |
| --- | --- |
| 总览 | 五小时与一周额度、任务队列、用量趋势、任务历史和周额度耗尽预警 |
| 用量与费用 | Codex 账号累计、供应商记录、模型来源、日/周/月趋势和按厂商筛选的价目表 |
| 任务中心 | 紧凑多列卡片、筛选排序、目标与子代理、居中详情弹窗和累计记录 |
| 额度与重置 | 恢复时间、重置券、领取/消耗历史、公开公告、年度日历及订阅信息 |
| 客户端更新 | Codex 更新记录、待更新版本与白汐更新下载 |
| 设置 | 桌宠、音效、置顶、托盘、背景构图、透明度、来源、诊断与软件更新 |

侧栏显示当前 Codex 账号的邮箱和头像。通知中心汇总重置概率升高、承诺重置、重置卡到账、官方全局重置，以及 Codex 和白汐的更新动态。

### 桌宠

点击爪印或在设置中进入宠物模式，通过右键菜单或托盘回到工作台。捏宠物只显示或刷新额度；**点击气泡**切换为 GPT 碎碎念，再点一次关闭。气泡也会在七秒后消失。反复点击宠物不会打开主窗口。

快速连捏保留弹簧速度，拖动时保持原始比例。松手甩出后可在屏幕工作区内反弹，再次按住即可接住。支持大小、置顶、气泡和小黄鸭音效设置，尊重系统减少动态效果。宠物、任务栏、托盘和主页使用同一形象；开屏采用本地 GIF 和静态回退。

### 供应商账本

白汐从本机调用日志汇总用量。打开模型卡可以查看订阅、API 和中转渠道的记录。已识别为中转但尚未确定供应商的记录归入“其他中转”。来源不明确的用量单独列出。

已有手录数据保留在本地，供历史对账使用。供应商记录由日志自动更新，同一笔调用只计一次。

## 下载与使用

1. 打开 [v2.2.0 Release](https://github.com/Nahida728/gpt-quota-pet-Shirotide/releases/tag/v2.2.0)。
2. 下载 `gpt-shirotide-2.2.0-setup-x64.exe` 安装，或直接运行 `gpt-shirotide-2.2.0-portable-x64.exe`。安装时请使用专用目录，不要选择源码或存放个人文件的目录。
3. 安装并登录官方 Codex Windows 客户端。额度通过本地 app-server 读取，无需在本软件输入 API Key。
4. 主窗口固定为 1200 × 800 DIP，小屏幕按工作区收缩。拖动标题空白处移动，在设置中选择置顶和关闭到托盘。
5. 点击或拖入背景图片，调整构图、强度、模糊和卡片透明度，点击应用保存。

可用以下命令计算下载文件的 SHA-256，再与发布页中的 `SHA256SUMS-v2.2.0.txt` 对照。

```powershell
Get-FileHash .\gpt-shirotide-2.2.0-portable-x64.exe -Algorithm SHA256
```

需要 Windows x64 和可访问 OpenAI 的网络。API Key 模式通常不提供订阅额度。服务未返回独立 Reserve 桶时显示不可用，不从主额度推算。

## 统计口径

- **账号累计**来自 Codex 摘要。**综合累计**在同一基数上加入已归属的本机第三方调用。没有第三方记录时两侧相同。
- **模型构成**按已观测模型权重分摊 Codex 基数再合并第三方，属于估计。**本机明细**只覆盖可读取的普通/归档记录，不代表全部设备或账户活动。
- **API 等价费用**按调用时适用的厂商标准价和上下文规则估算，实际扣费以账单为准。缓存读取和写入包含在输入中。缺价时保留 Token 数并标记金额不完整。
- **平均 TPS** 为有完整计时的正文 Token 数除以这些正文片段的总时长。思考、等待、工具调用和断线均不计入，证据不足显示“—”。思考 Token 属于输出的一部分，只计算一次。计数前的 ≥ 表示可确认的下限。
- **缓存命中率**按总缓存输入除以总输入计算。
- **重置公告和预测**来自 [Codex Reset](https://codex-reset.com/) 和 [Codex Reset Tracker](https://codexresettracker.com/)，不证明当前账户已被重置。来源过期或样本不足时不显示概率。

## 数据与更新

设置、背景、手动账本和历史保存在 `%APPDATA%\codex-quota-monitor`。品牌升级不迁移或清空该目录。请保留 `quota-state.json.archive` 用于历史恢复；开发预览使用独立目录。

本应用不上传对话，不向界面暴露凭据、API Key 或原始会话。额度由本地 Codex app-server 提供；网络还用于公开重置检查站和本仓库更新。

正式版只接收正式更新。白汐会自动检查新版本，也可以在应用内手动检查。发现更新时弹出 GitHub 公告，点击“下载更新”后显示速度和进度。下载完成后可手动重启，或等待已观测任务空闲时安装。更新期间 Codex 任务继续运行。

## 开发

```powershell
npm ci
npm start
# 运行与改动直接相关的测试
node --test test/renderer-layout.test.js test/localization.test.js
# 本地构建，不自动上传
npm run build -- --publish never
```

源码在 `src/`，修改前请阅读 [AGENTS.md](AGENTS.md)。发布时使用 [release-notes.md](release-notes.md) 生成更新信息和 GitHub 公告。项目自 2.2.0 起采用 [MITNC-1.0](LICENSE)。第三方字体、图标和[桌宠素材](docs/pet-assets.md)保留各自的许可。
