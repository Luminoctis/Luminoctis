// LumiTime: ежедневные задачи («Каждый день») — чистая логика без диска и без браузера (проверка: dev/check-time-daily.mjs).
// Файл данных time/daily.json: { version:1, tasks:[{ id, name, created: "гггг-мм-дд", icon?: "id значка" }], marks:{ "гггг-мм-дд": { id: 1 (сделал) | 0 (не сделал) } } }.
// Нет отметки = не отмечено. Даты — местные (граница дня как у остального LumiTime — местная полночь).
const ICON_RE = /^[a-z0-9-]{1,24}$/; // id значка из набора home/time-icons.mjs; неизвестный id страница просто не рисует
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const dailyDate = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export function shiftDate(date, days) {
  const v = new Date(`${date}T00:00:00Z`);
  v.setUTCDate(v.getUTCDate() + days);
  return v.toISOString().slice(0, 10);
}
// Дни (пресеты дня): presets:[{id,name}] — всегда хотя бы один; picks:{ дата: id пресета } — выбор дня; tasks[].days:[id пресетов] — к каким дням задача относится (нет поля = ко всем).
// Нет выбора на дату = все задачи (старые дни); пресет один = он и выбран. Файл без этих полей (старый) читается как один день «День» и «все задачи».
export const DEFAULT_DAY = { id: "day", name: "День" }; // имя показывает страница через t()
export const emptyDaily = () => ({ version: 1, tasks: [], marks: {}, presets: [{ ...DEFAULT_DAY }], picks: {} });

// содержимое файла → модель. Нет файла (null) — пусто; не тот формат — бросает (вызывающий не пишет поверх такого файла).
// shortcut: задачи/отметки с неверными полями молча отбрасываются и пропадут при следующей записи; пока формат пишем только мы — достаточно
export function normDaily(raw) {
  if (raw == null) return emptyDaily();
  if (typeof raw != "object" || !Array.isArray(raw.tasks) || (raw.marks != null && typeof raw.marks != "object")) throw new Error("неизвестный формат"); // l10n-skip: показывается через t() в движке
  const tasks = [], ids = new Set();
  for (const t of raw.tasks) {
    const name = typeof t?.name == "string" ? t.name.trim().slice(0, 200) : "";
    if (!name || typeof t.id != "string" || !t.id || ids.has(t.id) || !DATE_RE.test(t.created)) continue;
    ids.add(t.id);
    tasks.push({ id: t.id, name, created: t.created, ...(typeof t.icon == "string" && ICON_RE.test(t.icon) ? { icon: t.icon } : {}), ...(Array.isArray(t.days) ? { days: t.days } : {}) }); // старые данные без значка/дней — как есть; порядок = порядок в файле
  }
  const presets = [], pids = new Set();
  for (const p of Array.isArray(raw.presets) ? raw.presets : []) {
    const name = typeof p?.name == "string" ? p.name.trim().slice(0, 60) : "";
    if (name && typeof p.id == "string" && p.id && !pids.has(p.id)) { pids.add(p.id); presets.push({ id: p.id, name }); }
  }
  if (!presets.length) { presets.push({ ...DEFAULT_DAY }); pids.add(DEFAULT_DAY.id); }
  for (const t of tasks) if (t.days) t.days = [...new Set(t.days.filter(id => pids.has(id)))];
  const picks = {};
  for (const [date, id] of Object.entries(raw.picks && typeof raw.picks == "object" ? raw.picks : {})) if (DATE_RE.test(date) && pids.has(id)) picks[date] = id;
  const marks = {};
  for (const [date, m] of Object.entries(raw.marks ?? {})) {
    if (!DATE_RE.test(date) || !m || typeof m != "object") continue;
    for (const [id, v] of Object.entries(m)) if (ids.has(id) && (v === 1 || v === 0)) (marks[date] ??= {})[id] = v;
  }
  return { version: 1, tasks, marks, presets, picks };
}

// ---- дни (пресеты дня): чистые изменения, новая модель или null ----
const nameOf = n => String(n ?? "").trim().slice(0, 60);
export const addPreset = (daily, id, name) => (nameOf(name) && id && !daily.presets.some(p => p.id == id) ? { ...daily, presets: [...daily.presets, { id, name: nameOf(name) }] } : null);
export const renamePreset = (daily, id, name) => (nameOf(name) && daily.presets.some(p => p.id == id) ? { ...daily, presets: daily.presets.map(p => (p.id == id ? { ...p, name: nameOf(name) } : p)) } : null);
// последний день не удаляется; из задач и выборов он пропадает (дни без выбора — «все задачи»)
export function removePreset(daily, id) {
  if (daily.presets.length < 2 || !daily.presets.some(p => p.id == id)) return null;
  const picks = Object.fromEntries(Object.entries(daily.picks).filter(([, v]) => v != id));
  return { ...daily, presets: daily.presets.filter(p => p.id != id), picks, tasks: daily.tasks.map(k => (k.days ? { ...k, days: k.days.filter(d => d != id) } : k)) };
}
export function movePreset(daily, id, index) {
  const from = daily.presets.findIndex(p => p.id == id);
  if (from < 0 || !Number.isInteger(index)) return null;
  const presets = [...daily.presets], [p] = presets.splice(from, 1);
  presets.splice(Math.max(0, Math.min(index, presets.length)), 0, p);
  return { ...daily, presets };
}
export const setPick = (daily, date, id) => (DATE_RE.test(date) && daily.presets.some(p => p.id == id) ? { ...daily, picks: { ...daily.picks, [date]: id } } : null);
// к каким дням относится задача: ids — список id дней; все дни или null — «ко всем» (поле days убирается: новые дни её тоже захватят)
export function setTaskDays(daily, id, ids) {
  if (!daily.tasks.some(k => k.id == id)) return null;
  const list = Array.isArray(ids) ? [...new Set(ids.filter(d => daily.presets.some(p => p.id == d)))] : null, all = !list || daily.presets.every(p => list.includes(p.id));
  return { ...daily, tasks: daily.tasks.map(k => { if (k.id != id) return k; const { days: _, ...rest } = k; return all ? rest : { ...rest, days: list }; }) };
}
// какой день выбран на дату (id) — выбор, иначе единственный день, иначе null (нет выбора = все задачи)
export const dayOf = (daily, date) => daily.picks?.[date] ?? (daily.presets?.length == 1 ? daily.presets[0].id : null);
export const taskOnDay = (daily, task, date) => { const p = dayOf(daily, date); return !p || !task.days || task.days.includes(p); };
// задача «была» в день: относится к его пресету или уже отмечена (отметка не теряется при смене дня)
export const wasOnDay = (daily, task, d) => taskOnDay(daily, task, d) || daily.marks[d]?.[task.id] !== undefined;

// порядок и значок: новая модель, неизвестная задача — null. index зажимается в 0..длина-1; icon "" или null — без значка
export function moveTask(daily, id, index) {
  const from = daily.tasks.findIndex(t => t.id == id);
  if (from < 0 || !Number.isInteger(index)) return null;
  const tasks = [...daily.tasks], [task] = tasks.splice(from, 1);
  tasks.splice(Math.max(0, Math.min(index, tasks.length)), 0, task);
  return { ...daily, tasks };
}
export function setTaskIcon(daily, id, icon) {
  if (!daily.tasks.some(t => t.id == id) || (icon && !ICON_RE.test(icon))) return null;
  return { ...daily, tasks: daily.tasks.map(t => { if (t.id != id) return t; const { icon: _, ...rest } = t; return icon ? { ...rest, icon } : rest; }) };
}

// отметка задачи за день: ставит 1 | 0, null снимает. Новая модель; даты вне created..today и неизвестная задача — null (ничего не меняется)
export function applyMark(daily, id, date, value, today) {
  const task = daily.tasks.find(t => t.id == id);
  if (!task || !DATE_RE.test(date) || date < task.created || date > today || ![1, 0, null].includes(value)) return null;
  const marks = { ...daily.marks }, day = { ...marks[date] };
  if (value === null) delete day[id]; else day[id] = value;
  if (Object.keys(day).length) marks[date] = day; else delete marks[date];
  return { ...daily, marks };
}
// следующее состояние по клику: пусто → ✓ → ✗ → пусто (календарь статистики); кнопки ✓/✗ в блоке зовут toggleMark
export const cycleMark = v => (v === 1 ? 0 : v === 0 ? null : 1);
export const toggleMark = (cur, want) => (cur === want ? null : want);

// статистика задачи на день today: { current, best, pct30, pctAll, doneAll, days }
// Только дни, где задача была (день по выбору дня, п. «дни»). Серия — подряд идущие «сделал»; сегодняшний день без отметки серию не рвёт (его ещё можно сделать), «не сделал» рвёт.
// Процент = сделал / прошедших дней от создания задачи; сегодня без отметки в знаменатель не входит. Нет дней — null.
export function dailyStats(daily, id, today) {
  const task = daily.tasks.find(t => t.id == id);
  if (!task || task.created > today) return { current: 0, best: 0, pct30: null, pctAll: null, doneAll: 0, days: 0 };
  const from30 = shiftDate(today, -29);
  let run = 0, best = 0, done = 0, days = 0, done30 = 0, days30 = 0;
  for (let d = task.created; d <= today; d = shiftDate(d, 1)) {
    if (!wasOnDay(daily, task, d)) continue; // дня-пресета без этой задачи нет ни в серии, ни в %
    const m = daily.marks[d]?.[id];
    if (m === 1) { run++; best = Math.max(best, run); } else if (!(d == today && m === undefined)) run = 0;
    if (d == today && m === undefined) continue;
    days++; done += m === 1;
    if (d >= from30) { days30++; done30 += m === 1; }
  }
  const pct = (a, b) => (b ? Math.round(a / b * 100) : null);
  return { current: run, best, pct30: pct(done30, days30), pctAll: pct(done, days), doneAll: done, days };
}
