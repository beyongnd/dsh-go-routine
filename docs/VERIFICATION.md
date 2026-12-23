# 验证记录（2026-12-23）

环境：Windows 11（`win32 10.0.26100 x64`）· Node.js `v24.22.3` · DSH `0.3.0-rc.4`（隔离的 `DSH_HOME`，未触碰真实 profile）· DSH Go 仓库 `ccch1mneyyy/dsh-Go` `main` 上的 `sdk/plugin-kit` 与插件文档（2026-12-23）。

## 1. 单元测试与发布扫描

```text
$ node --test "test/*.test.js"
ℹ tests 45
ℹ pass 45
ℹ fail 0

$ node scripts/scan.mjs
dsh-go-routine release scan · 16 shipped files
  PASS  manifest: dsh.bundle.patch exists
  PASS  patch: cordis.patch.yml inserts the plugin row
  PASS  lib: 8 files are plain JavaScript and parse cleanly
  PASS  scan: 16 shipped files clean across 8 rules
scan passed: exit 0
```

测试覆盖：时间/重复计算（每天、工作日跨周末、一次）、存储校验/持久化/损坏恢复/去重、运行时触发/补触发窗口/错过/推送/确认/删除/停止、推送三通道请求形状与失败吞错、视图 v2 与 v1 降级/状态条 24 字限制/工具卡、插件接线（工具、命令、状态条、面板、动作、内置任务只读列表与立即运行、配置日志）。

## 2. DSH Go 官方 `@dsh-go/plugin-kit` 检查

```text
$ node <dsh-go>/sdk/plugin-kit/bin/check.mjs . --load
dsh-go-routine 0.1.0
  原生界面能显示（状态条 1 · 面板 1）
  已加载宿主半侧：2 项可用；注册了工具：routine_reminder
  视图 agenda · chat.panel · zh-CN（面板）：能显示，2 处问题
    提示 view.accent：dark：#3D6FD6 已校正为 #698FDF，对比度至少 4.5:1
    提示 view.children[5].style.color：dark：#3D6FD6 已校正为 #698FDF，对比度至少 4.5:1
  …（en-US / features / plugin 各位置同样「能显示」）
exit 0
```

- 退出码 0、无「错误」；只有 App 对默认色调做的自动对比度校正提示（`提示` 级）。
- 静态视图单独校验（`check.mjs <view.json> --budget panel`）：带数据的 v2 中文/英文面板「能显示」，v1 降级视图「能显示」，`card.json` 工具卡「能显示」。
- 检查器 `--load` 用临时 `DSH_HOME` 从空配置走插件自身 `Config`（Standard Schema）校验并调用 `apply`，再对每个面板位置 × 中英文渲染视图、订阅状态条并校验 emit。

## 3. SDK 测试宿主（与桥接同一套校验）

用 `sdk/plugin-kit/lib/testing.js` 的 `createTestHost` 驱动完整流程（脚本不随包发布）：

```text
contributions: state "ok" · native true · strip [{id:"next", tappable:true, live:true, ready:true}] · panel agenda ready
strip initial: {"text":"定时 18:43 每日早报","icon":"alarm"}
panel data emitted: {"form":{"text":"","time":"08:30","repeat":"daily"}}
view1: bytes 1935 nodes 16 v 2
add effects: [{"type":"patch","id":"agenda","data":{"form":{"text":"","time":"08:30","repeat":"daily"}}},{"type":"refresh","id":"agenda"},{"type":"toast","text":"已添加提醒"}] | issues: []
view2: bytes 2274 nodes 18（含提醒、内置任务、表单绑定）
template effects: [{"type":"insert","text":"请调用 schedule_create 创建一个定时任务：标题「每日早报」…"}] | issues: []
runTask effects: [{"type":"toast","text":"已触发运行"}] | issues: []
invalid add: threw: 500 plugin-error: handler failed: 提醒内容不能为空
tool add ok: true | items: 3 | tool card title: 定时提醒 · 3 个 | bytes: 438
command list first line: 进行中的轻提醒 (3):
```

结论：清单解析、状态条订阅与刷新、面板视图/数据/表单提交/删除/模板/立即运行效果、工具卡与 `/remind` 命令在官方测试宿主里全部按协议正常工作，`issues` 为空。

## 4. 真实 `@deepseek-ai/dsh-tools` 校验工具定义

```text
assertSupportedJsonSchema(parameters): ok
assertSupportedJsonSchema(output.schema): ok
ok {"action":"help"} -> true | items 0
ok {"action":"add","text":"喝水","time":"08:30","repeat":"daily"} -> true "已添加提醒：08:30 每天 喝水（下次 2026-12-24 08:30）" | items 1
ok {"action":"add","text":"喝水","time":"99:99"} -> false "时间格式应为 HH:mm（24 小时制，例如 08:30）" | items 3
ok {"action":"list"} -> true "共 3 个进行中的轻提醒。" | items 3
FAIL {"action":"bogus"} argIssues ["args.action" must be one of ["add","list","remove","done","help"]]   ← 预期：DSH 参数校验先拒绝非法枚举
remove by prefix: true "已删除提醒：22:00 吃药" | schema issues 0
ALL SCHEMA CHECKS PASSED
```

结论：`routine_reminder` 的参数与输出 schema 属于 dsh-tools 支持的 JSON Schema 子集；所有合法输出通过 `validateJsonSchemaValue`。

## 5. 真实 DSH 0.3.0-rc.4 宿主加载

```text
$ dsh plugin --profile web add C:/…/dsh-go-routine
Done in 1.5s using pnpm v11.28.5

$ dsh --profile web --dump-config | grep -A2 "id: dsh-go-routine"
- id: dsh-go-routine
  name: dsh-go-routine
```

启动真实 `dsh --profile web --port 13880 --no-open`，登录后用宿主 `pluginManager/listPlugins` 查询：

```text
plugin rows: 240
{"entryId":"include:dsh-go-routine","moduleName":"dsh-go-routine","enabled":true,"fiberPhase":"active","error":null}
enabled non-active: (none)
```

结论：插件在真实 DSH 宿主里成功加载（`fiberPhase: active`），工具、命令、调度器生命周期与 `schedule/changed` 监听均未报错。

## 6. 未覆盖的部分（如实说明）

- **没有在真机 / 安卓模拟器上运行 DSH Go**：本机没有 Android 环境。原生状态条、面板、表单与动作的效果由 DSH Go 官方 `plugin-kit`（App 视图解析器的逐行孪生 + 与桥接一致的测试宿主）验证，不等同于真机目视检查。
- **没有做带真实模型的回合**：`routine_reminder` 工具在真实 DSH 宿主的注册已确认（fiber active），参数/输出 schema 用真实 `dsh-tools` 校验器验证；但未启动 mock/真实 LLM 走一次模型工具调用。
- **DSH Go 2.3.2 App 自带的「自动化任务」页面与本地通知**由 App 提供，本插件只读取其任务列表（`ctx.schedule.list`）并调用 `run`；未验证 App 端对这些任务的原生展示（与其它依赖 `ctx.schedule` 的社区插件一致，`list/run` 是 0.3.0-rc.4 的公开方法）。
- 推送用本地 HTTP 监听器 + 真实 fetch 由单元测试覆盖（与 `dsh-wristhub` 同一套 `createPusher` 形状），未向真实 ntfy / Bark 服务发消息。
