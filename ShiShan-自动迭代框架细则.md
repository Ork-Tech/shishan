# ShiShan 自动迭代框架细则｜把约束落在模块、协议与测试里

[架构实施细则](ShiShan-架构实施细则.md)　·　[开发入口](AGENTS.md)　·　2026-12-29

本仓使用 Node 24 工作区、Vitest、Tree-sitter、只读 MCP 和 [CI](.github/workflows/ci.yml)。在 ShiShan 开发副本根目录执行下列命令。所有规则和测试随仓库维护，无需外部调度服务。检查不会自动提交、合并或发布。

```bash
npm ci                           # 首次安装或锁文件变化时
npm exec -- playwright install chromium  # 本机缺少对应浏览器时
npm run verify -- --plan         # 只看本次清单和候选 id
npm run verify                   # 据实执行，默认起点 HEAD
npm run verify -- --full         # 即使工作区干净也执行完整检查
```

## 1　用目录表达依赖方向

| 代码位置 | 允许依赖的其他工作区模块 | 应放在这里的逻辑 |
| --- | --- | --- |
| `packages/protocol/src` | 无 | 类型、协议、共享判定函数及其兼容语义 |
| `packages/core/src` | Protocol | AST、符号、说明、索引、基线分析与诊断证据 |
| `apps/cli/src` | Core、Protocol | 本地读取、HTTP、Git 和 MCP 的适配与输出 |
| `apps/web/src` | Protocol | 读者交互、状态展示和显式加载操作 |

**已启用。** `npm run check:boundaries` 使用[直接引用检查](scripts/check-boundaries.mts)检查表中四个源码目录及各自的依赖声明。Tree-sitter 识别导入、类型、重导出、字面量动态导入、import.meta.glob 和常见 require，忽略注释和普通字符串。包间访问须走目标工作区的公开入口。VS Code 适配器沿用原有测试和构建，不纳入这四层的直接引用规则。

| 输出 | 如何处理 |
| --- | --- |
| `violation` | 非法方向、跨包私有路径或越界 Node 引用会以非零状态退出。根据路径、行号和建议修正。CLI 可以引用 Core，Web 应从 Protocol 取 ProjectSnapshot，经本地服务获取更新 |
| `unknown` | 计算路径、未识别别名、语法树不完整、未跟随的链接或空源码目录都会阻止静态检查通过。先恢复可分析输入，再判断是否合法 |
| `exception` | [schema.ts](packages/protocol/src/schema.ts) 的 readFileSync 读取随包 Schema，以及 Node 下 [store.test.ts](apps/web/src/store.test.ts) 的 PROTOCOL_VERSION。Core 和 CLI 的 src 顶层 *.test.ts 可单独具名导入 [fixtureDirectory](scripts/fixture-directory.mjs) 管理合成样例。按文件、引用和符号匹配，其他导入继续检查。移除 Node 读取或测试改用浏览器安全入口时同步撤销对应例外 |

Web 对 Protocol 根入口只使用类型，运行时代码使用 architecture 和 structure 子入口。[Vite](apps/web/vite.config.ts) 在解析浏览器依赖时另行阻止 Node 内置模块，覆盖被间接引入的情形。[正反例](scripts/check-boundaries.test.ts) 包含真实检查进程和 Vite 构建。检查范围限已知语法和实际参与构建的模块，无法穷举运行期加载或证明业务职责划分合理。

## 2　每类事实在什么位置维护

- [PRD](docs/PRD.md)、[阶段计划](docs/IMPLEMENTATION_PLAN.md)定义用户结果和优先级；[MILESTONE_HANDOFF](MILESTONE_HANDOFF.md)记录接手入口；[validation](docs/validation.md)只记录有版本和环境的验收事实。
- [.shishan/architecture.json](.shishan/architecture.json)和[project.json](.shishan/project.json)服务于阅读体验。不要在其中塞入 CI 放行逻辑。[.gitignore](.gitignore#L5)会忽略该目录的大多数新文件。
- 类型与结构看 [Protocol](packages/protocol/src/architecture.ts)，叙事语法看[协议说明](docs/protocol.md)。修改说明时按[现有作者指引](skills/shishan-author/SKILL.md)和冷读样例验证。读者理解与机器检查分别报告。保留有用的 `@shishan` 叙事。
- 根目录 [AGENTS.md](AGENTS.md) 只保留入口、当前验证命令和只读边界。不要自动改写里程碑、全局安装技能或用户规则。

## 3　一次开发任务的实际流转

**冻结基线**　先保存当前分支、完整提交 ID、原有暂存与未暂存差异及未跟踪路径。比较有改动的工作区时，另外记录允许读取的输入摘要。HEAD 不能代表已有未提交工作。任务的允许范围和验收标准由开发者先确定。

复用现有 [ChangePlan](packages/protocol/src/architecture.ts)。以下只用于临时样例，base 应替换成该临时仓的实际完整提交 ID。

```json
{
  "title": "检查 app 对 core 的依赖是否已经移除",
  "base": "<临时仓提交 ID>",
  "files": ["app/a.ts"],
  "dependencies": [{"from": "app", "to": "core", "action": "remove"}]
}
```

**分清两个仓库**　上例的 `app/a.ts` 属于被分析的测试项目。工程脚本、CI、协议和功能代码只在 ShiShan 开发副本中改动。MCP 给出分析结果，不获得修改被分析仓库的权限。

**检查范围**　按[架构审阅说明](docs/architecture-review.md)先取 get_architecture、preview_change。候选完成后，固定左右版本调用 compare_refs。按 [nextOffset](apps/cli/src/mcp.ts) 取完所有页，检查 `incomplete.left/right`、`planReview.outside`、`outsideDependencies`。再与基线和候选的 Git 差异交叉核对，重命名两端都纳入。相关证据不完整时不能推断删除成功。旧图、MCP 自报和 Agent 的完成说明不能单独作为验收。

**开发与复核**　先固定一个应失败、一个应通过的例子，再改实现。独立复核者用不同路径和输入直接读原文件，或将结果与完整重建比较。遇到规则、测试或阈值变更时保留旧样例并说明差异。若连续失败原因相同，停止重复改写，先找能区分竞争解释的观察。新候选版本重新执行对应检查。

## 4　按变化选择实际命令

[选测入口](scripts/verify.mts) 读取起点到工作区、暂存、未暂存和未跟踪的路径。重命名按新旧两个路径评估，混合修改取并集。起点默认 HEAD，已提交的改动要传 `--base <提交或分支>`。候选 id 绑定起点、HEAD、Node 版本、暂存对象和差异文件内容。部分暂存时验证对象仍是当前工作区。没有变化时报告未运行。使用 `--plan` 只看清单，拿输出的 id 运行 `npm run verify -- --expect <id>` 可在执行前拒绝旧候选。执行后再核一次，期间发生变化要重新验证。

| 真实输入 | 自动执行 | 仍须人工确认 |
| --- | --- | --- |
| 仅普通 Markdown 或文档资源 | 检查差异及未跟踪文件的空白问题。研究补丁中的空上下文行按下文核对 | 文档内容和链接 |
| 只有独立设计源文件，可同时含普通说明 | `design` 检查 Git 可见性、文件类型、已有引用、差异空白和候选一致性。明确报告未运行产品检查 | 设计内容、画板对应关系、编译和渲染 |
| `design/rive/.gitignore` 或根目录忽略规则 | 单列 `rules` 并全量。已知设计输入被 Git 隐藏时停止 | 复查忽略范围、可能漏掉的未跟踪文件和生成物 |
| 四层源码 | 边界、所属层测试及关联套件、类型、带基线的严格检查。涉及阅读路径时构建并实测 Chromium 双屏 | 新交互的可理解性与视觉效果 |
| S1 架构和 MCP | 增加四层 architecture 回归。Protocol 公共契约改动走全量 | 实际 Git 样例、完整分页、只读与 UI 一致 |
| S2 freshness、源码删除、更名或多文件移动 | Core 和 CLI 的 Git R、A+M、M+M 及多跳转发对照，严格检查实际终点及基线证据 | 核对 501 的说明含义，查清 502 的缺失或歧义来源 |
| S3 索引、元数据、筛选、状态合并与 S4 源码面板、服务 | 索引、HTTP、store、源码面板、阅读与项目示范，实测双屏移位、旧响应、缺代、重启、开页更新和恢复焦点 | 新交互或新语言的目标是否可辨认 |
| S5 解析器、索引、工作区输入、架构读取、服务 | 原 250 文件增量基准与真实 HTTP 解析、读取次数与字节计数，逐次核对独立重建的完整图 | 目录遍历、文件状态查询、物理 I/O、内存峰值和真实大仓耗时单独评估 |
| 规则脚本、工作流、构建配置、两份细则、关键清单或未知范围 | 全量。规则和测试改动列入 `rules`，无法归类的路径单列 `unknown` | 复核规则差异、未知路径与例外。全量通过也不代表新模块已被覆盖 |

**设计范围**　只识别 `design/rive/analysis-status/rive.yaml` 和 `design/rive/analysis-status/scene.rml`。无论引用文件是否在差异内，[只读扫描](scripts/design-inputs.mts)都检查产品、根目录、scripts、tools、工作流、包声明及构建配置中的路径、扩展名、Rive 包和动态资源 glob 线索。发现这些入口有符号链接时保守升级，不打开链接目标。出现引用、缺文件、符号链接或删除时升级全量，列出待查位置。静态搜索可能遗漏运行时拼接，也可能命中注释。设计目录下新增的 RML、YAML、生成物等仍按未知输入处理。混合修改合并两端选测，`--full` 包括空差异、文档与纯设计。所有路径都不运行 Rive。工作区计划中 `designCheck` 给出引用与不可用文件，`design` 给出变动的设计源文件。

**差异空白**　[检查器](scripts/check-whitespace.mts)保留 Git 空白检查。保留本机附加检查并启用 trailing-space。若差异涉及的路径通过属性关闭空白检查，则停止并指出该路径。`.gitattributes` 变动也选全量。对 `docs/research/` 的 patch 和 diff，未跟踪、已暂存及已提交三种状态统一处理。仅当 Git 能以 `apply --numstat` 只读解析，且每处异常都对应有效差异块内恰好一个空格的上下文标记时，输出 `REVIEW patch whitespace` 供复核。新增内容的尾空格、块外空格及同批其他文件错误仍拦截。保留原来对其他未跟踪补丁片段的单独提示。

例如新增 Web 导航功能，更改 `apps/web/src/WorkspaceNav.tsx` 并在同目录补测试。运行 `npm run verify -- --plan` 核对新增用例、服务端和阅读端套件，再运行 `npm run verify`。如果需要变更公共协议，同一入口升级到全量。使用 `npm test -- scripts/` 单独复核工程规则。

[测试证据核对](scripts/test-evidence.mts) 结合 Git 中的测试文件与独立列出的关键套件，读取本轮新建临时目录里的 Vitest JSON。缺项、空套件、跳过、待办、失败或没有报告均以非零状态退出。还按用例名称核对 CLI 直接转发、星号转发、导入后再导出、多跳成功及失败场景，Core 路径变化、别名、循环、歧义和解析上限，以及服务端旧字节、并发读取和实际 SSE 更新反例，即使同文件中其他用例全通过，漏掉任一必测项也会失败。更名或删除关键套件时同步复核清单，保留旧反例。依赖未安装先在开发副本运行 `npm ci`，不要将启动失败计作产品测试失败。以下原有命令仍可单独诊断。

```bash
# S1 单独重放首个反例
npm test -- apps/cli/src/architecture.test.ts -t 'never confirms removal'

# S2 真实更名、直接与多跳转发、无法确认来源的对照
npm test -- packages/core/src/freshness.test.ts apps/cli/src/main.test.ts

# S3、S4 的索引、接口和状态对照
npm test -- apps/web/src/store.test.ts apps/web/src/SourcePanel.test.tsx apps/cli/src/server.test.ts packages/core/src/project-index.test.ts

# 单独构建本地服务和 Web，运行双屏阅读、缺代与重启验收
npm run test:browser

# S5 的索引与 HTTP 架构接口基准
npm run benchmark:incremental -- --files=250
npm run benchmark:architecture
```

根目录 `.gitignore`、`.shishanrc.json`、模块包清单与架构说明的变化触发全量验证。只有两个已有源码文件变化时也要选择转发对照。用临时 Git 仓保留旧文件的 `export * from "./existing.js"`，在已有目标中追加旧函数并只改实现。要求严格检查在目标指出旧路径，随后同步说明应通过。另用导入再导出的独立新增目标复验。

修改 `freshness.ts`、`function-exports.ts` 或 `forward-resolution.ts` 时同时选中 S2 与解析、读取基准。至少三个 JS/TS 源码路径变化且含非新增路径时也运行这两项。用 Git 样例把 `old.ts` 的函数经 `public.ts` 转发到 `moved.ts`，在链外另放同名同 ID 的函数。只改实现应在 `moved.ts` 报 `SHISHAN501`，指出 `HEAD:old.ts`。仅移动或同步更新说明应通过。中转改成循环、缺失目标或有歧义的星号转发时应报 `SHISHAN502`。用 `npm test --` 加测试路径可先构建 CLI，直接运行 Vitest 可能使用旧产物。

名称过滤会主动跳过其他用例，适合定位反例。`npm run test:checked` 核查完整 Vitest 套件。交付验收使用 `npm run verify -- --full`，同时核对浏览器与两项基准。

**浏览器证据**　`--plan` 的 `browser` 标明是否需要实测。每次全量验证都包含此项，普通文档不会启动浏览器。代码路径见[阅读操作](scripts/browser-reading.mts)和[证据核对](scripts/browser-evidence.mts)。Vite 构建写入本轮专属清单，核对浏览器运行前后的入口脚本和样式哈希，并与实际下载的字节比对。隔离样例将本轮随机标识写入稳定文件。即使产物字节相同，回放旧报告也无法匹配该文件哈希。缺清单、缺浏览器、少一种屏宽、选区或焦点错误、重连后仍用旧内容都阻止通过。脚本只使用本轮结果，结束时核实候选 id，日志的 `Browser evidence` 记录浏览器版本、构建标识、1440×950 和 390×844 的选区、补读次数及会话文件哈希。两个读者在重启后继续到第 12 代。延迟第 5 代目录到第 6 代之后，核对模块名、依赖、筛选文件哈希和源码焦点。移除选中文件时验证旧请求被拒，恢复后再次定位。独立服务测试先收 SSE 再取 HTTP，避免客户端查询掩盖漏通知。单独运行 `test:browser` 只证明这条路径。Linux 缺系统库时可在开发环境用 `npm exec -- playwright install --with-deps chromium` 安装。

**解析与读取证据**　`--plan` 的 `benchmark` 同时选择索引和[接口基准](scripts/benchmark-architecture.mts)。验证期间启动临时本地服务，统计真实 `/api/architecture` 请求和独立全量重建各自的 Tree-sitter 调用。日志 `Architecture evidence` 列出六次对照、代数、索引计数和修改后文件的哈希。每项 `io` 分开记录索引、请求和独立重建在夹具内成功调用 `fs.promises.readFile` 的次数与字节。六次请求额外读取源码均为零，等长包名修改必须读到新的 23 字节并推进一代。索引和冷重建的读取量也须与夹具对应，不能以少读换取通过。夹具包含本轮标识。缺阶段、漏掉冷重建、重复解析、图不一致或复用旧结果均不能通过。

六次无 Git 对照之后，在独立 Git 会话中复用 250 个源码位置。`chain` 记录转发、说明同步、恢复基线旧说明、中转改向、再次同步五个阶段。启动解析 250 份工作区源码及一份 Git 基线。后续每次只读且解析一份改动源码，终点 101 字节、中转 40 字节。每轮请求都要与独立重建的 250 份源码核对完整图，检查断言另核对当前代、警告所在文件、原路径和本轮标识。缺少转发阶段、切换后旧告警未消失或混入上一轮数据均须失败。此处计数限于夹具的文件读取和解析，未计 Git 内部 I/O。

**候选交付**　完整验证保留[项目原有入口](MILESTONE_HANDOFF.md#L47)，加上边界检查、测试证据核对和增量基准。[CI](.github/workflows/ci.yml)使用完整历史，安装步骤与额外的独立增量基准保留。通过 [ci-base.mts](scripts/ci-base.mts) 固定比较提交，再执行 `npm run verify -- --full --base "$REVIEW_BASE"`。两组静态样例按原配置关闭 freshness。

| 事件 | 选用的起点 |
| --- | --- |
| PR | 事件中的目标提交必须是检出结果的祖先，不借用 push 字段 |
| 普通或强制分支推送 | 实际推送前提交，允许可读取但已分叉的历史。推送后提交必须与事件、HEAD 一致 |
| 首次默认分支推送 | before 恰为 40 个零时使用唯一根提交。只有根提交时差异为空，仍全验 |
| 首次其他分支推送 | 与本地 `refs/remotes/origin/<默认分支>` 的唯一共同基线 |

浅历史、缺对象、错误类型、多个根或多个共同基线、普通推送前后相同均停止。工作流仍接收 push 事件，标签和删除推送无法提供本规则所需的分支新提交，基线步骤会失败。用 `npm test -- scripts/ci-base.test.ts scripts/verify-inputs.test.ts` 在本地临时 Git 仓核对选择、全量计划、设计引用及空白例外。需要单独重放时，在隔离开发副本用与事件对应的环境变量运行 `node scripts/ci-base.mts`，将输出的唯一 SHA 传到 `npm run verify -- --full --base <SHA>`。本地模拟不覆盖托管事件投递、网络和 runner 环境。

```bash
npm test
npm run typecheck
npm run build
npm run shishan -- check . --strict
node apps/cli/dist/main.js check fixtures/polyglot --strict --no-freshness
node apps/cli/dist/main.js check fixtures/advanced --strict --no-freshness
git diff --check
```

对工作树已有告警保留改前基线，单列新增、修复、既有和未测项。Web 有视觉或交互变化时，用新的静态构建启动隔离服务；桌面和窄屏各从目录进入函数、核对源码、返回并保持选择。不得用服务端注入测试替代真实浏览器重连。

### 本地隔离验收和收尾

本机复用经过核实的安装，在仓库外指定有空间的私有临时位置。普通 `verify` 和 CI 保持原入口。完整测试通过 Vitest 运行 [Git 恢复](scripts/test_round_git.py) 与[收尾反例](scripts/test_round_space.py)，需要 Python 3.11 以上和 Linux 文件锁、/proc。缺项或跳过会阻止通过。仅本地隔离入口还需要可用的 bubblewrap、完整独立的 SHA-1 开发仓、npm 工作区安装及现有 `node_modules/{.cache,.vite,.vite-temp}` 挂载点。浏览器检查使用 Playwright 配套的 Linux Chromium headless shell。此入口不安装依赖、不启动后台服务。

```bash
npm run verify:round -- --plan                 # 查看差异、选测和空间估计，不执行
npm run verify:round                          # 当前差异，规则改动会全量
npm run verify:round -- --full --base HEAD    # 同一原生 verify，可追加 --expect <候选 id>
npm run verify:round -- --full --keep         # 同样核验，保留本轮工作副本给额外复核者
npm run verify:round -- --replay "$ROUND"     # ROUND 取自 Round evidence 输出
```

1. 核对 Git 可见输入，排除敏感数据、私有配置和依赖隐藏文件的场景。输入含未跟踪文件，归档只能在本机受控位置保管。普通导出不含被忽略的构建或运行数据。部分暂存只测试当前文件。仅在基线能从归档的 HEAD 历史还原时使用隔离入口。浅仓、外借对象库、链接、冲突和特殊索引状态需要先复核。不得用此入口自动删除任何 Git 仓。
2. 对照 `register.json`、`plan.json` 与 `tools.json`。[探针](scripts/round-probe.mts) 核对 npm 实际安装清单、锁文件、构建配置、版本、工作区链接、只读挂载和原生语法。缺失或变化即停。需改装依赖或运行安装钩子的实验另用独占环境。此处未验证离线重装，保留现有可用安装。
3. `verify.log`、`receipts/tests.json` 和 `receipts/verified.json` 分别记录运行、逐例状态和计划要求的真实双屏及增量证据。文档、设计或空范围以实际跳过项为准。测试失败时查 `receipts/first-failure.json` 和所指原始报告。流程失败查 `failure.json`，保留现场。未完成、计划变化或失败不能算通过。
4. 从 `delta` 在空的内存文件系统中还原并核对历史、暂存、未暂存、未跟踪、删除、文件字节和权限。用当前开发工具重新选测并比对原计划。`--replay` 只校验恢复、回执摘要与选测，不能充当重新跑过产品验收。它不执行归档中的脚本，也不回收旧目录。
5. [收尾](scripts/round_space.py) 在最后一个受控进程退出后生成 `preview.json`，列出路径、用途、可回收分配量和保留项摘要。额外读者须持有 `flock --shared "$ROUND" <命令>` 直至退出，不能配合的读者须先选 `--keep`。独占项目及本轮目录锁后重新校验输入、内容、目录身份、证据和依赖。仍有使用者、出现未知样例、Git、链接、跨挂载或预览变化均停止。中断后先核对现场，不用旧预览继续删除。`finish.json` 单列已移除的分配量和文件系统余量变化，后者受并行任务影响，不能按前者推断实际释放量。

## 5　什么时候把纠正升级为长期规则

- 同一种错误会在多个入口发生时，先收敛成共享类型和函数，再为所有消费者补同一个反例。非法导入交给静态检查，解析完整性用真实夹具，阅读体验交给独立读者。
- 新规则先只报告。记录命中的路径、误报、漏报、无法判断及检查耗时。用一次真实旧错误和正常改动证明判定正确后，再决定是否阻止新增错误。涉及旧债时明确作用范围和退役条件。
- 修改检查器、测试筛选、阈值或 CI 时，单列规则变更并由独立人员复核。修复者不能通过降低覆盖、忽略跳过文件或删掉失败输入来过关。规则不再有独立价值时用留存反例证明已有机制可以替代它。
- 每轮结束写清「开发基线和候选、被分析样例的版本、发生变化的模块、旧版与新版结果、完整性和浏览器缺口、下一项」。稳定变化按原项目文档更新；临时图和测试日志保留在本次运行产物里。
