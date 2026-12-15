import { readdirSync, readFileSync, openSync, writeSync, closeSync } from 'node:fs';

// Fast nested-JSON flattener: one JSON.parse, a path trie so each dotted
// column name is built once, sparse (column, cell) pairs per row, then a
// dense scratch row in sorted-column order written out in chunks.

const NEEDS_QUOTE = /[",\n\r]/;

function quoteField(s) {
  return NEEDS_QUOTE.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function cellText(v) {
  const t = typeof v;
  if (t === 'string') return quoteField(v);
  if (v === null) return '';
  if (t === 'object') {
    // Arrays stay compact JSON; that text never holds a literal LF/CR,
    // so only a comma or a quote can force CSV quoting.
    const s = JSON.stringify(v);
    return s.includes(',') || s.includes('"')
      ? '"' + s.replaceAll('"', '""') + '"'
      : s;
  }
  return '' + v; // number (JSON.stringify form) or true/false
}

const names = []; // provisional column index -> dotted name
const colOf = Object.create(null); // dotted name -> provisional index
const cols = []; // leaf column indexes, row after row
const cells = []; // leaf cell texts, parallel to cols
const starts = []; // start offset of each row in cols/cells

// Trie node: c = null-prototype children by key (null until an object
// value needs it), i = column index once this path is a leaf (-1 before),
// n = full dotted name. A dotted key and the same nested path are
// different trie nodes but share one column through colOf[n].
function walk(obj, node) {
  const children = node.c;
  for (const key in obj) {
    const v = obj[key];
    let child = children[key];
    if (child === undefined) {
      child = {
        c: null,
        i: -1,
        n: node.n === '' ? key : node.n + '.' + key,
      };
      children[key] = child;
    }
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      if (child.c === null) child.c = Object.create(null);
      walk(v, child);
    } else {
      if (child.i < 0) {
        let idx = colOf[child.n];
        if (idx === undefined) {
          idx = names.length;
          colOf[child.n] = idx;
          names.push(child.n);
        }
        child.i = idx;
      }
      cols.push(child.i);
      cells.push(cellText(v));
    }
  }
}

let text;
let outPath = null;
const inDir = process.env.MAKEFUN_INPUT_DIR;
if (inDir) {
  const name = readdirSync(inDir)[0];
  text = readFileSync(inDir + '/' + name, 'utf8');
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  outPath = outDir + '/' + name.replace(/\.in$/, '.out');
} else {
  let name = null;
  try {
    name = readdirSync('/input')[0];
  } catch {
    name = null;
  }
  if (name) {
    text = readFileSync('/input/' + name, 'utf8');
    const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
    outPath = outDir + '/' + name.replace(/\.in$/, '.out');
  } else {
    text = readFileSync(0, 'utf8'); // sample check: stdin -> stdout
  }
}

const rows = JSON.parse(text);
const root = { c: Object.create(null), i: -1, n: '' };
for (let r = 0; r < rows.length; r++) {
  starts.push(cols.length);
  walk(rows[r], root);
}
starts.push(cols.length);

const sorted = names.slice().sort(); // JS default UTF-16 order
const rank = new Int32Array(names.length); // provisional -> sorted position
for (let p = 0; p < sorted.length; p++) rank[colOf[sorted[p]]] = p;

const fd = outPath === null ? -1 : openSync(outPath, 'w');
let chunk = sorted.map(quoteField).join(',') + '\n';
const scratch = new Array(names.length).fill('');
// Sorted positions this row filled; an Int32Array view sorts numerically
// with no comparator. Sized by the leaf count, the most a row can hold.
const touched = new Int32Array(cols.length);
for (let r = 0; r < rows.length; r++) {
  let n = 0;
  for (let j = starts[r]; j < starts[r + 1]; j++) {
    const p = rank[cols[j]];
    scratch[p] = cells[j];
    touched[n++] = p;
  }
  if (n * 4 < names.length) {
    // Sparse row: emit comma runs between the filled cells instead of
    // joining a mostly-empty dense row. An empty row (prev stays -1)
    // still owes names.length - 1 commas.
    const filled = touched.subarray(0, n).sort();
    let line = '';
    let prev = -1;
    for (let k = 0; k < n; k++) {
      const p = filled[k];
      line += ','.repeat(p - prev) + scratch[p];
      prev = p;
      scratch[p] = '';
    }
    chunk +=
      line.slice(1) +
      ','.repeat(names.length - 1 - (prev < 0 ? 0 : prev)) +
      '\n';
  } else {
    chunk += scratch.join(',') + '\n';
    for (let k = 0; k < n; k++) scratch[touched[k]] = '';
  }
  if (chunk.length > 65536) {
    if (fd >= 0) writeSync(fd, chunk);
    else process.stdout.write(chunk);
    chunk = '';
  }
}
if (chunk !== '') {
  if (fd >= 0) writeSync(fd, chunk);
  else process.stdout.write(chunk);
}
if (fd >= 0) closeSync(fd);
