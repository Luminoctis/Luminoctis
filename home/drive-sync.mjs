// Синхронизация папки заметок с Google Диском (папка Luminoctis/notes = зеркало локальной notes). Чистая логика: стандартный JS, без сети и диска —
// один код у мода и у веб-приложения; сеть и файлы приходят адаптерами. Проверка — dev/check-drive-sync.mjs (node).
//
//   syncNotes({ local, remote, state }) → { state, pulled, pushed, removedLocal, removedRemote, errors }
//   адаптер: { list() → [{name, mtime, ver?}], read(name) → text|null, write(name, text) → {ver?}|void, remove(name) }
//     name — имя файла: "Дела.md" или "boards.json". ver у списка удалённой стороны — метка версии файла (у Диска version): если она та же, что
//     запомнена после прошлой записи, файл не читается заново (тихая синхронизация = один запрос списка).
//   state = { files: { [name]: { base, rv? } } } — текст на момент прошлой синхронизации (хранит вызывающий; syncNotes возвращает новый объект).
// Правила на каждый файл: изменился один — копия на другую сторону; оба — merge3(база, локальный, удалённый) и запись на обе; базы нет, а файл на обеих —
// merge3("", …); удалён с одной стороны и не менялся с другой — удаляется; удалён и изменён — восстанавливается изменённый.
// boards.json не строчится: берётся тот, что изменился (оба — локальный), и приводится normalizeLayout к общему списку листов.
// Защита: если разом «пропала» большая часть файлов одной стороны (Диск не отдал папку, диск не читается), это не удаления — файлы возвращаются.
import { merge3, normalizeLayout } from "./notes-core.mjs";

const BOARDS = "boards.json";
const eol = t => t.replace(/\r\n/g, "\n");
const same = (a, b) => a != null && b != null && eol(a) === eol(b);
const stem = name => name.replace(/\.md$/i, "");
const canon = (text, names) => { // раскладка в единой записи для сравнения; нечитаемая → null
  try { return JSON.stringify(normalizeLayout(JSON.parse(text), names)); } catch { return null; }
};

export async function syncNotes({ local, remote, state }) {
  const old = state?.files ?? {};
  const files = {}, pulled = [], pushed = [], removedLocal = [], removedRemote = [], errors = [];
  const [ll, rl] = [await local.list(), await remote.list()];
  const lm = new Map(ll.map(f => [f.name, f])), rm = new Map(rl.map(f => [f.name, f]));
  const isSheet = n => /\.md$/i.test(n);
  const names = [...new Set([...lm.keys(), ...rm.keys(), ...Object.keys(old)])].filter(isSheet).sort();
  // «пропало разом»: у стороны нет ≥ половины (и больше двух) файлов, которые мы знали — считаем сбоем, а не удалением
  const gone = m => names.filter(n => old[n] && !m.has(n)).length;
  const known = names.filter(n => old[n]).length;
  const mass = m => { const g = gone(m); return g > 2 && g * 2 >= known; };
  const massL = mass(lm), massR = mass(rm);
  const final = new Set(); // листы, которые остались после синхронизации (для раскладки)

  const put = async (side, name, text, list) => {
    const r = await side.write(name, text);
    list.push(name);
    return r?.ver;
  };
  for (const name of names) {
    try {
      const b = old[name]?.base;
      const inL = lm.has(name), inR = rm.has(name);
      if (!inL && !inR) continue; // нет нигде — запись забывается
      const L = inL ? await local.read(name) : null;
      const rf = rm.get(name);
      // файл на удалённой стороне не менялся с нашей записи — читать не нужно
      const R = !inR ? null : b != null && old[name].rv != null && rf.ver != null && String(rf.ver) === String(old[name].rv) ? b : await remote.read(name);
      const keep = (text, ver) => { files[name] = { base: text, ...(ver != null && { rv: ver }) }; final.add(name); };
      if (L == null && R == null) continue;
      if (b == null) { // базы нет
        if (L != null && R != null) {
          if (same(L, R)) keep(L, rf?.ver);
          else { const m = merge3("", L, R); await put(local, name, m, pulled); keep(m, await put(remote, name, m, pushed)); }
        } else if (L != null) keep(L, await put(remote, name, L, pushed));
        else { await put(local, name, R, pulled); keep(R, rf.ver); }
        continue;
      }
      if (L == null || R == null) { // удалён с одной стороны
        const present = L ?? R, deleted = L == null ? "local" : "remote";
        if (same(present, b) && !(deleted == "local" ? massL : massR)) { // не менялся — удаляем и с другой
          if (deleted == "local") { await remote.remove(name); removedRemote.push(name); } else { await local.remove(name); removedLocal.push(name); }
        } else if (L == null) { await put(local, name, R, pulled); keep(R, rf.ver); } // изменён — восстанавливаем удалённое
        else keep(L, await put(remote, name, L, pushed));
        continue;
      }
      const lc = !same(L, b), rc = !same(R, b);
      if (!lc && !rc) keep(b, rf?.ver);
      else if (lc && !rc) keep(L, await put(remote, name, L, pushed));
      else if (!lc) { await put(local, name, R, pulled); keep(R, rf.ver); }
      else if (same(L, R)) keep(L, rf.ver);
      else { const m = merge3(eol(b), eol(L), eol(R)); await put(local, name, m, pulled); keep(m, await put(remote, name, m, pushed)); }
    } catch (e) {
      errors.push({ name, error: e });
      if (old[name]) files[name] = old[name]; // запись остаётся: следующий раз повторим
      if (lm.has(name) || rm.has(name)) final.add(name);
    }
  }

  // раскладка
  try {
    const sheets = [...final].map(stem);
    const b = old[BOARDS]?.base, rf = rm.get(BOARDS), fresh = b != null && rf?.ver != null && String(rf.ver) === String(old[BOARDS].rv);
    const [L, R] = [lm.has(BOARDS) ? await local.read(BOARDS) : null, !rf ? null : fresh ? b : await remote.read(BOARDS)];
    const [cl, cr, cb] = [L == null ? null : canon(L, sheets), R == null ? null : canon(R, sheets), b == null ? null : canon(b, sheets)];
    let pick = null; // что должно лежать на обеих сторонах
    if (cl != null && cr != null) pick = cl == cr ? cl : cb == null ? cl : cl != cb ? cl : cr; // оба менялись или базы нет — локальный
    else pick = cl ?? cr;
    if (pick != null) {
      const text = pick;
      let ver;
      const has = s => { try { return JSON.stringify(JSON.parse(s)) === text; } catch { return false; } }; // уже в точности такой — не трогаем
      if (L == null || !has(L)) await put(local, BOARDS, text, pulled);
      if (R == null || !has(R)) ver = await put(remote, BOARDS, text, pushed);
      else ver = rf?.ver;
      files[BOARDS] = { base: text, ...(ver != null && { rv: ver }) };
    }
  } catch (e) {
    errors.push({ name: BOARDS, error: e });
    if (old[BOARDS]) files[BOARDS] = old[BOARDS];
  }
  return { state: { ...state, files }, pulled, pushed, removedLocal, removedRemote, errors };
}

// Удалённая сторона — Google Диск, папка Luminoctis/notes. drive — результат createDrive; ids/версии помнятся между вызовами одного адаптера
// (list() обновляет их). Файлы вне *.md и boards.json не трогаются.
export function driveNotesAdapter(drive, path = "Luminoctis/notes") {
  let folder = null;
  const ids = new Map();
  const dir = async () => (folder ??= await drive.folder(path));
  const own = n => /\.md$/i.test(n) || n == BOARDS;
  return {
    async list() {
      const out = new Map();
      for (const f of await drive.list(await dir())) { // одноимённые файлы (гонка двух клиентов): берём самый свежий
        if (!own(f.name)) continue;
        const prev = out.get(f.name);
        if (!prev || String(f.modifiedTime) > String(prev.modifiedTime)) out.set(f.name, f);
      }
      ids.clear();
      for (const [n, f] of out) ids.set(n, f.id);
      return [...out.values()].map(f => ({ name: f.name, mtime: Date.parse(f.modifiedTime) || 0, ver: f.version }));
    },
    read: name => (ids.has(name) ? drive.read(ids.get(name)) : Promise.resolve(null)),
    async write(name, text) {
      const r = ids.has(name) ? await drive.update(ids.get(name), text) : await drive.create(await dir(), name, text);
      ids.set(name, r.id);
      return { ver: r.version };
    },
    async remove(name) {
      if (ids.has(name)) await drive.remove(ids.get(name));
      ids.delete(name);
    },
  };
}
