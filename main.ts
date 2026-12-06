// Rubik's Cube solver — two-phase (Kociemba) search, written from scratch.
//
// Node 22, no dependencies, no network. Reads /input/<id>/cube.txt (or
// MAKEFUN_INPUT_DIR) for i001..i010 and writes /output/<id>/solution.txt
// (or MAKEFUN_OUTPUT_DIR).
//
// How it works: every scramble is first driven into the subgroup G1 (all
// corners twisted correctly, all edges flipped correctly, the four middle
// edges back in the middle layer) by an IDA* search over the twist / flip /
// slice coordinates, guided by two BFS pruning tables. From there a second
// IDA* search inside G1 — only quarter turns of U and D plus half turns of
// R, L, F, B — finishes the cube, guided by exact pair-distance tables
// (corner-permutation x slice-permutation, U/D-edge-permutation x
// slice-permutation). Many first-phase routes are collected and the
// shortest combined route wins.
//
// Determinism: every search stops on a fixed node budget, never on the
// clock, so two runs on the same set write byte-identical files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACE_LETTERS = 'URFDLB';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF,
// UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. Each quarter turn is a table: the
// cubie now sitting at position `to` is the one the table names, its
// orientation shifted by the table's amount. (Values follow the kit's
// cube.mjs; they are the cube's physics, not a choice.)
// ---------------------------------------------------------------------------
const QUARTER_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const QUARTER_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const QUARTER_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const QUARTER_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// The 18 moves: move m is face (m / 3 | 0), power m % 3 (0 quarter, 1 half,
// 2 counter-quarter). Composing a quarter turn with itself gives the half
// and counter turns, so the tables below are built, not typed out.
const MOVE_CP = [];
const MOVE_CO = [];
const MOVE_EP = [];
const MOVE_EO = [];
for (let face = 0; face < 6; face++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let power = 0; power < 3; power++) {
    const nextCp = new Array(8);
    const nextCo = new Array(8);
    const nextEp = new Array(12);
    const nextEo = new Array(12);
    for (let to = 0; to < 8; to++) {
      nextCp[to] = cp[QUARTER_CP[face][to]];
      nextCo[to] = (co[QUARTER_CP[face][to]] + QUARTER_CO[face][to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      nextEp[to] = ep[QUARTER_EP[face][to]];
      nextEo[to] = (eo[QUARTER_EP[face][to]] + QUARTER_EO[face][to]) % 2;
    }
    cp = nextCp;
    co = nextCo;
    ep = nextEp;
    eo = nextEo;
    MOVE_CP.push(cp.slice());
    MOVE_CO.push(co.slice());
    MOVE_EP.push(ep.slice());
    MOVE_EO.push(eo.slice());
  }
}

const moveName = (m) => FACE_LETTERS[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Moves on opposite faces commute (U D is the same state as D U), so a
// search only needs one order of each opposite pair: U before D, R before L,
// F before B. After a move on the second face of a pair, the first face is
// forbidden next. This prunes the tree without losing any reachable state.
const OPPOSITE = [3, 4, 5, 0, 1, 2];
function faceAllowed(face, lastFace) {
  if (lastFace < 0) return true;
  if (face === lastFace) return false;
  // Forbid the "first" face of a pair right after its "second" (D then U,
  // L then R, B then F): the same state is reached the other way round.
  if (face === OPPOSITE[lastFace] && lastFace >= 3) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie cube. Facelet order is Kociemba's: faces U, R, F,
// D, L, B, nine facelets each, centres fixed.
// ---------------------------------------------------------------------------
// Corner facelets: [U9,R1,F3] [U7,F1,L3] [U1,L1,B3] [U3,B1,R3]
//                  [D3,F9,R7] [D1,L9,F7] [D7,B9,L7] [D9,R9,B7]
const CORNER_SLOTS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
// Edge facelets: [U6,R2] [U8,F2] [U4,L2] [U2,B2] [D6,R8] [D2,F8]
//                [D4,L8] [D8,B8] [F6,R4] [F4,L6] [B6,L4] [B4,R6]
const EDGE_SLOTS = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_LETTERS[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_SLOTS[i][ori]] !== 'U' && s[CORNER_SLOTS[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_SLOTS[i][ori]];
    const b = s[CORNER_SLOTS[i][(ori + 1) % 3]];
    const c = s[CORNER_SLOTS[i][(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((n) => n[0] === a && n[1] === b && n[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_SLOTS[i][0]];
    const b = s[EDGE_SLOTS[i][1]];
    let j = EDGE_NAMES.findIndex((n) => n[0] === a && n[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_NAMES.findIndex((n) => n[0] === b && n[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function solved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function applyMoves(c, moves) {
  const cp = c.cp.slice();
  const co = c.co.slice();
  const ep = c.ep.slice();
  const eo = c.eo.slice();
  for (const m of moves) {
    const ncp = new Array(8);
    const nco = new Array(8);
    const nep = new Array(12);
    const neo = new Array(12);
    for (let to = 0; to < 8; to++) {
      ncp[to] = cp[MOVE_CP[m][to]];
      nco[to] = (co[MOVE_CP[m][to]] + MOVE_CO[m][to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      nep[to] = ep[MOVE_EP[m][to]];
      neo[to] = (eo[MOVE_EP[m][to]] + MOVE_EO[m][to]) % 2;
    }
    for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Twist (0..2186) is the base-3 corner orientations, flip
// (0..2047) the base-2 edge orientations, slice (0..494) the combination
// index of the four middle-layer edges' positions. The solved slice
// coordinate is 494: the four slice edges sit in slots 8..11, the largest
// combination of 4 out of 12.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CHOOSE = [];
for (let n = 0; n <= 12; n++) {
  CHOOSE.push([]);
  for (let k = 0; k <= 4; k++) {
    CHOOSE[n][k] = k === 0 ? 1 : k > n ? 0 : CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k];
  }
}
const choose = (n, k) => (n < 0 || k < 0 || k > n ? 0 : CHOOSE[n][k]);

const SLICE_HOME = 494;

function twistIndex(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipIndex(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function sliceIndex(ep) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slots.push(i);
  return choose(slots[0], 1) + choose(slots[1], 2) + choose(slots[2], 3) + choose(slots[3], 4);
}
// Lehmer code of a permutation (0..n!-1).
function permIndex(p) {
  const n = p.length;
  let x = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    x += smaller * FACT[n - 1 - i];
  }
  return x;
}
function slicePermIndex(ep) {
  return permIndex([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}

function twistFromIndex(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipFromIndex(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}
// Unrank a combination: the four slots holding the slice edges, ascending.
function sliceSlotsFromIndex(s) {
  const slots = [0, 0, 0, 0];
  let rest = s;
  for (let k = 4; k >= 1; k--) {
    let v = k - 1;
    while (v + 1 <= 11 && choose(v + 1, k) <= rest) v++;
    slots[k - 1] = v;
    rest -= choose(v, k);
  }
  return slots;
}
// Unrank a Lehmer code into a permutation of 0..n-1.
function permFromIndex(code, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  let rest = code;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (rest / f) | 0;
    rest -= idx * f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Coordinate move tables, built at startup by pushing each coordinate's
// decoded state through the cubie moves and re-encoding it.
// ---------------------------------------------------------------------------
const TWIST_AFTER = new Uint16Array(2187 * 18);
const FLIP_AFTER = new Uint16Array(2048 * 18);
const SLICE_AFTER = new Uint16Array(495 * 18);
for (let t = 0; t < 2187; t++) {
  const co = twistFromIndex(t);
  for (let m = 0; m < 18; m++) {
    const nc = new Array(8);
    for (let to = 0; to < 8; to++) nc[to] = (co[MOVE_CP[m][to]] + MOVE_CO[m][to]) % 3;
    TWIST_AFTER[t * 18 + m] = twistIndex(nc);
  }
}
for (let f = 0; f < 2048; f++) {
  const eo = flipFromIndex(f);
  for (let m = 0; m < 18; m++) {
    const ne = new Array(12);
    for (let to = 0; to < 12; to++) ne[to] = (eo[MOVE_EP[m][to]] + MOVE_EO[m][to]) % 2;
    FLIP_AFTER[f * 18 + m] = flipIndex(ne);
  }
}
for (let s = 0; s < 495; s++) {
  const slots = sliceSlotsFromIndex(s);
  const ep = new Array(12).fill(-1);
  let nextUd = 0;
  for (let i = 0; i < 12; i++) if (!slots.includes(i)) ep[i] = nextUd++;
  for (let k = 0; k < 4; k++) ep[slots[k]] = 8 + k;
  for (let m = 0; m < 18; m++) {
    const ne = new Array(12);
    for (let to = 0; to < 12; to++) ne[to] = ep[MOVE_EP[m][to]];
    SLICE_AFTER[s * 18 + m] = sliceIndex(ne);
  }
}

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2 (as 18-move numbers).
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const CORNER_PERM_AFTER = new Uint16Array(40320 * 10);
const UD_EDGE_PERM_AFTER = new Uint16Array(40320 * 10);
const SLICE_PERM_AFTER = new Uint8Array(24 * 10);
for (let p = 0; p < 40320; p++) {
  const cp = permFromIndex(p, 8);
  for (let j = 0; j < 10; j++) {
    const m = G1_MOVES[j];
    const nc = new Array(8);
    for (let to = 0; to < 8; to++) nc[to] = cp[MOVE_CP[m][to]];
    CORNER_PERM_AFTER[p * 10 + j] = permIndex(nc);
  }
}
for (let p = 0; p < 40320; p++) {
  // Inside G1 the U/D edges never leave slots 0..7, so the U/D edge
  // permutation is a plain permutation of eight.
  const ep = new Array(12);
  const ud = permFromIndex(p, 8);
  for (let i = 0; i < 8; i++) ep[i] = ud[i];
  for (let i = 8; i < 12; i++) ep[i] = i;
  for (let j = 0; j < 10; j++) {
    const m = G1_MOVES[j];
    const ne = new Array(12);
    for (let to = 0; to < 12; to++) ne[to] = ep[MOVE_EP[m][to]];
    UD_EDGE_PERM_AFTER[p * 10 + j] = permIndex(ne.slice(0, 8));
  }
}
for (let p = 0; p < 24; p++) {
  const ep = new Array(12);
  const sp = permFromIndex(p, 4);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let i = 0; i < 4; i++) ep[8 + i] = 8 + sp[i];
  for (let j = 0; j < 10; j++) {
    const m = G1_MOVES[j];
    const ne = new Array(12);
    for (let to = 0; to < 12; to++) ne[to] = ep[MOVE_EP[m][to]];
    SLICE_PERM_AFTER[p * 10 + j] = slicePermIndex(ne);
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: breadth-first distances to the solved state, built once
// at startup. Phase 1 uses (slice x twist) and (slice x flip); phase 2 uses
// the exact pair distances (slice-perm x corner-perm) and (slice-perm x
// U/D-edge-perm), which are far tighter than three separate tables.
// ---------------------------------------------------------------------------
function bfsPair(sizeA, sizeB, afterA, afterB, nMoves) {
  const total = sizeA * sizeB;
  const dist = new Uint8Array(total).fill(255);
  const queue = new Int32Array(total);
  dist[0] = 0;
  let head = 0;
  let tail = 1;
  queue[0] = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    const a = (idx / sizeB) | 0;
    const b = idx - a * sizeB;
    const aBase = a * nMoves;
    const bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nidx = afterA[aBase + m] * sizeB + afterB[bBase + m];
      if (dist[nidx] === 255) {
        dist[nidx] = d + 1;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

// Phase-1 tables are (slice, twist) / (slice, flip) pairs starting from the
// phase-1 goal (slice 494, twist/flip 0), so the tables hold the distance
// of every state TO that goal.
function bfsPhase1(twistTable) {
  const nCoord = twistTable === TWIST_AFTER ? 2187 : 2048;
  const total = 495 * nCoord;
  const dist = new Uint8Array(total).fill(255);
  const queue = new Int32Array(total);
  const start = SLICE_HOME * nCoord;
  dist[start] = 0;
  let head = 0;
  let tail = 1;
  queue[0] = start;
  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    const s = (idx / nCoord) | 0;
    const c = idx - s * nCoord;
    const sBase = s * 18;
    const cBase = c * 18;
    for (let m = 0; m < 18; m++) {
      const nidx = SLICE_AFTER[sBase + m] * nCoord + twistTable[cBase + m];
      if (dist[nidx] === 255) {
        dist[nidx] = d + 1;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

const DIST_SLICE_TWIST = bfsPhase1(TWIST_AFTER);
const DIST_SLICE_FLIP = bfsPhase1(FLIP_AFTER);
const DIST_CP_SLICE = bfsPair(24, 40320, SLICE_PERM_AFTER, CORNER_PERM_AFTER, 10);
const DIST_EP_SLICE = bfsPair(24, 40320, SLICE_PERM_AFTER, UD_EDGE_PERM_AFTER, 10);

// ---------------------------------------------------------------------------
// Fixed node budgets (determinism: never the wall clock).
// ---------------------------------------------------------------------------
const P1_NODE_BUDGET = 5000000;
const P1_RESCUE_BUDGET = 6000000;
const P2_FIRST_BUDGET = 1500000;
const P2_LATER_BUDGET = 1200000;
const P2_RESCUE_BUDGET = 2000000;
const P1_MAX_SOLUTIONS = 1000;
// Diversity cap: at most this many kept phase-1 solutions may share the
// same first four moves. Without it the depth-first search returns
// near-identical solutions (same prefix, last moves varied) whose phase-2
// continuations are all alike; spreading the kept solutions across the
// tree is what finds the rare short continuations.
const P1_PREFIX_CAP = 5;

// ---------------------------------------------------------------------------
// Phase 1: IDA* over (twist, flip, slice) with the 18 moves.
// ---------------------------------------------------------------------------
const pathTwist = new Int16Array(16);
const pathFlip = new Int16Array(16);
const pathSlice = new Int16Array(16);
const pathMove = new Int8Array(16);
let search1Nodes = 0;
let search1Budget = 0;
let search1Stopped = false;
let search1Found = [];
let search1Max = P1_MAX_SOLUTIONS;
let search1PrefixSeen = new Map();

function walkPhase1(depth, left, lastFace) {
  if (search1Stopped || search1Found.length >= search1Max) return;
  search1Nodes++;
  if (search1Nodes > search1Budget) {
    search1Stopped = true;
    return;
  }
  const tw = pathTwist[depth];
  const fl = pathFlip[depth];
  const sl = pathSlice[depth];
  if (left === 0) {
    if (tw === 0 && fl === 0 && sl === SLICE_HOME) {
      let key = 0;
      for (let i = 0; i < 4 && i < depth; i++) key = key * 18 + pathMove[i];
      const seen = search1PrefixSeen.get(key) ?? 0;
      if (seen < P1_PREFIX_CAP) {
        search1PrefixSeen.set(key, seen + 1);
        search1Found.push(Array.from(pathMove.subarray(0, depth)));
      }
    }
    return;
  }
  const h = Math.max(
    DIST_SLICE_TWIST[sl * 2187 + tw],
    DIST_SLICE_FLIP[sl * 2048 + fl],
  );
  if (h > left) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (!faceAllowed(face, lastFace)) continue;
    pathTwist[depth + 1] = TWIST_AFTER[tw * 18 + m];
    pathFlip[depth + 1] = FLIP_AFTER[fl * 18 + m];
    pathSlice[depth + 1] = SLICE_AFTER[sl * 18 + m];
    pathMove[depth] = m;
    walkPhase1(depth + 1, left - 1, face);
    if (search1Stopped || search1Found.length >= search1Max) return;
  }
}

function phase1Routes(tw0, fl0, sl0, depth, maxSolutions, budget) {
  search1Nodes = 0;
  search1Budget = budget;
  search1Stopped = false;
  search1Found = [];
  search1Max = maxSolutions;
  search1PrefixSeen = new Map();
  pathTwist[0] = tw0;
  pathFlip[0] = fl0;
  pathSlice[0] = sl0;
  walkPhase1(0, depth, -1);
  return search1Found;
}

// ---------------------------------------------------------------------------
// Phase 2: IDA* inside G1 over the ten moves, pruned by the exact pair
// distances. Returns the move list, or null when the node budget runs out.
// ---------------------------------------------------------------------------
const pathCp = new Uint16Array(24);
const pathEp = new Uint16Array(24);
const pathSp = new Int8Array(24);
const pathMove2 = new Int8Array(24);
let search2Nodes = 0;
let search2Budget = 0;
let search2Stopped = false;
let search2Found = null;

function walkPhase2(depth, left, lastFace) {
  if (search2Stopped || search2Found !== null) return;
  search2Nodes++;
  if (search2Nodes > search2Budget) {
    search2Stopped = true;
    return;
  }
  const cp = pathCp[depth];
  const ep = pathEp[depth];
  const sp = pathSp[depth];
  if (left === 0) {
    if (cp === 0 && ep === 0 && sp === 0) {
      search2Found = Array.from(pathMove2.subarray(0, depth)).map((j) => G1_MOVES[j]);
    }
    return;
  }
  const h = Math.max(DIST_CP_SLICE[sp * 40320 + cp], DIST_EP_SLICE[sp * 40320 + ep]);
  if (h > left) return;
  // Rank the children by their heuristic, smallest first: the most
  // promising continuation is tried first at every level.
  const cand = [];
  for (let j = 0; j < 10; j++) {
    const face = (G1_MOVES[j] / 3) | 0;
    if (!faceAllowed(face, lastFace)) continue;
    const ncp = CORNER_PERM_AFTER[cp * 10 + j];
    const nep = UD_EDGE_PERM_AFTER[ep * 10 + j];
    const nsp = SLICE_PERM_AFTER[sp * 10 + j];
    const hc = Math.max(DIST_CP_SLICE[nsp * 40320 + ncp], DIST_EP_SLICE[nsp * 40320 + nep]);
    if (hc > left - 1) continue;
    cand.push({ j, hc, ncp, nep, nsp });
  }
  cand.sort((a, b) => a.hc - b.hc || a.j - b.j);
  for (const c of cand) {
    pathCp[depth + 1] = c.ncp;
    pathEp[depth + 1] = c.nep;
    pathSp[depth + 1] = c.nsp;
    pathMove2[depth] = c.j;
    walkPhase2(depth + 1, left - 1, (G1_MOVES[c.j] / 3) | 0);
    if (search2Stopped || search2Found !== null) return;
  }
}

// Phase 2 with a length cap: only a continuation of at most `cap` moves is
// accepted (cap Infinity means the shortest one is returned). The cap lets
// later phase-1 routes be tried cheaply once a good total is known.
function phase2Finish(cp0, ep0, sp0, cap, budget) {
  const h0 = Math.max(DIST_CP_SLICE[sp0 * 40320 + cp0], DIST_EP_SLICE[sp0 * 40320 + ep0]);
  if (h0 > cap) return null;
  const top = cap === Infinity ? h0 + 8 : cap;
  for (let d = h0; d <= top; d++) {
    search2Nodes = 0;
    search2Budget = budget;
    search2Stopped = false;
    search2Found = null;
    pathCp[0] = cp0;
    pathEp[0] = ep0;
    pathSp[0] = sp0;
    walkPhase2(0, d, -1);
    if (search2Found !== null) return search2Found;
    if (search2Stopped) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Solve one cube. Phase-1 routes are collected at the heuristic depth and
// then one move deeper at a time; each route's phase-2 continuation only
// runs while it can still beat the best total found so far, which keeps
// later attempts cheap and lets many routes be tried.
// ---------------------------------------------------------------------------
function solveCube(facelets) {
  const cube = parseCube(facelets);
  if (cube === null) return '';
  if (solved(cube)) return '';
  const tw0 = twistIndex(cube.co);
  const fl0 = flipIndex(cube.eo);
  const sl0 = sliceIndex(cube.ep);
  const h0 = Math.max(DIST_SLICE_TWIST[sl0 * 2187 + tw0], DIST_SLICE_FLIP[sl0 * 2048 + fl0]);
  let best = null;
  let haveBaseline = false;

  const tryRoutes = (routes) => {
    // Rank routes by their phase-2 heuristic (smallest first): the lower
    // bound is the best available guess at a short continuation, so the
    // node budget goes to the most promising states first.
    const ranked = routes.map((p1) => {
      const after = applyMoves(cube, p1);
      const cp = permIndex(after.cp);
      const ep = permIndex(after.ep.slice(0, 8));
      const sp = slicePermIndex(after.ep);
      const h = Math.max(DIST_CP_SLICE[sp * 40320 + cp], DIST_EP_SLICE[sp * 40320 + ep]);
      return { p1, cp, ep, sp, h };
    });
    ranked.sort((a, b) => a.h - b.h);
    for (const r of ranked) {
      const cap = best === null ? Infinity : best.total - r.p1.length - 1;
      if (r.h > cap) continue;
      // The first phase-2 search (no total yet) gets the full budget so a
      // baseline is established; later ones are capped and get the smaller one.
      const budget = haveBaseline ? P2_LATER_BUDGET : P2_FIRST_BUDGET;
      haveBaseline = true;
      const p2 = phase2Finish(r.cp, r.ep, r.sp, cap, budget);
      if (p2 !== null) {
        const total = r.p1.length + p2.length;
        if (best === null || total < best.total) best = { total, moves: r.p1.concat(p2) };
      }
    }
  };

  // The heuristic bound h0 can sit a few moves below the true phase-1
  // depth (the two subspace tables underestimate the joint distance), so
  // depths are tried from h0 upward, skipping depths with no route.
  for (let extra = 0; extra <= 7; extra++) {
    const depth = h0 + extra;
    if (depth > 12) break;
    const routes = phase1Routes(tw0, fl0, sl0, depth, P1_MAX_SOLUTIONS, P1_NODE_BUDGET);
    if (routes.length === 0) continue;
    tryRoutes(routes);
    // Only stop early on a genuinely short total; a 19 still leaves room
    // for a deeper phase-1 route to find an 18.
    if (best !== null && best.total <= 18) break;
  }

  // Rescue pass: if nothing was found at all, widen the search rather than
  // leave the cube unanswered. (A long solution still earns points; an
  // empty answer earns none.)
  if (best === null) {
    for (let extra = 0; extra <= 9; extra++) {
      const depth = h0 + extra;
      if (depth > 13) break;
      const routes = phase1Routes(tw0, fl0, sl0, depth, 2000, P1_RESCUE_BUDGET);
      if (routes.length === 0) continue;
      const ranked = routes.map((p1) => {
        const after = applyMoves(cube, p1);
        const cp = permIndex(after.cp);
        const ep = permIndex(after.ep.slice(0, 8));
        const sp = slicePermIndex(after.ep);
        const h = Math.max(DIST_CP_SLICE[sp * 40320 + cp], DIST_EP_SLICE[sp * 40320 + ep]);
        return { p1, cp, ep, sp, h };
      });
      ranked.sort((a, b) => a.h - b.h);
      for (const r of ranked.slice(0, 50)) {
        const p2 = phase2Finish(r.cp, r.ep, r.sp, Infinity, P2_RESCUE_BUDGET);
        if (p2 !== null) {
          best = { total: r.p1.length + p2.length, moves: r.p1.concat(p2) };
          break;
        }
      }
      if (best !== null) break;
    }
  }

  if (best === null) return '';
  return best.moves.map(moveName).join(' ');
}

// ---------------------------------------------------------------------------
// Main: solve i001..i010.
// ---------------------------------------------------------------------------
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(IN_DIR).sort()) {
  if (!/^i[0-9]{3}$/.test(id)) continue;
  const facelets = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const solution = solveCube(facelets);
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), solution + '\n');
}
