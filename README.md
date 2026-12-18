<h1 align="center"><img src="apps/web/public/shishan.png" width="48" alt="" align="absmiddle" /> ShiShan</h1>

<p align="center">在本地查看模块依赖，沿流程读到源码，用 Git 对比找出变动的函数。</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a> / <a href="#快速体验">快速体验</a> · <a href="#接入-mcp">MCP</a>
</p>

<picture>
  <source media="(max-width: 600px)" srcset="docs/images/compare-mobile-zh.png">
  <img src="docs/images/compare-zh.png" alt="Git 对比中选中 Web，右侧展开「项目数据」，显示新增函数 updatePathSummary" width="100%">
</picture>

[这次提交](https://github.com/Ork-Tech/shishan/commit/355245b2aa1369c48b49514eff0779454abbb4f2)没有增删顶层模块。Web 内部新增了 2 个文件，修改了 4 个。在「项目数据」里展开 `update-summary.ts`，就能看到新增的 `updatePathSummary`。

## 快速体验

在装有 Git 和 Node.js 24 的 Linux 环境中，拉取包含新版 Web 界面和示例提交的分支。

```bash
git clone --branch codex/shishan-phase-3b https://github.com/Ork-Tech/shishan.git
cd shishan
npm ci
npm run build:packages
npm run build:web
node apps/cli/dist/main.js serve .
```

打开[本地架构图](http://127.0.0.1:4173/?lang=zh-CN&view=architecture)。要读自己的仓库，把最后一行的 `.` 换成项目路径。架构图直接从源码生成，无需预先写注释或配置 AI。

支持 Python、C++、TypeScript、JavaScript，以及 TSX 和 JSX。默认展示模块和子模块。在右上角选 **设置 → 3 层**，可以继续展开子目录和命名函数。

## 用 ShiShan 读这个仓库

**保存文件后，页面为什么要等一下才更新？**

1. 打开[架构](http://127.0.0.1:4173/?lang=zh-CN&view=architecture&module=apps%2Fcli)，选 **CLI**。图上的箭头指向它引用的 Core 和 Protocol。右侧「相关流程」列出了 CLI 参与的步骤。
2. 点「合并连续保存事件」进入[阅读](http://127.0.0.1:4173/?lang=zh-CN&view=reader&flow=code-narrative-pipeline&step=collect-changes)，再点 **打开源码**。[`schedule`](apps/cli/src/server.ts) 每次保存都重置计时器，最后一次保存后等 75 毫秒，再把这批文件交给 `flush`。切回「架构」时，CLI 仍在选中状态。

<details>
<summary>查看架构图和源码面板</summary>

![CLI 的依赖、子模块和相关流程](docs/images/architecture-zh.png)

![阅读页的第 2 步和右侧高亮的 setTimeout(flush, 75)](docs/images/reader-zh.png)

</details>

**这次改了哪些模块？哪些依赖方也需要检查？**

3. 打开[Git 对比](http://127.0.0.1:4173/?lang=zh-CN&view=compare&left=6f85fb5&right=355245b&module=apps%2Fweb)，复现页首的 `6f85fb5 → 355245b`。Web 和 Core 有直接改动。CLI 引用了 Core，图中用黄色提示你复核它。换成两条从同一提交分出的本地分支，还能分别查看两边改过的路径。右侧留空即可对比工作区。
4. 打开[改动计划](http://127.0.0.1:4173/?lang=zh-CN&view=plan#plan=%7B%22title%22%3A%22%E6%8A%8A%E8%AE%A1%E5%88%92%E6%A0%B8%E5%AF%B9%E7%A7%BB%E5%85%A5%E7%8B%AC%E7%AB%8B%E6%A8%A1%E5%9D%97%22%2C%22files%22%3A%5B%22apps%2Fcli%2Fsrc%2Fmcp.ts%22%2C%22apps%2Fweb%2Fsrc%2FArchitectureView.tsx%22%2C%22packages%2Freview%2Fsrc%2Findex.ts%22%5D%2C%22dependencies%22%3A%5B%7B%22action%22%3A%22add%22%2C%22from%22%3A%22apps%2Fcli%22%2C%22to%22%3A%22packages%2Freview%22%7D%2C%7B%22action%22%3A%22add%22%2C%22from%22%3A%22apps%2Fweb%22%2C%22to%22%3A%22packages%2Freview%22%7D%2C%7B%22action%22%3A%22add%22%2C%22from%22%3A%22packages%2Freview%22%2C%22to%22%3A%22packages%2Fprotocol%22%7D%5D%7D)，预览如何把核对计划的逻辑提取到独立的 `review` 包。点 **编辑计划**，把示例换成自己的文件列表。每行填一个相对仓库根目录的路径，再点 **预览影响**。改完点 **核对工作区**，查看还没动过的文件和超出计划的改动。

<details>
<summary>查看新增依赖和进度计算示例</summary>

![改动计划中 CLI 和 Web 通过绿色虚线指向计划新增的 review 包](docs/images/plan-zh.png)

绿色虚线表示计划新增的依赖。图中的 CLI 和 Web 都将引用 `review`，后者依赖 Protocol。

进度条统计相对起始提交已有差异的计划路径。例如计划改 3 个文件，其中 2 个有差异，进度就是 2/3。原有的未提交改动也会计入，功能是否完成还要看测试。

</details>

## 接入 MCP

让 AI 在写代码前先交代改动范围，完成后用同一个起点复核。

> 我想把核对计划的逻辑提取成独立包。先用 ShiShan 看看会影响哪些模块。列出预计要改的文件、依赖和测试，给我看预览。实现后从同一个提交再比一次，标出计划外的改动。

<details>
<summary>配置本地 MCP 服务，复现页首的 Git 对比</summary>

完成上面的构建后，给支持 `mcpServers` 的客户端添加以下配置。把两个路径分别换成 ShiShan 入口和目标仓库的绝对路径。

```json
{
  "mcpServers": {
    "shishan": {
      "command": "node",
      "args": ["/path/to/shishan/apps/cli/dist/main.js", "mcp", "/path/to/project"]
    }
  }
}
```

客户端通过标准输入输出启动只读服务。要打开返回的预览链接，请同时对目标仓库运行 `serve`。自定义端口时给两个命令传入相同的 `--port`。

| 入口 | 用途 |
| --- | --- |
| `get_architecture` | 看模块和引用，传入 `module` 和 `depth` 展开结构 |
| `plan_architecture` | 提示词，让当前 AI 客户端根据目标拟定计划 |
| `preview_change` | 预览文件和依赖的增删，找出需要复核的使用方 |
| `compare_refs` | 比较两个版本，或将 `left` 设为 `plan.base` 并传入 `plan` 来核对工作区 |

在本仓库调用 `compare_refs` 时传入以下参数，就能看到 Web 内部的 6 项文件变化。

```json
{ "left": "6f85fb5", "right": "355245b", "module": "apps/web", "depth": 3 }
```

[架构与 MCP 使用指南](docs/architecture-review.md)包含分叉历史、计划格式和依赖分析的范围。

</details>

## 命令与开发

<details>
<summary>CLI 命令和离线导出</summary>

在仓库根目录使用 `npm run shishan -- <命令>`。省略 `[root]` 时读取当前目录。

| 命令 | 作用 |
| --- | --- |
| `init [root]` | 创建默认 `.shishanrc.json`，保留已有配置 |
| `scan [root] [--json]` | 查看函数覆盖率、诊断和解析统计 |
| `check [root] [--strict] [--base HEAD]` | 检查说明与源码的绑定和时效，严格模式下警告也会导致失败 |
| `export [root] [--out file]` | 导出符合 JSON Schema 的分析结果 |
| `serve [root] [--port 4173]` | 启动本地 Web 服务并监听源码变化 |
| `mcp [root] [--port 4173]` | 启动只读 MCP 服务，端口用于生成本地链接 |
| `export-site [root] [--out directory]` | 导出静态阅读页，需要源码时加 `--include-source` |
| `annotate-plan [root] [--out path]` | 为缺少说明的函数生成待审核草稿，保留已有计划 |
| `annotate-apply [root] [--plan path]` | 预演已批准的注释，显式加 `--write` 才写入源码 |

用[四语言示例](fixtures/polyglot)试跑并打开[静态阅读页](http://127.0.0.1:8080)。

```bash
npm run shishan -- scan fixtures/polyglot
npm run shishan -- check fixtures/polyglot --strict
npm run shishan -- export-site fixtures/polyglot --out /tmp/shishan-demo
python3 -m http.server 8080 --bind 127.0.0.1 --directory /tmp/shishan-demo
```

</details>

<details>
<summary>给自己的项目添加分组和阅读流程</summary>

- [`.shishan/architecture.json`](.shishan/architecture.json) 给模块命名、补充职责，用 `sections` 把一组文件归到同一子模块。未匹配的文件按目录分组。
- [`.shishan/project.json`](.shishan/project.json) 把跨文件的步骤串成流程。每一步可以通过路径和函数名定位到源码。参考[四语言项目清单](fixtures/polyglot/.shishan/project.json)。
- `@shishan` 可以给函数和关键语句补说明。「阅读」的函数列表收录已有说明的文件。保存后服务会更新索引，说明文字由作者维护。函数变了而说明没变时，`check --base HEAD` 会用 `SHISHAN501` 提醒复核。

[注释协议](docs/protocol.md) · [进阶示例](fixtures/advanced) · [ShiShan Authoring Skill](skills/shishan-author)

</details>

<details>
<summary>构建、测试与增量分析基准</summary>

[Core](packages/core) 用 Tree-sitter 建立索引，[CLI](apps/cli) 合并保存事件并把变化发给 [Web](apps/web)。三者通过 [Protocol](packages/protocol) 共享数据结构。重新构建 Web 后请重启 `serve`，让服务加载新的静态文件。

```bash
npm test
npm run typecheck
npm run build
npm run shishan -- check . --strict
npm run benchmark:incremental -- --files=250
```

[技术架构](docs/architecture.md) · [验证记录](docs/validation.md) · [依赖版本](package-lock.json) · [里程碑交接](MILESTONE_HANDOFF.md)

</details>

## 路线图

当前在验证无注释仓库中函数定位的准确性。后续按优先级推进以下工作。

| 优先级 | 里程碑 | 目标 |
| --- | --- | --- |
| P0 | 4A → 4C | 核对函数定位，按需保存和增量更新版本快照，并排阅读两份历史源码、单独更新一侧 |
| P1 | 4D | 让 AI 按需解释函数和差异，按版本保留解释 |
| P2 | 4E | 将选定版本和说明一起交给同事离线复核 |

[产品优先级](docs/PRD.md) · [双版本流程图](docs/versioned-code-map.md) · [交互样稿](design/README.md#试用双版本样稿) · [验收标准](docs/IMPLEMENTATION_PLAN.md)

Web 是当前入口。[VS Code 插件](apps/vscode/README.md)已于 0.3.0 版停止更新。

---

[ShiShan 名字与标志的来历](design/brand/README.md) · [MIT 许可证](LICENSE.md)
