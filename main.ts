// Rubik's Cube solver: Kociemba's two-phase algorithm, written from the
// algorithm description. Node 22, standard library only, one file.
//
// Method:
//  * Cubie model (8 corners with orientation, 12 edges with orientation).
//    Phase 1 works on three coordinates: corner twist (3^7 = 2187), edge
//    flip (2^11 = 2048) and the positions of the four E-slice edges
//    (choose 4 of 12 = 495). Phase 2 works on corner permutation (8!),
//    UD-edge permutation (8!) and E-slice permutation (4!), using only
//    U, D quarter turns and R, F, L, B half turns, which keep phase 1 solved.
//  * Move tables and pruning tables are built at startup by breadth-first
//    search out from the solved state. Nothing is shipped in the
//    repository; the tables live only in memory.
//  * Phase 1 is searched with iterative-deepening A*. Several phase-1
//    solutions are collected at the shortest depth found (and one step
//    deeper when the result is not yet good), each is finished by a
//    phase-2 iterative-deepening search, and the shortest total wins.
//  * Every budget is a fixed node count, never the wall clock, so two
//    executions write identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model

const FACES = 'URFDLB';

type CubieMove = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// The six clockwise quarter turns, as cubie transforms. For each position
// the arrays say which cubie moves there and how its orientation changes.
// These six definitions are the move semantics of the cube: a quarter
// turn of a face as seen looking at that face.
const QUARTER: CubieMove[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Composing two transforms: apply `first`, then `second`. The cubie that
// ends at a position is the one `second` takes from the position `first`
// had already moved a cubie to, with the orientation changes added.
function combine(first: CubieMove, second: CubieMove): CubieMove {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    const from = second.cp[i];
    cp[i] = first.cp[from];
    co[i] = (first.co[from] + second.co[i]) % 3;
  }
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    const from = second.ep[i];
    ep[i] = first.ep[from];
    eo[i] = (first.eo[from] + second.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m is face (m / 3) with power (m % 3): 0 a quarter
// turn, 1 a half turn, 2 a counter-quarter turn. Names: U, U2, U', R, ...
const MOVE_T: CubieMove[] = [];
for (let f = 0; f < 6; f++) {
  let t = QUARTER[f];
  MOVE_T.push(t);
  t = combine(t, QUARTER[f]);
  MOVE_T.push(t);
  t = combine(t, QUARTER[f]);
  MOVE_T.push(t);
}
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Phase 2 moves only: U, U2, U', D, D2, D' and the half turns R2, F2, L2, B2.
const P2: number[] = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ------------------------------------------------------- facelet string input

const faceIndex = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;

// Corner positions URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB: the three
// facelets of each, U/D facelet first, then the other two in order.
const CORNER_FACELET: number[][] = [
  [faceIndex('U', 9), faceIndex('R', 1), faceIndex('F', 3)],
  [faceIndex('U', 7), faceIndex('F', 1), faceIndex('L', 3)],
  [faceIndex('U', 1), faceIndex('L', 1), faceIndex('B', 3)],
  [faceIndex('U', 3), faceIndex('B', 1), faceIndex('R', 3)],
  [faceIndex('D', 3), faceIndex('F', 9), faceIndex('R', 7)],
  [faceIndex('D', 1), faceIndex('L', 9), faceIndex('F', 7)],
  [faceIndex('D', 7), faceIndex('B', 9), faceIndex('L', 7)],
  [faceIndex('D', 9), faceIndex('R', 9), faceIndex('B', 7)],
];
// Edge positions UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const EDGE_FACELET: number[][] = [
  [faceIndex('U', 6), faceIndex('R', 2)],
  [faceIndex('U', 8), faceIndex('F', 2)],
  [faceIndex('U', 4), faceIndex('L', 2)],
  [faceIndex('U', 2), faceIndex('B', 2)],
  [faceIndex('D', 6), faceIndex('R', 8)],
  [faceIndex('D', 2), faceIndex('F', 8)],
  [faceIndex('D', 4), faceIndex('L', 8)],
  [faceIndex('D', 8), faceIndex('B', 8)],
  [faceIndex('F', 6), faceIndex('R', 4)],
  [faceIndex('F', 4), faceIndex('L', 6)],
  [faceIndex('B', 6), faceIndex('L', 4)],
  [faceIndex('B', 4), faceIndex('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// The cube a 54-letter facelet string names, or null when it names none.
// A corner's orientation is the slot holding its U/D colour; an edge is
// flipped when its two colours appear in the opposite order.
function parseFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  if (co.reduce((a, b) => a + b, 0) % 3 !== 0) return null;
  if (eo.reduce((a, b) => a + b, 0) % 2 !== 0) return null;
  let invC = 0;
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      if (cp[i] > cp[j]) invC++;
    }
  }
  let invE = 0;
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      if (ep[i] > ep[j]) invE++;
    }
  }
  if ((invC & 1) !== (invE & 1)) return null;
  return { cp, co, ep, eo };
}

// ------------------------------------------------------------ coordinates

function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: co[0..6] as a base-3 number; co[7] follows, the twist
// of all eight corners sums to a multiple of 3.
function twistEncode(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistDecode(t: number, co: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}

// Edge flip: eo[0..10] as a base-2 number; eo[11] follows, the flips
// of all twelve edges sum to an even number.
function flipEncode(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f: number, eo: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    s += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = s % 2;
}

// E-slice positions: the four slots holding edges FR, FL, BL, BR (8..11),
// ranked by binomial coefficients over their sorted positions, reflected
// so the solved state — the four slice edges in the last four slots —
// is index 0.
function sliceEncode(ep: number[]): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return binom(11 - p[3], 1) + binom(11 - p[2], 2) + binom(11 - p[1], 3) + binom(11 - p[0], 4);
}
function sliceDecode(s: number, ep: number[]): void {
  let rem = s;
  const q = [0, 0, 0, 0];
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (p + 1 <= 11 && binom(p + 1, k + 1) <= rem) p++;
    q[k] = p;
    rem -= binom(p, k + 1);
  }
  const pos = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  let u = 0;
  let e = 8;
  for (let i = 0; i < 12; i++) {
    if (i === pos[0] || i === pos[1] || i === pos[2] || i === pos[3]) ep[i] = e++;
    else ep[i] = u++;
  }
}

// A permutation as a factorial-number-system index (Lehmer code).
function permEncode(p: number[], n: number): number {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permDecode(idx: number, n: number, p: number[]): void {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    p[i] = pool[q];
    pool.splice(q, 1);
    idx -= q * f;
  }
}

function cpEncode(cp: number[]): number { return permEncode(cp, 8); }
function epUdEncode(ep: number[]): number {
  return permEncode(ep, 8);
}
function spEncode(ep: number[]): number {
  return permEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
}

// ------------------------------------------------- move tables, pruning tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CP = 40320;
const N_EP = 40320;
const N_SP = 24;

let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cpMove: Uint16Array;
let epMove: Uint16Array;
let spMove: Uint16Array;
// Combined pruning tables: the pairs (twist, flip), (twist, slice), and
// (flip, slice) for phase 1, and the pairs (corner permutation, slice
// permutation) and (UD-edge permutation, slice permutation) for phase 2.
// A pair's distance is at least the max of the two single distances and
// usually larger, so the search prunes far harder than with single tables.
let twistFlipPrune: Uint8Array;
let twistSlicePrune: Uint8Array;
let flipSlicePrune: Uint8Array;
let cpSlicePrune: Uint8Array;
let epSlicePrune: Uint8Array;

// A move table is built from representative cubes: for every value of a
// coordinate, take a cube carrying only that coordinate, apply the move,
// and read the coordinate back.
function buildTables(): void {
  twistMove = new Uint16Array(N_TWIST * 18);
  flipMove = new Uint16Array(N_FLIP * 18);
  sliceMove = new Uint16Array(N_SLICE * 18);
  cpMove = new Uint16Array(N_CP * 10);
  epMove = new Uint16Array(N_EP * 10);
  spMove = new Uint16Array(N_SP * 10);

  const co = new Array<number>(8);
  const eo = new Array<number>(12);
  const ep = new Array<number>(12);
  const cp = new Array<number>(8);
  const co2 = new Array<number>(8);
  const eo2 = new Array<number>(12);
  const ep2 = new Array<number>(12);
  const cp2 = new Array<number>(8);

  for (let t = 0; t < N_TWIST; t++) {
    twistDecode(t, co);
    for (let m = 0; m < 18; m++) {
      const M = MOVE_T[m];
      for (let i = 0; i < 8; i++) co2[i] = (co[M.cp[i]] + M.co[i]) % 3;
      twistMove[t * 18 + m] = twistEncode(co2);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    flipDecode(f, eo);
    for (let m = 0; m < 18; m++) {
      const M = MOVE_T[m];
      for (let i = 0; i < 12; i++) eo2[i] = (eo[M.ep[i]] + M.eo[i]) % 2;
      flipMove[f * 18 + m] = flipEncode(eo2);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    sliceDecode(s, ep);
    for (let m = 0; m < 18; m++) {
      const M = MOVE_T[m];
      for (let i = 0; i < 12; i++) ep2[i] = ep[M.ep[i]];
      sliceMove[s * 18 + m] = sliceEncode(ep2);
    }
  }
  for (let c = 0; c < N_CP; c++) {
    permDecode(c, 8, cp);
    for (let j = 0; j < 10; j++) {
      const M = MOVE_T[P2[j]];
      for (let i = 0; i < 8; i++) cp2[i] = cp[M.cp[i]];
      cpMove[c * 10 + j] = permEncode(cp2, 8);
    }
  }
  for (let e = 0; e < N_EP; e++) {
    permDecode(e, 8, ep);
    ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
    for (let j = 0; j < 10; j++) {
      const M = MOVE_T[P2[j]];
      for (let i = 0; i < 8; i++) ep2[i] = ep[M.ep[i]];
      epMove[e * 10 + j] = permEncode(ep2, 8);
    }
  }
  for (let s = 0; s < N_SP; s++) {
    permDecode(s, 4, cp);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + cp[i];
    for (let j = 0; j < 10; j++) {
      const M = MOVE_T[P2[j]];
      for (let i = 0; i < 4; i++) ep2[8 + i] = ep[M.ep[8 + i]];
      spMove[s * 10 + j] = permEncode([ep2[8] - 8, ep2[9] - 8, ep2[10] - 8, ep2[11] - 8], 4);
    }
  }

  twistFlipPrune = buildPairPrune(twistMove, N_TWIST, flipMove, N_FLIP, 18);
  twistSlicePrune = buildPairPrune(twistMove, N_TWIST, sliceMove, N_SLICE, 18);
  flipSlicePrune = buildPairPrune(flipMove, N_FLIP, sliceMove, N_SLICE, 18);
  cpSlicePrune = buildPairPrune(cpMove, N_CP, spMove, N_SP, 10);
  epSlicePrune = buildPairPrune(epMove, N_EP, spMove, N_SP, 10);
}

// Breadth-first distances of a pair of coordinates from the solved pair,
// over the two coordinates' move tables. The pair index is a * sizeB + b.
function buildPairPrune(moveA: Uint16Array, sizeA: number, moveB: Uint16Array, sizeB: number, nMoves: number): Uint8Array {
  const N = sizeA * sizeB;
  const dist = new Uint8Array(N);
  dist.fill(255);
  dist[0] = 0;
  const queue = new Int32Array(N);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  const pow2 = (sizeB & (sizeB - 1)) === 0;
  const shift = 31 - Math.clz32(sizeB);
  while (head < tail) {
    const s = queue[head++];
    const a = pow2 ? s >> shift : (s / sizeB) | 0;
    const b = pow2 ? s & (sizeB - 1) : s - a * sizeB;
    const d = dist[s] + 1;
    const aBase = a * nMoves;
    const bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

// Breadth-first distances from the solved coordinate, over the move table.
function buildPrune(move: Uint16Array, size: number, nMoves: number): Uint8Array {
  const dist = new Uint8Array(size);
  dist.fill(255);
  dist[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move[base + m];
      if (dist[ns] === 255) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

// ---------------------------------------------------------------------- search

type Counter = { n: number; abort: boolean };
const path1 = new Int32Array(32);
const path2 = new Int32Array(32);
let foundDepth2 = -1;

// Work budgets, in search nodes. Fixed counts, never the wall clock, so
// two runs of the program write identical bytes.
const FIND_CAP = 400000;
const ENUM_CAP = 100000000;
const KEEP = 25000;
const P2_FIRST_CAP = 15000000;
const P2_PROBE_CAP = 5000000;
const P2_TOTAL_CAP = 300000000;
const P2_MAX_FIRST = 16;
const P2_MAX_FALLBACK = 18;
const P2_MOVES = new Set<number>([0, 1, 2, 4, 7, 9, 10, 11, 13, 16]);

// Phase-1 depth-first search to `limit`. Records every solution found
// (a state with twist, flip and slice all zero) into `out`, up to `want`.
// Returns true when the caller should stop: enough solutions, or the node
// budget ran out (ctr.abort is set then).
//
// Move order: a move on the same face as the previous one is skipped
// (it folds into the single move of that face), and of two moves on
// opposite faces of one axis only the fixed order is tried (U before D,
// R before L, F before B) — the two orders reach the same cube, so one
// of them is enough.
function dfs1(tw: number, fl: number, sl: number, depth: number, limit: number,
  lastFace: number, out: Int32Array[], want: number, cap: number, ctr: Counter): boolean {
  if (++ctr.n > cap) { ctr.abort = true; return true; }
  const h = Math.max(twistFlipPrune[tw * 2048 + fl], twistSlicePrune[tw * 495 + sl], flipSlicePrune[fl * 495 + sl]);
  if (depth + h > limit) return false;
  if (h === 0) {
    if (depth === limit && (depth === 0 || !P2_MOVES.has(path1[depth - 1]))) {
      out.push(path1.slice(0, depth));
      if (out.length >= want) return true;
    }
    return false;
  }
  if (depth === limit) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && lastFace - face === 3) continue;
    path1[depth] = m;
    if (dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      depth + 1, limit, face, out, want, cap, ctr)) return true;
  }
  return false;
}

// Phase-2 depth-first search to `limit`. Returns true when a solution was
// found (its length is left in foundDepth2) or the node budget ran out.
function dfs2(cpI: number, epI: number, spI: number, depth: number, limit: number,
  lastFace: number, cap: number, ctr: Counter): boolean {
  if (++ctr.n > cap) { ctr.abort = true; return true; }
  const h = Math.max(cpSlicePrune[cpI * 24 + spI], epSlicePrune[epI * 24 + spI]);
  if (depth + h > limit) return false;
  if (h === 0) { foundDepth2 = depth; return true; }
  if (depth === limit) return false;
  for (let j = 0; j < 10; j++) {
    const m = P2[j];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && lastFace - face === 3) continue;
    path2[depth] = m;
    if (dfs2(cpMove[cpI * 10 + j], epMove[epI * 10 + j], spMove[spI * 10 + j],
      depth + 1, limit, face, cap, ctr)) return true;
  }
  return false;
}

// The shortest phase-2 completion of a phase-1-solved cube, by iterative
// deepening from the pruning-table bound up to maxDepth. Null when none
// was found inside the node budget.
function searchPhase2(cpI: number, epI: number, spI: number, maxDepth: number,
  cap: number, firstFace: number): { moves: number[] | null; nodes: number; aborted: boolean } {
  const ctr: Counter = { n: 0, abort: false };
  const h0 = Math.max(cpSlicePrune[cpI * 24 + spI], epSlicePrune[epI * 24 + spI]);
  for (let limit = h0; limit <= maxDepth; limit++) {
    foundDepth2 = -1;
    const stop = dfs2(cpI, epI, spI, 0, limit, firstFace, cap, ctr);
    if (ctr.abort) return { moves: null, nodes: ctr.n, aborted: true };
    if (stop) return { moves: Array.from(path2.slice(0, limit)), nodes: ctr.n, aborted: false };
  }
  return { moves: null, nodes: ctr.n, aborted: false };
}

// The phase-2 coordinates of the cube a phase-1 move list leaves behind.
function phase2Start(cube: Cubie, p1: Int32Array): [number, number, number] {
  const cp = cube.cp.slice();
  const ep = cube.ep.slice();
  const sCp = new Array<number>(8);
  const sEp = new Array<number>(12);
  for (const m of p1) {
    const M = MOVE_T[m];
    for (let i = 0; i < 8; i++) sCp[i] = cp[M.cp[i]];
    for (let i = 0; i < 12; i++) sEp[i] = ep[M.ep[i]];
    for (let i = 0; i < 8; i++) cp[i] = sCp[i];
    for (let i = 0; i < 12; i++) ep[i] = sEp[i];
  }
  return [cpEncode(cp), epUdEncode(ep), spEncode(ep)];
}

const ROT_X = [53,52,51,50,49,48,47,46,45, 11,14,17,10,13,16,9,12,15, 0,1,2,3,4,5,6,7,8, 18,19,20,21,22,23,24,25,26, 42,39,36,43,40,37,44,41,38, 35,34,33,32,31,30,29,28,27];
const ROT_Y = [42,39,36,43,40,37,44,41,38, 6,3,0,7,4,1,8,5,2, 24,21,18,25,22,19,26,23,20, 15,12,9,16,13,10,17,14,11, 33,30,27,34,31,28,35,32,29, 47,50,53,46,49,52,45,48,51];
const RELABEL_X: Record<string, string> = { U: 'F', F: 'D', D: 'B', B: 'U', R: 'R', L: 'L' };
const RELABEL_Y: Record<string, string> = { U: 'R', R: 'D', D: 'L', L: 'U', F: 'F', B: 'B' };
const UNMAP_X = [15, 16, 17, 3, 4, 5, 0, 1, 2, 6, 7, 8, 12, 13, 14, 9, 10, 11];
const UNMAP_Y = [12, 13, 14, 0, 1, 2, 6, 7, 8, 3, 4, 5, 9, 10, 11, 15, 16, 17];

function rotateFacelets(facelets: string, rot: number[], relabel: Record<string, string>): string {
  let out = '';
  for (let i = 0; i < 54; i++) {
    out += relabel[facelets[rot[i]]];
  }
  return out;
}

// Solve one cube. Returns the move list, or null when the input names no
// cube (the driver then writes an empty answer).
function solveAxis(facelets: string): number[] | null {
  const cube = parseFacelets(facelets);
  if (cube === null) return null;
  const tw0 = twistEncode(cube.co);
  const fl0 = flipEncode(cube.eo);
  const sl0 = sliceEncode(cube.ep);
  const h0 = Math.max(twistFlipPrune[tw0 * 2048 + fl0], twistSlicePrune[tw0 * 495 + sl0], flipSlicePrune[fl0 * 495 + sl0]);

  let best: number[] | null = null;
  let bestTotal = Infinity;
  const seenMinP1 = new Map<number, number>();
  let p2Nodes = 0;

  // Try one phase-1 solution in phase 2, keeping the shortest total.
  // Probes that lead to a phase-2 start already tried are skipped.
  const probe = (p1: Int32Array, totalCap: number, maxDepth: number, useSeen: boolean = true): void => {
    const start = phase2Start(cube, p1);
    const key = (start[0] * 40320 + start[1]) * 24 + start[2];
    if (useSeen) {
      const prev = seenMinP1.get(key);
      if (prev !== undefined && prev <= p1.length) return;
    }
    const h2 = Math.max(cpSlicePrune[start[0] * 24 + start[2]], epSlicePrune[start[1] * 24 + start[2]]);
    const depthCap = bestTotal === Infinity ? maxDepth : bestTotal - p1.length - 1;
    if (depthCap < h2) return;
    if (p2Nodes >= totalCap) return;
    const cap = bestTotal === Infinity
      ? Math.min(P2_FIRST_CAP, totalCap - p2Nodes)
      : Math.min(P2_PROBE_CAP, totalCap - p2Nodes);
    const r = searchPhase2(start[0], start[1], start[2], depthCap, cap, -1);
    p2Nodes += r.nodes;
    if (useSeen && (r.moves !== null || !r.aborted)) {
      seenMinP1.set(key, p1.length);
    }
    if (r.moves !== null) {
      const total = p1.length + r.moves.length;
      if (total < bestTotal) {
        bestTotal = total;
        best = Array.from(p1).concat(r.moves);
      }
    }
  };

  // The shortest phase-1 depth: the first limit with any solution.
  let dmin = -1;
  for (let limit = h0; limit <= 12; limit++) {
    const out: Int32Array[] = [];
    const ctr: Counter = { n: 0, abort: false };
    dfs1(tw0, fl0, sl0, 0, limit, -1, out, 1, FIND_CAP, ctr);
    if (out.length > 0) { dmin = limit; break; }
  }
  if (dmin < 0) dmin = 12;

  // Iterative-deepening enumeration: at each phase-1 depth from the
  // shortest up to four deeper, collect exact-depth solutions and finish
  // each in phase 2. Deeper phase-1 solutions can have much shorter
  // phase-2 completions, so they are worth probing too.
  const maxP1 = Math.min(dmin + 4, 12);
  for (let limit = dmin; limit <= maxP1 && limit < bestTotal; limit++) {
    const out: Int32Array[] = [];
    const ctr: Counter = { n: 0, abort: false };
    dfs1(tw0, fl0, sl0, 0, limit, -1, out, KEEP, ENUM_CAP, ctr);
    for (const s of out) probe(s, P2_TOTAL_CAP, P2_MAX_FIRST);
  }

  // Last resort: make sure every cube is answered. A deeper phase-1
  // search with a generous phase-2 depth almost always finds something.
  if (best === null) {
    p2Nodes = 0;
    for (let limit = dmin; limit <= 13 && best === null; limit++) {
      const out: Int32Array[] = [];
      const ctr: Counter = { n: 0, abort: false };
      dfs1(tw0, fl0, sl0, 0, limit, -1, out, 50, 5000000, ctr);
      for (const s of out) {
        probe(s, P2_TOTAL_CAP + 2000000, P2_MAX_FALLBACK, false);
        if (best !== null) break;
      }
    }
  }
  return best === null ? null : simplify(best);
}

// Solve one cube from three orientations (identity, X-rotated, Y-rotated)
// and keep the shortest solution. A cube that is hard on one axis is
// often easy on another, so this buys shorter totals at the cost of
// roughly three times the runtime.
function solveOne(facelets: string): number[] | null {
  let best: number[] | null = null;
  const axes: { rot: number[] | null; relabel: Record<string, string> | null; unmap: number[] | null }[] = [
    { rot: null, relabel: null, unmap: null },
    { rot: ROT_X, relabel: RELABEL_X, unmap: UNMAP_X },
    { rot: ROT_Y, relabel: RELABEL_Y, unmap: UNMAP_Y },
  ];
  for (const a of axes) {
    const f = a.rot === null ? facelets : rotateFacelets(facelets, a.rot, a.relabel!);
    const moves = solveAxis(f);
    if (moves === null) continue;
    const mapped = a.unmap === null ? moves : moves.map(m => a.unmap![m]);
    if (best === null || mapped.length < best.length) best = mapped;
  }
  return best;
}

// Fold adjacent moves on one face into a single move (U U is U2, U U'
// cancel out). The searches already avoid these inside a phase; this
// only ever fires on the phase seam, and can only shorten the answer.
function simplify(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    const power = m % 3;
    const top = out.length - 1;
    if (top >= 0 && ((out[top] / 3) | 0) === face) {
      // Quarter turns add up: a quarter is 1, a half 2, a counter-quarter 3.
      const quarters = ((out[top] % 3) + 1) + (power + 1);
      out.pop();
      if (quarters % 4 !== 0) out.push(face * 3 + ((quarters % 4) - 1));
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------------- driver

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
const ids = readdirSync(INPUT_DIR, { withFileTypes: true })
  .filter(dirent => dirent.isDirectory())
  .map(dirent => dirent.name)
  .sort();
for (const id of ids) {
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const moves = solveOne(text);
  const line = moves === null ? '' : moves.map(moveName).join(' ');
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), line + '\n');
}
