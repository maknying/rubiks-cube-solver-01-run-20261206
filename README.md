# Rubik's Cube Solver — two-phase (Kociemba)

Entry for `rubiks-cube-solver-01-run-20261206` ($150, deadline 8 Dec 2026).

A from-scratch implementation of Herbert Kociemba's two-phase algorithm in a
single file, `main.ts` (Node 22, no dependencies, no network):

- **Phase 1** — IDA* over the coordinates (twist, flip, slice) into the
  subgroup G1, pruned by two tables built at startup by breadth-first search
  (`slice x twist`, `slice x flip`, searched from the phase-1 goal).
- **Phase 2** — IDA* inside G1 over the ten moves U, U2, U', D, D2, D',
  R2, L2, F2, B2, pruned by exact combined (slice-permutation,
  corner-permutation) and (slice-permutation, U/D edge-permutation)
  distances, also built at startup by breadth-first search.
- Phase-1 solutions are tried at the minimal depth and then up to seven
  moves deeper; many are collected per depth (spread across the search tree
  by a prefix-diversity filter) and ranked by their phase-2 heuristic, and
  phase 2 only runs when it can still beat the best total found so far, so
  the shortest total wins.
- **Deterministic**: every search is cut off by a fixed node budget, never by
  the wall clock, so two runs on the same set produce byte-identical output.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`) for `i001`..`i010` and
writes `/output/<id>/solution.txt` (or `MAKEFUN_OUTPUT_DIR`).

## Score (verified locally with the kit scorer)

| Set | Score | Moves per cube | Runtime |
| --- | --- | --- | --- |
| Practice (kit) | **625.807** | 16, 21, 22, 21, 20, 20, 22, 19, 22, 21 | ~4 s |
| Random set, seed 1111… | 651.652 | 20, 21, 20, 19, 20, 21, 20, 21, 20, 21 | ~4 s |
| Random set, seed 2222… | 664.921 | 21, 18, 21, 19, 21, 20, 21, 22, 19, 20 | ~4 s |

House baseline (two-phase 1.0.0) scores 564.967 on the practice set. All 10
cubes answered on every set; two runs on the same set give byte-identical
output (node budgets only, never the wall clock).

## Badges

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/maknying/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/maknying/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

Entered on [make.fun](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards
