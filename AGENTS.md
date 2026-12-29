# ShiShan 开发入口

在这个 Node 24 工作区先看 `git status --short --branch` 和 `git log -1 --oneline`，保留已有差异。读 [架构实施细则](ShiShan-架构实施细则.md) 确认事实归属，再按 [自动迭代框架细则](ShiShan-自动迭代框架细则.md) 验证。产品顺序见 [里程碑交接](MILESTONE_HANDOFF.md) 和 [Phase 4A](docs/IMPLEMENTATION_PLAN.md#4a--没有注释也能读代码)。

- [Protocol](packages/protocol/src) 定义公共契约和判断。[Core](packages/core/src) 从语法树提取事实。[CLI/MCP](apps/cli/src) 适配 Git、工作区和本地服务。[Web](apps/web/src) 只用 Protocol 与服务返回的数据。跨包走公开入口。
- 被分析项目只读，不能执行其中的代码。保留无 Git、无注释、无模型的源码阅读。修改样例用独立临时目录。
- 本仓根目录安装锁定依赖用 `npm ci`。改前后看 `npm run verify -- --plan`，运行 `npm run verify`。交付用 `npm run verify -- --full`，跨提交加 `--base <起点提交>`。仅看导入边界用 `npm run check:boundaries`。
- 先固定反例和正常对照。规则或验收依据变化单列复核，缺失、跳过、候选过期都要重查。全量及阅读路径会实测 Chromium 双屏。缺浏览器时运行 `npm exec -- playwright install chromium`，单独复跑用 `npm run test:browser`。不要在被分析项目中启动这些开发命令。
- 本地多轮验收用 `npm run verify:round -- --plan` 预览，按[整轮收尾](ShiShan-自动迭代框架细则.md#本地隔离验收和收尾)执行 `npm run verify:round -- --full`。只读复用依赖，保留回执和失败现场。
