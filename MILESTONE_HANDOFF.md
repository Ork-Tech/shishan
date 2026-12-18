# ShiShan 里程碑交接 · Phase 4A

2026-12-17 · [产品优先级](docs/PRD.md) · [交互示例](docs/versioned-code-map.md) · [完整计划](docs/IMPLEMENTATION_PLAN.md)

**当前可以从模块进入文件和命名函数。** 默认二级结构适合查看子模块。右上角设置可打开第三级。下一步验证不同语言、同名函数、嵌套作用域及解析失败场景。

## 已经可试用的架构入口

本地 Web 默认打开「架构」。在相关流程中点一步进入「阅读」，点路径中的模块可定位到架构图。去「Git 对比」选择两个本地分支，或留空右侧对照工作区。在「改动计划」里预览目标依赖，改完后按计划复核。路径覆盖率只说明哪些文件有差异。[MCP 接入和操作示例](docs/architecture-review.md)包含 `plan_architecture` 提示词与三个只读工具。

## 项目阅读示范

在仓库根目录按 [README](README.md#快速体验) 启动本地服务。总览中有三条流程。

| 流程 | 可以核对的内容 |
| --- | --- |
| 保存代码后，说明怎样更新到页面 | 当前默认示范。打开「按批次排队分析」的实现细节，能看到复制路径和清空集合的两条语句 |
| 规划预览 · 更新与对比 | 下一版的阅读设计。8 个节点、9 条边，只展示设计说明，函数级双版本阅读仍在规划中 |
| Web 和旧版插件怎样读取项目说明 | 现有项目清单如何绑定源码并送到界面。VS Code 插件保留 0.3.0，停止更新和发布 |

Phase 0–3D 的解析、作者说明、增量监听、CLI、Web 和静态导出继续可用。当前自动刷新的是工作区分析。Git `--base` 检查已有说明是否可能过期。两者都不能直接提供历史提交的独立阅读视图。

Web 现在把单线项目流程按实际连线排成步骤，分支仍用关系图。收起目录、从步骤进入函数并返回、跳转相邻节点已经可用。[双版本样稿](design/README.md#试用双版本样稿)复用步骤列表，用演示数据试验左右换版和窄屏合并显示。接入实际版本时仍需落实 4B、4C 的快照与对齐规则。

## 4A 的后续验收

无 Git、无清单、无专用注释的 TypeScript 项目已通过桌面和手机检查，详见[验证记录](docs/validation.md)。后续将这个用例扩展到其他语言和不完整的语法树。

| 顺序 | 从哪里开始 | 需要做的事 |
| --- | --- | --- |
| 1 | [层级计算](packages/protocol/src/structure.ts) 与 [分析器](packages/core/src/analyzer.ts) | 对照 `FileAnalysis.symbols` 验证架构中的函数与原索引的范围 |
| 2 | [Web 入口](apps/web/src/App.tsx) 与 [项目导航](apps/web/src/WorkspaceNav.tsx) | 核对无清单仓库的架构入口、选中函数和已有说明之间的跳转 |
| 3 | [源码面板](apps/web/src/SourcePanel.tsx) 与 [项目详情](apps/web/src/ProjectNodeInspector.tsx) | 先展示所选符号的正确范围。有绑定时提供原有的流程和细节。没有解释时仍可阅读代码 |
| 4 | [项目示范测试](packages/core/src/narrative-demo.test.ts) 与 [Web 阅读测试](apps/web/src/graph-reading.test.tsx) | 增加无注释、嵌套同名函数、中文位置和解析失败用例，再验证现有示范和窄屏路径 |

**完成条件**见[实施计划 4A](docs/IMPLEMENTATION_PLAN.md)。记录从文件到源码的浏览器操作和实际命中的范围。只通过解析器测试、更新规划图或增加说明覆盖率，都不能证明这条路径已可用。

## 后续里程碑与容易踩到的问题

- **4B · P0**　用户点更新后生成指定版本的快照。复用 [ProjectIndex](packages/core/src/project-index.ts) 的按文件增量能力。当前 [源码接口](apps/cli/src/server.ts) 按路径读工作区，展示旧提交时必须按版本取源码。服务重启后也要区分启动实例与版本。
- **4C · P0**　两条历史并排阅读，单独更新一侧。试验用同一函数的 75、150、50 毫秒三个值。现有符号 ID 包含源码偏移，不能直接跨版本匹配。把匹配不确定、只在一侧存在和真实实现变化分开处理。
- **4D · P1**　读者主动请求 AI 解释。绑定原版源码和差异，按版本保存生成原文。旧请求完成时不能覆盖新版本。已有作者说明保留原文。
- **4E · P2**　评估离线交接。默认不带源码，能明确看到交接了哪一对版本和哪些说明。

[9 月计划](docs/archive/web-plan-2026-09.md)中的 M4 已取消。M1 中文示范、M2 标题卡片和按需源码继续沿用。导航、无障碍与独立读者评价随 Phase 4 各阶段核对。保留[阅读设计](design/README.md)的标题常显、悬停或聚焦预览、点击固定详情、不加左侧色条。Rive 只完成过制作链路试验。

## 开发与验证

- 当前交付面向 Linux、Node.js 24，支持 Python、C++、TypeScript、JavaScript 及 TSX、JSX。保持本地读取，不执行被分析项目，默认不上传源码。保留 `shishan/v1.2` 和 `shishan/project-v1` 兼容性。
- [解析器](packages/core/src/parser-engine.ts)使用 UTF-16 码元计算索引与列。沿用 [Unicode 测试](packages/core/src/unicode.test.ts) 的中文、emoji、换行和增量编辑对照。
- 修改已有叙事时参考 [Authoring Skill](skills/shishan-author/SKILL.md)和[协议](docs/protocol.md)。修改 Skill 时再做安装版同步、差异检查和 `quick_validate.py` 校验。
- 重新构建 Web 后重启已有 `serve` 进程，避免旧路由找不到新静态文件。接手时先检查 `git status` 和 `git log -1 --oneline`，保留未提交文件，尤其是 Web 组件、测试和文档。

在仓库根目录验证实现改动。

```bash
npm test
npm run typecheck
npm run build
npm run shishan -- check . --strict
git diff --check
```

[验证记录](docs/validation.md)区分了已测行为与未完成的试验。原协作分支为 `codex/shishan-phase-3b`，对应 [PR #1](https://github.com/Ork-Tech/shishan/pull/1)。代码状态以实际工作区和提交为准。
