<h1 align="center"><img src="apps/web/public/shishan.png" width="48" alt="" align="absmiddle" /> ShiShan</h1>

<p align="center">Explore a local codebase, trace a flow to its source and compare functions across Git revisions.</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> / <a href="#quick-start">Quick start</a> · <a href="#connect-via-mcp">MCP</a>
</p>

<picture>
  <source media="(max-width: 600px)" srcset="docs/images/compare-mobile-en.png">
  <img src="docs/images/compare-en.png" alt="Compare shows the new updatePathSummary function under Web, inside the Project data group" width="100%">
</picture>

[This commit](https://github.com/Ork-Tech/shishan/commit/355245b2aa1369c48b49514eff0779454abbb4f2) kept the same top-level modules. Inside **Web**, it added two files and edited four. Expand `update-summary.ts` under **Project data** to find the new `updatePathSummary` function.

## Quick start

On Linux with Git and Node.js 24, clone the branch that includes the web app and the example commits.

```bash
git clone --branch codex/shishan-phase-3b https://github.com/Ork-Tech/shishan.git
cd shishan
npm ci
npm run build:packages
npm run build:web
node apps/cli/dist/main.js serve .
```

Open the [local architecture map](http://127.0.0.1:4173/?lang=en&view=architecture). To explore another repository, replace `.` in the last command with its path. ShiShan builds the map from source without requiring special comments or an AI client.

The parser supports Python, C++, TypeScript, JavaScript, TSX and JSX. The map shows modules and submodules by default. Choose **Settings → 3 levels** in the upper right to see nested folders and named functions.

## Explore ShiShan itself

The screenshots use translated project labels. In a fresh clone, the menus are in English and the repository’s own group and step names remain in Chinese.

**Why does the browser wait a moment after you save a file?**

1. Open [Architecture](http://127.0.0.1:4173/?lang=en&view=architecture&module=apps%2Fcli) and select **CLI**. The arrows point to Core and Protocol, the two modules it imports. **Related flows** lists the steps that involve the CLI.
2. Select step 02 to open the [Reader](http://127.0.0.1:4173/?lang=en&view=reader&flow=code-narrative-pipeline&step=collect-changes), then choose **Open source**. Each save resets a timer in [`schedule`](apps/cli/src/server.ts). After 75 ms without another save, `flush` queues the batch. Switch back to Architecture and CLI is still selected.

<details>
<summary>See the architecture map and source panel</summary>

![The CLI module with its imports, submodules and related flow steps](docs/images/architecture-en.png)

![Step 02 in the Reader alongside the highlighted setTimeout(flush, 75) call](docs/images/reader-en.png)

</details>

**What changed, and which other modules should I check?**

3. Open [Compare](http://127.0.0.1:4173/?lang=en&view=compare&left=6f85fb5&right=355245b&module=apps%2Fweb) to reproduce the `6f85fb5 → 355245b` example above. Web and Core changed directly. CLI appears in yellow because it imports Core. Try two local branches that have diverged from a common commit to see which paths changed on each side. Leave the right side empty to compare against the working tree.
4. Open [Plan](http://127.0.0.1:4173/?lang=en&view=plan#plan=%7B%22title%22%3A%22Extract%20plan%20review%20into%20a%20shared%20package%22%2C%22files%22%3A%5B%22apps%2Fcli%2Fsrc%2Fmcp.ts%22%2C%22apps%2Fweb%2Fsrc%2FArchitectureView.tsx%22%2C%22packages%2Freview%2Fsrc%2Findex.ts%22%5D%2C%22dependencies%22%3A%5B%7B%22action%22%3A%22add%22%2C%22from%22%3A%22apps%2Fcli%22%2C%22to%22%3A%22packages%2Freview%22%7D%2C%7B%22action%22%3A%22add%22%2C%22from%22%3A%22apps%2Fweb%22%2C%22to%22%3A%22packages%2Freview%22%7D%2C%7B%22action%22%3A%22add%22%2C%22from%22%3A%22packages%2Freview%22%2C%22to%22%3A%22packages%2Fprotocol%22%7D%5D%7D) to preview moving plan review into a shared `review` package. Choose **Edit plan** to replace the example with your own paths, one per line relative to the repository root. Select **Preview impact**. After editing the code, choose **Check working tree** to find untouched files and changes outside the plan.

<details>
<summary>See the proposed dependencies and how progress is measured</summary>

![The plan shows dashed green arrows from CLI and Web to the proposed review package](docs/images/plan-en.png)

Dashed green arrows show proposed dependencies. Both CLI and Web would import `review`, which in turn would import Protocol.

The progress bar counts planned paths that differ from the starting commit. If two of three paths have changed, it shows 2/3. Pre-existing local edits count too. Use tests to verify the behavior.

</details>

## Connect via MCP

Ask your AI client to outline the scope before editing and check the result against the same starting commit.

> Use ShiShan to see which modules would be affected if we moved plan review into a shared package. Show me a preview with the files, dependencies and tests you expect to change. After implementation, compare against the original commit and flag anything outside the plan.

<details>
<summary>Configure the local MCP server and reproduce the Git comparison</summary>

After building the project, add this configuration to a client that supports `mcpServers`. Replace the two paths with the absolute paths to the ShiShan CLI entry point and your target repository.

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

The client starts the read-only server over standard input and output. To follow preview links, also run `serve` against the same repository. If you change the default port, pass the same `--port` to both commands.

| Entry point | What it does |
| --- | --- |
| `get_architecture` | Lists modules and imports. Pass `module` and `depth` to expand the tree. |
| `plan_architecture` | Prompts your AI client to draft a plan for a goal. |
| `preview_change` | Maps proposed file and dependency changes to the modules that use them. |
| `compare_refs` | Compares revisions. To check the working tree against a plan, pass `plan` and set `left` to `plan.base`. |

Call `compare_refs` with these arguments in this repository to see the six file changes inside Web.

```json
{ "left": "6f85fb5", "right": "355245b", "module": "apps/web", "depth": 3 }
```

The [architecture and MCP guide](docs/architecture-review.md) covers diverging branches, the plan format and the limits of dependency analysis.

</details>

## Commands and development

<details>
<summary>CLI reference and offline export</summary>

Run `npm run shishan -- <command>` from the repository root. Omitting `[root]` selects the current directory.

| Command | Purpose |
| --- | --- |
| `init [root]` | Create a default `.shishanrc.json` if none exists. |
| `scan [root] [--json]` | Report function coverage, diagnostics and parser statistics. |
| `check [root] [--strict] [--base HEAD]` | Validate source bindings and check for stale descriptions. Strict mode fails on warnings. |
| `export [root] [--out file]` | Export the analysis as schema-validated JSON. |
| `serve [root] [--port 4173]` | Start the local web app and watch for source changes. |
| `mcp [root] [--port 4173]` | Start the read-only MCP server. The port sets the destination for preview links. |
| `export-site [root] [--out directory]` | Export a static reader. Add `--include-source` to bundle source code. |
| `annotate-plan [root] [--out path]` | Draft entries for undocumented functions and preserve any existing plan. |
| `annotate-apply [root] [--plan path]` | Preview approved annotations. Add `--write` to apply them to source files. |

Try the [four-language fixture](fixtures/polyglot) and open the [static reader](http://127.0.0.1:8080).

```bash
npm run shishan -- scan fixtures/polyglot
npm run shishan -- check fixtures/polyglot --strict
npm run shishan -- export-site fixtures/polyglot --out /tmp/shishan-demo
python3 -m http.server 8080 --bind 127.0.0.1 --directory /tmp/shishan-demo
```

</details>

<details>
<summary>Define groups and reading paths for your own project</summary>

- [`.shishan/architecture.json`](.shishan/architecture.json) names modules and describes their responsibilities. Use `sections` to group files by purpose. Remaining files follow the directory structure.
- [`.shishan/project.json`](.shishan/project.json) connects steps across files. Each step can reference a source path and function name. See the [example manifest](fixtures/polyglot/.shishan/project.json).
- `@shishan` adds descriptions to functions and statements. The Reader's function list covers files with descriptions. Saving a file updates the index. Authors maintain the text, and `check --base HEAD` flags a changed implementation with an unchanged description as `SHISHAN501`.

[Annotation protocol](docs/protocol.md) · [Advanced examples](fixtures/advanced) · [ShiShan Authoring Skill](skills/shishan-author)

</details>

<details>
<summary>Build, test and benchmark incremental updates</summary>

[Core](packages/core) indexes source with Tree-sitter. The [CLI](apps/cli) batches file events and sends updates to the [web app](apps/web). All three share data types from [Protocol](packages/protocol). Restart `serve` after rebuilding the web app so it picks up the new assets.

```bash
npm test
npm run typecheck
npm run build
npm run shishan -- check . --strict
npm run benchmark:incremental -- --files=250
```

[Technical architecture](docs/architecture.md) · [Validation notes](docs/validation.md) · [Locked dependencies](package-lock.json) · [Milestone handoff](MILESTONE_HANDOFF.md)

</details>

## Roadmap

Current work focuses on locating functions accurately in repositories without annotations.

| Priority | Milestone | Goal |
| --- | --- | --- |
| P0 | 4A → 4C | Verify source locations, save and refresh snapshots on demand, then read two revisions side by side and update either one independently. |
| P1 | 4D | Save on-demand AI explanations of functions and diffs with each revision. |
| P2 | 4E | Share a revision and its explanations for offline review. |

[Product priorities](docs/PRD.md) · [Two-revision workflow](docs/versioned-code-map.md) · [Interactive prototype](design/README.md#试用双版本样稿) · [Acceptance criteria](docs/IMPLEMENTATION_PLAN.md)

The web app is the main interface. Development of the [VS Code extension](apps/vscode/README.md) stopped at 0.3.0.

---

[The story behind the name and logo](design/brand/README.md) · [MIT license](LICENSE.md)
