# ShiShan 架构实施细则｜从架构判断追溯到源码证据

2026-12-29　·　[开发入口](AGENTS.md)　·　[自动迭代框架细则](ShiShan-自动迭代框架细则.md)　·　[里程碑交接](MILESTONE_HANDOFF.md)

**每次演进先确定哪一层掌握事实。** 在实际工作区写出用户可见结果，固定一组正常输入和一组足以误报成功的输入，再找出负责采集、判断、展示和验证的入口。S1 依赖证据、S2 更名与转发、S3 阅读恢复、S4 源码定位和 S5 架构接口解析与读取预算均已有可重放验收。产品仍按 Phase 4A 推进。

## 新功能和架构调整从哪里开始

| 事实与所有权 | 实现入口 | 增量修改的最小验证 |
| --- | --- | --- |
| 公共数据结构、模块划分、依赖状态 | [Protocol](packages/protocol/src/architecture.ts) 与 [类型](packages/protocol/src/types.ts) | 先让读端兼容旧输入，增加结构和语义对照，再迁移生产者。保留旧字段直至消费者完成迁移 |
| 源文件是否可解析、导入来自何处、函数在何处 | [Core](packages/core/src/architecture.ts) 与 [索引](packages/core/src/project-index.ts) | 用真实源码核对位置、缺口与未受影响的相邻结果。跨层所需的类型由 Protocol 导出 |
| 当前目录、提交身份、读取预算和服务响应 | [CLI](apps/cli/src/architecture.ts)、[HTTP](apps/cli/src/server.ts)、[MCP](apps/cli/src/mcp.ts) | 在临时目录或固定的 Git 提交间比较，核查输入没有被改变。只返回分析结果，不替客户端修改仓库 |
| 读者选择、导航、证据展示 | [Web](apps/web/src/ArchitectureView.tsx) 与 [源码面板](apps/web/src/SourcePanel.tsx) | 使用服务和 Protocol 的结果。构建后在桌面、窄屏各走一次真实读者路径 |

例如新增一种依赖缺口，先在 Protocol 定义机器可读原因并保护旧输入，再由实际发现缺口的读取器或解析器赋值。MCP 保留路径与版本，Web 补中英文提示，消费者共享原判定。新规则误拦时复核反例、收窄到具体入口；证据缺失时保留不确定结果。回退界面时保留已经过验证的旧字段和读取限制。

## 开始前确认边界

- 在本目录运行 `git status --short --branch`、`git log -1 --oneline` 和 `node --version`。交接基线为 `180ebc6`，当时已有未提交的说明、设计与技能改动。不要把现有差异计为本轮成果。按实际工作树核对，Node 使用 24 或项目当前声明的版本。
- [PRD](docs/PRD.md#L22)与[实施计划](docs/IMPLEMENTATION_PLAN.md#L5)决定产品排期。交接时 4A 要让用户在无注释、无 Git 的仓库里找到函数并核对源码。S1–S5 是工程改进编号，不替换产品里程碑。可以用 Git 做比较测试，但不能让基础阅读依赖 Git 或模型。
- [架构图](.shishan/architecture.json)描述模块，[项目流程](.shishan/project.json)描述读者任务。手写叙事不能覆盖真实语法、文件版本或解析失败。保留产品的只读行为，修改只发生在开发副本与临时测试仓。

### 设计输入和验收基线

可选的 Rive 分析状态设计样例中的 `scene.rml` 和 `rive.yaml` 由设计工程维护。当前四层产品、Web 的 Vite 入口和交付目录都没有使用它们。局部 `design/rive/.gitignore` 影响 Git 对生成物及未跟踪输入的发现。Core 的项目筛选使用被分析项目根目录的规则。两者分开核对。产品接入设计资源、增加运行时依赖或改变构建复制路径时，先复核[设计引用范围](scripts/design-inputs.mts)和所属运行端，再决定是否仍适用轻量检查。

[CI 起点](scripts/ci-base.mts)由当前事件、实际检出的提交与完整 Git 历史共同确定。工作流把固定提交交给本仓同一选测入口。对比范围与严格叙事检查必须使用同一个提交。事件或历史缺失时停止，不能把无差异当作基线有效。具体事件和复核命令见[自动迭代框架细则](ShiShan-自动迭代框架细则.md)。

### 验收副本归开发工具所有

[verify](scripts/verify.mts) 仍决定基线、选测和完成条件。[本地整轮入口](scripts/verify_round.py) 只负责隔离、登记、核对和收尾，沿用相同的候选与命令。[逐例回执](scripts/test-evidence.mts) 在 Vitest 原始报告退出前提取。产品四层和被分析项目不承担验收工具的依赖、缓存或清理职责。合成测试只持有自己新建的临时目录。

[恢复记录](scripts/round_git.py) 区分持久本地分支或标签、暂存对象与当前可见文件。临时提交只有在保留引用覆盖先决提交、空仓重放增量包并核对历史与文件后才有恢复证据。这份证据只覆盖所列版本，不授予删除 Git 仓的权限。正常整轮直接从开发仓导出，无需克隆或提交。独立验证仓可调用 `capture(source, archive, durable)` 与 `restore(durable, archive, destination)`，归档和还原分别使用仓外新建的空目录。

[运行环境](scripts/round_env.py) 将已有安装、浏览器和 Git 元数据作为只读输入。每轮独占构建输出、临时目录和缓存。可回收范围仅限本进程登记的普通源码导出与临时生成物。工作区、共享安装、历史轮次、失败现场和未决证据均保留。详见[本地隔离验收和收尾](ShiShan-自动迭代框架细则.md#本地隔离验收和收尾)。

## S1　依赖变化的证据与兼容性

**原版现场**　`app/a.ts` 导入 `../core/b.js`。仅追加注释到 2,097,177 字节，已超出[当前 2 MiB 读取上限](packages/core/src/config.ts#L14)。扫描器报告跳过该文件，计划却显示 `app → core` 的移除已观察到。不要为修复这个问题调高上限。

### 可重放的反例

[临时 Git 回归](apps/cli/src/architecture.test.ts) 中的 `never confirms removal` 保留了旧布尔断言，另检查状态、缺失路径和原因。运行 `npm test -- apps/cli/src/architecture.test.ts -t 'never confirms removal'`。在旧实现上仅带入该测试，前两个对照通过，第三个收到 true。过滤运行只验证这一个用例，随后用完整套件核对其他输入。

<details>
<summary>对照旧实现的最小测试（仅在 180ebc6 的隔离副本中追加到 apps/cli/src/architecture.test.ts）</summary>

```ts
it('never confirms removal just because an importer was skipped', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'shishan-evidence-'));
  const run = (...args: string[]) => exec('git',
    ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir });
  try {
    await run('init', '-q');
    await run('config', 'user.name', 'Fixture');
    await run('config', 'user.email', 'fixture@example.invalid');
    await mkdir(join(dir, 'app'));
    await mkdir(join(dir, 'core'));
    const path = join(dir, 'app/a.ts');
    const src = 'import "../core/b.js";\n';
    await writeFile(join(dir, 'core/b.ts'), 'export const b = 1;');
    await writeFile(path, src);
    await run('add', 'app/a.ts', 'core/b.ts');
    await run('commit', '-qm', 'baseline');
    const seen = async (text: string, skipped: boolean) => {
      await writeFile(path, text);
      const pair = await compareArchitecture(dir, 'HEAD');
      expect(pair.before.dependencies).toHaveLength(1);
      expect(pair.after.skipped.includes('app/a.ts')).toBe(skipped);
      return reviewPlan({
        title: 'Remove app to core', files: ['app/a.ts'],
        dependencies: [{ from: 'app', to: 'core', action: 'remove' }]
      }, pair).dependencies[0]?.observed;
    };
    expect(await seen(src + '//docs', false)).toBe(false);
    expect(await seen('export const b = 1;', false)).toBe(true);
    expect(await seen(src + '//' + 'x'.repeat(2 * 1024 * 1024), true)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
```

</details>

### 判定链路

| 层 | 已实现的约定 |
| --- | --- |
| [Protocol](packages/protocol/src/architecture.ts) | `reviewPlan` 和 `dependencyReviews` 复用逐边判断。只有 `status: "observed"` 允许 `observed: true`。旧图的 `skipped` 仍然生效，不信任只由错误语法树提供的导入 |
| [Core](packages/core/src/architecture.ts) | 图的 `scan.gaps` 记录路径、原因和可确定的目标。语法完整但导入目标未知时保留命名函数。对侧曾识别的内部包名可帮助发现包解析缺口 |
| [CLI](apps/cli/src/architecture.ts) | `left/right` 标识提交或 WORKTREE。两侧都保留原有文件与总量预算。区分 Git 确认删除、超限、读取失败和工作区漏扫 |
| [MCP](apps/cli/src/mcp.ts) | `compare_refs` 保留 `incomplete.left/right`、`nextOffset`。新增 `dependencyReviews` 与两侧缺口。旧 `dependencies` 和 `planReview.outsideDependencies` 只输出确认的增删，计划外存疑项在 `planReview.unknownDependencies` |
| [Web](apps/web/src/ArchitectureView.tsx) | 核对前显示提议，核对后按共享状态分组。Git 对比和计划都列出证据不足的版本、路径和原因，只有已确认变化使用增删标记 |

判断顺序以“移除这条边”为例。当前仍有可信导入，直接判未移除。基线存在这条边且当前来源完整、确无该边，才能确认移除。任一关键依据缺失且足以影响结论时返回证据不足。完整基线从未有该边时，不给本次改动记功。新增依赖同样区分“当前存在”和“相对基线新增”。图上能看到的差异可以是 unknown。旧接口 dependencyChanges 只返回已确认的变化。

### 交叉验收

| 输入 | 对移除计划的期望 |
| --- | --- |
| 保留导入，只加短注释 | pending |
| 保留导入，超过读取限制，或关键文件解析失败 | unknown，带文件和原因 |
| 真删除导入或来源文件，其余相关文件完整 | observed |
| 同来源模块另一文件仍有该导入 | pending |
| 删除这条边，只有不相关模块跳过 | 相关证据完整时仍可 observed |
| 基线相应文件缺失证据 | 不确认本次移除 |

另用真实 CLI 比较、MCP 完整分页及 Web 视图核查一致性。新旧协议消费者都要能读，旧客户端不应将 unknown 当成功。若界面尚未实测，记录接口层已通过和界面待验。保留旧字段至消费端完成迁移，避免同时撤掉兼容层和改变判定语义。

## S2　更名后用旧路径核对叙事

[Core 新鲜度检查](packages/core/src/freshness.ts)固定提交，用 `git diff --name-status -z --find-renames` 同时读取两端路径。Git 确认更名时按旧名读取基线，按文件内唯一叙事 ID 比较实现和说明。实现变化而叙事不变时，`SHISHAN501` 指向新文件的注释，消息带旧路径。仅更名、同步更新说明和独立新增文件可以通过。判定检查指纹，说明本身的准确性仍需读者复核。

**旧文件保留转发**　目标可以是新增文件（A+M），也可以是已有文件（M+M）。[导出证据](packages/core/src/function-exports.ts)取自 JS/TS 顶层语法。[静态转发解析](packages/core/src/forward-resolution.ts)从旧路径和原导出名出发，逐跳按当前文件目录解析相对路径，沿具名导出、`export *` 或值导入再导出追踪实际名称。显式同名导出优先，星号不带 default。多个星号分支仅在指向同一文件的同一局部声明时合并。类型导出、注释、字符串与无关文件的同 ID 均不能证明移动。

每个原导出名最多追踪 32 跳、检查 256 条转发边。递归路径中重复的文件和导出名组合表示循环，同一文件的不同名称可以继续解析。超限、循环、动态导入、无法解析的模块引用、缺失的具名目标或多个可能的实现均报 `SHISHAN502`，消息给出来源与待核对位置。只有链路唯一，才按终点文件内的唯一叙事 ID 比较实现与说明。

已有目标仍保留原顶层声明、原先没有该导出或冲突 ID 时，才将新实现与来源文件的基线比较。目标本来就有相同函数和叙事身份时沿用自身基线。整份替换、导出身份冲突或多个来源均需按 `SHISHAN502` 复核。索引收齐一批文件后再检查转发，记录中转、终点及尚未出现的候选路径。相关变更从缓存重算已修改的转发来源，补丁须同时清除旧目标告警并在新目标发布诊断。中转文件首次成为修改项时可能还需分析一次固定的 Git 基线。

**证据不足**　原文件不可读、基线解析无效、重复 ID 或存在内容相同的已删来源时，报告 `SHISHAN502`。删除加新增、未跟踪目标无法凭一个局部 ID 确认更名。若与删除项共享 ID，或同语言的删除项无法核对，也要求复核。严格模式下两种告警都阻止通过。显式指定的 Git 基线失效会报错。没有 Git 的普通项目仍能打开。

[索引](packages/core/src/project-index.ts)收到源码事件后重新检查更名关系，两端缓存随配对变化失效。语法树仍按文件内容复用，只改变诊断也会通知页面。只动 Git 暂存区不会产生源码事件，此时用 CLI 重新检查。复核入口见 [Core 对照](packages/core/src/freshness.test.ts)和[真实 CLI](apps/cli/src/main.test.ts)。保持函数和步骤 ID 不变，将“始终返回 1”的实现改为返回 2，分别验证同名改动、更名并改动、仅更名、同步改说明。检查 Git 的 R 状态与两个路径，不写死相似度。

## S3　重连后让目录和快照属于同一会话

[Protocol](packages/protocol/src/types.ts) 定义版本字段。[索引](packages/core/src/project-index.ts)为每个实例分配 `sessionId`，快照带 `generation`，补丁另带 `baseGeneration`。[服务](apps/cli/src/server.ts)用 ready 和 heartbeat 报告当前版本，完整读取等待已排队的更新。[Web 状态](apps/web/src/store.ts)只合并同会话且起点正确的下一代。旧请求或旧补丁迟到时丢弃，发现缺代、错误起点或服务更换时取完整快照。[页面](apps/web/src/App.tsx)同时关闭旧源码、刷新目录并保留计划草稿。旧导出仍可打开，旧服务缺少身份时重连取完整快照。

**索引持有架构版本**　[工作区输入](packages/core/src/workspace-inputs.ts)在一次更新中固定模块对应的 `package.json`、`.shishan/architecture.json` 及根目录 `.gitignore` 和 `.shishanrc.json`。监听、手动更新和目录读取经过服务的同一队列。读取时也核查元数据文件身份，补上尚未到达的通知。索引只为实际变化递增一次代数。架构输入单独变化也要发送补丁，旧字段仍然有效，文件数组可以为空。目录只能使用这一代的元数据和索引内容。Git 分支清单独立读取，不参与架构图代数。

筛选条件变化时重新发现路径，移除退出范围的文件，只分析新进入范围或同时有源码事件的文件。监听器保留对可能重新进入范围的源码路径的观察。运行中筛选规则损坏时沿用上一份有效范围，元数据不可用时按源码目录展示，均在项目诊断中给出 `SHISHAN004`。修复或删除输入后重新核查。首次启动缺少可用范围且配置无效时仍报错。监听地址和端口只在启动时绑定。

[浏览器验收](scripts/browser-reading.mts)在无 Git、无注释的临时项目里同时打开桌面和窄屏。两页都从目录打开文件、进入同名及嵌套函数、核对代码并返回。桌面连续收取补丁，窄屏只丢弃第 2 代，要求第 3 代补回另一文件的变化。随后在原端口重启本地服务，两页从旧会话第 3 代切到新会话第 1 代。核对新旧路径和每个内容哈希，重新进入函数应读到新文本。重启后再变更包名、模块说明和两份筛选输入。等待新目录时标明“上一版架构”，旧响应迟到不能覆盖新图。未受影响的选区和焦点保持不动。选中文件退出范围后清除源码、行号和编辑器链接，恢复后可重新选择。

## S4　让函数位置、索引与读取的源码属于同一版本

[架构契约](packages/protocol/src/architecture.ts)的 `contentHashes` 逐文件标明整理函数目录时使用的源码版本，在线工作区响应另带 `version`。不能从最新索引拿一个新哈希贴到旧目录上。连续补丁到来后，[Web 目录](apps/web/src/ArchitectureView.tsx)在后台读取同会话、同代目录。已展开目录保持打开，旧请求失效。手动比较和计划核对保留各自的结果。旧样稿和静态导出仍可读。

[源码接口](apps/cli/src/server.ts)在路径和读取上限检查后，从同一文件句柄读取字节，比较当前索引、实际 SHA-256 和请求的 `version`。不一致返回 409，成功响应带 `x-shishan-content-hash`。未带版本的旧调用仍可按路径读取，不能证明旧坐标有效。[源码面板](apps/web/src/SourcePanel.tsx)按所选路径和版本读取；失效时提示刷新，隐藏旧正文、坐标和编辑器链接。同名、嵌套、删除或实现变化均不猜测新位置。

验收在第 3 代把 `unrelated` 插入首行，原来的 `previous` 移到第 2 行。逐屏核对目录同时显示两个名字与正确行号，点击实际选中第 2 行的 `previous`。另测桌面收到迟到的旧源码和窄屏漏掉第 2 代后点击旧嵌套函数。两条路径都必须阻止错误定位。

## S5　核对架构接口的解析、读取与全量结果

[解析器](packages/core/src/parser-engine.ts)在同一服务实例内按路径、语言、语法、提取函数和内容哈希复用语法树与原始导入。[架构整理](packages/core/src/architecture.ts)按当前文件集合和包名重算依赖。在线目录复用索引已读内容前，核对规范路径、设备、文件身份、模式、长度、修改时间及状态变更时间。状态不一致返回 409。源码面板仍按实际读取字节校验 SHA-256。跳过或超限文件不继承旧结果。历史提交和独立 MCP 请求不共享在线缓存。

[接口基准](scripts/benchmark-architecture.mts)在 250 个文件上计数 Tree-sitter 调用和 Node 文件内容读取。索引初次读取 250 个源码文件与一份包说明。普通单文件修改只读、解析该文件一次。首次请求、重复请求、编辑、更名、包名变化、语法错误六个阶段分别全量重建，核对完整图、文件哈希、符号、依赖和缺口。请求不再重复读、解析已索引源码。未开启监听时，请求仍须读入变化的包说明并发布下一代。保留单文件 2 MiB、图 24 MiB 和 3000 文件限制。目录发现、文件状态查询和物理磁盘流量另计。
