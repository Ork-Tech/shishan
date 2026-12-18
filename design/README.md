# ShiShan 阅读设计

[花版标志](brand/README.md) · [Web 阅读组件](../apps/web/src/FlowReader.tsx) · [双版本样稿](reader/Preview.tsx) · [产品计划](../docs/IMPLEMENTATION_PLAN.md)

## 2026-12-17 · 把空间留给正在读的代码

顶部四个入口保持原位。点击「架构」查看模块，点击「阅读」接着上次的步骤。「Git 对比」与「改动计划」各自保留当前会话中的结果或草稿。

决定布局的是读者当前的动作。扫一遍流程时只看标题。选中一步，再看这一步的说明、已有细节和源码入口。核对两个版本时，共同的步骤仍然只占一行。

- **定位**　目录可收起，手机上从左上角展开。点项目名查看简介、函数数和覆盖率。出现警告或错误时，目录里才显示诊断。
- **阅读**　只有一条路径时，按连线顺序纵向排列。宽屏悬停或聚焦时在标题旁预览，点击固定。↑ 和 ↓ 切换步骤，Esc 收起。需要看连线时可切换到关系图。
- **追踪分支**　有分支、汇合、断点或环时直接打开图。在节点详情中点击相邻标题跳转。没有子步骤的函数直接显示已有说明，源码由读者主动打开。
- **返回**　关闭源码后回到原来的操作位置。从步骤进入函数后，点标题旁的返回箭头继续读刚才的流程。

## 试用架构样稿

```bash
npm run build:packages
node design/reader/build.mts /tmp/ShiShan-Architecture.html --architecture
node design/reader/build.mts /tmp/ShiShan-Reader.html --architecture --reader
```

两个入口共用[架构视图](../apps/web/src/ArchitectureView.tsx)。从「架构」点模块查看职责、子模块和引用，切换到「改动计划」试着把复核逻辑提取到单独的包，再核对计划。这个提取方案是示例。用 `--reader` 生成时首先打开阅读流程。

构建时记录当前仓库的模块、分支、文件路径和工作区变化，包括 Git 未忽略的新文件名。若本地同时有 `codex/shishan-phase-3-maintenance` 和 `codex/shishan-phase-3b`，还会保存两者的真实对比结果。若历史中也能读取 `6f85fb5` 和 `355245b`，默认先展示这次增量，点「两条分支」可切换回分支对比。离线文件只展示生成时的结果和六段示范源码，分享前请检查路径和内容。任意 Git 版本对比和实时复核请用[本地 Web](../docs/architecture-review.md)。

## 试用双版本样稿

在已安装依赖的仓库根目录运行以下命令。生成的单文件可以直接在浏览器打开，也可以离线使用。

```bash
npm run build:packages
node design/reader/build.mts /tmp/ShiShan-Reader.html
```

样稿用 [ProjectIndex](../packages/core/src/project-index.ts) 解析现有清单，只打包第一条示范流程、六段源码和 [Logo](../apps/web/public/shishan.png)。样稿和 Web 共用步骤列表。文件树、版本选择和差异展示留在样稿中，版本名和等待时间的改动为演示数据。

1. 打开页面，示范已停在 `schedule`。代码中的 `75` 来自 [server.ts](../apps/cli/src/server.ts)。点击文件路径可以收起或重新打开代码。
2. 点「示例对比」。A1 把等待时间改为 150 毫秒，B1 改为 50 毫秒。宽屏两栏对齐，窄屏共用相同的六行，只并列标出两种改法。
3. 左边选 A2，确认值变为 250 毫秒，右边仍是 B1。点交换按钮核对两侧是否一起换位。
4. 按 `/` 或 `⌘/Ctrl + K`，输入 `flush` 并回车。两个版本在这一步相同，只显示一段代码。点「定位改动」回到 `schedule`。
