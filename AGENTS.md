# AGENTS.md

接手本项目的 Agent 先做两件事，再做任何其他事：

1. 通读 [docs/handover.md](docs/handover.md)——它是唯一权威的需求与设计文档；
2. 加载 `cordis-plugin-development` skill（DSH 自带），插件开发的一切流程以它为准。

## 协作硬规则（用户定过规矩，违反会被叫停）

- **先计划后执行**：动手改代码、装插件之前，先交计划并等用户明确说「开工」；
- **问句只答判断**：用户问「能不能 / 要不要 / 怎么样」时只回答，不动手；
- **不可逆操作先问**：删除、覆盖、重装，一律先确认；
- **说人话**：标准现代汉语，不用自造缩写、不用互联网行话；术语第一次出现配一句解释；
- **简洁直接**：不写不产生新信息的中间汇报，不堆长文；
- **少用大改顺手提交之外的动作**：验收通过后才提交 git。

## 项目结构

- `docs/handover.md` — 需求、边界、设计、验收标准
- `docs/decisions-2026-11-01.md` — 17 个产品问题的裁定记录，交接文档据此重写
- `docs/research-2026-11-01.md` — 同类产品调研，交接文档第 2 节的补充与更正
- `.reference/` — 八个同类插件的源码与精读笔记（`docs/study/`、`docs/source-study.md`）。**它自己是独立的 git 仓库**（自己的 `.git`），主仓库通过 `.gitignore` 完全忽略它，也不纳入任何门禁。只读参考，只迁移做法、不复制代码。查看历史用 `git -C .reference log`
- `draft/session-recap/` — 早期单插件草稿（可参考，需要改造，待改清单见交接文档第 7 节）。**排除在所有门禁之外**：它的命运是被改造进 `packages/`，就地格式化只会制造一次性大 diff
- `packages/dsh-session-relay/` — 插件本体
  - `index.js` — Host 半侧（手写）
  - `src/client.js` — 客户端源码（手写，构建入口）
  - `src/shared/` `src/fork/` `src/recap/` — 三个内部模块，依赖方向由门禁强制，各自 README 写了归属
  - `client.js` — 客户端产物（GENERATED，不入库）
  - `build.mjs` — esbuild 打包脚本
- `gate/` — 门禁脚本与三份基线
- `test/` — `node --test` 测试

## 门禁

```bash
npm run check          # 全档：lint + 依赖方向 + 重复代码 + 格式 + 测试
npm run check:fast     # 跳过测试
npm run build          # 重建客户端产物
npm run check:full     # check + build
npm run ratchet:tighten  # 收紧基线
```

判定依据是**基线文件**，不是任何文档里的数字（数字会随收紧变化）：

| 基线 | 文件 |
|---|---|
| lint 警告数 | `gate/lint_baseline.json` |
| 重复代码（块数/行数/比率） | `gate/dup_baseline.json` |
| 格式豁免清单 | `gate/format_baseline.json` |

三条硬线：ESLint **error 必须为 0**；警告数、重复块数**不得超过基线**；新增文件**零警告且 Prettier-clean**。

`ratchet:tighten` **只向下写**：测出来比基线高只报警、不落盘。确需上调时用 `--seed`，并在提交信息里写理由。

钩子：`pre-commit`（脏区检查 → 暂存文件格式 → 暂存文件 lint error → 新增文件零警告 → 模块依赖方向）、`commit-msg`（提交信息格式）、`post-commit`（提醒补跑 `npm run check`）。

## 客户端产物

`packages/dsh-session-relay/client.js` 是生成物，不入 git。**装到 DSH profile 之前必须先 `npm run build`**，否则包里没有客户端半侧；改完 `src/` 也要重建才能在页面里看到变化。

## 提交纪律

- 提交信息 `type(scope): 主题`，主题 ≤ 72 字符、结尾不加句号；`type` 取 `feat` `fix` `refactor` `docs` `test` `chore` `perf` `ci` `build` `style` `revert`
- 一次提交只表达一件事，验收通过才提交
- **只 add 自己的文件**：用 `git add <路径>`，不用 `git add -A`、不用 `git add .`；提交前 `git diff --cached --stat` 逐条核对，发现陌路路径就 `git reset HEAD <路径>` 摘掉

## 并行开发

多线并行用 git worktree 隔离，落在 `.agents/worktrees/`（内容不入库）。每棵工作树只改自己那条线的文件，写作用域不重叠，不 `git stash` 别人的未提交改动。
