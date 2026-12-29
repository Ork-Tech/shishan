# ShiShan 技术架构

## 当前架构 · 从计划到实际差异

Web 和 AI 客户端共用一套模块划分和影响范围计算。浏览器通过本地 HTTP 访问，AI 客户端通过标准输入输出调用 MCP。两个入口都在请求时读取仓库。[使用示例和分析范围](architecture-review.md)列出了工作区、历史提交和计划分别包含的数据。

```mermaid
flowchart LR
  work["源码与本地 Git"] --> scan["CLI 固定版本并读取文件"]
  scan --> core["Core 提取模块和静态依赖"]
  core --> map["全局架构"]
  map --> draft["Web 填写计划或 AI 通过 MCP 提案"]
  draft --> scope["预览直接改动与需要复核的模块"]
  scope --> edit["开发者或 AI 编辑代码"]
  edit --> diff["比较起始提交与目标版本"]
  map --> diff
  diff --> review["复核文件和依赖增删"]
  draft --> review
```

- [CLI](../apps/cli/src/architecture.ts) 读取当前目录或 Git 对象。历史比较先把两个引用解析为提交，单独计算端点差异和各自相对共同起点的差异。
- [Core](../packages/core/src/architecture.ts) 提取文件间引用并聚合到模块。[Protocol](../packages/protocol/src/architecture.ts) 定义数据结构、校验计划、沿引用反方向计算使用方并复核计划。
- [Web](../apps/web/src/ArchitectureView.tsx) 请求 `GET /api/architecture` 和 `GET /api/compare?left=…&right=…`。[MCP](../apps/cli/src/mcp.ts) 直接调用相同的本地分析函数。静态站点只保留原阅读功能。

## Phase 4 规划 · 读者触发的版本更新

下图展示[下一版阅读流程](versioned-code-map.md)中的一次单侧刷新。读者当前看着 A1 和 B1，决定把左侧更新到 A2。右侧保留原有快照。结构分析完成后就能继续浏览，解释由读者另行请求。

```mermaid
sequenceDiagram
  actor User as 读者
  participant Web as 左侧视图
  participant Index as 本地索引
  participant Git as Git 仓库
  participant Explain as 可选的 AI
  User->>Web: 更新左侧
  Web->>Index: 请求新版本
  Index->>Git: 固定 A2，比较 A1
  Git-->>Index: 变更和 A2 源码
  Index->>Index: 更新图，保存快照
  Index-->>Web: A2 快照和请求标识
  alt 请求有效
    Web->>Web: 切到 A2，对齐 B1
  else 已切换
    Web->>Web: 保留当前选择
  end
  opt 读者在 A2 请求解释
    User->>Web: 解释选中的变化
    Web->>Index: 请求解释 A2 与 B1
    Index->>Explain: 选中节点和相关差异
    Explain-->>Index: 返回解释原文
    Index->>Index: 关联 A2、B1 和节点
    Index-->>Web: 选择仍匹配时显示
  end
```

| 现有能力 | Phase 4 需要补齐的部分 |
| --- | --- |
| `FileAnalysis.symbols` 包含没有说明的命名函数 | 4A 用符号和已有绑定生成结构树。一个函数可从多条路径进入 |
| `ProjectIndex` 缓存当前工作区，`/api/source` 读取磁盘文件 | 4B 按仓库、版本和分析配置保存快照。历史源码必须来自相应提交。分析失败时保留上次成功的版本 |
| `generation` 为服务内的更新序号，符号 ID 含位置偏移 | 4C 各侧独立记录提交与请求。结合路径、作用域和实现匹配节点，区分服务重启、位置变化和代码变化 |
| `SHISHAN501` 只比较已有函数叙事与实现指纹 | 4D 将选定源码和对照版本作为解释依据，显式保留原文与来源。4E 再按用户选择导出 |

以下各节描述 Phase 0–3D 已有实现。当前的工作区监听、Git 过期检查和静态导出仍按原有流程运行。

## 1. 组件边界

| 组件 | 职责 | 不负责 |
| --- | --- | --- |
| `packages/protocol` | 注释 parser、项目叙事类型、TypeScript IR、两套 JSON Schema | 读取项目文件 |
| `packages/core` | 语言识别、Tree-sitter、AST/项目符号绑定、项目索引、Git freshness | HTTP 和 UI |
| `apps/cli` | CLI、Fastify、SSE、Chokidar、静态站点导出 | 执行被分析代码 |
| `apps/web` | 项目步骤列表与关系图、按需详情、函数流程图、中英文 UI、源码/诊断视图、live/static 启动 | 扫描本机文件系统 |
| `apps/vscode`（0.3.0，停止更新） | Activity Bar 卡片预览、项目树、惰性 CLI snapshot、Linux 子进程生命周期、受限源码跳转 | 复制 parser 或强制打开浏览器 |
| `skills/shishan-author` | 约束 AI 创建和维护叙事 | 代替 parser 验证 |

## 2. 首次扫描

```mermaid
sequenceDiagram
  participant CLI
  participant Index as ProjectIndex
  participant Parser as ParserEngine
  participant AST as Tree-sitter
  participant UI as Web UI
  CLI->>Index: initialize()
  Index->>Index: discover include - exclude - .gitignore
  loop each supported file
    Index->>Parser: analyze(path, content)
    Parser->>AST: full parse
    AST-->>Parser: tree
    Parser-->>Index: FileAnalysis
  end
  Index->>Index: validate .shishan/project.json
  Index->>Index: bind project node paths and symbols
  Index-->>CLI: ProjectSnapshot
  CLI-->>UI: GET /api/project
```

首次快照必然包含全项目和可选的项目叙事，这是建立客户端基线所需的唯一全量路径。项目清单在源码分析之后绑定，因此 Web 和 VS Code 可以从整体节点下钻到真实函数叙事。

## 3. 在线增量路径

```mermaid
sequenceDiagram
  participant FS as File system
  participant Watch as Chokidar batch
  participant Index as ProjectIndex
  participant Parser as ParserEngine
  participant SSE
  participant Store as Browser Map
  FS->>Watch: add / change / unlink
  Watch->>Watch: coalesce 75 ms
  Watch->>Index: updatePaths(changed paths)
  alt all inputs unchanged
    Index-->>Watch: empty patch
  else package, layout or scope changed
    Index->>Index: reconcile file set and metadata
    Index-->>SSE: next generation, possibly no file changes
    SSE-->>Store: load matching directory
  else same-language edit
    Index->>Parser: changed file only
    Parser->>Parser: calculate minimal edit
    Parser->>Parser: oldTree.edit + parse(new, oldTree)
    Parser-->>Index: one FileAnalysis
    Index->>Index: subtract old coverage + add new coverage
    Index-->>SSE: ProjectPatch
    SSE-->>Store: upsertFiles / removedFiles
    Store->>Store: replace touched Map entries only
  end
  opt project manifest or bound source changed
    Index->>Index: revalidate and rebind project narrative
    Index-->>SSE: projectNarrativeChanged
    SSE-->>Store: replace project overview only
  end
```

关键不变量：

1. 普通源码事件仅处理受影响路径。筛选变化时重新发现文件集合，复用仍在范围内且内容未变的分析。
2. 未变化内容不调用 parser；
3. 相同语言的已缓存文件使用 Tree-sitter incremental tree；
4. 覆盖率用 accumulator 加减，不遍历重算所有 AST；
5. SSE 更新不含 `files` 全量字段；
6. 浏览器保留未变化 `FileAnalysis` 的对象身份；
7. 只合并同一会话且起点与当前代数匹配的下一代补丁，忽略过期或重复的结果。
8. 发现缺代、补丁起点错误、服务会话变化或旧服务重连时，客户端重取完整快照并刷新目录。
9. `.shishan/project.json` 自身变化不会触发源码 parser；绑定源码变化时只重算项目节点绑定。

## 4. 项目整体叙事

项目清单与函数注释采用两层职责：

- AST-backed 函数叙事解释一个函数内部的真实步骤、分支、循环、调用和错误边界；
- `.shishan/project.json` 只编排少量命名的跨模块阅读路径，例如 request lifecycle 或 runtime architecture。

Core 先用 Draft 2020-12 Schema 限制字段和图规模，再验证 flow/node/edge ID 与端点，最后把可选 `{path, symbol}` 绑定到 `FileAnalysis.symbols`。路径/拓扑错误会拒绝整张项目图；单个符号改名则产生 warning，保留其余流程以便修复。

本地 Web 默认进入「架构」。[项目导航](../apps/web/src/WorkspaceNav.tsx) 把页面、选中模块或阅读步骤写入地址，跨页可用浏览器后退。静态站点直接进入阅读。「阅读」默认选择 `entryFlow`。如果没有项目流程，就进入已有函数说明列表。[FlowReader](../apps/web/src/FlowReader.tsx) 从唯一入口沿边排序。每个点至多有一个前驱、一个后继，且路径覆盖全部节点时，默认显示可展开的步骤。遇到分支、汇合、环或断开的节点，直接使用关系图。用户也可以从单线流程切回图。图在宽屏上横向排列，760 像素及以下纵向排列。

节点详情复用同一快照中的 `narrativeId`。有内容时显示函数步骤、实现细节或源码入口。没有子步骤的函数直接展示说明。关系图中的前后节点可直接跳转。界面标签支持中英文，清单和注释中的作者正文保持原样。

## 5. Git 叙事过期检测

```mermaid
sequenceDiagram
  participant Git
  participant Fresh as GitFreshnessChecker
  participant Index as ProjectIndex
  participant Parser as Baseline ParserEngine
  participant UI
  Git-->>Fresh: pin base revision + changed path set
  Index->>Fresh: current changed FileAnalysis
  alt path unchanged from base
    Fresh-->>Index: no freshness diagnostic
  else implementation changed
    Fresh->>Git: show pinned revision:path
    Fresh->>Parser: parse baseline once and cache
    Fresh->>Fresh: compare AST token hash + narrative hash
    Fresh-->>Index: SHISHAN501 when narrative hash is unchanged
    Index-->>UI: one-file ProjectPatch
  end
```

实现指纹遍历函数语法树的全部 token，忽略 comment node 和格式空白，因此普通注释、缩进或空格变化不会误报；标识符、运算符与字面量变化都会改变指纹。叙事指纹只包含稳定的 id、kind、summary、fields、children 和 details，不包含行号。

Git 基线在启动时解析为固定 commit hash，避免运行过程中 `HEAD` 移动导致同一会话使用两套基线。源码批次按完整差异核对更名两端和转发关系，按文件缓存基线分析。独立新增文件没有同路径基线。有明确来源的实现移动仍须检查原路径。

`SHISHAN501` 是保守启发式：它能发现“实现变了、叙事完全没变”，但不能证明一次文字修改在语义上一定正确。

## 6. AST 适配

四种产品语言映射到六个文件方言：

- Python；
- C++；
- TypeScript；
- TSX；
- JavaScript；
- JSX。

适配器声明 function、statement、branch、loop、call、error 和 async node type 集合。公共 analyzer 完成：

- 注释 token 化和协议解析；
- 同缩进下一 AST 节点绑定；
- 命名函数和 arrow function 识别；
- 最小包含范围的层级归属；
- `detail` sibling span；
- 叙事 edge；
- symbol、coverage 和 diagnostics。

语言 grammar 被锁定到共同兼容的 Tree-sitter Node ABI，避免同一进程加载不兼容 native binding。

## 7. 静态站点导出

`export-site` 先构建单次 `ProjectSnapshot`，再把 Vite 产物和 `shishan-data.js` 写入输出目录旁的随机临时目录，全部成功后通过 rename 发布。已有目标目录不会被覆盖，因此失败导出不会留下半成品。

Web 启动时优先读取 `globalThis.__SHISHAN_STATIC__`；存在时不请求 `/api/project`、`/api/events` 或 `/api/source`。静态包仍需任意普通静态 HTTP server，但不需要 ShiShan 进程、Git 或模型 API。

源码遵循显式披露：默认 payload 只有 IR；`--include-source` 才读取索引内、非符号链接的源码。源码部分上限为 25 MiB，最终 data payload 上限为 64 MiB。

## 8. 资源边界

- 默认排除 `.git`、`node_modules`、`dist`、`build` 和 `.shishan` 生成物；按用途读取 `.shishan/project.json` 和 `.shishan/architecture.json`。
- 同时尊重项目 `.gitignore`；
- 初始 glob 和在线 watcher 都不跟随符号链接；源码 API 再次检查 lstat 与 realpath；
- 单文件上限 2 MiB，超限文件返回 `SHISHAN002`，不进入 Tree-sitter；
- 项目清单上限 256 KiB、32 条 flow、每条 100 个 node 和 300 条 edge；
- 文件按确定顺序解析，避免无界并发 native parse；
- watcher 事件合并 75 ms；
- SSE 20 秒 heartbeat 不携带项目树；
- Web 源码面板只渲染选中范围前后少量上下文。
- 80 个节点以上才动态加载 ELK Worker；单次布局最多 600 个节点、5 秒，失败回退 Dagre；
- freshness 每批读取 Git 更名两端与相关新增项，重查受影响的转发关系。
- 基线按固定提交与旧路径复用分析结果，更名关系变化时清理相关缓存。
- 静态导出源码默认关闭，启用后总量不超过 25 MiB；
- 最终静态 data payload 不超过 64 MiB；
- production Web 不生成 source map，避免静态分享携带约 1.7 MiB 的非运行时数据。

`scripts/benchmark-incremental.mts` 同时断言：

- 只解析被修改文件；
- 未修改文件对象未替换；
- patch 只包含一个 upsert；
- 输出 patch 与 snapshot 的字节比例。

[HTTP 架构基准](../scripts/benchmark-architecture.mts)对照同一工作区的缓存与完整重建。[工作区输入](../packages/core/src/workspace-inputs.ts)与源码共用索引的会话和代数。模块包名、架构说明或根目录筛选条件单独改变时，在线服务同样通知读者。请求核查文件身份后复用索引已读取的字节，基准分别计量读取和解析。在线源码请求绑定选中版本，实际文件已变更时返回 409，读端清除过期坐标。具体约束见[实施细则](../ShiShan-架构实施细则.md)。

## 9. VS Code 与批量注释边界

VS Code 扩展不嵌入第二套解析器。可安装 VSIX 贡献独立 Activity Bar 容器、卡片式 `Narrative Preview` Webview 和紧凑 `Project Outline` TreeView。两者先只读取受 256 KiB 限制的 inert manifest，因此打开侧边栏无需浏览器或服务；用户展开函数/实现层时，扩展才启动或复用 CLI，获取受 64 MiB 限制的 snapshot，并把所选节点的嵌套叙事裁成最多 300 项的展示模型。Webview 使用禁止外部资源的 CSP，所有仓库文本通过 `textContent` 写入；消息中的 flow/node/detail ID 会在 extension host 再次映射，不能携带任意文件路径。Core 的 Schema/拓扑校验仍是权威验证，所有源码打开再次限制在 workspace 内。

`Open Project Narrative` 通过参数数组启动现有 CLI loopback server，再交给 VS Code Simple Browser；`Check Narrative Freshness` 同样直接运行 CLI strict check。Web 的编辑器链接使用 `vscode://zhyma.shishan-vscode/open`，URI Handler 重新做 workspace-relative 归一化、存在性检查和一基/零基坐标转换，不接受任意绝对文件。`shishan.language` 只改变扩展/Web 的界面标签，不翻译或改写版本控制中的叙事正文。

批量注释拆为两个显式阶段：

1. `annotate-plan` 只列出无叙事函数、稳定候选 ID、源码位置与内容哈希，`summary` 保持 `null`、`status` 保持 `draft`；
2. 用户填写事实性 summary 并改为 `approved` 后，`annotate-apply` 先统一验证所有文件；默认只 dry-run，`--write` 才逐文件用 sibling 临时文件和 rename 替换。

应用前会重新检查内容 hash、函数名和位置、插入行、ID、字段单行性、完整输出语法和 AST 绑定。预验证任何一步失败都发生在首次 source rename 之前，避免因为仓库已变化而出现部分写入。

## 10. 安全边界

- 只允许 `127.0.0.1`、`localhost` 或 `::1` 监听；
- Host 和 Origin 必须是 loopback；
- 源码 API 使用 root-relative 归一化并拒绝目录穿越；
- 只读取已支持的源码扩展名；
- 不 import、编译或执行被分析项目；
- 不上传源码、无遥测、无模型 API；
- React 默认转义注释文本；
- 响应带 CSP、`nosniff` 和 `no-referrer`。
- Git 通过 `execFile` 参数数组调用，不经过 shell；基线 revision 在启动时固定；
- 静态导出不覆盖已有目录，默认不包含目标仓库源码。
- VS Code URI 只打开当前 workspace 内已存在文件；扩展和 CLI 均不经过 shell；
- VS Code Webview 禁止网络/外部资源，仓库文本不用 `innerHTML`；详情消息只能引用当前 manifest 和已加载 bounded model 中的 ID；
- annotation plan 路径和其中的 source path 必须留在项目根目录，draft/skip 永不写入，summary 和字段不能注入换行。
- 项目清单按惰性 JSON 读取，不执行表达式；拒绝符号链接、绝对/穿越路径、超限图和不存在的边端点。

## 11. 已知技术边界

- v1.2 的函数 edge 和项目 edge 都是面向理解的叙事关系，不是完整 CFG 或自动调用图；
- C++ 不进行预处理器展开、模板实例化或编译数据库语义解析；
- 当前 Node 绑定的索引和列使用 UTF-16 码元。详见 [calculateEdit](../packages/core/src/parser-engine.ts) 和 [Unicode 增量测试](../packages/core/src/unicode.test.ts)。
- 大型项目首次快照仍与项目规模线性相关；单函数超过 600 个叙事节点时 Web 显式截断；
- Web 提供人工维护的跨函数项目叙事，不自动推断完整跨文件调用图；
- freshness 支持 Git 更名、静态相对路径的具名和星号转发、值导入后再导出。证据不足时提示复核，无法证明叙事语义正确。
- 当前交付与 CI 只面向 Linux，macOS 和 Windows 已按产品决策延期；
- 静态导出需要普通 HTTP 静态托管，不能保证浏览器直接用 `file://` 打开 ES module。
