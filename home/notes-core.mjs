// Ядро LumiNotes без привязки к браузеру Zen: разбор и запись листа, раскладка, Markdown внутри строки, трёхстороннее слияние.
// Только стандартный JS (ни Services, ни IOUtils): один код у мода (notes-md.mjs его реэкспортирует) и у веб-приложения на телефоне.
// Формат листа и пункта описан в шапке notes-md.mjs; проверки — dev/check-notes-md.mjs, check-notes-merge.mjs, check-notes-layout.mjs (node).
// фиксированные цвета листов/рядов: не зависят от темы браузера, читаются и на тёмном, и на светлом фоне
export const COLORS = {
  red: "#e06c75", orange: "#e39b5d", yellow: "#d8b94f", green: "#7fc37f", teal: "#4fb8b0",
  blue: "#6c9fe6", purple: "#a98be0", pink: "#e281b4", gray: "#8c94a3",
};

// ---------- разбор и запись листа ----------
const MARK = /^([ \t]*)[-*+](?: |$)(?:\[([ xX])\](?: |$))?(.*)$/;
const DATE = /\s*([\u{1F6EB}\u{1F4C5}])️?\s*(\d{4}-\d{2}-\d{2})\s*$/u; // 🛫 начало, 📅 срок
const NUM = /^([ \t]*)(\d{1,9}[.)](?: .*|))$/; // «1. текст» / «1) текст»: пункт-заметка, номер остаётся в тексте
const NUMTXT = /^\d{1,9}[.)](?: |$)/;
const HEAD = /^(#{1,6})[ \t]+(\S.*?)[ \t]*$/;
const LISTLIKE = /^[ \t]*(?:[-*+](?: |$)|\d{1,9}[.)](?: |$)|#{1,6}[ \t]+\S)/m;
export const listLike = text => LISTLIKE.test(text); // в тексте маркер списка или заголовок — вставка раскладывается через parse
const cols = ws => { let c = 0; for (const ch of ws) c += ch == "\t" ? 4 : 1; return c; };
// снять отступ хозяина (в колонках: таб = 4) и ещё один уровень продолжения (таб или 2 пробела)
function strip(line, n) {
  let i = 0, c = 0;
  while (c < n && (line[i] == " " || line[i] == "\t")) c += line[i++] == "\t" ? 4 : 1;
  return line.slice(i).replace(/^(\t| {2})/, "");
}
function item(first, check) {
  const f = {};
  for (let d; (d = DATE.exec(first)); ) { // даты с конца первой строки в любом порядке; повтор того же поля — остаётся текстом
    const k = d[1] == "\u{1F6EB}" ? "start" : "due";
    if (f[k]) break;
    f[k] = d[2];
    first = first.slice(0, d.index);
  }
  return { text: first, check, ...(f.start && { start: f.start }), ...(f.due && { due: f.due }), children: [] };
}
export function parse(md) {
  const root = [], stack = []; // stack — цепочка предков последнего пункта: { col, item }
  let blanks = 0;
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    const hd = HEAD.exec(line), m = MARK.exec(line) ?? NUM.exec(line);
    if (hd) { root.push({ text: hd[2], check: null, heading: hd[1].length, children: [] }); stack.length = 0; blanks = 0; }
    else if (m) {
      const col = cols(m[1]);
      while (stack.length && stack.at(-1).col >= col) stack.pop();
      const it = m.length == 3 ? { ...item(m[2], null), ol: true } : item(m[3], m[2] == null ? null : m[2] != " ");
      (stack.length ? stack.at(-1).item.children : root).push(it);
      stack.push({ col, item: it });
      blanks = 0;
    } else if (!line.trim()) { if (stack.length) blanks++; }
    else {
      const col = cols(/^[ \t]*/.exec(line)[0]);
      const host = stack.findLast(s => s.col < col); // глубже маркера пункта — продолжение его текста
      if (host) host.item.text += "\n".repeat(blanks + 1) + strip(line, host.col);
      else { const it = item(line.trimStart(), null); root.push(it); stack.length = 0; stack.push({ col: 0, item: it }); }
      blanks = 0;
    }
  }
  return root;
}
// shortcut: строка продолжения, начинающаяся с "- ", при чтении станет подпунктом; upgrade — экранировать, если понадобится
export function serialize(items) {
  const out = [];
  const walk = (list, d) => {
    const pad = "\t".repeat(d);
    for (const c of list) {
      if (c.heading) { out.push("#".repeat(c.heading) + " " + c.text.replace(/\s*\n\s*/g, " ")); walk(c.children ?? [], d); continue; }
      const lines = c.text.split("\n");
      const first = [lines[0], c.start && `\u{1F6EB} ${c.start}`, c.due && `\u{1F4C5} ${c.due}`].filter(Boolean).join(" ");
      out.push(pad + (c.check == null ? (c.ol && NUMTXT.test(c.text) ? "" : "- ") : c.check ? "- [x] " : "- [ ] ") + first); // ol — строка с номером из документа: без «- »
      for (const l of lines.slice(1)) out.push(l ? pad + "  " + l : "");
      walk(c.children ?? [], d + 1);
    }
  };
  walk(items, 0);
  return out.join("\n") + (out.length ? "\n" : "");
}

// ---------- раскладка boards.json ----------
// { version: 2, rows: [ { color, fill, name?, sheets: [ { name, color, width, height, mode?, icon? } ] } ] }; name ряда и icon листа (эмодзи или chrome://…svg из выбора значков Zen) пишутся, только когда заданы; старый вид — массив имён листов; у старого ряда была height — переезжает в его листы без своей высоты
export function normalizeLayout(raw, files) {
  const have = new Set(files), seen = new Set();
  const num = v => (typeof v == "number" && v > 0 && isFinite(v) ? Math.round(v) : null);
  const color = v => (typeof v == "string" && Object.hasOwn(COLORS, v) ? v : null);
  const sheet = (s, rowH) => {
    const o = typeof s == "string" ? { name: s } : s;
    if (typeof o?.name != "string" || !have.has(o.name) || seen.has(o.name)) return null; // записи без файла выбрасываются
    seen.add(o.name);
    return { name: o.name, color: color(o.color), width: num(o.width), height: num(o.height) ?? rowH, ...(o.mode === "doc" && { mode: "doc" }), ...(typeof o.icon == "string" && o.icon && o.icon.length < 300 && { icon: o.icon }) };
  };
  let rows = [];
  if (Array.isArray(raw)) rows = [{ sheets: raw }];
  else if (Array.isArray(raw?.rows)) rows = raw.rows.filter(r => r && typeof r == "object");
  rows = rows.map(r => ({ color: color(r.color), fill: r.fill === true, ...(typeof r.name == "string" && r.name.trim() && { name: r.name.trim().slice(0, 80) }), sheets: (Array.isArray(r.sheets) ? r.sheets : []).map(x => sheet(x, num(r.height))).filter(Boolean) }))
    .filter(r => r.sheets.length);
  if (!rows.length) rows.push({ color: null, fill: false, sheets: [] });
  rows.at(-1).sheets.push(...files.filter(f => !seen.has(f)).sort().map(name => ({ name, color: null, width: null, height: null }))); // файлы снаружи — в конец последнего ряда
  return { version: 2, rows };
}
// ---------- Markdown внутри строки и вид документа ----------
const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*(\S(?:[^\n]*?\S)?)\*\*|~~(\S(?:[^\n]*?\S)?)~~|(?<![\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?![\w*])|(?<![\w_])_(\S(?:[^_\n]*?\S)?)_(?![\w_])|(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]])/gu;
// токены: { t: "text"|"code", s } | { t: "b"|"i"|"s", c: токены } | { t: "a", href, c: токены }; plain — внутри подписи ссылки (вложенных ссылок нет)
export function inline(text, plain = false) {
  const out = [], tx = s => s && out.push({ t: "text", s });
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (plain && (m[2] !== undefined || m[8] !== undefined)) continue;
    tx(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ t: "code", s: m[1] });
    else if (m[2] !== undefined) out.push({ t: "a", href: m[3], c: inline(m[2], true) });
    else if (m[4] !== undefined) out.push({ t: "b", c: inline(m[4], plain) });
    else if (m[5] !== undefined) out.push({ t: "s", c: inline(m[5], plain) });
    else if (m[6] !== undefined || m[7] !== undefined) out.push({ t: "i", c: inline(m[6] ?? m[7], plain) });
    else out.push({ t: "a", href: m[8], c: [{ t: "text", s: m[8] }] });
  }
  tx(text.slice(at));
  return out;
}
// текст документа → блоки: { k: "h", n, text, line } | { k: "p", text, line } | { k: "li", depth, check: null|bool, text, line }; line — номер строки
export function docBlocks(text) {
  const out = [], stack = []; // stack — отступы (колонки) цепочки списков
  let para = null, li = null;
  text.replace(/\r\n/g, "\n").split("\n").forEach((line, i) => {
    const hd = HEAD.exec(line), m = MARK.exec(line);
    if (hd) { out.push({ k: "h", n: hd[1].length, text: hd[2], line: i }); para = li = null; stack.length = 0; }
    else if (m) {
      const col = cols(m[1]);
      while (stack.length && stack.at(-1) >= col) stack.pop();
      stack.push(col);
      out.push((li = { k: "li", depth: stack.length - 1, check: m[2] == null ? null : m[2] != " ", text: m[3], line: i }));
      para = null;
    } else if (!line.trim()) para = li = null;
    else if (li && /^[ \t]/.test(line)) li.text += "\n" + line.trim();
    else if (para) para.text += "\n" + line.trim();
    else { out.push((para = { k: "p", text: line.trim(), line: i })); li = null; stack.length = 0; }
  });
  return out;
}
// галочка "- [ ]" ↔ "- [x]" в строке line текста документа
export function docToggle(text, line) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  lines[line] = lines[line].replace(/^([ \t]*(?:[-*+]|\d{1,9}[.)]) \[)([ xX])(\])/, (_, a, c, z) => a + (c == " " ? "x" : " ") + z);
  return lines.join("\n");
}

// имя листа = имя файла: без символов, запрещённых в Windows
export const cleanName = name => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 80);

// ---------- слияние правок листа (страница держала устаревший текст: другое окно Home, Obsidian, быстрая заметка) ----------
// правки a → b построчно: [{s, e, r}] — строки a[s..e) заменены на r
function hunks(a, b) {
  let p = 0, q = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const x = a.slice(p, a.length - q), y = b.slice(p, b.length - q), n = x.length, m = y.length;
  if (!n && !m) return [];
  if (n * m > 4e6) return [{ s: p, e: p + n, r: y }]; // shortcut: огромная середина — одна правка целиком (при расхождении сохранятся обе версии), upgrade — Myers
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, h = null;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { if (h) out.push(h); h = null; i++; j++; continue; }
    h ??= { s: p + i, e: p + i, r: [] };
    if (j < m && (i == n || L[i][j + 1] >= L[i + 1][j])) h.r.push(y[j++]); else h.e = p + ++i;
  }
  if (h) out.push(h);
  return out;
}
// Трёхстороннее слияние: base — что читала страница, ours — её текст, theirs — что на диске. Правки в разных местах складываются, одинаковые берутся
// один раз; правки в одном месте — остаются обе версии (чужая, потом наша): ничего не пропадает.
export function merge3(base, ours, theirs) {
  const B = base.split("\n");
  const all = [...hunks(B, ours.split("\n")).map(h => ({ ...h, o: 1 })), ...hunks(B, theirs.split("\n")).map(h => ({ ...h, o: 0 }))].sort((u, v) => u.s - v.s || u.e - v.e);
  const out = [];
  let pos = 0;
  for (let k = 0; k < all.length;) {
    const S = all[k].s, grp = [all[k++]];
    let E = grp[0].e;
    while (k < all.length && (all[k].s < E || all[k].s == S)) { E = Math.max(E, all[k].e); grp.push(all[k++]); } // соседние строки — разные правки; вставки в одно место — одна
    const side = o => {
      const hs = grp.filter(h => h.o == o), r = [];
      let i = S;
      for (const h of hs) { r.push(...B.slice(i, h.s), ...h.r); i = h.e; }
      return hs.length ? [...r, ...B.slice(i, E)] : null;
    };
    const a = side(1), b = side(0);
    out.push(...B.slice(pos, S), ...(a == null ? b : b == null ? a : a.join("\n") == b.join("\n") ? a : [...b, ...a]));
    pos = E;
  }
  return [...out, ...B.slice(pos)].join("\n");
}
