# 看架构、比较分支、复核 AI 改动

[启动本地 Web](../README.md#快速体验) 后打开[项目架构](http://127.0.0.1:4173/?lang=zh-CN&view=architecture)。顶部固定四个入口。「架构」和「阅读」分别记住选中的模块和流程步骤。进入「Git 对比」或「改动计划」后，可随时切回去核对代码。对比结果与计划草稿在当前页面会话中保留。

## 先理解项目怎样运行

以 ShiShan 自己为例，Core 把源码整理成函数、流程和模块关系。CLI 启动本地服务，Web 请求索引并接收更新。Protocol 定义三者交换的数据。选择 Core 可以看到它引用了 Protocol，还有哪些模块在使用 Core。展开「引用文件」即可核对依据。在「相关流程」下点具体步骤即可开始阅读。点步骤路径里的模块名可定位到架构图。浏览器后退和前进能恢复先前的页面及选择。

**图上的箭头表示代码引用。** 例如 `apps/cli → packages/core` 表示 CLI 导入了 Core。浏览器通过 HTTP 请求本地服务，这段运行时交互可以从流程说明了解。图上的静态导入方向和消息流向可能不同。

模块根据目录划分。仓库根文件归到 `.`，应用、包、服务、库和源码目录下的子目录使用两级路径。可选的 [`.shishan/architecture.json`](../.shishan/architecture.json) 给项目和模块补充职责说明。普通仓库只要有可识别的源码，就能直接打开架构页。

## 在模块内部追踪改动

[打开本仓库的一次提交](http://127.0.0.1:4173/?lang=zh-CN&view=compare&left=6f85fb5&right=355245b&module=apps%2Fweb)。从 `6f85fb5` 到 `355245b` 有 11 项文件差异，顶层模块没有增删。Web 内部有 6 项差异，其中「项目数据」新增 2 个文件，「应用与导航」修改 1 个文件，「关系图」修改 3 个文件。点「显示全部」可以查看未改动的部分。

| 层级 | 看什么 | 本仓库示例 |
| --- | --- | --- |
| 第一层 | 整体依赖和大模块。对比分开标注新增模块、删除模块和已有模块内部的变化 | Web |
| 第二层，默认 | 展开子模块查看文件。对比时按新增、修改、删除、移动汇总 | 项目数据 → `src/update-summary.ts` |
| 第三层，可选 | 在右上角「设置」选「3 层」，展开下一级目录和文件里的函数。工作区可点函数查看源码 | `updatePathSummary` |

选择的层级保存在本机浏览器。子模块按目录自动划分，遇到 `src/editor/tools/format.ts` 这样的路径，第二层是 `editor`，第三层可展开 `tools`。平铺在同一目录的文件可以按职责分组。在 [项目说明](../.shishan/architecture.json) 的模块条目中加入 `sections` 即可。

```json
{
  "modules": {
    "apps/web": {
      "sections": {
        "项目数据": ["src/update-summary.ts", "src/update-summary.test.ts"],
        "编辑器": ["src/editor/"]
      }
    }
  }
}
```

路径相对于模块目录，以斜线结尾时匹配该目录下的文件。首个匹配的分组生效，其余文件仍按目录归类。历史对比优先使用当前仓库的显示名称和分组，源码、函数与依赖均来自各自的版本。分组只改变展示方式。

## 比较两个版本

1. 左侧填写起始分支或提交，右侧填写目标分支或提交。两侧都从本地 Git 读取。留空右侧可对照工作区，包括 Git 未忽略的新文件。
2. 点击「比较」。结果记录解析出的提交哈希、直接文件差异、模块增删和跨模块依赖变化。文件列表中 A、M、D、R、T 依次表示新增、修改、删除、重命名和类型变化。
3. 如果两支已分叉且有唯一可用的共同起点，展开「左侧相对起点」和「右侧相对起点」可分别查看各自改过的路径。重命名同时计入新旧路径，方便发现一人移走文件、另一人仍改原文件的情况。两侧修改同一路径值得复核，是否冲突要再查实际内容。
4. 点高亮的模块看对应路径。浅黄色表示通过依赖关系找到的使用方。它们值得复核，实际行为是否变化还需要验证。

比较完成后，地址栏保留固定的提交哈希和选中模块。历史分析先固定提交哈希，再从 Git 对象库读取清单和文件，保持工作区及当前分支原样。两侧使用**当前项目**的源码筛选配置。文件差异则使用完整的 Git 路径列表，包含文档和配置，所以文件差异数可能超过图中涉及的源码文件数。工作区会继续变化，需要可复现的对比时用两个提交。

## 在 AI 改码前讨论影响范围

先准备一个目标，例如「把计划核对提取为单独的包，让 Web 和 MCP 共用」。在「改动计划」逐行粘贴预期文件路径，或者粘贴下面的示例计划。也可以把这个目标交给接入 ShiShan 的 AI 生成计划。

```json
{
  "title": "把计划核对移入独立模块",
  "files": [
    "apps/cli/src/mcp.ts",
    "apps/web/src/ArchitectureView.tsx",
    "packages/review/src/index.ts"
  ],
  "dependencies": [
    { "action": "add", "from": "apps/cli", "to": "packages/review" },
    { "action": "add", "from": "apps/web", "to": "packages/review" },
    { "action": "add", "from": "packages/review", "to": "packages/protocol" }
  ]
}
```

橙色模块对应计划直接修改的文件或依赖声明，黄色模块是沿依赖关系逆向查到的使用方。绿色虚线表示建议新增依赖，红色虚线表示建议移除依赖。计划里的 `from` 是引用方，`to` 是它依赖的模块。计划可以包含尚未创建的文件。

**如何估计进展**　点「核对工作区」，按起始提交检查下列证据。

| 问题 | 可核对的证据 |
| --- | --- |
| 哪些计划文件已经涉及 | 从起始提交到工作区有差异的计划路径 |
| 哪些文件还需要确认 | 计划内尚未产生净差异的路径 |
| 有没有超出计划 | 其他变动路径、计划外的跨模块依赖增删 |
| 架构变更是否出现 | 计划中的依赖增删与实际检测到的增删逐条比对 |
| 任务能否验收 | 对照需求和相关测试，核实预期行为与兼容性 |

进度条只衡量计划路径中已有差异的比例。文件改过并不能证明功能已经交付。原来就存在的未提交内容也会出现在工作区差异中。建议在 AI 开始前留一份对比结果，避免把已有改动计入本次任务。可在计划中用 `base` 指定完整的起始提交哈希，MCP 生成计划时会自动填入当前 HEAD。

核对后，图上只标出已确认的依赖增删。以移除 `app → core` 为例，若起点确有导入、当前引用方的相关文件都已查清且没有导入，显示「已观察到」。仍有一个文件导入，或起点本来就没有这条依赖，显示「尚未观察到」。如果关键文件超限或解析失败，展开「证据不足」查看版本、路径和原因。确认新增依赖也需要查清起点。

## 接入本地 MCP 客户端

先在本仓库运行 `npm ci` 和 `npm run build:packages`。将绝对路径换成本机安装目录和要分析的仓库。在支持 `mcpServers` 的客户端里，配置可以写成下面这样。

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

命令使用 [MCP 标准输入输出传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio)。由客户端启动进程，不额外监听网络端口。直接运行编译好的入口可以让标准输出只包含协议消息。要用返回的预览链接，另行启动同一仓库的 Web 服务。Web 端口自定义时给 `mcp` 也传入相同的 `--port`。

| 入口 | 用法 |
| --- | --- |
| 提示词 `plan_architecture` | 传入 `goal`，由当前 AI 客户端梳理职责变化、文件、预计新增或删除的依赖和测试。 |
| 工具 `get_architecture` | 不带参数读取架构和本地分支。传 `module` 查看该模块的文件与引用依据。 |
| 工具 `preview_change` | 传入 `{ "plan": ... }`，得到规范化计划、直接模块、关联使用方和复核依据。较短的计划会返回本机 Web 预览链接，较长的可粘贴 `plan` 对象。 |
| 工具 `compare_refs` | 传入 `left`、可选的 `right` 和 `plan`。核对原计划时让 `left` 指向 `plan.base`。按 `nextOffset` 继续取文件与重叠路径，每页 200 条。 |

三个工具都支持 `depth` 和 `module`。默认 `depth: 2` 返回 `structure` 摘要。传入模块 ID 可展开该模块的文件树，`depth: 3` 再包含下一级目录和命名函数。路径行号从 1 开始。指定模块只限定结构详情，对比的文件总数和整体影响范围仍覆盖全项目。

`compare_refs` 的 `dependencyReviews` 列出可见的依赖差异。核对计划时逐条读 `planReview.dependencies` 的 `status`、`reason`、`evidence` 和 `gaps`。只有 `observed` 的兼容布尔值为 true，`pending` 和 `unknown` 均为 false。旧的顶层 `dependencies` 与 `planReview.outsideDependencies` 只含已确认的变化。还要检查 `planReview.unknownDependencies`、两侧的 `incomplete` 和 `gaps`，并沿 `nextOffset` 读到 null。

1. `get_architecture({})` 查模块 ID、子模块和依赖方向。
2. `get_architecture({"module":"apps/web","depth":3})` 在 `children`、`files` 和 `members` 中找到目标位置。
3. 用 `preview_change` 提交计划，检查计划路径的分组和关联使用方。可以同时传入 `module` 与 `depth`。
4. `compare_refs({"left":"6f85fb5","right":"355245b","module":"apps/web","depth":3})` 返回 `state: "internal"`，Web 的文件计数为 `added: 2`、`modified: 4`。跨组移动时，新旧位置分别保留路径记录。

可以直接对 AI 说「先用 ShiShan 看架构，把改动计划和测试范围给我看。实现后用原来的起点再比较一次，列出计划外差异。」

工具返回模块、仓库路径、描述、函数名、位置和差异信息，代码编辑仍由 AI 客户端执行。预览链接的片段含计划文本和文件路径，打开链接会在浏览器读取这份计划。外部客户端如何处理工具结果取决于它自己的配置。

## 分析范围

- [模块提取](../packages/core/src/architecture.ts)使用 Tree-sitter 识别常见 JS/TS 静态导入、重导出、字面量加载、Python 导入和 C/C++ 引号头文件。能定位到当前文件集或仓库内包名时才连线。类型引用也可能形成依赖。动态拼接、构建器别名、服务间请求和运行时调用可能缺失。
- [历史分析](../apps/cli/src/architecture.ts)按版本设置 3,000 个文件及 24 MiB 的读取预算，包含元数据。单文件上限 2 MiB。超限、读取或解析异常的源码路径列在「依赖分析不完整」中。此时应回到源码复核依赖变化。
- [Web](../apps/web/src/ArchitectureView.tsx) 和 [MCP](../apps/cli/src/mcp.ts) 复用[范围计算](../packages/protocol/src/architecture.ts)。[层级计算](../packages/protocol/src/structure.ts)在同一文件内按限定名称匹配函数，Git 确认重命名时沿用旧路径。仅仅移动行号不会改变函数指纹。函数文本包含注释和格式，变化表示需要复核。同名多义项标为待核对，解析不完整时跳过函数判断。历史源码并排阅读见[后续计划](IMPLEMENTATION_PLAN.md)。
