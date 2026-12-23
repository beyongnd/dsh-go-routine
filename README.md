# dsh-go-routine · 定时提醒

**给 DeepSeek Harness / DSH Go 的轻提醒与定时任务看板。**

DSH Go 2.3.x 已经自带「自动化任务」（到点向某个会话发一条指令，由 App 通知提醒），DSH 0.3 也自带 `schedule_create` 系列工具——所以「定时任务」本身不用再造一遍。
`dsh-go-routine` 补的是它没覆盖的两块：

1. **轻提醒**：到点只提醒、**不调用模型、不消耗 token**，适合「喝水 / 吃药 / 站会 / 打卡」。本地存 `reminders.json`，到点在 DSH Go 的状态条和原生面板里出现；在插件配置里选一个推送通道（ntfy / Bark / webhook），还能同时发到手机通知栏。
2. **内置自动化任务看板 + 一键模板**：只读列出当前主机的内置定时任务（下次时间、状态），点一下「立即运行」；四个常用模板（每日早报 / 工作日站会 / 每周复盘 / 学习打卡）一键把创建请求填进输入框，由内置 `schedule_create` 创建并走 App 自带的授权确认。

> 状态：社区插件，与 DeepSeek 官方无关。DSH Go 原生界面（状态条 + 面板）基于官方 `dsh-go` 插件协议与 `@dsh-go/plugin-kit` 校验，详见 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。

---

## 先说清楚平台边界（很重要）

| 想做的事 | 能不能 | 说明 |
| --- | --- | --- |
| 到点调用模型执行任务 + 系统通知 | ✅ 用 **内置「自动化任务」** | 全功能 › 自动化任务，或对 AI 说「每天 8:30 给我发早报」。本插件不重复实现 |
| 到点只提醒、不花 token | ✅ **本插件轻提醒** | 状态条显示 `08:30 喝水`，点开面板确认；漏掉太久（默认 >5 分钟）记为「错过未响」不刷屏 |
| 到点弹系统通知（App 没开时） | ⚠️ 需配置推送通道 | 官方能力边界：插件**没有系统通知 API**。在插件配置里设 `pushProvider: ntfy/bark/webhook` 后，到点由插件 POST 出去，手机通知栏收到 |
| App 没开 / 引擎被挂起时到点触发 | ❌ | 插件**没有后台服务、没有唤醒接口**；引擎进程不在时不会触发。鸿蒙本机引擎挂起同理 |
| 在 App 里管理内置定时任务（改时间、删） | 仅只读 + 立即运行 | 修改/删除请用内置「自动化任务」页或 `schedule_edit`（要走授权确认）；本插件只读列表并支持 `run` |

## 功能

- **原生状态条**（`composer.strip`，≤ 24 字）：`到点: 喝水` > 最近一条轻提醒/内置任务（`08:30 喝水` / `定时 08:30 每日早报`）> `定时提醒 · 未设置`；点开面板。
- **原生面板「定时与提醒」**（`chat.panel` / `features` / `plugin`，弹层）：
  - 到点提醒卡片 + 「知道了」；
  - 进行中提醒列表（时间、内容、重复方式、下次时间）；
  - 点选删除提醒；
  - **新建提醒表单**（内容 / 时间选择器 / 每天·工作日·仅一次，v2 组件；旧 App 自动降级为文字提示）；
  - 内置自动化任务列表（标题、下次时间、状态、点按立即运行）；
  - 四个模板按钮（只插入输入框、不自动发送）；
  - 最近记录（已触发 / 错过未响 / 上次推送失败原因）与推送通道状态。
- **`/remind` 斜杠命令**（所有主机原生可用，含中转与老 App）：
  ```
  /remind                              查看
  /remind 每天 08:30 喝水
  /remind 工作日 09:00 准备站会
  /remind 一次 22:00 吃药
  /remind done <id前缀|all>
  /remind del <id前缀>
  ```
- **`routine_reminder` 工具**：让 AI 帮你建轻提醒（`action: add|list|remove|done|help`），结果带原生工具卡。
- **原生设置表单**：`pushProvider` / `pushUrl` 两个配置项直接显示在插件详情页与设置里。

## 安装

```bash
# 从 GitHub 仓库直接安装
dsh plugin --profile web add github:beyongnd/dsh-go-routine

# 或用 Release 安装包
dsh plugin --profile web add https://github.com/beyongnd/dsh-go-routine/releases/download/v0.1.0/dsh-go-routine-0.1.0.tgz

# 从本地目录（绝对路径）
dsh plugin --profile web add C:\path\to\dsh-go-routine
```

安装位置：

| 主机 | 在哪里执行 | 说明 |
| --- | --- | --- |
| 手机本机引擎（Android） | DSH Go 的「终端」（本机环境 shell） | 目录建议放 `/root/.dsh/dsh-go/plugins/dsh-go-routine/`（重置引擎默认保留） |
| 远程主机（SSH 等） | 主机自己的终端 | 原生状态条/面板需要远端有兼容桥；`/remind` 命令与工具在任何主机可用 |
| 鸿蒙本机 | — | 鸿蒙本机不支持安装第三方插件，可装在远程主机上 |

装完在 App「引擎」页重启一次；`dsh --profile web --dump-config` 的配置树中应出现 `- id: dsh-go-routine`。

## 配置（插件详情页原生表单）

```yaml
- id: dsh-go-routine
  name: dsh-go-routine
  config:
    pushProvider: 'off'    # off | ntfy | bark | webhook
    pushUrl: ''            # ntfy 主题 URL / https://api.day.app/<key> / webhook 完整 URL
```

| 通道 | 手机端 | 到点请求 |
| --- | --- | --- |
| `off`（默认） | 无，只在 DSH Go 内显示 | 不发任何网络请求 |
| `ntfy` | ntfy App 订阅同一主题（Android / iOS / 自建） | `POST <pushUrl>`，`Title: DSH reminder`，正文 `内容\n— DSH 定时提醒` |
| `bark` | Bark App（iOS） | `POST <pushUrl>`，JSON `{title:'DSH 提醒', body, group:'dsh-go-routine'}` |
| `webhook` | 自建中转 / 群机器人 / ntfy 兼容网关 | `POST <pushUrl>`，JSON `{source, kind:'reminder', id, text, time}` |

- 推送只发送提醒文本，不含任何令牌或密钥；5 秒超时，失败只记日志并在面板「最近记录」下方显示原因，不影响提醒本身。
- `pushUrl` 不是 `http(s)` 时推送自动失效并在面板与启动日志里说明原因，插件照常工作。
- 推送随引擎进程运行：引擎没在跑时同样不会触发。

## 数据与隐私

- 数据只写本机 `$DSH_HOME/dsh-go-routine/reminders.json`（提醒、待确认队列、最近 40 条记录）；先写临时文件再改名，避免写坏。
- 默认不发起任何外部网络请求；只有显式配置 `pushProvider` 后才会向 `pushUrl` 发送提醒文本。
- 读内置任务用 `ctx.schedule.list()`（只读），不读会话内容。

## 开发与验证

```bash
node --test "test/*.test.js"     # 45 项测试：时间/重复计算、存储、运行时、推送、视图、插件接线
node scripts/scan.mjs            # 发布前扫描（清单、补丁、纯 JS、密钥/路径） → exit 0
```

使用 DSH Go 官方 `@dsh-go/plugin-kit` 自查（脚本随 DSH Go 仓库分发，不在 npm）：

```bash
node <dsh-go 仓库>/sdk/plugin-kit/bin/check.mjs .            # 清单 + 静态视图
node <dsh-go 仓库>/sdk/plugin-kit/bin/check.mjs . --load     # 再加载宿主半侧，渲染面板并检查状态条
```

本次结果：`原生界面能显示（状态条 1 · 面板 1）`、`已加载宿主半侧：2 项可用；注册了工具：routine_reminder`、各面板中文/英文视图「能显示」，退出码 0。详见 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。

## 已知限制

- 依赖引擎进程存活；没有后台服务与唤醒能力，App 被系统杀死/鸿蒙挂起时不会触发（与内置自动化任务一致，鸿蒙版指南也明确说明只在应用运行时触发）。
- 轻提醒只支持每天 / 工作日（周一至周五）/ 仅一次三种重复；更复杂的规则（cron、每周几）请用内置自动化任务。
- 状态条/面板数据在 App 订阅时才会更新；面板结构变化通过 `refresh` 让 App 重新拉取。
- 只读内置任务列表并支持「立即运行」；新建/修改/删除内置任务仍走内置页面或让 AI 调 `schedule_create`/`schedule_edit`（有单独授权卡）。
- 单用户、单机；提醒按运行引擎的主机本地时区解释。

## 许可

MIT，见 [LICENSE](LICENSE)。

DSH Go 插件文档（外部事实来源）：<https://github.com/ccch1mneyyy/dsh-Go/tree/main/docs/plugins> ·
`@dsh-go/plugin-kit`：<https://github.com/ccch1mneyyy/dsh-Go/tree/main/sdk/plugin-kit> ·
DSH `@deepseek-ai/dsh-schedule` 0.3.0-rc.4 的 `ctx.schedule` 接口见该包 README 与 `lib/types/index.d.ts`。
