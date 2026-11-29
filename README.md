# 魔方求解器（Kociemba 两阶段算法）

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/5nkx2zwdbh-beep/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/5nkx2zwdbh-beep/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

`main.ts` 是参加 make.fun `rubiks-cube-solver-01-run-20261129` 的作品：一个程序回答 10 个打乱的 3x3x3 魔方，给出尽可能短的解法（半圈度量）。

## 做法

- 立方体模型（8 个角块 + 12 个棱块，带朝向）。
- 第一阶段坐标：角扭转（2187）、棱翻转（2048）、E 层棱块位置（495）；第二阶段坐标：角置换（40320）、UD 棱置换（40320）、E 层棱置换（24）。
- 移动表和剪枝表在启动时由解出状态广度优先搜索生成，只放内存，仓库里不带表。
- 剪枝用组合表：第一阶段用（扭转，翻转）组合表，第二阶段用（角置换，E 层置换）和（UD 棱置换，E 层置换）组合表。
- 第一阶段用迭代加深 A* 搜索，收集最短深度及再深两步内的多个第一阶段解；每个解都用第二阶段迭代加深 A* 补完，取总步数最短的一个。
- 所有预算都是固定节点数，不读墙钟，两次运行输出字节完全相同。

## 本地验证（练习集）

```
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
MAKEFUN_OUTPUT_DIR=out MAKEFUN_REFERENCE_DIR=<kit>/practice/reference \
  MAKEFUN_SCORES_DIR=scores node <kit>/program/scorer/score.ts
```

练习集成绩：**711,750**（满分 1,000,000），10 个全答，平均 18.6 步；house baseline 两阶段 1.0.0 为 564,967。整集运行约 20 秒（60 秒上限）。

## 运行

Node 22，只用标准库，不安装任何东西，不联网。入口 `node main.ts`，输入在 `/input/<id>/cube.txt`（本地可用 `MAKEFUN_INPUT_DIR` 代替），答案写到 `/output/<id>/solution.txt`（本地可用 `MAKEFUN_OUTPUT_DIR` 代替）。
