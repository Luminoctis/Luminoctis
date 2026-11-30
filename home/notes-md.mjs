// LumiNotes: листы = файлы <папка данных>\notes\<лист>.md, раскладка (ряды листов, цвета, размеры) — notes\boards.json.
// Общий модуль страницы Home (home/notes.js) и быстрой заметки из контекстного меню (js/lumi-notes-capture.uc.js:
// ChromeUtils.importESModule("chrome://userchrome/content/luminoctis/home/notes-md.mjs")).
//
// Формат листа (совместим с Obsidian Tasks):
//   "- [ ] задача" / "- [x] сделано" / "- заметка"   (галочка только у задач)
//   подпункты — вложенность без предела: читаем таб, 2 или 4 пробела (уровень — относительно отступа родителя), пишем один таб на уровень;
//   продолжение текста — строки без маркера, отступ пункта + 2 пробела (пустые строки внутри пункта сохраняются);
//   даты в конце первой строки: "🛫 ГГГГ-ММ-ДД" (начало) и "📅 ГГГГ-ММ-ДД" (срок) → поля start/due; остальные эмодзи Obsidian Tasks остаются в тексте.
// Строка "# Текст" … "###### Текст" в начале строки — заголовок-разделитель: пункт { text, check: null, heading: 1..6, children: [] } (без дат и подпунктов).
// Прочие посторонние строки (абзац из внешнего редактора) становятся отдельным пунктом-заметкой — ничего не теряется.
//   "1. текст" / "1) текст" — пункт-заметка с номером прямо в тексте (ol: true), пишется обратно как была; отдельной нумерации в карточках нет.
// Пункт: { text, check: null|bool, start?, due?, heading?, ol?, children: [] }.
// Лист в раскладке может быть документом (mode: "doc"): тот же .md, но показан цельным текстом (docBlocks/docToggle).
// inline(text) разбирает Markdown внутри строки в токены (без DOM: DOM строит страница).
// Чистые функции (parse, serialize, normalizeLayout) не трогают диск — их проверяет dev/check-notes-md.mjs в node.
import * as store from "./store.js";
import { parse, serialize, normalizeLayout, merge3 } from "./notes-core.mjs";
// чистое ядро (без Services/IOUtils, то же использует веб-приложение) — в notes-core.mjs, отсюда оно реэкспортируется
export { parse, serialize, normalizeLayout, merge3, inline, docBlocks, docToggle, cleanName, COLORS, listLike } from "./notes-core.mjs";

export const DIR = "notes";
export const ORDER = "notes/boards.json";
export const DEFAULTS = ["Сегодня", "Дела", "Идеи"]; // l10n-skip: имена файлов; новому пользователю страница передаёт те же имена на его языке (seedDefaults), существующие листы не переименовываются
const TRASH_DIR = "luminoctis.notes.trash-dir"; // скрытый pref: папка вместо Корзины Windows (для проверок)
export const CHANGED = "lumi-notes-changed"; // Services.obs: файлы листов изменены не страницей Home
export const SAVED = "lumi-notes-saved"; // Services.obs: лист записан или Home его перечитала (слушает рейка); Home на него не реагирует — петли нет


const sheetNames = layout => layout.rows.flatMap(r => r.sheets.map(s => s.name));

const file = name => `${DIR}/${name}.md`;

export const readRaw = async name => (await store.readText(file(name), "")) ?? "";
export const readSheet = async name => parse(await readRaw(name));
export async function writeRaw(name, text) {
  await store.writeText(file(name), text);
  Services.obs.notifyObservers(null, SAVED, name);
}
export const writeSheet = (name, items) => writeRaw(name, serialize(items));

// Запись листа с проверкой. base — текст файла, который читала страница (undefined/null — неизвестен, пишем как есть). Файл на диске не менялся
// (с точностью до разметки) — пишем наш текст; изменили снаружи — сливаем и пишем слитый; своих правок нет — файл не трогаем, отдаём его.
// Возвращает {text: что теперь на диске, merged: диск менялся без нас — странице перечитать}.
// shortcut: между проверкой и записью — миллисекунды, не атомарно; upgrade — файловая блокировка.
export async function saveSheet(name, ours, base, doc = false) {
  const norm = doc ? t => t.replace(/\r\n/g, "\n") : t => serialize(parse(t));
  const cur = base == null ? null : await store.readText(file(name), null);
  if (cur == null || norm(cur) === norm(base)) { await writeRaw(name, ours); return { text: ours, merged: false }; }
  if (norm(ours) === norm(base)) return { text: cur, merged: true };
  const text = merge3(norm(base), norm(ours), norm(cur));
  await writeRaw(name, text);
  return { text, merged: true };
}
const PREV = "notes/boards.prev.json"; // прежняя раскладка: запасная, если boards.json повреждён
const parseJSON = t => { try { return JSON.parse(t); } catch { return null; } };
const usable = raw => Array.isArray(raw) || Array.isArray(raw?.rows);
const sheetsIn = raw => (Array.isArray(raw) ? raw : Array.isArray(raw?.rows) ? raw.rows.flatMap(r => (Array.isArray(r?.sheets) ? r.sheets : [])) : [])
  .map(s => (typeof s == "string" ? s : s?.name)).filter(n => typeof n == "string");
const bases = new WeakMap(); // раскладка из readLayout → текст boards.json, который лежал на диске при чтении
export const baseOf = layout => bases.get(layout);
// Запись раскладки. base — текст boards.json, который читал вызывающий (null — файла не было): если на диске уже другой, не пишем
// и возвращаем null (устаревшая страница не затирает новую раскладку; вызывающий перечитывает). base не задан — пишем безусловно.
// Прежняя раскладка, если разборчива, перед заменой копируется в boards.prev.json. Возвращает записанный текст.
// shortcut: проверка и запись не атомарны (миллисекунды между чтением и заменой), upgrade — файловая блокировка, если понадобится
export async function writeLayout(layout, base) {
  const cur = await store.readText(ORDER, null); // сбой чтения бросает — раскладку не трогаем
  const text = JSON.stringify(layout);
  if (base !== undefined && cur !== base) return null;
  if (cur === text) return text;
  if (cur != null && usable(parseJSON(cur))) await store.writeText(PREV, cur);
  await store.writeText(ORDER, text);
  Services.obs.notifyObservers(null, SAVED, "boards.json"); // Google Диск (js/lumi-drive.sys.mjs) отправит раскладку
  return text;
}

// три листа по умолчанию, только если папка действительно пуста: ни одного .md и раскладка не помнит листов (иначе список файлов просто не прочитался;
// так затирались «Дела»/«Идеи» и раскладка схлопывалась в один ряд). Существующие файлы листов не трогает. Зовёт страница Home; true — создано
export async function seedDefaults(names = DEFAULTS, hint = "Нажми на текст, чтобы изменить; новый пункт — внизу листа") { // l10n-skip: по умолчанию русские; Home передаёт переведённые
  if ((await store.list(DIR)).some(f => /\.md$/i.test(f))) return false;
  const text = await store.readText(ORDER, null);
  if (sheetsIn(parseJSON(text)).length) return false;
  for (const n of names) if ((await store.readText(file(n), null)) == null) await writeSheet(n, n == names[0] ? [{ text: hint, check: false, children: [] }] : []);
  return (await writeLayout(normalizeLayout(names, names), text)) != null; // порядок по умолчанию, не по алфавиту
}
// раскладка по файлам: старая (массив) переписывается, новые файлы дописываются; нет ни папки, ни листов — пустая раскладка, ничего не создаётся.
// Сбой чтения boards.json (занят, нет доступа) бросает ошибку и ничего не пишет; повреждённый — берётся boards.prev.json. На диск уходит раскладка
// без выбрасывания листов, чьих файлов сейчас не видно (список файлов мог прийти неполным); из возвращаемой раскладки они выбрасываются
export async function readLayout(retry = true) {
  const files = (await store.list(DIR)).filter(f => /\.md$/i.test(f)).map(f => f.slice(0, -3));
  if (!files.length) { // раскладка помнит листы, а файлов нет — папка сейчас не читается: ошибка, а не пустая доска (иначе новый лист затёр бы раскладку)
    if (sheetsIn(parseJSON(await store.readText(ORDER, null))).length) throw new DOMException("список листов пуст, а раскладка помнит листы" /* l10n-skip */, "InvalidStateError");
    return normalizeLayout(null, []);
  }
  const text = await store.readText(ORDER, null);
  let raw = text == null ? null : parseJSON(text);
  const broken = text != null && !usable(raw);
  if (broken) raw = parseJSON(await store.readText(PREV, null));
  if (!usable(raw)) raw = null;
  const layout = normalizeLayout(raw, files), keep = normalizeLayout(raw, [...files, ...sheetsIn(raw)]);
  let base = text;
  if (broken || JSON.stringify(raw) != JSON.stringify(keep)) {
    base = await writeLayout(keep, text);
    if (base == null) return retry ? readLayout(false) : layout; // пока считали, раскладку записал кто-то другой
  }
  bases.set(layout, base);
  return layout;
}
export const boardNames = async () => sheetNames(await readLayout());

// переименование/удаление обновляют раскладку на диске; возвращают новую раскладку
export async function renameSheet(from, to) {
  const layout = await readLayout(); // до переноса файла, иначе порядок потеряется
  if (from.toLowerCase() == to.toLowerCase()) { // смена только регистра: в Windows «abc.md» и «ABC.md» — один файл, прямой move с noOverwrite падает; идём через временное имя
    const tmp = store.path(file(`${from}.lumi-rename-${Date.now()}`));
    await IOUtils.move(store.path(file(from)), tmp, { noOverwrite: true });
    try { await IOUtils.move(tmp, store.path(file(to)), { noOverwrite: true }); }
    catch (e) { await IOUtils.move(tmp, store.path(file(from))); throw e; } // не потерять лист
  } else await IOUtils.move(store.path(file(from)), store.path(file(to)), { noOverwrite: true });
  for (const r of layout.rows) for (const s of r.sheets) if (s.name == from) s.name = to;
  bases.set(layout, await writeLayout(layout));
  Services.obs.notifyObservers(null, SAVED, to);
  return layout;
}
// файл листа — в Корзину Windows (у Firefox нет своего вызова: PowerShell + Microsoft.VisualBasic SendToRecycleBin через Subprocess; путь — в переменной окружения,
// без кавычек); не вышло — в notes/.trash/<имя> <время>.md. Возвращает "bin" | "folder" | "dir" (pref luminoctis.notes.trash-dir)
export const trashSheet = name => trashFile(store.path(file(name)), name);
// любой файл внутри папки данных (p — полный путь, name — имя для корзины); так же уходят проигравшие версии листов при конфликте синхронизации
export async function trashFile(p, name) {
  const dir = Services.prefs.getStringPref(TRASH_DIR, "");
  if (dir) { // скрытая настройка (проверки): удалённые листы уходят в эту папку, настоящая Корзина не трогается
    await IOUtils.makeDirectory(dir, { createAncestors: true });
    await IOUtils.move(p, PathUtils.join(dir, `${name} ${Date.now()}.md`));
    return "dir";
  }
  try {
    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
    const ps = PathUtils.join(Services.dirsvc.get("WinD", Ci.nsIFile).path, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const proc = await Subprocess.call({ command: ps, environmentAppend: true, environment: { LUMI_TRASH: p },
      arguments: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command",
        "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:LUMI_TRASH, 'OnlyErrorDialogs', 'SendToRecycleBin')"] });
    if ((await proc.wait()).exitCode === 0 && !(await IOUtils.exists(p))) return "bin";
  } catch {}
  await store.ensureDir(DIR + "/.trash");
  await IOUtils.move(p, store.path(`${DIR}/.trash/${name} ${new Date().toISOString().replace(/[:.]/g, "-")}.md`));
  return "folder";
}
export async function removeSheet(name, hard = false) { // hard — стереть насовсем (только для проверок)
  const layout = await readLayout();
  if (hard) await IOUtils.remove(store.path(file(name))); else await trashSheet(name);
  for (const r of layout.rows) r.sheets = r.sheets.filter(s => s.name != name);
  layout.rows = layout.rows.filter(r => r.sheets.length);
  if (!layout.rows.length) layout.rows.push({ color: null, fill: false, sheets: [] });
  bases.set(layout, await writeLayout(layout));
  Services.obs.notifyObservers(null, SAVED, name);
  return layout;
}

// быстрая заметка: дописать пункт в конец листа и сказать открытым Home перечитать (лист-документ — строкой в конец текста)
export async function addItem(name, it) {
  const item = { children: [], ...it };
  if ((await readLayout()).rows.some(r => r.sheets.some(s => s.name == name && s.mode == "doc"))) {
    const raw = await readRaw(name);
    await writeRaw(name, raw + (raw && !raw.endsWith("\n") ? "\n" : "") + serialize([item]));
  } else {
    const items = await readSheet(name);
    items.push(item);
    await writeSheet(name, items);
  }
  Services.obs.notifyObservers(null, CHANGED, name);
}
