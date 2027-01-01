# ShiShan 核心调用图

箭头从调用者指向被调用者。表中第一列链接到函数定义，第二列链接到调用发生的位置。

图中只展示选定产品函数间的静态调用。匿名回调归入外层函数，箭头不表示执行顺序。服务端和 Web 通过 SSE 传递更新，分图展示。动态分派可能漏报。

从仓库根目录运行 `node scripts/call-graph.mts` 刷新，追加 `--check` 可检查本文是否过期。[生成脚本](../scripts/call-graph.mts)使用 Node 24 和本机 CodeGraph 1.6.7，重建的索引仅保存在本地。

## 从 CLI 到函数解析

```mermaid
flowchart TD
  n0["main"]
  n1["scan"]
  n2["serve"]
  n3["createShiShanServer"]
  n4["ProjectIndex.create"]
  n5["ProjectIndex.initialize"]
  n6["ProjectIndex.snapshot"]
  n7["ProjectIndex.#updatePaths"]
  n8["ParserEngine.analyze"]
  n9["analyzeTree"]
  n10["getLanguageDefinition"]
  n11["parseAnnotationComments"]
  n0 --> n1
  n0 --> n2
  n1 --> n4
  n1 --> n5
  n2 --> n3
  n3 --> n4
  n3 --> n5
  n3 --> n6
  n5 --> n6
  n5 --> n7
  n7 --> n8
  n8 --> n9
  n9 --> n10
  n9 --> n11
```

| 函数定义 | 调用位置 |
| --- | --- |
| [main](../apps/cli/src/main.ts#L397) | [scan · L404](../apps/cli/src/main.ts#L404)、[serve · L425](../apps/cli/src/main.ts#L425) |
| [scan](../apps/cli/src/main.ts#L159) | [ProjectIndex.create · L160](../apps/cli/src/main.ts#L160)、[ProjectIndex.initialize · L164](../apps/cli/src/main.ts#L164) |
| [serve](../apps/cli/src/main.ts#L348) | [createShiShanServer · L365](../apps/cli/src/main.ts#L365) |
| [createShiShanServer](../apps/cli/src/server.ts#L92) | [ProjectIndex.create · L97](../apps/cli/src/server.ts#L97)、[ProjectIndex.initialize · L108](../apps/cli/src/server.ts#L108)、[ProjectIndex.snapshot · L177](../apps/cli/src/server.ts#L177)、[ProjectIndex.snapshot · L196](../apps/cli/src/server.ts#L196) |
| [ProjectIndex.create](../packages/core/src/project-index.ts#L197) | — |
| [ProjectIndex.initialize](../packages/core/src/project-index.ts#L233) | [ProjectIndex.snapshot · L236](../packages/core/src/project-index.ts#L236)、[ProjectIndex.#updatePaths · L235](../packages/core/src/project-index.ts#L235) |
| [ProjectIndex.snapshot](../packages/core/src/project-index.ts#L308) | — |
| [ProjectIndex.#updatePaths](../packages/core/src/project-index.ts#L377) | [ParserEngine.analyze · L504](../packages/core/src/project-index.ts#L504) |
| [ParserEngine.analyze](../packages/core/src/parser-engine.ts#L158) | [analyzeTree · L195](../packages/core/src/parser-engine.ts#L195) |
| [analyzeTree](../packages/core/src/analyzer.ts#L523) | [getLanguageDefinition · L525](../packages/core/src/analyzer.ts#L525)、[parseAnnotationComments · L528](../packages/core/src/analyzer.ts#L528) |
| [getLanguageDefinition](../packages/core/src/language.ts#L211) | — |
| [parseAnnotationComments](../packages/protocol/src/annotation.ts#L117) | — |

## 保存后发布更新

```mermaid
flowchart TD
  n0["createShiShanServer.flush"]
  n1["createShiShanServer.update"]
  n2["createShiShanServer.enqueue"]
  n3["createShiShanServer.publish"]
  n4["createShiShanServer.broadcast"]
  n5["ProjectIndex.updatePaths"]
  n6["ProjectIndex.#updatePaths"]
  n7["ParserEngine.analyze"]
  n8["eventPayload"]
  n0 --> n1
  n1 --> n2
  n1 --> n3
  n3 --> n4
  n3 --> n5
  n4 --> n8
  n5 --> n6
  n6 --> n7
```

| 函数定义 | 调用位置 |
| --- | --- |
| [createShiShanServer.flush](../apps/cli/src/server.ts#L359) | [createShiShanServer.update · L375](../apps/cli/src/server.ts#L375) |
| [createShiShanServer.update](../apps/cli/src/server.ts#L352) | [createShiShanServer.enqueue · L352](../apps/cli/src/server.ts#L352)、[createShiShanServer.publish · L352](../apps/cli/src/server.ts#L352) |
| [createShiShanServer.enqueue](../apps/cli/src/server.ts#L157) | — |
| [createShiShanServer.publish](../apps/cli/src/server.ts#L346) | [createShiShanServer.broadcast · L348](../apps/cli/src/server.ts#L348)、[ProjectIndex.updatePaths · L347](../apps/cli/src/server.ts#L347) |
| [createShiShanServer.broadcast](../apps/cli/src/server.ts#L319) | [eventPayload · L332](../apps/cli/src/server.ts#L332) |
| [ProjectIndex.updatePaths](../packages/core/src/project-index.ts#L353) | [ProjectIndex.#updatePaths · L354](../packages/core/src/project-index.ts#L354) |
| [ProjectIndex.#updatePaths](../packages/core/src/project-index.ts#L377) | [ParserEngine.analyze · L504](../packages/core/src/project-index.ts#L504) |
| [ParserEngine.analyze](../packages/core/src/parser-engine.ts#L158) | — |
| [eventPayload](../apps/cli/src/server.ts#L83) | — |

## Web 收取快照与补丁

```mermaid
flowchart TD
  n0["App"]
  n1["liveProject"]
  n2["liveProject.load"]
  n3["stateFromSnapshot"]
  n4["applyProjectPatch"]
  n0 --> n1
  n0 --> n3
  n1 --> n2
  n1 --> n4
  n2 --> n2
  n2 --> n3
```

| 函数定义 | 调用位置 |
| --- | --- |
| [App](../apps/web/src/App.tsx#L85) | [liveProject · L131](../apps/web/src/App.tsx#L131)、[stateFromSnapshot · L87](../apps/web/src/App.tsx#L87) |
| [liveProject](../apps/web/src/store.ts#L97) | [liveProject.load · L131](../apps/web/src/store.ts#L131)、[liveProject.load · L140](../apps/web/src/store.ts#L140)、[liveProject.load · L145](../apps/web/src/store.ts#L145)、[liveProject.load · L154](../apps/web/src/store.ts#L154)、[liveProject.load · L156](../apps/web/src/store.ts#L156)、[applyProjectPatch · L155](../apps/web/src/store.ts#L155) |
| [liveProject.load](../apps/web/src/store.ts#L106) | [liveProject.load · L116](../apps/web/src/store.ts#L116)、[stateFromSnapshot · L120](../apps/web/src/store.ts#L120) |
| [stateFromSnapshot](../apps/web/src/store.ts#L25) | — |
| [applyProjectPatch](../apps/web/src/store.ts#L45) | — |

## MCP 比较架构

```mermaid
flowchart TD
  n0["serveMcp"]
  n1["describeWorkspace"]
  n2["compareArchitecture"]
  n3["workspace"]
  n4["atCommit"]
  n5["ProjectIndex.buildArchitecture"]
  n6["buildArchitecture"]
  n7["resolveImports"]
  n8["moduleId"]
  n0 --> n1
  n0 --> n2
  n1 --> n3
  n2 --> n3
  n2 --> n4
  n3 --> n5
  n3 --> n6
  n4 --> n6
  n5 --> n6
  n6 --> n7
  n6 --> n8
  n7 --> n8
```

| 函数定义 | 调用位置 |
| --- | --- |
| [serveMcp](../apps/cli/src/mcp.ts#L79) | [describeWorkspace · L117](../apps/cli/src/mcp.ts#L117)、[describeWorkspace · L150](../apps/cli/src/mcp.ts#L150)、[compareArchitecture · L187](../apps/cli/src/mcp.ts#L187) |
| [describeWorkspace](../apps/cli/src/architecture.ts#L208) | [workspace · L209](../apps/cli/src/architecture.ts#L209) |
| [compareArchitecture](../apps/cli/src/architecture.ts#L274) | [workspace · L294](../apps/cli/src/architecture.ts#L294)、[atCommit · L283](../apps/cli/src/architecture.ts#L283)、[atCommit · L293](../apps/cli/src/architecture.ts#L293) |
| [workspace](../apps/cli/src/architecture.ts#L77) | [ProjectIndex.buildArchitecture · L135](../apps/cli/src/architecture.ts#L135)、[buildArchitecture · L136](../apps/cli/src/architecture.ts#L136) |
| [atCommit](../apps/cli/src/architecture.ts#L141) | [buildArchitecture · L191](../apps/cli/src/architecture.ts#L191) |
| [ProjectIndex.buildArchitecture](../packages/core/src/project-index.ts#L323) | [buildArchitecture · L328](../packages/core/src/project-index.ts#L328) |
| [buildArchitecture](../packages/core/src/architecture.ts#L196) | [resolveImports · L266](../packages/core/src/architecture.ts#L266)、[moduleId · L223](../packages/core/src/architecture.ts#L223)、[moduleId · L258](../packages/core/src/architecture.ts#L258) |
| [resolveImports](../packages/core/src/architecture.ts#L159) | [moduleId · L181](../packages/core/src/architecture.ts#L181)、[moduleId · L183](../packages/core/src/architecture.ts#L183)、[moduleId · L188](../packages/core/src/architecture.ts#L188) |
| [moduleId](../packages/protocol/src/architecture.ts#L110) | — |

## VS Code 展开项目节点

```mermaid
flowchart TD
  n0["loadPreviewNodeDetails"]
  n1["requireWorkspaceAndCli"]
  n2["startServer"]
  n3["waitForServer"]
  n4["readProjectSnapshot"]
  n5["extractNodeDrilldown"]
  n0 --> n1
  n0 --> n2
  n0 --> n4
  n0 --> n5
  n2 --> n3
```

| 函数定义 | 调用位置 |
| --- | --- |
| [loadPreviewNodeDetails](../apps/vscode/src/extension.ts#L574) | [requireWorkspaceAndCli · L578](../apps/vscode/src/extension.ts#L578)、[startServer · L582](../apps/vscode/src/extension.ts#L582)、[readProjectSnapshot · L583](../apps/vscode/src/extension.ts#L583)、[extractNodeDrilldown · L584](../apps/vscode/src/extension.ts#L584) |
| [requireWorkspaceAndCli](../apps/vscode/src/extension.ts#L410) | — |
| [startServer](../apps/vscode/src/extension.ts#L338) | [waitForServer · L377](../apps/vscode/src/extension.ts#L377) |
| [waitForServer](../apps/vscode/src/extension.ts#L238) | — |
| [readProjectSnapshot](../apps/vscode/src/extension.ts#L264) | — |
| [extractNodeDrilldown](../apps/vscode/src/preview-model.ts#L77) | — |
