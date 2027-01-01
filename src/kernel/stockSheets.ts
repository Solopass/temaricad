// How many full sheets of material rectangles need, and how they lie on them.
//
// Panels are cut in rows: pieces of one row lie end to end along the sheet, and rows lie side by side across it. That is how a
// panel saw or a router works through a sheet, and it is close to the best there is for rectangles. Which rows and sheets are
// worth making is worked out as a linear program that finds its own columns (Gilmore and Gomory, 1961 and 1965), whose value also tells
// how few sheets any layout in rows can do with.

/** `same`: all pieces lie the same way, so that a finish with a direction runs alike on all of them. `any`: each may be turned. */
export const LAYS = ["same", "any"] as const;
export type Lay = (typeof LAYS)[number];

export interface StockPiece {
  width: number;
  height: number;
  count: number;
}
export interface StockChoice {
  /** The sheet, mm. */
  width: number;
  height: number;
  /** Between two pieces, for the cutter. */
  gap: number;
  /** Left free along every edge of the sheet. */
  margin: number;
  lay: Lay;
  /** `width` lies across even where `height` is longer. */
  asGiven?: boolean;
}
export interface StockPlace {
  /** Which of the pieces given. */
  piece: number;
  /** Its lower left corner on the sheet, and its size there. */
  x: number;
  y: number;
  w: number;
  h: number;
  turned: boolean;
}
export interface StockLayout {
  /** How many sheets are cut this way. */
  times: number;
  places: StockPlace[];
}
export interface Stock {
  /** The sheet as it lies in `layouts`: its long side runs from left to right. */
  width: number;
  height: number;
  sheets: number;
  /** No layout in rows needs fewer. */
  least: number;
  layouts: StockLayout[];
  /** Pieces that fit on no sheet, and whether turning would help. */
  tooLarge: { piece: number; turned: boolean }[];
}

const EPS = 1e-6;
/** Lengths are counted in steps of this, mm: an eighth of an inch and a tenth of a millimeter both fit it. */
const FINE = 0.025;
/** More steps than this take too long; then lengths are rounded up to coarser ones. */
const STEPS = 4000;

/** One way a piece can lie: how long it is along the row, and how high the row must be. */
interface Item {
  size: number;
  long: number;
  high: number;
  turned: boolean;
}
/** Items of a row and how many of each. */
type Row = [item: number, count: number][];
/** Work that stops for a moment at every yield. */
type Steps<T> = Generator<undefined, T, undefined>;
type Column = { cost: number; at: [row: number, value: number][]; combo?: number[]; row?: Row; high?: number };

/** Lengths as whole steps, so that what fits on the sheet fits here, and never the other way round. */
function stepsOf(lengths: number[], room: number, gap: number): { of: number[]; room: number } {
  const [whole, all] = [Math.round((room + gap) / FINE), lengths.map((v) => Math.round((v + gap) / FINE))];
  const exact = lengths.every((v, i) => Math.abs(all[i] * FINE - v - gap) < 1e-3);
  const both = (a: number, b: number): number => (b ? both(b, a % b) : a);
  const step = exact ? all.reduce(both, 0) || 1 : 1;
  if (exact && whole / step <= STEPS) return { of: all.map((v) => v / step), room: Math.floor((room + gap + EPS) / (step * FINE)) };
  const coarse = (room + gap) / STEPS;
  return { of: lengths.map((v) => Math.ceil((v + gap) / coarse - 1e-6)), room: STEPS };
}

interface Task {
  items: Item[];
  highs: number[];
  /** Steps along the row for each item, across the sheet for each height. */
  longs: { of: number[]; room: number };
  across: { of: number[]; room: number };
  /** Which items may lie in a row of each height. */
  sizes: number;
}

/** The rows worth most for these values, one for each height, as items of up to that height in one pass. */
function bestRows(t: Task, value: number[], need: number[], only?: number): { worth: number; row: () => Row }[] {
  const { of, room } = t.longs;
  const best = new Float64Array(room + 1);
  const used: { item: number; many: number; took: Uint8Array }[] = [];
  const out: { worth: number; row: () => Row }[] = [];
  let next = 0;
  // Heights from low to high, and items in the same order.
  const order = t.items.map((_, i) => i).sort((a, b) => t.items[a].high - t.items[b].high);
  for (const [h, high] of t.highs.entries()) {
    if (only !== undefined && h > only) break;
    for (; next < order.length && t.items[order[next]].high <= high + EPS; next++) {
      const i = order[next];
      const { size } = t.items[i];
      if (value[size] <= 1e-9) continue;
      let left = Math.min(need[size], Math.floor(room / of[i]));
      for (let many = 1; left > 0; many *= 2) {
        const k = Math.min(many, left);
        left -= k;
        const [w, v] = [k * of[i], k * value[size]];
        const took = new Uint8Array(room + 1);
        for (let c = room; c >= w; c--) if (best[c - w] + v > best[c] + 1e-12) {
          best[c] = best[c - w] + v;
          took[c] = 1;
        }
        used.push({ item: i, many: k, took });
      }
    }
    const upTo = used.length;
    out.push({
      worth: best[room],
      row: () => {
        const got = new Map<number, number>();
        for (let u = upTo - 1, c = room; u >= 0; u--) if (used[u].took[c]) {
          got.set(used[u].item, (got.get(used[u].item) ?? 0) + used[u].many);
          c -= used[u].many * of[used[u].item];
        }
        return [...got];
      },
    });
  }
  return out;
}
/** The rows across a sheet that are worth most, by their heights. */
function bestCombo(t: Task, value: number[]): { worth: number; combo: number[] } {
  const { of, room } = t.across;
  const best = new Float64Array(room + 1);
  const last = new Int32Array(room + 1).fill(-1);
  for (let c = 1; c <= room; c++) {
    best[c] = best[c - 1];
    for (let h = 0; h < of.length; h++) if (of[h] <= c && best[c - of[h]] + value[h] > best[c] + 1e-12) {
      best[c] = best[c - of[h]] + value[h];
      last[c] = h;
    }
  }
  const combo: number[] = [];
  for (let c = room; c > 0; ) {
    if (last[c] < 0) c--;
    else {
      combo.push(last[c]);
      c -= of[last[c]];
    }
  }
  return { worth: best[room], combo: combo.sort((a, b) => b - a) };
}

/** The linear program for what is still needed: how many of each row and each set of rows. `pool` keeps the columns found. */
function* relaxed(t: Task, need: number[], pool: Column[], until: number, rounds: number): Steps<{ value: number; on: { column: Column; amount: number }[]; worth: number[]; done: boolean }> {
  const { sizes, highs, items } = t;
  const m = sizes + highs.length;
  const right = [...need, ...highs.map(() => 0)];
  // To begin with: every piece in a row of its own, and every row on a sheet of its own.
  const lowest = Array.from({ length: sizes }, (_, s) => items.map((q, i) => ({ q, i })).filter(({ q }) => q.size === s).sort((a, b) => a.q.high - b.q.high)[0].i);
  const highOf = (i: number) => highs.findIndex((h) => h >= items[i].high - EPS);
  const base: Column[] = [...lowest.map((i, s): Column => ({ cost: 0, at: [[s, 1], [sizes + highOf(i), -1]], row: [[i, 1]], high: highOf(i) })), ...highs.map((_, h): Column => ({ cost: 1, at: [[sizes + h, 1]], combo: [h] }))];
  const inv = Array.from({ length: m }, (_, r) => {
    const v = new Float64Array(m);
    v[r] = 1;
    if (r >= sizes) for (let s = 0; s < sizes; s++) if (sizes + highOf(lowest[s]) === r) v[s] = 1;
    return v;
  });
  const x = Float64Array.from(inv, (v) => v.reduce((sum, q, i) => sum + q * right[i], 0));
  const worth = new Float64Array(m);
  let flat = 0;
  let done = false;
  for (let round = 0; ; round++) {
    yield;
    worth.fill(0);
    for (let r = 0; r < m; r++) if (base[r].cost) for (let c = 0; c < m; c++) worth[c] += base[r].cost * inv[r][c];
    const gain = (c: Column) => c.at.reduce((s, [r, v]) => s + v * worth[r], 0) - c.cost;
    let enter: Column | null = null;
    let most = 1e-7;
    const offer = (c: Column, g = gain(c)) => {
      if (g > most) [enter, most] = [c, g];
    };
    for (let r = 0; r < m; r++) if (-worth[r] > most) offer({ cost: 0, at: [[r, -1]] }, -worth[r]);
    for (const c of pool) offer(c);
    if (!enter) {
      const add = (c: Column) => {
        pool.push(c);
        offer(c);
      };
      const w = [...worth];
      const combo = bestCombo(t, w.slice(sizes));
      if (combo.worth > 1 + 1e-7) add(comboOf(t, combo.combo));
      for (const [h, b] of bestRows(t, w, need).entries()) if (b.worth > w[sizes + h] + 1e-7) {
        add(columnOf(t, b.row(), h));
      }
    }
    if (!enter) done = true;
    if (!enter || round > rounds * m || (round % 16 === 0 && Date.now() > until)) break;
    const col = enter as Column;
    const dir = Float64Array.from(inv, (v) => col.at.reduce((s, [r, k]) => s + v[r] * k, 0));
    // When nothing is gained for long, a little chance keeps it from going round in circles.
    let [leave, least] = [-1, Infinity];
    for (let r = 0; r < m; r++) if (dir[r] > 1e-9) {
      const q = Math.max(0, x[r]) / dir[r] + (flat > 50 ? ((r * 7919 + round * 104729) % 997) * 1e-10 : 0);
      if (q < least - 1e-12 || (q < least + 1e-12 && dir[r] > dir[leave])) [leave, least] = [r, q];
    }
    if (leave < 0) break;
    const by = Math.max(0, x[leave]) / dir[leave];
    flat = by * most < 1e-9 ? flat + 1 : 0;
    const own = inv[leave];
    for (let c = 0; c < m; c++) own[c] /= dir[leave];
    for (let r = 0; r < m; r++) if (r !== leave && Math.abs(dir[r]) > 1e-12) {
      const [k, v] = [dir[r], inv[r]];
      for (let c = 0; c < m; c++) v[c] -= k * own[c];
      x[r] -= k * by;
    }
    x[leave] = by;
    base[leave] = col;
  }
  return { value: base.reduce((s, c, r) => s + c.cost * x[r], 0), on: base.flatMap((column, r) => (x[r] > 1e-7 ? [{ column, amount: x[r] }] : [])), worth: [...worth], done };
}

type Made = { combo: number[]; rows: Row[] };
const columnOf = (t: Task, row: Row, h: number): Column => {
  const many = new Map<number, number>();
  for (const [i, k] of row) many.set(t.items[i].size, (many.get(t.items[i].size) ?? 0) + k);
  return { cost: 0, at: [...many, [t.sizes + h, -1]], row, high: h };
};
const comboOf = (t: Task, combo: number[]): Column => {
  const many = new Map<number, number>();
  for (const h of combo) many.set(h, (many.get(h) ?? 0) + 1);
  return { cost: 1, at: [...many].map(([h, k]) => [t.sizes + h, k]), combo };
};

/** Sheet after sheet, each as full as it gets. High pieces are worth a little more, as they are the hardest to place later. */
function* oneByOne(t: Task, need: number[], tall: number): Steps<Made[]> {
  const left = [...need];
  const top = t.highs.at(-1)!;
  const area = Array.from({ length: t.sizes }, (_, s) => { const q = t.items.find((i) => i.size === s)!; return q.long * q.high * (1 + (tall * Math.min(q.high, q.long)) / top) + 1; });
  const made: Made[] = [];
  while (left.some((v) => v > 0)) {
    yield;
    const value = area.map((v, s) => (left[s] > 0 ? v : 0));
    const { combo } = bestCombo(t, bestRows(t, value, left).map((b) => b.worth));
    const rows: Row[] = [];
    for (const h of combo) {
      const row = bestRows(t, value.map((v, s) => (left[s] > 0 ? v : 0)), left, h)[h].row();
      for (const [i, k] of row) left[t.items[i].size] -= k;
      if (row.length) rows.push(row);
    }
    if (!rows.length) break;
    made.push({ combo, rows });
  }
  return made;
}
function* greedy(t: Task, need: number[]): Steps<Made[]> {
  let best = yield* oneByOne(t, need, 0);
  for (const tall of [0.3, 1]) {
    const made = yield* oneByOne(t, need, tall);
    if (made.length < best.length) best = made;
  }
  return best;
}

/** Sheets by the linear program: what it uses whole times is made, and the program is solved again for the rest. */
function* whole(t: Task, need: number[], until: number, first: Made[], beat: number, enough: number): Steps<{ made: Made[]; least: number }> {
  let left = [...need];
  const pool: Column[] = first.flatMap((m) => [comboOf(t, m.combo), ...m.rows.map((row) => columnOf(t, row, t.highs.findIndex((h) => h >= Math.max(...row.map(([i]) => t.items[i].high)) - EPS)))]);
  const made: Made[] = [];
  let least = 0;
  let best = first;
  while (first.length > enough && left.some((v) => v > 0) && Date.now() < until) {
    const lp = yield* relaxed(t, left, pool, until, made.length ? 8 : 60);
    if (!made.length) {
      least = lp.done ? Math.ceil(lp.value - 1e-6) : 0;
      if (least >= Math.min(beat, first.length)) break;
    }
    const area = (s: number) => { const q = t.items.find((i) => i.size === s)!; return q.long * q.high; };
    const largest = Math.max(...left.map((_, s) => area(s)));
    // What is worth nothing to the program still fills a gap.
    const value = lp.worth.slice(0, t.sizes).map((v, s) => Math.max(0, v) + (1e-4 * area(s)) / largest);
    const combos = lp.on.filter((q) => q.column.combo).sort((a, b) => b.amount - a.amount);
    const rowsOn = lp.on.filter((q) => q.column.row);
    const picks = combos.some((q) => q.amount > 1 - 1e-6) ? combos.filter((q) => q.amount > 1 - 1e-6) : combos.slice(0, 1);
    let any = false;
    for (const pick of picks) for (let times = Math.max(1, Math.floor(pick.amount + 1e-6)); times > 0; times--) {
      const rows: Row[] = [];
      for (const h of pick.column.combo!) {
        // A row the program likes, when there is still enough for it; else the best that can be made.
        const liked = rowsOn.filter((q) => q.column.high === h && q.amount > 0.5 && q.column.at.every(([s, k]) => s >= t.sizes || left[s] >= k)).sort((a, b) => b.amount - a.amount)[0];
        if (liked) liked.amount--;
        const row = liked ? liked.column.row! : bestRows(t, value.map((q, s) => (left[s] > 0 ? q : 0)), left, h)[h].row();
        for (const [i, k] of row) left[t.items[i].size] -= k;
        if (row.length) rows.push(row);
      }
      if (rows.length) any = !!made.push({ combo: pick.column.combo!, rows });
    }
    if (!any) break;
    const rest = left.some((v) => v > 0) ? yield* greedy(t, left) : [];
    if (made.length + rest.length < best.length) best = [...made, ...rest];
    if (best.length <= Math.max(least, enough)) break;
  }
  return { made: best, least };
}

export interface StockGoal {
  enough?: number;
  below?: number;
}
/** Sheets for all pieces, or as many of them as fit. */
export function stockSheets(pieces: StockPiece[], o: StockChoice, time?: number): Stock {
  const steps = stockSteps(pieces, o, time);
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}
/** The same in short steps, so that a window can do other things in between. After `time`, ms, it keeps the best it has. With `enough`
 * sheets it looks no further, and neither when it can't come `below` a number: then `least` or the best layout can be missing. */
export function* stockSteps(pieces: StockPiece[], o: StockChoice, time = 5000, { enough = 0, below = Infinity }: StockGoal = {}): Steps<Stock> {
  // The long side lies across, except where trimming by side has settled already which way is which.
  const [W, H] = o.asGiven ? [o.width, o.height] : [Math.max(o.width, o.height), Math.min(o.width, o.height)];
  const room = { long: W - 2 * o.margin, high: H - 2 * o.margin };
  // Pieces of one size are one, whatever they are called.
  const kinds: { width: number; height: number; of: number[] }[] = [];
  pieces.forEach((p, i) => {
    if (p.count <= 0) return;
    const k = kinds.find((q) => Math.abs(q.width - p.width) < 0.01 && Math.abs(q.height - p.height) < 0.01);
    if (k) k.of.push(i);
    else kinds.push({ width: p.width, height: p.height, of: [i] });
  });
  const fits = (w: number, h: number) => w <= room.long + EPS && h <= room.high + EPS;
  const count = (k: (typeof kinds)[number]) => k.of.reduce((s, i) => s + pieces[i].count, 0);
  type Way = { turns: boolean[]; standing: boolean };
  const ways: Way[] = [];
  // Rows along the sheet, or across it.
  for (const standing of [false, true]) for (const turns of o.lay === "any" ? [[false, true]] : [[false], [true]]) ways.push({ turns, standing });
  const fitting = (w: Way) => kinds.filter((k) => w.turns.some((t) => fits(t ? k.height : k.width, t ? k.width : k.height)));
  const most = Math.max(0, ...ways.map((w) => fitting(w).reduce((s, k) => s + count(k), 0)));
  // Fewer sheets because pieces were lost are no goal.
  if (most < kinds.reduce((k, q) => k + count(q), 0)) enough = 0;
  const until = Date.now() + time;
  let best: { made: Made[]; items: Item[]; use: typeof kinds; way: Way } | null = null;
  const leasts: number[] = [];
  const tasks: { way: Way; use: typeof kinds; items: Item[]; task: Task; need: number[]; made: Made[] }[] = [];
  for (const way of ways.filter((w) => most && fitting(w).reduce((s, k) => s + count(k), 0) === most)) {
    const use = fitting(way);
    const items: Item[] = use.flatMap((k, size) => way.turns.flatMap((t) => {
      const [w, h] = t ? [k.height, k.width] : [k.width, k.height];
      return fits(w, h) && !(t && way.turns.length > 1 && Math.abs(w - h) < 0.01) ? [{ size, long: way.standing ? h : w, high: way.standing ? w : h, turned: t }] : [];
    }));
    const highs = [...new Set(items.map((i) => Math.round(i.high * 1000) / 1000))].sort((a, b) => a - b);
    const [along, over] = way.standing ? [room.high, room.long] : [room.long, room.high];
    const task: Task = { items, highs, longs: stepsOf(items.map((i) => i.long), along, o.gap), across: stepsOf(highs, over, o.gap), sizes: use.length };
    const need = use.map(count);
    tasks.push({ way, use, items, task, need, made: yield* greedy(task, need) });
  }
  tasks.sort((a, b) => a.made.length - b.made.length);
  for (const q of tasks) {
    if (best && best.made.length <= enough) break;
    const got: { made: Made[]; least: number } = yield* whole(q.task, q.need, until, q.made, Math.min(below, best?.made.length ?? Infinity), enough);
    leasts.push(got.least);
    if (!best || got.made.length < best.made.length) best = { ...q, made: got.made };
  }
  // Over all ways to lay rows; 0 when time ran out before one of them was known.
  const least = leasts.length ? Math.min(...leasts) : 0;
  const tooLarge = pieces.flatMap((p, piece) => (p.count > 0 && !best?.use.some((k) => k.of.includes(piece)) ? [{ piece, turned: o.lay !== "any" && (fits(p.width, p.height) || fits(p.height, p.width)) }] : []));
  if (!best) return { width: W, height: H, sheets: 0, least: 0, layouts: [], tooLarge };
  const { made, items, use, way } = best;
  const left = pieces.map((p) => p.count);
  const sheets = made.map(({ rows }) => {
    const places: StockPlace[] = [];
    let across = 0;
    for (const row of rows.map((r) => ({ r, high: Math.max(...r.map(([i]) => items[i].high)) })).sort((a, b) => b.high - a.high)) {
      let along = 0;
      for (const [i, k] of [...row.r].sort((a, b) => items[b[0]].high - items[a[0]].high || items[b[0]].long - items[a[0]].long)) for (let q = 0; q < k; q++) {
        const it = items[i];
        // Both ways of a turned piece can be in the rows, so that a row may hold more than are wanted.
        const piece = use[it.size].of.find((p) => left[p] > 0);
        if (piece === undefined) break;
        left[piece]--;
        const [x, y, w, h] = way.standing ? [across, along, it.high, it.long] : [along, across, it.long, it.high];
        places.push({ piece, x: o.margin + x, y: o.margin + y, w, h, turned: it.turned });
        along += it.long + o.gap;
      }
      across += row.high + o.gap;
    }
    return places;
  }).filter((places) => places.length);
  // Sheets that are cut alike are one layout.
  const alike = new Map<string, StockLayout>();
  for (const places of sheets) {
    const key = places.map((p) => [p.piece, p.x.toFixed(2), p.y.toFixed(2), p.turned].join()).join(" ");
    const same = alike.get(key);
    if (same) same.times++;
    else alike.set(key, { times: 1, places });
  }
  return { width: W, height: H, sheets: sheets.length, least: Math.min(least, sheets.length), layouts: [...alike.values()].sort((a, b) => b.times - a.times), tooLarge };
}
