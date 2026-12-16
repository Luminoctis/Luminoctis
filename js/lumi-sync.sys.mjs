// ==UserScript==
// @name           Luminoctis: синхронизация настроек, LumiNotes и LumiTime
// @description    Свой движок Firefox Sync «Luminoctis» (коллекция luminoctis на сервере Mozilla, сквозное шифрование): настройки мода, листы LumiNotes и данные LumiTime между компьютерами одного аккаунта.
// ==/UserScript==

// Один экземпляр на приложение. Движок регистрируется в Weave после его готовности (start()): у вошедшего в аккаунт — сразу при загрузке модуля (Sync грузим сами),
// у остальных — когда Sync загрузится сам (weave:service:ready); без аккаунта ничего не грузится и не делается.
// Записи (id → данные): note:<имя листа в нижнем регистре> {name, text}, notes:boards {text: boards.json}, time:j:<id сессии> (запись журнала), time:resets {resets},
// time:settings, time:daily, time:day:<гггг-мм-дд>, pref:<имя настройки> {value} | {reset:true}, ui:placements {placements} (раскладка панели Zen), wall:fav:<хеш> (избранные обои, скачиваемые по адресу),
// wall:bans (баны обоев). Идущий таймер (time/state.json) не синхронизируется — итоги приходят через журнал.
// Настройки мода НЕ едут через родной движок Sync «Prefs» (он шлёт null для pref без своего значения, получатель делает clearUserPref — так сбросило 52 настройки): строка,
// где у нас нет значения и нет базы, не выгружается вообще; запись pref: появляется, только если значение задано у нас или уже есть в базе (сброс после базы — явное значение).
// Отслеживание — как у движка пространств Zen: снимок хешей последней выгрузки (<профиль>\luminoctis-sync.json), getChangedIDs = разница с файлами сейчас.
// Слияние (applyBatch): снимок хеша = «что было при прошлой синхронизации» (база). Файл с базой не менялся — берём чужое; менялся только у нас — оставляем своё
// (оно уйдёт на сервер); менялся с обеих сторон — новее побеждает, проигравший лист уходит в Корзину LumiNotes; нет базы (первая синхронизация) — побеждает сервер,
// наша версия уходит в Корзину. Журнал — объединение по id, сбросы серий — объединение. Удаление — tombstone (лист → Корзина); правленый с нашей стороны не удаляется.
import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { JSONFile } from "resource://gre/modules/JSONFile.sys.mjs";
import { pageUrl, isLittleWindow } from "./lumi-paths.sys.mjs";
import * as E from "./lumi-time.sys.mjs";


const SNAP = "luminoctis-sync.json", LIMIT = 1_500_000; // запись на сервере Mozilla — до ~2 МБ с шифрованием; больше — пропускаем
const TOPIC_DAY = "lumi-time-day-saved"; // Home шлёт после записи файла дня
const store = () => ChromeUtils.importESModule(pageUrl("home/store.js"));
const md = () => ChromeUtils.importESModule(pageUrl("home/notes-md.mjs"));
const on = group => Services.prefs.getBoolPref("luminoctis.sync." + group, true);
const D = Services.prefs.getDefaultBranch("luminoctis.sync.");
D.setBoolPref("settings", true);
D.setBoolPref("notes", true);
D.setBoolPref("time", true);
const P = Services.prefs, DEF = P.getDefaultBranch("");

// ---------- свой журнал: <профиль>\luminoctis-sync-log.txt, последние 100 строк ----------
// Что делает синхронизация (запуск, правка, выход): по файлу видно, сработал ли выход и что слали. Только id и числа — ни текстов заметок, ни значений настроек.
// Пишется асинхронно (по очереди, раз в 0,3 с); выход дожидается записи внутри своего ожидания (flushLog).
const LOG = "luminoctis-sync-log.txt";
const pad = (n, w = 2) => String(n).padStart(w, "0");
const stamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
let logPending = [], logLines = null, logChain = Promise.resolve(), logTimer = 0;
const logPath = () => PathUtils.join(PathUtils.profileDir, LOG);
export function log(msg) {
  logPending.push(`${stamp(new Date())} ${msg}`);
  if (!logTimer) logTimer = setTimeout(() => { logTimer = 0; flushLog(); }, 300);
}
export function flushLog() {
  clearTimeout(logTimer); logTimer = 0;
  return (logChain = logChain.then(async () => {
    if (!logPending.length) return;
    const add = logPending; logPending = [];
    try {
      logLines ??= (await IOUtils.readUTF8(logPath()).catch(() => "")).split("\n").filter(Boolean);
      logLines = logLines.concat(add).slice(-hooks.logKeep);
      await IOUtils.writeUTF8(logPath(), logLines.join("\n") + "\n");
    } catch (e) { console.warn("Luminoctis sync: log not written:", e); }
  }));
}
const ids5 = ids => `${ids.length}${ids.length ? " [" + ids.slice(0, 5).join(", ") + (ids.length > 5 ? ", …" : "") + "]" : ""}`;
const errMsg = e => String(e?.message ?? e).slice(0, 200);

// ---------- настройки мода ----------
// Список синхронизируемых настроек (один массив) + свои цвета палитр luminoctis.palette.<палитра>.<токен> (имена берутся из prefs). НЕ синхронизируем (свои у компьютера / служебное):
// home.dir, home.wallpaper.folder, notes.trash-dir (пути этого компьютера), home.startup-saved, compact.restore, settings.tab, toolbar.layout, prefs.seeded, internal.*,
// look.winHint.dismissed, update.*, whatsnew.seen, dev.*, *migrated*, *-cut, home.through.blur (миграция), sync.*.
// Настройки не-luminoctis, которые меняются на странице мода: Compacting адреса, кнопка VPN, «Ctrl+T и «+» открывают Home».
const OTHER_SYNCED = ["zen.view.compact.hide-toolbar", "zen.view.compact.enable-at-startup", "browser.ipProtection.enabled", "zen.urlbar.replace-newtab"];
export const SYNCED = [
  "appmenu.hidden", "tabmenu.hidden", "urlbar.always-new-tab", "palette", "palette.accentOverride",
  "compact.sidebar", "compact.tabstrip", "compact.transparency", "rail.side", "rail.library-button", "rail.hide-players", "time.rail",
  "tabs.hover-memory", "tabs.newtab-position", "tabs.no-grey-unloaded", "tabs.shape", "tabs.unload-minutes", "tabs.unload-button",
  "keys.unload", "keys.tabLeft", "keys.tabRight", "keys.wrap",
  "look.blur-kind", "look.download-fx", "look.homeTransparency", "look.site-blur", "look.startup-glitch", "look.themes",
  "look.transparency", "look.window",
  "sounds.enabled", "sounds.volume", "sounds.click.enabled", "sounds.download.enabled", "sounds.glitch.enabled", "sounds.nav.enabled",
  "sounds.tab-close.enabled", "sounds.tab-open.enabled", "sounds.tab-switch.enabled", "sounds.task-done.enabled",
  "strict.enabled", "strict.lists",
  "home.accentFromWallpaper", "home.never-unload", "home.notes.new",
  "home.shortcuts.layout", "home.shortcuts.preset", "home.shortcuts.right",
  "home.show.clock", "home.show.notes", "home.show.search", "home.show.shortcuts", "home.shortcuts.folder",
  "home.clock.color", "home.clock.custom", "home.clock.date", "home.clock.datefmt", "home.clock.h12", "home.clock.legibility", "home.clock.seconds", "home.clock.size", "home.clock.style",
  "home.wallpaper.blur", "home.wallpaper.color", "home.wallpaper.dim", "home.wallpaper.favShuffle", "home.wallpaper.favoritesOnly",
  "home.wallpaper.interval", "home.wallpaper.mode", "home.wallpaper.muted", "home.wallpaper.nsfw", "home.wallpaper.query",
  "home.wallpaper.reddit.subs", "home.wallpaper.rotate", "home.wallpaper.sorting", "home.wallpaper.ui.blur", "home.wallpaper.volume",
  "home.wallpaper.wh.anime", "home.wallpaper.wh.atleast", "home.wallpaper.wh.general", "home.wallpaper.wh.people", "home.wallpaper.wh.ratios",
  "home.wallpaper.wh.sketchy", "home.wallpaper.key.pexels", "home.wallpaper.key.unsplash", "home.wallpaper.key.wallhaven",
  "pins.keep", "pins.quiet", "pins.widths",
  ...["apod", "bing", "konachan", "local", "pexels", "reddit", "safebooru", "unsplash", "wallhaven", "wikimedia", "yandere"].map(s => "home.wallpaper.src." + s),
].map(n => "luminoctis." + n).concat(OTHER_SYNCED);
const SYNCED_SET = new Set(SYNCED);
const isPal = n => /^luminoctis\.palette\.[\w-]+\.[\w-]+$/.test(n);
const syncable = n => SYNCED_SET.has(n) || isPal(n);
// все имена настроек, что едут сейчас: список + свои цвета палитр (и те, что уже в базе: сброс цвета тоже доезжает)
const prefNames = (up = {}) => [...new Set([...SYNCED, ...P.getChildList("luminoctis.palette.").filter(isPal), ...Object.keys(up).filter(id => id.startsWith("pref:") && isPal(id.slice(5))).map(id => id.slice(5))])];
const validPref = d => d && typeof d == "object" && (d.reset === true || typeof d.value == "boolean" || Number.isInteger(d.value) || (typeof d.value == "string" && d.value.length < 100000));
const userVal = n => { switch (P.getPrefType(n)) { case P.PREF_BOOL: return P.getBoolPref(n); case P.PREF_INT: return P.getIntPref(n); case P.PREF_STRING: return P.getStringPref(n); } };
const defVal = n => { try { switch (P.getPrefType(n)) { case P.PREF_BOOL: return DEF.getBoolPref(n); case P.PREF_INT: return DEF.getIntPref(n); case P.PREF_STRING: return DEF.getStringPref(n); } } catch {} }; // нет значения по умолчанию — undefined
const effective = n => (P.prefHasUserValue(n) ? userVal(n) : defVal(n));
// тип — как у текущего pref; нет pref — по значению. Не подходит — false
function setPref(n, v) {
  const t = P.getPrefType(n);
  if (t == P.PREF_BOOL ? typeof v != "boolean" : t == P.PREF_INT ? !Number.isInteger(v) : t == P.PREF_STRING ? typeof v != "string" : false) return false;
  try { typeof v == "boolean" ? P.setBoolPref(n, v) : typeof v == "number" ? P.setIntPref(n, v) : P.setStringPref(n, v); return true; } catch { return false; }
}

// Прежняя схема (родной движок «Prefs», управляющие services.sync.prefs.sync.luminoctis.*) убрана насовсем: управляющие pref стираются при каждом старте и если появятся снова.
// Без управляющего pref родной движок свои значения не шлёт и чужие не применяет, так что старая серверная запись «prefs» с null нам не страшна.
const OLD = ["services.sync.prefs.sync.luminoctis.", "services.sync.prefs.sync-seen.luminoctis."];
const dropOld = () => { for (const b of OLD) for (const n of P.getChildList(b)) P.deleteBranch(n); };
dropOld();
for (const b of OLD) P.addObserver(b, dropOld);

// Копии настроек: все luminoctis.* (кроме sync.*) → <профиль>\luminoctis-prefs-backup\<дата-время>.json, последние 5. Перед первой синхронизацией настроек и перед
// каждым применением входящих, которое что-то меняет; «Вернуть настройки» в настройках мода возвращает последнюю.
const BACKUPS = "luminoctis-prefs-backup", KEEP = 5, backupFiles = async () => (await IOUtils.getChildren(PathUtils.join(PathUtils.profileDir, BACKUPS)).catch(() => [])).filter(p => /\.json$/.test(p)).sort();
export async function backupPrefs() {
  const prefs = {};
  for (const n of [...P.getChildList("luminoctis."), ...OTHER_SYNCED].sort()) if (!n.startsWith("luminoctis.sync.") && P.prefHasUserValue(n)) prefs[n] = userVal(n);
  const ui = livePlacements();
  const now = new Date(), dir = PathUtils.join(PathUtils.profileDir, BACKUPS), file = PathUtils.join(dir, now.toISOString().replace(/[:.]/g, "-") + ".json");
  await IOUtils.makeDirectory(dir, { ignoreExisting: true, createAncestors: true });
  await IOUtils.writeUTF8(file, JSON.stringify({ version: 1, date: now.toISOString(), prefs, ...(ui && { ui }) }, null, 1));
  for (const p of (await backupFiles()).slice(0, -KEEP)) await IOUtils.remove(p, { ignoreAbsent: true });
  return file;
}
// -> {date: мс, count} последней копии или null
export async function lastPrefsBackup() {
  const p = (await backupFiles()).pop();
  if (!p) return null;
  try { return { date: (await IOUtils.stat(p)).lastModified, count: Object.keys(JSON.parse(await IOUtils.readUTF8(p)).prefs).length }; } catch { return null; }
}
// Возвращает последнюю копию: значения из копии ставятся, настройки из списка синхронизации, которых в копии нет, сбрасываются, раскладка панели применяется вживую. -> число значений или null (копий нет).
// Это обычная локальная правка — уйдёт на сервер как любая другая.
export async function restorePrefs() {
  const p = (await backupFiles()).pop();
  if (!p) return null;
  const file = JSON.parse(await IOUtils.readUTF8(p)), prefs = file.prefs ?? {};
  const ok = Object.entries(prefs).filter(([n, v]) => (n.startsWith("luminoctis.") || SYNCED_SET.has(n)) && !n.startsWith("luminoctis.sync.") && validPref({ value: v }));
  for (const n of prefNames()) if (!(n in prefs) && P.prefHasUserValue(n)) P.clearUserPref(n);
  let done = 0;
  for (const [n, v] of ok) if (setPref(n, v)) done++;
  const ui = normUI(file.ui);
  if (ui && livePlacements()) { applyUI(ui); done++; }
  return done;
}

// ---------- раскладка панели Zen (CustomizableUI) ----------
// Запись ui:placements {placements: {область: [id виджетов]}}: только placements нужных областей (без seen/dirtyAreaCache/версий). Применяется вживую через CustomizableUI
// (запись pref CustomizableUI перезаписал бы из памяти). Виджет расширения, которого нет на этом компьютере, CustomizableUI держит на месте до установки (id в раскладке остаётся);
// расширения этого компьютера, которых нет в чужой раскладке, остаются где были. Остальные виджеты, которых нет в чужой раскладке, убираются.
const UI_ID = "ui:placements", UI_PREF = "browser.uiCustomization.state", UI_AREAS = ["nav-bar", "unified-extensions-area", "widget-overflow-fixed-list", "PersonalToolbar"];
const cui = () => ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs").CustomizableUI;
const goodId = id => typeof id == "string" && !!id && id.length < 200 && !id.startsWith("wrapper-"); // wrapper-* — мусор от старых сбоев
const extWidget = id => id.endsWith("-browser-action");
export function livePlacements() { // null — раскладка ещё не восстановлена (до первого окна)
  try { const C = cui(), out = {}; if (!C.areas.includes("nav-bar")) return null; for (const a of UI_AREAS) if (C.areas.includes(a)) out[a] = C.getWidgetIdsInArea(a).filter(goodId); return out; } catch { return null; }
}
const normUI = map => { // {область: [id]} или null
  if (!map || typeof map != "object") return null;
  const out = {};
  for (const a of UI_AREAS) if (Array.isArray(map[a]) && map[a].every(x => typeof x == "string")) out[a] = map[a].filter(goodId);
  if (out["nav-bar"] && !out["nav-bar"].includes("urlbar-container")) return null; // панель без адресной строки — битая запись
  return Object.keys(out).length ? out : null;
};
export function applyUI(map) {
  const C = cui(), inWant = id => UI_AREAS.some(a => map[a]?.includes(id));
  for (const area of UI_AREAS) if (map[area] && C.areas.includes(area)) try {
    const cur = C.getWidgetIdsInArea(area), list = [...new Set(map[area])];
    cur.forEach((id, i) => { // свои расширения, которых у них нет, — после того соседа, за которым стояли
      if (list.includes(id) || !extWidget(id) || inWant(id)) return;
      let j = i - 1;
      while (j >= 0 && !list.includes(cur[j])) j--;
      j < 0 ? list.push(id) : list.splice(list.indexOf(cur[j]) + 1, 0, id);
    });
    list.forEach((id, i) => { try { C.addWidgetToArea(id, area, i); } catch (e) { console.warn(`Luminoctis sync: widget ${id} not placed:`, e); } });
    for (const id of C.getWidgetIdsInArea(area)) if (!list.includes(id)) try { C.removeWidgetFromArea(id); } catch {}
  } catch (e) { console.warn(`Luminoctis sync: area ${area} not applied:`, e); }
}

// ---------- избранные обои и баны (папка данных: wallpapers/favorites.json + favorites/<файл>, bans.json) ----------
// Едут только избранные, которые можно скачать по адресу источника (http/https); картинка скачивается на этом компьютере (до 40 МБ, 30 с), записи нет, пока не скачалась.
// Избранные из своей папки (адреса нет) остаются у компьютера. Баны — объединение (убрать бан нельзя).
const WALL_FAV = "wallpapers/favorites.json", WALL_BANS = "wallpapers/bans.json", TOPIC_WALL = "lumi-wallpapers-saved", TOPIC_WALL_CHANGED = "lumi-wallpapers-changed", MAXFAV = 40 * 1024 * 1024;
export const net = { fetch: (...a) => fetch(...a) }; // в проверках подменяется
function favData(f) {
  if (!f || typeof f != "object" || ![f.source, f.id, f.file].every(x => typeof x == "string" && x) || !/^[\w][\w.-]*$/.test(f.file) || !/^https?:\/\//i.test(f.url ?? "")) return null;
  return { source: f.source, id: f.id, kind: typeof f.kind == "string" ? f.kind : "image", url: f.url, page: typeof f.page == "string" ? f.page : null, author: typeof f.author == "string" ? f.author : null,
    file: f.file, nsfw: !!f.nsfw, added: typeof f.added == "string" ? f.added : null };
}
const favKey = f => `${f.source}:${f.id}`;
function shortHash(s) {
  const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash), b = enc.encode(s);
  h.init(Ci.nsICryptoHash.SHA256);
  h.update(b, b.length);
  return [...h.finish(false)].map(c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("").slice(0, 24);
}
async function fetchFav(d) {
  const st = store(), dest = st.path("wallpapers/favorites/" + d.file);
  if (await IOUtils.exists(dest)) return;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await net.fetch(d.url, { signal: ctl.signal, credentials: "omit", cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    if (Number(r.headers.get("content-length")) > MAXFAV) throw new Error("too big"); // l10n-skip
    const buf = new Uint8Array(await r.arrayBuffer());
    if (!buf.length || buf.length > MAXFAV) throw new Error("bad size"); // l10n-skip
    await st.ensureDir("wallpapers/favorites");
    await IOUtils.write(dest, buf, { tmpPath: dest + ".tmp" });
  } finally { clearTimeout(timer); }
}
async function writeWall({ add, rm, bans }) {
  const st = store();
  if (add.length || rm.length) {
    const cur = await st.readJSON(WALL_FAV, []);
    if (!Array.isArray(cur)) throw new Error("favorites.json не список"); // l10n-skip
    const next = cur.filter(f => !rm.some(r => favKey(r) == favKey(f)));
    for (const a of add) { const i = next.findIndex(f => favKey(f) == favKey(a)); i < 0 ? next.push(a) : (next[i] = { ...next[i], ...a }); }
    await st.writeJSON(WALL_FAV, next);
    for (const r of rm) await IOUtils.remove(st.path("wallpapers/favorites/" + r.file), { ignoreAbsent: true });
  }
  if (bans.length) {
    const cur = await st.readJSON(WALL_BANS, []), set = new Set(Array.isArray(cur) ? cur : []), n = set.size;
    for (const b of bans) set.add(b);
    if (set.size != n) await st.writeJSON(WALL_BANS, [...set]);
  }
}

// ---------- записи ----------
const kindOf = id => id.startsWith("pref:") ? (syncable(id.slice(5)) ? "pref" : null) : id == UI_ID ? "ui" : /^wall:fav:[0-9a-f]{24}$/.test(id) ? "wfav" : id == "wall:bans" ? "wbans" : id.startsWith("note:") ? "note" : id == "notes:boards" ? "boards" : id.startsWith("time:j:") ? "journal" : id == "time:resets" ? "resets"
  : id == "time:settings" ? "settings" : id == "time:daily" ? "daily" : /^time:day:\d{4}-\d{2}-\d{2}$/.test(id) ? "day" : null;
const groupOf = kind => (["pref", "ui", "wfav", "wbans"].includes(kind) ? "settings" : kind == "note" || kind == "boards" ? "notes" : "time");
const RANK = { note: 0, boards: 1, journal: 2, resets: 2, settings: 3, daily: 3, day: 3, pref: 4, ui: 4, wfav: 4, wbans: 4 }; // лист раньше раскладки
const PREFIX = { settings: ["pref:", "ui:", "wall:"], notes: ["note:", "notes:"], time: ["time:"] };

const sortedClone = v => Array.isArray(v) ? v.map(sortedClone)
  : v && typeof v == "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortedClone(v[k])])) : v === undefined ? null : v;
const enc = new TextEncoder();
export function digest(kind, data) {
  const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  h.init(Ci.nsICryptoHash.SHA256);
  const b = enc.encode(JSON.stringify(sortedClone({ kind, data })));
  h.update(b, b.length);
  return h.finish(true);
}

// ---------- снимок последней выгрузки ----------
// {version, dir, uploaded: {id: хеш}, held (стартовые листы ждут первой загрузки), prefsReady (настройки: первая загрузка с сервера прошла — до неё свои не выгружаются),
//  prefsBackup (копия настроек перед первой синхронизацией сделана), ptime: {pref:<имя>: сек, когда правили у нас — для конфликта «новее побеждает»}}
let snapFile = null, needReset = false;
const touch = id => { try { (snap().ptime ??= {})[id] = Date.now() / 1000; save(); } catch (e) { console.warn("Luminoctis sync:", e); } }; // когда правили у нас (конфликт «новее побеждает»)
function snap() {
  if (!snapFile) {
    const dir = store().dir();
    snapFile = new JSONFile({ path: PathUtils.join(PathUtils.profileDir, SNAP), dataPostProcessor: d => {
      if (d.version !== 1 || d.dir !== dir || !d.uploaded) { // нового файла/другой папки данных — снимок с нуля, с сервера всё скачать заново и слить
        needReset = true;
        return { version: 1, dir, uploaded: {}, held: true }; // held: стартовые листы этой папки не выгружаются, пока не прошла первая загрузка с сервера
      }
      return d;
    } });
    snapFile.ensureDataReady();
  }
  return snapFile.data;
}
const uploaded = () => snap().uploaded;
const save = () => snapFile.saveSoon();

// Нетронутый стартовый лист (то, что сеет md.seedDefaults): имя — одно из стартовых (md.DEFAULTS и переводы «Сегодня/Дела/Идеи» на всех языках из словарей мода),
// текст — пустой или ровно подсказка. Лист с другим именем (свой пустой «School») стартовым не считается никогда.
// HINT — ключ подсказки, как его передаёт home/notes.js в seedDefaults (одна строка-дубль: у функции он параметр по умолчанию).
const HINT = "Нажми на текст, чтобы изменить; новый пункт — внизу листа"; // l10n-skip: ключ, а не надпись
let seedCache = null;
function seedSets() {
  if (seedCache) return seedCache;
  const { LANGS } = ChromeUtils.importESModule(new URL("lumi-i18n.sys.mjs", import.meta.url).href), keys = md().DEFAULTS;
  const seeds = seedCache = { names: new Set(keys.map(k => k.toLowerCase())), hints: new Set([HINT]) };
  for (const code of LANGS) if (code != "ru") try {
    const d = ChromeUtils.importESModule(new URL(`lumi-l10n-${code}.sys.mjs`, import.meta.url).href).strings ?? {};
    for (const k of keys) if (d[k]) seeds.names.add(d[k].toLowerCase());
    if (d[HINT]) seeds.hints.add(d[HINT]);
  } catch {}
  return seeds;
}
const trivial = (name, text) => {
  const { names, hints } = seedSets(), x = text.trim();
  return names.has(name.toLowerCase()) && (!x || [...hints].some(h => x == "- [ ] " + h));
};

// ---------- что есть сейчас ----------
// -> {items: Map id → {id, kind, data, digest, file, name?}, heldPrefs: Map id → {digest}, ignore: id => bool}. Недоступное сейчас (нет файла/папки, битый JSON, слишком большое) в ignore:
// для него в снимке не создаются tombstone'ы.
// only — множество id: тогда считаются (читаются файлы, хешируются записи) только они. applyBatch берёт так только пришедшие id порции, а не весь набор на каждую порцию.
async function collect(only = null) {
  const st = store(), items = new Map(), groups = new Set(), ids = new Set(), up = uploaded();
  let seeds = 0, anyNote = false;
  const want = id => !only || only.has(id);
  const known = prefix => Object.keys(up).some(id => id.startsWith(prefix));
  const put = (id, kind, data, file, extra) => {
    if (!want(id)) return;
    if (JSON.stringify(data).length > LIMIT) { console.warn(`Luminoctis sync: "${id}" is too big for the server, skipped`); ids.add(id); return; }
    items.set(id, { id, kind, data, file, digest: digest(kind, data), ...extra });
  };
  for (const g of ["settings", "notes", "time"]) if (!on(g)) PREFIX[g].forEach(p => groups.add(p));
  // Запись pref: есть, только если значение задано у нас (после первой загрузки с сервера) или уже есть база. Нет значения и нет базы — строки нет совсем: «умолчание» никогда не выгружается.
  // Сброс после базы — явное значение по умолчанию ({value}); умолчания в реестре нет — {reset: true} (только для того, что уже ездило между компьютерами).
  // До первой загрузки с сервера (prefsReady) свои значения без базы не выгружаются: они только в heldPrefs (applyBatch берёт оттуда базу, когда сервер прислал то же самое).
  const heldPrefs = new Map(), based = id => up[id] !== undefined;
  const offer = (id, kind, data, file) => (!want(id) ? 0 : !based(id) && !snap().prefsReady ? heldPrefs.set(id, { digest: digest(kind, data) }) : put(id, kind, data, file));
  if (on("settings")) {
    for (const n of prefNames(up)) {
      const id = "pref:" + n;
      if (!want(id) || (!based(id) && !P.prefHasUserValue(n))) continue;
      const v = effective(n);
      offer(id, "pref", v === undefined ? { reset: true } : { value: v }, null);
    }
    // раскладка панели: как «задано» считается только то, что пользователь менял (есть значение browser.uiCustomization.state) или что уже ездило
    const live = livePlacements();
    if (!live) { if (based(UI_ID)) ids.add(UI_ID); } // ещё не восстановлена — не принимать за удаление
    else if (based(UI_ID) || P.prefHasUserValue(UI_PREF)) offer(UI_ID, "ui", { placements: live }, null);
    try { // избранные обои и баны
      const favs = await st.readJSON(WALL_FAV, null);
      if (favs == null ? known("wall:fav:") : !Array.isArray(favs)) throw new Error("favorites.json недоступен"); // l10n-skip
      for (const f of favs ?? []) { const d = favData(f); if (d) offer("wall:fav:" + shortHash(favKey(d)), "wfav", d, WALL_FAV); }
      const bans = await st.readJSON(WALL_BANS, null), list = Array.isArray(bans) ? [...new Set(bans.filter(x => typeof x == "string" && x))].sort() : [];
      if (list.length) offer("wall:bans", "wbans", { bans: list }, WALL_BANS);
      else if (based("wall:bans")) ids.add("wall:bans"); // бан убрать нельзя: пустой/пропавший список — не удаление
    } catch (e) { console.warn("Luminoctis sync: wallpapers unavailable:", e); groups.add("wall:"); }
  }
  if (on("notes")) try {
    const files = (await st.list("notes")).filter(f => /\.md$/i.test(f) && !f.includes(".lumi-rename-"));
    if (!files.length && known("note:")) throw new Error("папка листов пуста"); // l10n-skip: папка недоступна — не принимать за удаление всего
    for (const f of files) {
      const name = f.slice(0, -3), id = "note:" + name.toLowerCase(), seedCheck = snap().held && up[id] === undefined;
      if (!want(id) && !seedCheck) { anyNote = true; continue; } // не нужный сейчас лист с базой: не читаем (он обычный лист — раскладке ниже достаточно знать, что он есть)
      const text = await st.readText("notes/" + f, null);
      if (text == null) continue;
      if (seedCheck && trivial(name, text)) { ids.add(id); seeds++; } // стартовый лист: сначала узнать, что на сервере
      else put(id, "note", { name, text }, "notes/" + f);
    }
    const b = want("notes:boards") ? await st.readText("notes/boards.json", null) : null;
    if (b != null) put("notes:boards", "boards", { text: b }, "notes/boards.json");
    else if (known("notes:")) ids.add("notes:boards");
    if (snap().held && seeds && !anyNote && ![...items.values()].some(i => i.kind == "note")) { ids.add("notes:boards"); items.delete("notes:boards"); } // одни стартовые листы — и раскладка тоже подождёт
  } catch (e) { console.warn("Luminoctis sync: sheets unavailable:", e); groups.add("note:"); groups.add("notes:"); }
  if (on("time")) {
    await E.whenSaved(); // дописать начатое движком
    try {
      const j = await st.readJSON("time/journal.json", null);
      if (j == null && (known("time:j:") || known("time:resets"))) throw new Error("журнала нет"); // l10n-skip
      if (j) {
        if (!Array.isArray(j.records)) throw new Error("нет списка records"); // l10n-skip
        for (const r of j.records) if (r && typeof r.id == "string" && r.id) put("time:j:" + r.id, "journal", r, "time/journal.json");
        const list = (Array.isArray(j.resets) ? j.resets : []).filter(e => e && typeof e.id == "string").sort((a, b) => (a.id < b.id ? -1 : 1));
        if (list.length) put("time:resets", "resets", { resets: list }, "time/journal.json");
      }
    } catch (e) { console.warn("Luminoctis sync: journal unavailable:", e); groups.add("time:j:"); ids.add("time:resets"); }
    for (const [id, kind, rel] of [["time:settings", "settings", "time/settings.json"], ["time:daily", "daily", "time/daily.json"]]) if (want(id)) try {
      const v = await st.readJSON(rel, null);
      if (v != null) put(id, kind, v, rel);
    } catch (e) { console.warn(`Luminoctis sync: ${rel} unavailable:`, e); ids.add(id); }
    try {
      const days = (await st.list("time/days")).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f));
      if (!days.length && known("time:day:")) throw new Error("папка дней пуста"); // l10n-skip
      for (const f of days) if (want("time:day:" + f.slice(0, -5))) try {
        const v = await st.readJSON("time/days/" + f, null);
        if (v != null) put("time:day:" + f.slice(0, -5), "day", v, "time/days/" + f);
      } catch (e) { console.warn(`Luminoctis sync: ${f} unavailable:`, e); ids.add("time:day:" + f.slice(0, -5)); }
    } catch (e) { console.warn("Luminoctis sync: days unavailable:", e); groups.add("time:day:"); }
  }
  return { items, heldPrefs, ignore: id => ids.has(id) || [...groups].some(p => id.startsWith(p)) };
}

function diff({ items, ignore }) {
  const up = uploaded(), now = Date.now() / 1000, out = {};
  for (const [id, it] of items) if (up[id] !== it.digest) out[id] = now;
  for (const id of Object.keys(up)) if (!items.has(id) && !ignore(id)) out[id] = now;
  return out;
}

// ---------- применение чужого ----------
let applying = 0, serverNotes = false; // serverNotes: в этой загрузке с сервера пришёл хоть один лист
 // пока идёт — свои же события трекер не считает правками
const mtime = async rel => { try { return (await IOUtils.stat(store().path(rel))).lastModified / 1000; } catch { return 0; } };

// проигравшая версия листа — в Корзину LumiNotes (как обычное удаление): временный файл notes/.sync/ — вне списка листов
async function trashText(name, text) {
  const st = store(), stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-"), base = `${name} (sync conflict ${stamp})`; // l10n-skip
  await st.writeText(`notes/.sync/${base}.md`, text);
  await md().trashFile(st.path(`notes/.sync/${base}.md`), base);
}

// Входящие настройки: если что-то правда меняется — сначала копия всех luminoctis.*, потом запись. Нет копии — ничего не применяется (-> id не применённых).
// ui — {placements} входящей раскладки панели (или null)
async function applyPrefs(ops, ui) {
  const changed = ops.filter(([n, d]) => (d.reset ? P.prefHasUserValue(n) : effective(n) !== d.value)), live = ui && livePlacements();
  const uiFail = ui && !live ? [UI_ID] : []; // раскладка ещё не восстановлена — применим при следующей синхронизации
  const uiChanged = !!live && digest("ui", { placements: live }) !== digest("ui", ui);
  if (!changed.length && !uiChanged) return uiFail;
  try { await backupPrefs(); } catch (e) { console.error("Luminoctis sync: prefs backup failed, incoming settings were not applied:", e); return [...changed.map(([n]) => "pref:" + n), ...(uiChanged ? [UI_ID] : [])]; }
  for (const [n, d] of changed) {
    if (d.reset) P.clearUserPref(n);
    else if (!setPref(n, d.value)) console.warn(`Luminoctis sync: ${n} has another type here, skipped`);
  }
  if (uiChanged) applyUI(ui.placements);
  return uiFail;
}

async function applyBatch(engine, records) {
  const failed = [], st = store(), mdm = md();
  const incoming = records.filter(r => r && typeof r.id == "string" && kindOf(r.id) && on(groupOf(kindOf(r.id)))).sort((a, b) => RANK[kindOf(a.id)] - RANK[kindOf(b.id)]);
  if (!incoming.length) return failed;
  applying++;
  try {
    snap();
    const only = new Set(incoming.map(r => r.id)), up = uploaded(), { items: before } = await collect(only); // нужны только id этой порции: весь набор на каждую порцию не читаем
    const names = new Map([...before.values()].filter(i => i.kind == "note").map(i => [i.id, i.data.name]));
    if (incoming.some(r => kindOf(r.id) == "note" && !r.deleted)) serverNotes = true;
    const jr = { upsert: [], remove: [], resets: [] };
    let settings = null, daily = null, notesChanged = false;
    const prefOps = [], wall = { add: [], rm: [], bans: [], ids: [] };
    let uiOp = null;
    for (const rec of incoming) try {
      const id = rec.id, kind = kindOf(id), cur = before.get(id), U = up[id], del = !!rec.deleted || !rec.cleartext?.data;
      if (kind == "pref" && (del || !validPref(rec.cleartext.data))) continue; // настройки не удаляются никогда
      if (kind == "ui") { const m = normUI(rec.cleartext?.data?.placements); if (del || !m) continue; rec.cleartext.data = { placements: m }; } // раскладка тоже не удаляется
      if (kind == "wfav" && !del && !(rec.cleartext.data = favData(rec.cleartext.data))) continue;
      if (kind == "wbans" && (del || !Array.isArray(rec.cleartext.data.bans))) continue;
      const H = del ? null : digest(kind, rec.cleartext.data);
      if (del ? !cur || cur.digest !== U || !["note", "journal", "day", "wfav"].includes(kind) : cur?.digest === H) continue; // уже так / у нас правка с прошлой синхронизации — своё остаётся
      if (!del && !cur && U !== undefined && U === H) continue; // у нас удалили то, что не менялось на сервере — удаление уйдёт на сервер
      if (!del && cur && U !== undefined && U === H) continue; // на сервере то же, что в базе (правок там нет), у нас правка — своё уйдёт на сервер
      const data = del ? null : rec.cleartext.data;
      if (!del && cur && kind != "resets" && kind != "wbans" && (U === undefined || cur.digest !== U)) { // конфликт: нет базы — сервер; есть — новее
        const incomingWins = U === undefined || (rec.modified ?? Date.now() / 1000) >= (kind == "pref" || kind == "ui" ? snap().ptime?.[id] ?? 0 : await mtime(cur.file));
        if (kind == "note") await (incomingWins ? trashText(cur.data.name, cur.data.text) : trashText(data.name, data.text));
        if (!incomingWins) continue;
      }
      if (kind == "note") {
        if (del) { const name = names.get(id); try { await mdm.removeSheet(name); } catch { await mdm.trashSheet(name); } } else {
          const name = names.get(id) ?? mdm.cleanName(data.name);
          if (name) await mdm.writeRaw(name, String(data.text));
        }
        notesChanged = true;
      } else if (kind == "boards") {
        if (cur) await st.writeText("notes/boards.prev.json", cur.data.text);
        await st.writeText("notes/boards.json", String(data.text));
        notesChanged = true;
      } else if (kind == "pref") prefOps.push([id.slice(5), data]);
      else if (kind == "ui") uiOp = data;
      else if (kind == "wfav") { if (del) wall.rm.push(cur.data); else { await fetchFav(data); wall.add.push(data); } wall.ids.push(id); }
      else if (kind == "wbans") { wall.bans.push(...data.bans.filter(x => typeof x == "string" && x)); wall.ids.push(id); }
      else if (kind == "journal") del ? jr.remove.push(id.slice(7)) : jr.upsert.push(data);
      else if (kind == "resets") jr.resets.push(...data.resets);
      else if (kind == "settings") settings = data;
      else if (kind == "daily") daily = data;
      else if (kind == "day") del ? await IOUtils.remove(st.path(E.dayFile(id.slice(9))), { ignoreAbsent: true }) : await st.writeJSON(E.dayFile(id.slice(9)), data);
    } catch (e) { console.error(`Luminoctis sync: record ${rec.id} was not applied:`, e); failed.push(rec.id); }
    if (prefOps.length || uiOp) failed.push(...await applyPrefs(prefOps, uiOp));
    let wallChanged = false;
    if (wall.add.length || wall.rm.length || wall.bans.length) try { await writeWall(wall); wallChanged = true; } catch (e) { console.error("Luminoctis sync: wallpapers were not applied:", e); failed.push(...wall.ids); }
    if (jr.upsert.length || jr.remove.length || jr.resets.length || settings || daily) await E.applySync({ ...jr, settings, daily });
    const { items: after, heldPrefs } = await collect(only); // что получилось: совпало с пришедшим — это теперь база и выгружать не надо
    for (const rec of incoming) {
      if (failed.includes(rec.id)) continue;
      const cur = after.get(rec.id) ?? heldPrefs.get(rec.id), del = !!rec.deleted || !rec.cleartext?.data;
      // раскладку применили как смогли: наше состояние — теперь база (расширения только этого компьютера не гоняем обратно, иначе компьютеры бесконечно пересылали бы раскладку)
      if (rec.id == UI_ID && uiOp && cur) { up[UI_ID] = cur.digest; engine._modified?.delete(UI_ID); continue; }
      if (del ? !cur : cur?.digest === digest(kindOf(rec.id), rec.cleartext.data)) {
        cur ? (up[rec.id] = cur.digest) : delete up[rec.id];
        engine._modified?.delete(rec.id);
      }
    }
    save();
    if (notesChanged) Services.obs.notifyObservers(null, mdm.CHANGED, ""); // открытые Home перечитают листы
    if (wallChanged) Services.obs.notifyObservers(null, TOPIC_WALL_CHANGED, ""); // и избранное/баны обоев
  } finally { applying--; }
  return failed;
}

// Первая загрузка с сервера прошла (после _processIncoming): на сервере есть листы — нетронутые стартовые листы этого компьютера убираем (пустой — стираем,
// с подсказкой — в Корзину), иначе они уехали бы на все компьютеры; листов нет — выгружаются как обычно. Тут же снимается hold и дослывается то, что он держал.
export async function firstLoadDone(eng = engine) {
  const sn = snap();
  const wasHeld = sn.held, firstPrefs = on("settings") && !sn.prefsReady;
  if (!wasHeld && !firstPrefs) return;
  sn.held = false;
  if (on("settings")) sn.prefsReady = true; // дальше свои настройки выгружаются как обычные (всё серверное уже применено, у него база)
  cache = null;
  if (wasHeld && serverNotes) {
    const mdm = md(), { items } = await collect(), up = uploaded();
    for (const it of [...items.values()].filter(i => i.kind == "note" && up[i.id] === undefined && trivial(i.data.name, i.data.text))) {
      try { await mdm.removeSheet(it.data.name); } catch (e) { console.warn("Luminoctis sync: seed sheet not removed:", e); }
    }
    Services.obs.notifyObservers(null, mdm.CHANGED, "");
  }
  serverNotes = false;
  save();
  cache = null;
  eng?._modified?.insert(diff(await fresh()));
}

// ---------- кэш выгрузки ----------
// getChangedIDs/getAllIDs собирают всё один раз; createRecord берёт из этой сборки (иначе на каждую запись — чтение всех файлов), markUploaded пишет в снимок то, что ушло
let cache = null, cacheAt = 0;
const sent = new Map();
async function fresh() { cache = await collect(); cacheAt = Date.now(); return cache; }
const cached = async () => (cache && Date.now() - cacheAt < 60000 ? cache : fresh());
function markUploaded(ids) {
  const up = uploaded();
  for (const id of ids) {
    const d = sent.has(id) ? sent.get(id) : cache?.items.get(id)?.digest;
    d ? (up[id] = d) : delete up[id];
    sent.delete(id);
  }
  save();
}

// ---------- движок Sync ----------
let engine = null, starting = null;
function defineEngine() {
  const { Store, SyncEngine, Tracker } = ChromeUtils.importESModule("resource://services-sync/engines.sys.mjs");
  const { CryptoWrapper } = ChromeUtils.importESModule("resource://services-sync/record.sys.mjs");
  const { SCORE_INCREMENT_XLARGE } = ChromeUtils.importESModule("resource://services-sync/constants.sys.mjs");

  class LumiRecord extends CryptoWrapper { _logName = "Sync.Record.Luminoctis"; }
  LumiRecord.prototype.type = "luminoctis";

  class LumiStore extends Store {
    async getAllIDs() { return Object.fromEntries([...(await fresh()).items.keys()].map(id => [id, true])); }
    async itemExists(id) { return (await cached()).items.has(id); }
    async createRecord(id, collection) {
      const rec = new LumiRecord(collection, id), it = (await cached()).items.get(id);
      if (!it) { rec.deleted = true; sent.set(id, null); return rec; }
      rec.cleartext = { id, kind: it.kind, data: it.data };
      sent.set(id, it.digest);
      return rec;
    }
    async applyIncomingBatch(records) { return applyBatch(this.engine, records); }
    async wipe() {} // данные пользователя движок не стирает (как у Zen)
    async changeItemID() {}
  }

  class LumiTracker extends Tracker {
    _ignoreAll = false;
    get ignoreAll() { return this._ignoreAll; }
    set ignoreAll(v) { this._ignoreAll = v; }
    #timer = null;
    #off = null;
    #ui = () => { if (!applying && on("settings")) { touch(UI_ID); this.poke(); } };
    #cui = { onWidgetAdded: this.#ui, onWidgetRemoved: this.#ui, onWidgetMoved: this.#ui };
    onStart() {
      for (const t of [md().SAVED, md().CHANGED, TOPIC_DAY, TOPIC_WALL]) Services.obs.addObserver(this, t);
      this.#off = E.subscribe(kind => { if (kind == "journal" || kind == "settings" || kind == "daily") this.poke(); });
      try { cui().addListener(this.#cui); } catch (e) { console.warn("Luminoctis sync:", e); }
    }
    onStop() {
      for (const t of [md().SAVED, md().CHANGED, TOPIC_DAY, TOPIC_WALL]) Services.obs.removeObserver(this, t);
      try { cui().removeListener(this.#cui); } catch {}
      this.#off?.();
      clearTimeout(this.#timer);
    }
    observe() { this.poke(); }
    // изменения копятся 1,5 с, потом сверяем с снимком; расходится — просим Sync синхронизироваться скоро, а не через 10 минут
    poke() {
      if (applying || this._ignoreAll) return;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(async () => {
        try { const ids = Object.keys(diff(await fresh())); if (ids.length) { this.score += SCORE_INCREMENT_XLARGE; planEditSync(ids); } } catch (e) { console.error("Luminoctis sync:", e); }
      }, 1500);
    }
  }

  return class LumiSyncEngine extends SyncEngine {
    constructor(service) { super("Luminoctis", service); }
    get _storeObj() { return LumiStore; }
    get _trackerObj() { return LumiTracker; }
    get _recordObj() { return LumiRecord; }
    get version() { return 1; }
    get syncPriority() { return 9; }
    get allowSkippedRecord() { return true; }
    async getChangedIDs() { snap(); return diff(await fresh()); }
    // чужую запись применяет applyBatch сам (с базой и конфликтами); то, что осталось нашим, выгрузится в этой же синхронизации
    async _reconcile() { return true; }
    async _processIncoming() { await super._processIncoming(); await firstLoadDone(this); }
    async trackRemainingChanges() {} // всё, что не доехало, вернётся разницей со снимком
    async _onRecordsWritten(ok) { markUploaded(ok); }
    async _syncFinish() {
      await super._syncFinish();
      Services.prefs.setStringPref("luminoctis.sync.last", String(Date.now()));
    }
  };
}

// Зарегистрировать движок в Weave (идемпотентно; ждёт готовности Sync). Возвращает движок.
export function start() {
  return (starting ??= (async () => {
    const t = Date.now();
    log("engine: start, waiting for Sync");
    try { Cc["@mozilla.org/weave/service;1"].getService(Ci.nsISupports).wrappedJSObject.ensureLoaded(); } catch {} // как это делает сам Firefox (через 10 с после старта) — только раньше
    const { Service } = ChromeUtils.importESModule("resource://services-sync/service.sys.mjs");
    await Service.promiseInitialized;
    Services.prefs.getDefaultBranch("services.sync.engine.").setBoolPref("luminoctis", true);
    if (!Service.engineManager.get("luminoctis")) await Service.engineManager.register(defineEngine());
    engine = Service.engineManager.get("luminoctis");
    snap();
    if (on("settings") && !snap().prefsReady && !snap().prefsBackup) { // до первой синхронизации настроек — копия
      try { await backupPrefs(); snap().prefsBackup = true; save(); } catch (e) { console.warn("Luminoctis sync: prefs backup failed:", e); }
    }
    // нет снимка/сменилась папка/настройки ещё не загружались: всё скачать заново и слить (иначе чужая папка или давно прошедшая выгрузка затёрла бы сервер)
    if (needReset || (on("settings") && !snap().prefsReady)) { needReset = false; await engine.resetClient(); }
    engine.startTracking();
    log(`engine: registered in ${Date.now() - t} ms`);
    return engine;
  })().catch(e => { starting = null; log(`engine: failed to start: ${errMsg(e)}`); console.error("Luminoctis sync: engine failed to start:", e); throw e; }));
}
export const getEngine = () => engine;

// изменились папка данных или выключатели — снимок и серверное состояние сверяются заново: данные сливаются, а не затираются
async function rebase(groups) {
  if (!snapFile) return;
  const up = uploaded();
  if (!groups) { snapFile.data.dir = store().dir(); snapFile.data.held = true; snapFile.data.prefsReady = false; for (const id of Object.keys(up)) delete up[id]; } else for (const id of Object.keys(up)) if (groups.some(p => id.startsWith(p))) delete up[id];
  if (groups?.includes("pref:")) snapFile.data.prefsReady = false;
  save();
  cache = null;
  try { await engine?.resetClient(); engine?._tracker.poke?.(); } catch (e) { console.error("Luminoctis sync:", e); }
}
Services.prefs.addObserver("luminoctis.home.dir", () => rebase());
for (const g of ["settings", "notes", "time"]) Services.prefs.addObserver("luminoctis.sync." + g, () => { if (on(g)) { snap(); rebase(PREFIX[g]); } });
// правка настройки из списка у нас: запомнить время (для конфликта) и попросить Sync синхронизироваться скоро; применение чужого (applying) правкой не считается
const onPrefEdit = (s, t, name) => {
  if (applying || !syncable(name) || !on("settings")) return;
  if (!snapFile && !Services.prefs.getStringPref("services.sync.username", "")) return; // без аккаунта Sync снимок не заводим
  touch("pref:" + name);
  engine?._tracker?.poke?.();
};
Services.prefs.addObserver("luminoctis.", onPrefEdit);
for (const n of OTHER_SYNCED) Services.prefs.addObserver(n, onPrefEdit);

// ---------- запуск и выход ----------
export const hooks = { signedIn: () => !!Services.prefs.getStringPref("services.sync.username", "") }; // подмена — только в проверках
const signedIn = () => hooks.signedIn();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const weave = () => ChromeUtils.importESModule("resource://services-sync/service.sys.mjs").Service;
async function idle(Service, ms) { for (let i = 0; i < ms / 100 && Service.locked; i++) await sleep(100); } // идущую синхронизацию (родную, логин) ждём, но не бесконечно

hooks.logKeep = 100; // строк в журнале
hooks.retry = { every: 2000, total: 30000 }; // повторы на старте, пока сеть/DNS не готовы; в проверках подменяется
hooks.editMs = 1500; // правка → своя синхронизация через столько после того, как трекер увидел разницу (всего ~3 с после правки)
let launch = false, errCount = 0, lastSyncStart = 0, editAt = 0, editTimer = 0, lastEditLog = 0; // launch: идёт запуск (индикатор горит до первой удачной синхронизации или до отказа)

// Правка → выгрузка за секунды. Родной Sync сам стартует по баллам трекера (~1,6 с после правки; замер), но только если вход уже удался (Status.login) и счёт больше порога:
// у одного компьютера порог 1000 — наших 301 не хватает, и после сбоя входа правки ждали расписания. Поэтому через hooks.editMs проверяем: родная синхронизация после правки не началась — запускаем свою.
function planEditSync(ids) {
  if (!signedIn()) return;
  editAt = Date.now();
  if (editAt - lastEditLog > 10000) { lastEditLog = editAt; log(`edit: changed ${ids5(ids)}, sync planned`); }
  clearTimeout(editTimer);
  editTimer = setTimeout(() => editSync().catch(e => log(`edit sync: error ${errMsg(e)}`)), hooks.editMs);
}
async function editSync() {
  if (!signedIn() || launch) return; // на запуске своя очередь повторов
  const Service = weave();
  await idle(Service, 60000);
  if (lastSyncStart >= editAt) { log("edit sync: a sync already started after the edit, skipping"); return; }
  const reason = Service._checkSync();
  if (reason) { log(`edit sync: unavailable (${reason})`); return; }
  log("edit sync: start");
  await Service.sync({ why: "lumi-edit" }); // не luminoctis*: индикатор «Синхронизация…» на каждую правку не нужен
}

const wantSync = () => signedIn() && (on("settings") || on("notes") || on("time")) && Services.prefs.getBoolPref("services.sync.engine.luminoctis", true);
function beginLaunch() { if (!launch) { launch = true; setState("busy"); } }
function endLaunch(state) { if (launch) { launch = false; setState(state); } }

// Запуск: сразу после регистрации движка. Идущая синхронизация не дублируется: её дожидаемся, и если она уже прошла с нашим движком (luminoctis.sync.last новее t0) — своей не делаем.
// -> "no-account" | "native" (родная уже прошла) | "disabled" (Sync выключен/не настроен — повторять нечего) | "unavailable" (офлайн, backoff — стоит повторить) | "error" (вход/синхронизация упали) | "synced"
export async function startupSync(t0 = Date.now()) {
  if (!signedIn()) return "no-account";
  const Service = weave();
  await idle(Service, 60000);
  if (+Services.prefs.getStringPref("luminoctis.sync.last", "0") >= t0) return "native";
  const reason = Service._checkSync();
  if (reason) {
    log(`startup: sync unavailable (${reason})`);
    const { kSyncWeaveDisabled, kSyncNotConfigured, kSyncMasterPasswordLocked } = ChromeUtils.importESModule("resource://services-sync/constants.sys.mjs");
    return [kSyncWeaveDisabled, kSyncNotConfigured, kSyncMasterPasswordLocked].includes(reason) ? "disabled" : "unavailable";
  }
  const e0 = errCount;
  await Service.sync({ why: "luminoctis-startup" }).catch(e => { errCount++; log(`startup: sync threw ${errMsg(e)}`); });
  return errCount != e0 ? "error" : "synced";
}
// Запуск с повторами: сеть/DNS на старте часто ещё не готовы (NS_ERROR_UNKNOWN_HOST → error.login.failed), родное расписание повторит только через минуты.
// Повторяем каждые hooks.retry.every мс до hooks.retry.total мс, потом тихо сдаёмся. Индикатор горит всё это время (между повторами тоже).
export async function startupRun() {
  if (!wantSync()) { endLaunch(""); return "no-account"; }
  beginLaunch();
  const t0 = Date.now(), { every, total } = hooks.retry;
  let res = "error", n = 0;
  log("startup: begin");
  try {
    for (;;) {
      res = await startupSync(t0).catch(e => { log(`startup: error ${errMsg(e)}`); return "error"; });
      log(`startup: attempt ${++n}: ${res}`);
      if (res != "error" && res != "unavailable") break;
      if (Date.now() - t0 + every > total) { log(`startup: gave up after ${Math.round((Date.now() - t0) / 1000)} s`); break; }
      log(`startup: retry in ${every / 1000} s`);
      await sleep(every);
    }
  } finally { endLaunch(res == "error" ? "error" : ""); }
  return res;
}
let booted = false;
hooks.resetBoot = () => { booted = false; };
async function boot() {
  await start();
  if (!booted) { booted = true; await startupRun(); }
}

// Выход: окна прячем сразу (для человека Zen закрылся), а синхронизируемся в фоне не дольше QUIT_MS. Выход не отменяем, а ждём в самом наблюдателе (spinEventLoopUntil): запрос остаётся тем же,
// флаги (перезапуск, обновление Zen, «Обновить» мода) и родной диалог «закрыть N вкладок?» сохраняются; он уже мог отменить выход — тогда ничего не делаем.
// Пока процесс дотягивает синхронизацию, его remote-сервер жив: повторный запуск Zen (ярлык, ссылка) приходит сюда как командная строка. Тогда ждать нечего: окна показываем обратно
// и выход отменяем (иначе команда открыла бы окно в умирающем процессе или упёрлась в скрытое окно) — Zen просто «открылся» с теми же вкладками, а синхронизация доходит уже без спешки.
const QUIT_MS = 10000;
let quitBusy = false, relaunched = false, granted = false, wake = null, hidden = [];
const driveModule = () => ChromeUtils.importESModule(new URL("lumi-drive.sys.mjs", import.meta.url).href);
const baseWin = win => win.docShell.treeOwner.QueryInterface(Ci.nsIBaseWindow);
function hideWindows() {
  hidden = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) { // только окна браузера: у остальных (dummy.xhtml расширений) показ сделал бы пустое окно
    if (isLittleWindow(win)) continue; // Little Zen мод не трогает
    try { baseWin(win).visibility = false; hidden.push(win); } catch {} // getter visibility всегда true (AppWindow), по нему не судим
  }
}
function showWindows() {
  for (const win of hidden) { try { if (!win.closed) baseWin(win).visibility = true; } catch {} }
  try { hidden.at(-1)?.focus(); } catch {}
  hidden = [];
}
hooks.hiddenCount = () => hidden.filter(w => !w.closed).length; // для проверок
hooks.showWindows = showWindows;
// Принудительный сбор сессии. Движок «Spaces» Zen видит изменения вкладок/папок/пространств только после сбора сессии (SessionSaver.runDelayed — не чаще раза в 15 с; потом zen-sidebar-data-collected),
// и к выходу последние правки (закрытая вкладка, новая папка) ещё не собраны: «выгружать нечего», другой компьютер получает старое. SessionSaver.run() собирает сразу и синхронно
// (getCurrentState всех окон → ZenSessionStore.saveState → zen-sidebar-data-collected → трекер Spaces считает разницу со снимком выгрузки, tombstone'ы закрытых вкладок появляются в computeChangedIDs).
// Перед сбором TabStateFlusher.flushWindow: содержимое присылает адрес/историю вкладки с задержкой, и только что открытая вкладка без этого собралась бы без адреса (Spaces такую не выгружает).
// Закрытие последнего окна ("lastwindow"): quit-application-requested приходит, когда окна уже нет, а Zen ещё не собрал его вкладки (сбрасывает их состояние ~десятки мс и сам зовёт ZenSessionStore.saveState).
// run() в этот момент ничего не соберёт (в состоянии нет ни одного окна), поэтому ждём то собственное сохранение закрытого окна (до 2 с), и только если оно не пришло — run().
hooks.liveWindows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(w => !w.closed);
const nextCollection = ms => new Promise(res => {
  const o = { observe: () => end(true) }, t = setTimeout(() => end(false), ms);
  const end = v => { clearTimeout(t); Services.obs.removeObserver(o, "zen-sidebar-data-collected"); res(v); };
  Services.obs.addObserver(o, "zen-sidebar-data-collected");
});
async function collectSession() {
  try {
    const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
    const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
    const wins = hooks.liveWindows();
    if (!wins.length && await nextCollection(2000)) return true;
    await Promise.race([Promise.all(wins.map(w => Promise.resolve(TabStateFlusher.flushWindow(w)).catch(() => {}))), sleep(2000)]); // зависший процесс вкладки выход не держит
    Promise.resolve(SessionSaver.run()).catch(e => log(`quit: session write failed ${errMsg(e)}`)); // запись файла сессии — как при обычном выходе, ждать её не нужно
    return true;
  } catch (e) { log(`quit: session collection failed ${errMsg(e)}`); return false; }
}
async function quitSync(Service, reopened) {
  const reason = Service._checkSync();
  if (reason) { log(`quit: not syncing (${reason}), leaving`); return; } // нет аккаунта в Sync, офлайн, пауза: выходим сразу
  const { SCORE_INCREMENT_XLARGE } = ChromeUtils.importESModule("resource://services-sync/constants.sys.mjs");
  const enabled = () => Service.engineManager.getEnabled();
  // выгружать есть что: свои записи, вкладки/папки Spaces (разница со снимком выгрузки — после сбора сессии), либо у другого движка заметное изменение (закладки: XLARGE; история и вкладки копятся мелкими шагами и выход не держат)
  const mine = async () => (engine.enabled ? Object.keys(await engine.getChangedIDs()) : []);
  const spaces = async () => { const e = enabled().find(e => e.name == "spaces"); return e ? Object.keys(await e.getChangedIDs()) : []; };
  const others = () => enabled().filter(e => e !== engine && e.name != "spaces" && e.score >= SCORE_INCREMENT_XLARGE);
  const dirty = async () => (await mine()).length > 0 || (await spaces()).length > 0 || others().length > 0;
  const state = async () => `luminoctis ${ids5(await mine())}; spaces ${ids5(await spaces())}; other engines: ${others().map(e => e.name).join(", ") || "none"}; normal tabs sync ${Services.prefs.getBoolPref("zen.spaces-sync.normal-tabs", false)}`;
  let stop = false, outcome = "";
  const e0 = errCount;
  try {
    await Promise.race([(async () => {
      await idle(Service, QUIT_MS); // идущую синхронизацию (она может применять чужое) дожидаемся до сбора
      if (stop) return;
      const collected = await collectSession();
      if (!(await dirty())) { outcome = "clean"; log(`quit: nothing to upload (session collected ${collected}; ${await state()}), leaving`); return; }
      log(`quit: to upload ${await state()}`);
      const t = Date.now();
      log("quit: sync start");
      await Service.sync({ why: "luminoctis-quit" });
      outcome = errCount != e0 ? "error" : "finished";
      log(`quit: sync ${outcome == "error" ? "reported an error" : "finished"} in ${Date.now() - t} ms; left: ${await state()}`);
    })(), sleep(QUIT_MS).then(() => { outcome ||= "timeout"; }), reopened]);
  } finally { stop = true; }
  if (outcome == "timeout") log(`quit: timeout ${QUIT_MS / 1000} s, leaving (the rest goes at the next launch)`);
}
// Общее для обычного выхода и для выходов самого мода: окна скрыты, сессия собрана, решение «есть что выгружать», ≤10 с, всё в журнал. Не бросает.
// Страница с beforeunload («Покинуть сайт?») покажет вопрос уже при выходе: за скрытым окном его не видно и выход «висит». Тогда окна не прячем и синхронизацию не ждём (догонит при следующем запуске).
const hasBeforeUnload = () => { for (const win of Services.wm.getEnumerator("navigator:browser")) { try { if (win.gBrowser.browsers.some(b => b.hasBeforeUnload)) return true; } catch {} } return false; };
const beginQuitSync = async (drive = null, useMozilla = true) => {
  quitBusy = true; relaunched = false; granted = false;
  if (hasBeforeUnload()) { log("quit: a page has beforeunload, not hiding windows or syncing"); return flushLog(); }
  hideWindows();
  const reopened = new Promise(resolve => { wake = resolve; });
  try {
    const mozilla = useMozilla && quitSync(weave(), reopened).catch(e => {
      console.error("Luminoctis sync (quit):", e);
      log(`quit: error ${errMsg(e)}`);
    });
    await Promise.race([Promise.all([mozilla, drive?.prepareQuit()]), reopened]);
    if (relaunched) log("quit: Zen was launched again, windows shown, quit cancelled");
    await flushLog();
  } finally {
    wake = null;
  }
};
// «Обновить»/«Перезапустить» мода выходят прямым Services.startup.quit (quit-application-requested он не шлёт): перед ним зовут это.
// Нет аккаунта, нет движка, офлайн или ошибка — возврат сразу (quitSync сам выходит, если синхронизировать нечего). Окна остаются скрытыми, пока идёт выход; выход не состоялся — через 3 с покажутся.
export async function syncBeforeQuit(why = "mod") {
  try {
    if (!signedIn() || !engine || quitBusy) return false;
    log(`quit requested (${why})`);
    await beginQuitSync();
    quitBusy = false;
    setTimeout(() => { if (!granted) showWindows(); }, 3000);
    return true;
  } catch (e) { quitBusy = false; console.error("Luminoctis sync (quit):", e); return false; }
}
const quitObserver = {
  observe(subject, topic, data) {
    let flag;
    try { flag = subject.QueryInterface(Ci.nsISupportsPRBool); if (flag.data) { if (signedIn()) log("quit requested: already cancelled by another handler, skipping"); return; } } catch {} // другой обработчик (диалог закрытия вкладок) уже отменил выход
    const drive = driveModule();
    const useMozilla = signedIn() && !!engine;
    if (!useMozilla && !drive.getStatus().connected) return;
    if (quitBusy) { log("quit requested again while waiting, ignored"); return; } // повторный запрос на выход во время ожидания не держим
    log(`quit requested (${data || "plain"})`);
    let done = false;
    beginQuitSync(drive, useMozilla).catch(console.error).finally(() => { done = true; });
    Services.tm.spinEventLoopUntil("lumi-sync-quit", () => done);
    quitBusy = false;
    if (relaunched) {
      drive.cancelQuit();
      if (flag) flag.data = true;
    } else setTimeout(() => {
      if (!granted && !quitBusy) {
        drive.cancelQuit();
        showWindows();
      }
    }, 3000);
  },
};
// quit-application-requested шлют Ctrl+Q, меню, перезапуск (данные "restart") и закрытие последнего окна ("lastwindow"); прямой Services.startup.quit (обновление мода) его не шлёт — там syncBeforeQuit()
Services.obs.addObserver(quitObserver, "quit-application-requested");
Services.obs.addObserver({ observe: () => (granted = true) }, "quit-application-granted");
// Обычный запуск возвращает прежнее окно. Ссылки и явные команды оставляем Zen.
const cmdHandler = {
  classID: Components.ID("{6f1d3c1e-7a56-4b0e-9c42-5d0b1e8c7a31}"),
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler", "nsIFactory"]),
  helpInfo: "",
  handle(cmdLine) {
    if (cmdLine.state == Ci.nsICommandLine.STATE_INITIAL_LAUNCH || !quitBusy) return;
    relaunched = true;
    if (!cmdLine.length && hooks.hiddenCount()) cmdLine.preventDefault = true;
    showWindows();
    wake?.();
  },
  createInstance(iid) { return this.QueryInterface(iid); },
};
try {
  Components.manager.QueryInterface(Ci.nsIComponentRegistrar).registerFactory(cmdHandler.classID, "Luminoctis sync", "@luminoctis.dev/sync-cmdline;1", cmdHandler);
  Services.catMan.addCategoryEntry("command-line-handler", "a-luminoctis-sync", "@luminoctis.dev/sync-cmdline;1", false, true);
} catch (e) { console.warn("Luminoctis sync: command-line handler not registered:", e); }

// Видимое состояние для окон (индикатор «Синхронизация…» на Home и точка на «L» рейки, строка в настройках): pref luminoctis.sync.state = "" | "busy" | "error".
// Пишется только в default-ветку — наблюдатели prefs срабатывают, а в prefs.js ничего не попадает и после сбоя ничего не залипает. Показываем синхронизацию после запуска (первую за сеанс)
// и нашу (why luminoctis*: «Синхронизировать сейчас», запуск, выход); частые фоновые от самого Sync человеку не нужны. Ошибка — индикатор тихо гаснет, в настройках «Не удалось синхронизировать».
const STATE = "luminoctis.sync.state", stateBranch = Services.prefs.getDefaultBranch("");
stateBranch.setStringPref(STATE, "");
let seenFirst = false, shownRun = false, stateTimer = 0;
const setState = v => { clearTimeout(stateTimer); if (v == "busy") stateTimer = setTimeout(() => { launch = false; setState(""); }, 180000); stateBranch.setStringPref(STATE, v); }; // 3 мин без finish/error (события потерялись) — гасим
// Пока идёт запуск (launch), события отдельных попыток индикатор не меняют: он горит до первой удачной синхронизации или до отказа (startupRun).
const syncEvents = {
  observe(subject, topic, data) {
    if (topic == "weave:service:login:error") { errCount++; log("sync: login error"); return; }
    if (topic.startsWith("weave:engine:sync:")) { // по движкам: сколько записей ушло на сервер и применено у нас (нули не пишем)
      const c = subject?.wrappedJSObject ?? subject ?? {};
      if (topic.endsWith(":uploaded") && (c.sent || c.failed)) log(`engine ${data}: uploaded ${c.sent || 0}${c.failed ? `, failed ${c.failed}` : ""}`);
      else if (topic.endsWith(":applied") && (c.applied || c.failed || c.reconciled)) log(`engine ${data}: applied ${c.applied || 0}${c.failed ? `, failed ${c.failed}` : ""}${c.reconciled ? `, reconciled ${c.reconciled}` : ""}`);
      return;
    }
    const kind = topic.slice(topic.lastIndexOf(":") + 1); // start | finish | error
    let why = "";
    try { why = JSON.parse(data)?.why ?? ""; } catch {}
    if (kind == "error") errCount++;
    if (kind == "start") lastSyncStart = Date.now();
    log(`sync ${kind}${why ? ` (${why})` : ""}`);
    if (kind == "start") {
      shownRun = !seenFirst || /^luminoctis/.test(why);
      seenFirst = true;
      if (shownRun && !launch) setState("busy");
    } else if (shownRun) { shownRun = false; if (!launch) setState(kind == "error" ? "error" : ""); }
  },
};
for (const topic of ["weave:service:sync:start", "weave:service:sync:finish", "weave:service:sync:error", "weave:service:login:error", "weave:engine:sync:uploaded", "weave:engine:sync:applied"]) Services.obs.addObserver(syncEvents, topic);

// Старт: вошёл в аккаунт — Sync грузим и движок регистрируем сразу, синхронизация следом, индикатор горит с этой секунды; нет — когда Sync загрузится сам (weave:service:ready; вход позже, в этой же сессии).
function init() {
  let wx = null;
  try { wx = Cc["@mozilla.org/weave/service;1"].getService(Ci.nsISupports).wrappedJSObject; } catch {}
  if (signedIn()) { let nav = false; try { nav = cui().areas.includes("nav-bar"); } catch {} log(`module loaded: signed in, sync of settings ${on("settings")}, notes ${on("notes")}, time ${on("time")}, toolbar layout ready ${nav}, sync ready ${!!wx?.ready}`); }
  if (wantSync()) beginLaunch();
  if (signedIn() || wx?.ready) boot().catch(e => { log(`startup: failed: ${errMsg(e)}`); endLaunch("error"); });
}
hooks.init = init;
Services.obs.addObserver({ observe: () => boot().catch(() => {}) }, "weave:service:ready");
init();

// «Синхронизировать сейчас» из настроек
export async function syncNow() {
  await start();
  const { Service } = ChromeUtils.importESModule("resource://services-sync/service.sys.mjs");
  await Service.sync({ why: "luminoctis" });
}
