# <img src="apps/web/public/shishan.png" width="52" alt="" /> ShiShan

**接手一座「屎山」，从哪里开始读？**

ShiShan 是一个本地代码阅读工具，名字取自「屎山代码」。接手一个改过很多轮的项目，往往要从一个具体问题查起。比如，保存文件后，页面为什么比以前更新得慢了？沿着项目流程找到负责等待的函数，就知道该去哪里核对这段逻辑。

**下一版的目标是选一个版本读项目，选两个版本看变化。** 开发者照常写代码。读者在本地 Web 页面点「更新」，ShiShan 才整理这次要看的代码。仓库无需预先补写专用注释。

[当前版本怎么用](#快速体验) · [架构与 MCP](docs/architecture-review.md) · [交互样稿](design/README.md#试用双版本样稿) · [双版本示例](docs/versioned-code-map.md) · [产品优先级](docs/PRD.md) · [里程碑](docs/IMPLEMENTATION_PLAN.md)

## 从架构看影响范围

本地 Web 默认打开「架构」。点一个模块，查看它的子模块、引用和相关流程。右上角「设置」可切换到三层，继续展开子目录和文件里的命名函数。

- **阅读**　从 CLI 点「合并连续保存事件」，直接进入对应步骤。点路径中的 `apps/cli` 定位到模块。顶部切换页面时各自保留选择，浏览器后退可回到之前的位置。
- **Git 对比**　选两个分支或提交，右侧留空可对照工作区。[试读一次增量](http://127.0.0.1:4173/?lang=zh-CN&view=compare&left=6f85fb5&right=355245b&module=apps%2Fweb)。Web 的「项目数据」新增了 2 个文件，另有 4 个文件被修改，顶层模块保持不变。
- **改动计划**　动手前列出预计修改的文件和依赖，查看直接涉及的模块和需要复核的使用方。改完后点「核对工作区」，检查哪些路径还没涉及、哪些改动超出了计划。进度条表示有差异的计划路径占比。
- **接入 AI**　通过[本地 MCP 服务](docs/architecture-review.md#接入本地-mcp-客户端)，让 AI 根据任务先给出架构改动建议，完成后按原来的起始提交核对。

## 下一版的阅读流程

下图是按版本阅读的目标流程。现有对比页可以追踪模块、文件和命名函数的增删改。逐函数并排阅读、持久化快照和按需解释仍在规划中。

```mermaid
flowchart TB
  pick["选择版本，点击更新"] --> cache{"有可用快照吗？"}
  cache -->|没有| scan["从源码提取文件和函数"]
  cache -->|有| diff["找出变更，复用未变部分"]
  scan --> codeMap["按版本保存代码关系图"]
  diff --> codeMap
  codeMap -->|一个版本| tree["展开项目树，查看源码"]
  codeMap -->|两个提交| pair["并排核对同一函数"]
  tree -.-> explain["按需请求 AI 解释"]
  pair -.-> explain
  classDef primary fill:#224c3c,stroke:#224c3c,color:#ffffff
  classDef plain fill:#f5f8f5,stroke:#91a79a,color:#1f342b
  classDef choice fill:#e3f1ea,stroke:#59816f,color:#183d2e
  classDef optional fill:#fff6e4,stroke:#b89554,color:#60401a
  class pick,codeMap primary
  class scan,diff plain
  class cache,tree,pair choice
  class explain optional
```

快照保存某一版代码的分析结果。代码关系图（Code Graph）记录文件、函数和能确认的引用关系，页面按树展开这些内容。同一函数可以从不同流程进入。虚线表示可选操作，读者随时可以直接核对源码。

假设两个人都改了 [`schedule`](apps/cli/src/server.ts) 里合并连续保存事件的等待时间。对比页会把同一个函数对齐，并标出两边各自相对共同起点的变化。

| 共同起点 | 左侧 · 甲的 A1 | 右侧 · 乙的 B1 |
| --- | --- | --- |
| 等待 75 毫秒 | 等待 150 毫秒，增加 75 毫秒 | 等待 50 毫秒，减少 25 毫秒 |

甲后来提交 A2，读者可以只更新左侧。右侧仍停在 B1，迟到的 A1 解释也只保存在 A1 下。这样两个人即使在不同时间工作，也能回到同一对提交讨论。

## 产品优先级与里程碑

| 优先级 | 阶段 | 用户能完成的事 |
| --- | --- | --- |
| P0 | 4A · 当前任务 | 查看全局依赖，从模块进入文件、函数和源码 |
| P0 | 4B | 点「更新」读取指定提交，复用未变结果，保留上次可读版本 |
| P0 | 4C | 对比两条开发历史，核对计划范围，并排定位函数，单独更新一侧 |
| P1 | 4D | 按需让 AI 解释选中的函数或差异，回看该版本的原始解释 |
| P2 | 4E | 把选定版本和说明交给同事离线复核 |

Phase 4 已提供多层架构、Git 对比与计划复核。Web 是主入口，CLI 继续提供本地分析服务。VS Code 插件保留 0.3.0，停止更新。各阶段的验收用例见[实施计划](docs/IMPLEMENTATION_PLAN.md)。

## 快速体验

当前版本支持 Linux 和 Node.js 24。首次在仓库根目录运行以下命令。

```bash
npm ci
npm run build:packages
npm run build:web
node apps/cli/dist/main.js serve .
```

打开[项目架构](http://127.0.0.1:4173/?lang=zh-CN&view=architecture)了解整个仓库，或在[阅读页](http://127.0.0.1:4173/?lang=zh-CN&view=reader)选一条流程。

- **看当前实现**　打开「保存代码后，说明怎样更新到页面」，选「合并连续保存事件」→「打开源码」，核对 75 毫秒的等待时间。再选「按批次排队分析」→「实现细节」，点击说明，查看为什么要先复制路径再清空集合。
- **看下一版设计**　选择「规划预览 · 更新与对比」。点击节点可以读设计说明。这些节点暂时没有可跳转的实现。

单线流程按连线顺序列出，点击标题就地展开。用 ↑ 和 ↓ 移动，按 Esc 收起。点「关系图」可以看连线，含分支的流程默认进图。打开图中节点后，点「来自」或「前往」旁的标题可继续跳转。左上角可以收起目录，点项目名查看统计。

[双版本交互样稿](design/README.md#试用双版本样稿)可离线试用。它从本仓库摘出六段代码，用示例版本演示独立换版和左右交换。要比较任意本地分支，请用顶部的「Git 对比」。

当前解析器能索引 Python、C++、TypeScript、JavaScript 及 TSX、JSX 中的命名函数。Web 函数列表目前只收录有叙事的文件，项目流程来自 [`.shishan/project.json`](.shishan/project.json)。代码保存后，本地服务自动更新已有分析和绑定，说明文字仍由作者维护。

当前的 Git `--base` 用于检查说明是否可能过期。默认与 `HEAD` 比较，函数实现变动而说明完全没变时会提示 `SHISHAN501`。并排浏览两个提交安排在 4C。

## 当前版本的工具

在本仓库中可以用 `npm run shishan -- <command>` 代替全局命令。四语言示例可用以下命令检查。

```bash
node apps/cli/dist/main.js scan fixtures/polyglot
node apps/cli/dist/main.js check fixtures/polyglot --strict
```

| 命令 | 作用 |
| --- | --- |
| `shishan init [root]` | 创建默认 `.shishanrc.json`，已有文件不会覆盖 |
| `shishan scan [root] [--json]` | 扫描项目并输出覆盖率、诊断和解析统计 |
| `shishan check [root] [--strict] [--base HEAD]` | 校验语法、绑定和 Git freshness；`--strict` 将 warning 作为失败 |
| `shishan export [root] [--out file] [--base HEAD]` | 导出带 freshness 诊断、符合 JSON Schema 的完整 IR |
| `shishan serve [root] [--port 4173] [--base HEAD]` | 启动仅监听 loopback 的本地 Web 服务和增量监听 |
| `shishan mcp [root] [--port 4173]` | 通过标准输入输出提供只读架构、计划预览与 Git 对比工具。端口用于生成 Web 链接 |
| `shishan export-site [root] [--out directory]` | 导出静态站点；默认不含源码，`--include-source` 显式打包源码 |
| `shishan annotate-plan [root] [--out path]` | 为无叙事函数生成 summary 为空、status 为 draft 的人工审核计划 |
| `shishan annotate-apply [root] [--plan path] [--write]` | 校验 approved 项；默认 dry-run，显式 `--write` 后才原子替换源文件 |

`annotate-plan` 不会覆盖已有审核计划；如需重新生成，先明确移动或删除旧 plan，避免丢失人工填写的 summary 和审批状态。

### 导出只读站点

```bash
node apps/cli/dist/main.js export-site fixtures/polyglot --out /tmp/shishan-demo
python3 -m http.server 8080 --directory /tmp/shishan-demo
```

然后打开 [http://127.0.0.1:8080](http://127.0.0.1:8080)。该页面不需要 ShiShan API、Git、模型 API 或外网。默认只能看叙事；只有确认接收者可以阅读源码时才添加 `--include-source`。

## 已有注释和项目说明

当前版本用 `@shishan` 描述函数与关键步骤，用 `.shishan/project.json` 组织跨文件的项目流程。解析器校验说明对应的源码位置。文字是否准确，仍需结合实现判断。下一版将保留这些说明作为可选输入。

<details>
<summary>查看 Python 注释示例和绑定规则</summary>

```python
# @shishan function calculate-order
# @summary Calculate a normalized order total
# @input raw item prices
# @output discounted total
def calculate_order(prices):
    # @shishan detail normalize-prices
    # @summary Materialize prices and calculate the subtotal
    # @covers statements=2
    prices = list(prices)
    total = sum(prices)

    # @shishan branch apply-discount
    # @summary Apply a discount to sufficiently large orders
    # @condition total is at least 100
    if total >= 100:
        total *= 0.9

    # @shishan step return-total
    # @summary Return the final numeric total
    return total
```

`detail` 默认绑定下一条 AST 语句。`@covers statements=2` 表示连续两条同层语句；它会作为函数或流程节点上的实现说明出现，不会制造新的流程节点或边。

`call`、`error`、`async` 会分别校验真实调用、异常边界和等待/协程语法；awaited call 应写成一个 `async` 节点，并可用 `@target` 保留调用目标。四语言完整样例见 [fixtures/advanced](fixtures/advanced)。

完整规范见 [docs/protocol.md](docs/protocol.md)，四语言可运行样例见 [fixtures/polyglot](fixtures/polyglot)。

</details>

愿意随代码维护说明的团队可以使用 [ShiShan Authoring Skill](skills/shishan-author)。[四语言项目清单示例](fixtures/polyglot/.shishan/project.json)展示如何把项目节点定位到具体函数。

## 本地开发与验证

[核心解析器](packages/core)通过 [Tree-sitter 和叙事协议](docs/protocol.md) 建立函数索引。[本地服务](apps/cli)合并保存事件，跳过内容未变的文件，把变化部分发送给 [Web](apps/web)。[技术架构](docs/architecture.md)记录了当前实现、源码读取范围和静态导出限制。

重新构建 Web 后需要重启 `serve`，让服务登记新生成的静态文件。普通源码保存无需重启。

```bash
npm test
npm run typecheck
npm run build
npm run shishan -- check . --strict
npm run benchmark:incremental -- --files=250
```

[验证记录](docs/validation.md)包含四语言示例、静态导出、增量更新和 Hono 试用结果。接手开发前请读[当前里程碑交接](MILESTONE_HANDOFF.md)。

<details>
<summary>旧版 VS Code 插件 0.3.0（Linux，已停止更新）</summary>

扩展位于 [apps/vscode](apps/vscode)。它贡献独立的 ShiShan Activity Bar：上方 `Narrative Preview` 直接显示与 Web 同语义的节点卡片，节点可在侧边栏内切换概览、函数流程和实现细节；下方 `Project Outline` 保留紧凑树形导航。清单节点无需启动浏览器即可查看，只有首次展开函数/细节时才惰性复用本地 CLI snapshot；源码跳转仍限制在当前 workspace。

构建、打包并安装：

```bash
npm run package -w shishan-vscode
code --install-extension apps/vscode/shishan-vscode-0.3.0.vsix --force
```

安装后还可执行：

- `ShiShan: Open Project Narrative`：复用或启动 loopback Web 服务，并默认打开整体 Overview；
- `ShiShan: Check Narrative Freshness`：运行 `check --strict --base HEAD`；
- `ShiShan: Refresh Project Narrative`：重新读取项目叙事树；
- Web 源码面板的 `Open in VS Code`：通过扩展 URI Handler 回到对应文件和位置。

`shishan.language` 可设为 `auto`、`en` 或 `zh-cn`；它同时控制 Activity Bar 运行时文案和从扩展打开的 Web 界面语言。

URI Handler 会拒绝绝对路径、目录穿越和不属于当前 workspace 的文件。扩展不包含独立解析器，只作为 CLI/Web 的薄适配层；在非 ShiShan 源码仓库中使用 Web 命令时，需要把 `shishan.cliPath` 指向已构建的 `apps/cli/dist/main.js`。

早期的 Python 折叠实验保留在 [src](src) 和 [smoke-test.js](scripts/smoke-test.js)。

</details>

## 主要第三方依赖

| 依赖 | 用途 | 许可证 |
| --- | --- | --- |
| Tree-sitter 与四语言 grammar | 容错 AST 与增量解析 | MIT |
| Ajv | JSON Schema 校验 | MIT |
| Fastify / Chokidar | 本地服务与文件监听 | MIT |
| React / React Flow | Web UI 与流程图 | MIT |
| Dagre / ELK.js | 小图同步布局 / 大图 Worker 布局 | MIT / EPL-2.0 OR GPL-3.0-or-later |
| Vite / Vitest | Web 构建与测试 | MIT |

依赖版本锁定在 [package-lock.json](package-lock.json)。Vite 构建会生成第三方许可证汇总。

## 文档

- [产品需求与优先级](docs/PRD.md)
- [按需更新与双版本阅读](docs/versioned-code-map.md)
- [Phase 4 实施计划与验收标准](docs/IMPLEMENTATION_PLAN.md)
- [当前里程碑交接](MILESTONE_HANDOFF.md)
- [现有协议](docs/protocol.md) · [技术架构](docs/architecture.md) · [验证记录](docs/validation.md)
- [阅读体验设计记录](design/README.md)
- [MIT License](LICENSE.md)
