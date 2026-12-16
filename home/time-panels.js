// LumiTime: панели «Настройки», «Статистика», «Журнал» (кнопки внизу столбца таймера, home/time.js); комментарий дня — окошко в time.js (поле — commentField).
// Открытая панель — body[lumi-time-panel=имя]: часы и доски уезжают вправо, панель выезжает слева, столбец таймера остаётся (time.css).
// Данные — у движка (js/lumi-time.sys.mjs, один на всё приложение); комментарий дня — свои файлы time/days/гггг-мм-дд.json (home/store.js).
import { JS } from "./paths.js";
import * as store from "./store.js";
import { COLORS } from "./notes-md.mjs";
import { ICONS } from "./time-icons.mjs";
import { dropdown } from "./time-dd.js";
export const E = ChromeUtils.importESModule(JS("lumi-time.sys.mjs"));
const { t, locale } = ChromeUtils.importESModule(JS("lumi-i18n.sys.mjs"));

// ---------- мелочи ----------
// h("div", { class, text, title, on: { click }, ...атрибуты/свойства }, ...дети)
export function h(tag, props = {}, ...kids) {
  const el = tag == "svg" || props.svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false || k == "svg") continue;
    if (k == "text") el.textContent = v;
    else if (k == "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k in el && !(el instanceof SVGElement) && k != "list") el[k] = v;
    else el.setAttribute(k == "class" ? "class" : k, v === true ? "" : v);
  }
  el.append(...kids.flat(Infinity).filter(k => k != null && k !== false));
  return el;
}
// как replaceChildren, но пропускает null/false и раскрывает списки
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));
export const s = (tag, attrs = {}, ...kids) => h(tag, { ...attrs, svg: true }, ...kids);
export const KIND = () => ({ Focus: t("Фокус"), Break: t("Перерыв"), "Long break": t("Длинный перерыв") });
export const MODE = () => ({ Countdown: t("Отсчёт"), Stopwatch: t("Секундомер") });
const RESULT = () => ({ Completed: t("Завершено"), Stopped: t("Остановлено") });
// тема по умолчанию «Фокус» хранится в данных по-русски — переводим только показ
export const topicName = k => (k === "Фокус" ? t("Фокус") : k); // l10n-skip
// цвет темы (настройки LumiTime → Темы): ключ палитры листов LumiNotes → hex; null — без цвета
export const topicColor = k => COLORS[E.data.settings.topicColors?.[k]] ?? null;
const COLOR_NAMES = () => ({ red: t("Красный"), orange: t("Оранжевый"), yellow: t("Жёлтый"), green: t("Зелёный"), teal: t("Бирюзовый"), blue: t("Синий"), purple: t("Фиолетовый"), pink: t("Розовый"), gray: t("Серый") });
// название темы с цветной точкой (.lt-tc::before, time.css); без цвета — просто текст, как раньше
export const topicTag = (k, tag = "span") => { const c = topicColor(k); return h(tag, c ? { class: "lt-tc", style: `--tc:${c}`, text: topicName(k) } : { text: topicName(k) }); };
// пресет по умолчанию у старых пользователей хранится как «Классика» — показываем переведённым (новый — «Classic», как есть)
// день по умолчанию хранится как «День» — переводим только показ
export const dayName = n => (n === "День" ? t("День") : n); // l10n-skip
export const presetName = n => (n === "Классика" ? t("Классика") : n); // l10n-skip
export const clockOf = ms => E.formatClock(ms);
// «1 ч 05 мин» / «12 мин»
export function hm(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000), hrs = Math.floor(m / 60);
  return hrs ? t("{0} ч {1} мин", hrs, String(m % 60).padStart(2, "0")) : t("{0} мин", m);
}
// ручка перетаскивания в начале строки: item двигается среди соседей по ходу, onDrop(from, to) вызывается один раз при отпускании
const draggable = (item, onDrop, host = item) => {
  const g = h("span", { class: "lt-grip", text: "⋮⋮", title: t("Перетащи, чтобы изменить порядок") });
  g.addEventListener("pointerdown", e => dragRow(e, item, item.parentElement, onDrop));
  item.classList.add("lt-sortable");
  host.prepend(g);
  return item;
};
const plain = v => JSON.parse(JSON.stringify(v));
const dateTitle = (date, opts = { weekday: "short", day: "numeric", month: "long" }) =>
  new Intl.DateTimeFormat(locale, opts).format(new Date(`${date}T12:00:00`));
const field = (label, ...control) => h("label", { class: "lt-field" }, h("span", { text: label }), ...control);
const select = dropdown; // свой выпадающий список мода (home/time-dd.js): (options, value, onchange)
const toggle = (label, checked, onchange, hint) => h("label", { class: "lt-toggle" },
  h("input", { type: "checkbox", checked, on: { change: e => onchange(e.target.checked) } }),
  h("span", {}, h("b", { text: label }), hint && h("small", { text: hint })));
function topicList() {
  let dl = document.getElementById("lt-topic-list");
  if (!dl) document.body.append(dl = h("datalist", { id: "lt-topic-list" }));
  dl.replaceChildren(...E.data.settings.topics.map(tp => h("option", { value: tp })));
  return "lt-topic-list";
}
// подтверждение вторым нажатием (без системных окон)
export function confirmButton(text, confirmText, action, cls = "") {
  const b = h("button", { class: cls, text, on: { click: () => {
    if (b.dataset.armed) return action();
    b.dataset.armed = "1"; b.textContent = confirmText; b.classList.add("lt-danger");
    setTimeout(() => { delete b.dataset.armed; b.textContent = text; b.classList.remove("lt-danger"); }, 3000);
  } } });
  return b;
}
// цели периода (статистика и столбец таймера): строки с полосой, процентом и темпом
export function goalsBlock(period, title) {
  const rows = E.goalRows(period);
  if (!rows) return null;
  const head = h("h4", { text: title });
  if (period == "streak" && E.summary().streak.days > 0) { // закончить серию прямо у её целей (тот же сброс, что ⏹ на плашке)
    const end = confirmButton(t("Закончить серию"), t("Закончить?"), () => { E.endStreak(); box.replaceWith(goalsBlock(period, title) || ""); }, "lt-goal-end");
    head.append(end);
  }
  const box = h("div", { class: "lt-goals" }, head, rows.map(r => h("div", { class: "lt-goal" },
    h("div", { class: "lt-goal-line" }, topicTag(r.label), h("span", { class: r.ahead ? "lt-ahead" : "lt-behind", text: `${r.percent}% · ${r.actual} / ${r.goal} · ${r.pace}` })),
    h("div", { class: "lt-goal-track", role: "progressbar", "aria-valuenow": String(Math.min(100, r.percent)) },
      h("div", { class: "lt-goal-fill", style: `width:${Math.min(100, Math.max(0, r.percent))}%${topicColor(r.label) ? `;background:${topicColor(r.label)}` : ""}` })))));
  return box;
}

// ---------- «Каждый день»: ежедневные задачи (движок: E.daily*, логика и формат — js/lumi-time-daily.sys.mjs) ----------
// значок задачи (линейный, home/time-icons.mjs); неизвестный id или «без значка» — null
// понятные названия значков (подсказка и aria-label в выборе значка); id в time-icons.mjs — служебный
const iconName = id => ({ workout: t("Тренировка"), run: t("Бег"), walk: t("Прогулка"), bike: t("Велосипед"), food: t("Еда"), water: t("Вода"), sleep: t("Сон"), sun: t("Солнце"), book: t("Книга"), study: t("Учёба"),
  code: t("Код"), music: t("Музыка"), meditate: t("Медитация"), pill: t("Лекарства"), clean: t("Уборка"), "phone-off": t("Без телефона"), journal: t("Дневник"), language: t("Языки"), heart: t("Сердце"),
  star: t("Звезда"), check: t("Галочка"), plant: t("Растение"), shower: t("Душ"), money: t("Деньги") })[id] ?? id;
export const dailyIcon = id => (ICONS[id] ? s("svg", { viewBox: "0 0 24 24", class: "lt-ico", "aria-hidden": "true" }, ICONS[id].map(d => s("path", { d }))) : null);
// всё, от чего зависит вид блока в столбце (time.js перерисовывает блок, только когда это изменилось; в том числе в полночь — меняется день)
export const dailyKey = () => JSON.stringify([E.data.daily, E.dailyToday(), E.data.dailyError, E.data.dailyWriteError, E.data.settings.dailyEnabled]);
// блок в столбце: на сегодня ✓ сделал / ✗ не сделал (повторный клик по той же кнопке снимает); задачи правятся в настройках большого LumiTime («Изменить», onEdit)
export function dailyBlock(onEdit) {
  const { daily, dailyError, dailyWriteError, settings } = E.data;
  if (!settings.dailyEnabled) return null;
  const today = E.dailyToday(), tasks = daily.tasks.filter(k => E.wasOnDay(daily, k, today)), mark = k => daily.marks[today]?.[k.id];
  const done = tasks.filter(k => mark(k) === 1).length;
  return h("div", { class: "lt-daily" },
    h("div", { class: "lt-today-head" }, h("h4", { text: t("Каждый день") + (tasks.length ? ` · ${done}/${tasks.length}` : "") }),
      !dailyError && h("button", { class: "lt-add-btn", text: t("Изменить"), title: t("Открыть настройки ежедневных задач"), on: { click: onEdit } })),
    dailyError && h("p", { class: "lt-error", text: dailyError }),
    dailyWriteError && h("p", { class: "lt-error", text: t("Не сохранилось: {0}", dailyWriteError) }),
    !tasks.length && !dailyError && (daily.tasks.length ? h("p", { class: "lt-dim lt-daily-empty", text: t("На этот день задач нет") }) : h("button", { class: "lt-link lt-daily-empty", text: t("Задач нет — добавь их в настройках"), on: { click: onEdit } })),
    tasks.map(k => {
      const m = mark(k), streak = E.dailyStatsOf(k.id).current;
      return h("div", { class: "lt-daily-row" }, dailyIcon(k.icon), h("span", { class: "lt-daily-name", text: k.name, title: k.name }),
        streak > 0 && h("small", { class: "lt-dim", text: t("{0} дн", streak), title: t("Серия дней подряд") }),
        h("button", { class: "lt-daily-yes", text: "✓", title: t("Сделал (ещё раз — снять отметку)"), "aria-label": t("Сделал"), "aria-pressed": String(m === 1),
          on: { click: () => E.dailyMark(k.id, today, E.toggleMark(m, 1)) } }),
        h("button", { class: "lt-daily-no", text: "✗", title: t("Не сделал (ещё раз — снять отметку)"), "aria-label": t("Не сделал"), "aria-pressed": String(m === 0),
          on: { click: () => E.dailyMark(k.id, today, E.toggleMark(m, 0)) } }));
    }));
}
// статистика по каждой задаче: серия, лучшая серия, % за 30 дней и за всё время (отметки по дням — под столбцами графика, dailyRows)
function dailyStatsBlock() {
  const { daily, settings } = E.data;
  if (!settings.dailyEnabled || !daily.tasks.length) return null;
  const pct = v => (v === null ? "—" : `${v}%`);
  return [h("h3", { text: t("Каждый день") }), daily.tasks.map(k => {
    const st = E.dailyStatsOf(k.id);
    return h("div", { class: "lt-daily-stat" },
      h("div", { class: "lt-daily-stat-head" }, h("b", {}, dailyIcon(k.icon), k.name), h("small", { class: "lt-dim", text: t("с {0} · сделано {1} из {2}", dateTitle(k.created, { day: "numeric", month: "long" }), st.doneAll, st.days) })),
      h("div", { class: "lt-cards" }, [[t("Серия"), t("{0} дн", st.current)], [t("Лучшая серия"), t("{0} дн", st.best)], [t("За 30 дней"), pct(st.pct30)], [t("За всё время"), pct(st.pctAll)]]
        .map(([k, v], i) => h("div", { class: `lt-card${i == 0 ? " lt-card-main" : ""}` }, h("small", { text: k }), h("b", { text: v })))));
  })];
}

// ---------- каркас панели ----------
const TITLES = () => ({ settings: t("Настройки LumiTime"), stats: t("Статистика"), journal: t("Журнал") });
let panel = null, body = null, current = null, view = null;
function ensure() {
  if (panel) return;
  panel = h("section", { id: "lumi-time-panel", role: "dialog", inert: true },
    h("header", {}, h("h2"), h("button", { class: "lt-close", title: t("Закрыть (Esc)"), text: "×", on: { click: () => closePanel() } })),
    body = h("div", { class: "lt-panel-body" }));
  document.body.append(panel);
  document.addEventListener("keydown", e => { if (e.key == "Escape" && current && !e.defaultPrevented) { e.preventDefault(); closePanel(); } });
}
export const panelName = () => current;
// «Изменить» в мини-окне открывает категорию «Каждый день» в настройках большого LumiTime.
function toSection(section) {
  if (!section) return;
  if (view?.showSection) view.showSection(section);
  else body.querySelector(`[data-section="${CSS.escape(section)}"]`)?.scrollIntoView({ block: "start" });
}
export function openPanel(name, section) {
  ensure();
  if (current == name) return document.body.hasAttribute("lumi-full") ? toSection(section) : closePanel(); // в большом режиме панель всегда открыта: повтор клика ничего не делает
  current = name;
  const title = TITLES()[name];
  panel.querySelector("h2").textContent = title;
  panel.setAttribute("aria-label", title);
  panel.dataset.panel = name;
  body.replaceChildren();
  body.scrollTop = 0;
  view?.stop?.();
  view = VIEWS[name](body);
  toSection(section);
  panel.inert = false;
  document.body.setAttribute("lumi-time-panel", name);
  document.dispatchEvent(new CustomEvent("lumi-time-panel", { detail: name }));
}
export function closePanel() {
  if (!current || document.body.hasAttribute("lumi-full")) return;
  view?.stop?.();
  current = null; view = null;
  panel.inert = true;
  document.body.removeAttribute("lumi-time-panel");
  document.dispatchEvent(new CustomEvent("lumi-time-panel", { detail: null }));
}
export function refreshPanel(kind) { try { view?.update?.(kind); } catch (e) { console.error(e); } }

// ---------- Настройки ----------
function settingsView(root) {
  let colorOpen = null; // тема, у которой открыта палитра цвета
  const save = async mutate => {
    const next = plain(E.data.settings);
    mutate(next);
    await E.saveSettings(next);
  };
  const num = (value, min, max, step, onchange, cls = "lt-num") => h("input", { type: "number", class: cls, value: value ?? "", min, max, step,
    on: { change: e => { const v = e.target.value.trim() === "" ? null : Number(e.target.value); e.target.classList.toggle("lt-bad", !onchange(v)); } } });
  const list = (value, valid, onchange) => h("input", { type: "text", value: value.join(", "),
    on: { change: e => { const v = [...new Set(e.target.value.split(",").map(x => Number(x.trim())))]; const ok = v.length && v.every(valid); e.target.classList.toggle("lt-bad", !ok); if (ok) onchange(v); } } });

  const dailyBox = h("div", { class: "lt-dl" }), daysBox = h("div", { class: "lt-dl" });
  const stats = statsSettingsControls();
  const nav = h("nav", { class: "lt-settings-nav", "aria-label": t("Разделы настроек") });
  const content = h("div", { class: "lt-settings-content" });
  const categories = new Map([
    ["timer", t("Фокус и перерыв"), timerSettings],
    ["presets", t("Пресеты"), presetSettings],
    ["topics", t("Темы"), topicSettings],
    ["sound", t("Звук и уведомления"), soundSettings],
    ["goals", t("Цели"), goalControls],
    ["days", t("Дни"), () => [
      h("p", { class: "lt-dim", text: t("У каждого дня свой набор задач «Каждый день». Если дней несколько, первое открытие LumiTime за сутки спросит, какой сегодня.") }),
      daysBox,
    ]],
    ["daily", t("Каждый день"), dailySettings],
    ["blocking", t("Блок сайтов"), blockingSettings, t("Блок сайтов без пресета")],
    ["stats", t("Статистика"), () => stats.controls],
  ].map(([key, label, build, title = label]) => {
    const id = "lt-settings-" + key, heading = id + "-title";
    const button = h("button", { type: "button", text: label, "data-category": key, "aria-controls": id,
      on: { click: () => showSection(key) } });
    const card = h("div", { class: "lt-settings-card" });
    const section = h("section", { id, class: "lt-settings-section", hidden: true, "data-section": key, "aria-labelledby": heading },
      h("h3", { id: heading, class: "lt-settings-title", text: title }), card);
    const render = () => fill(card, build(E.data.settings, render));
    return [key, { button, section, render }];
  }));

  let selected = null;
  function showSection(key) {
    const next = categories.get(key);
    if (!next) return;
    content.scrollTop = 0;
    if (next == selected) return;
    closeIconPicker();
    if (selected) {
      selected.section.hidden = true;
      selected.button.removeAttribute("aria-current");
      next.render();
    }
    selected = next;
    selected.section.hidden = false;
    selected.button.setAttribute("aria-current", "true");
    selected.button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function timerSettings(S, render) {
    return [
      h("div", { class: "lt-rows" }, S.pairs.map((p, i) => draggable(h("div", { class: "lt-row" },
        h("span", { class: "lt-row-label", text: t("Пара {0}", i + 1) }),
        num(p.focus, 1, 720, 1, v => E.validMinutes(v) && !void save(n => (n.pairs[i].focus = v))),
        h("span", { text: "/" }),
        num(p.rest, 1, 720, 1, v => E.validMinutes(v) && !void save(n => (n.pairs[i].rest = v))),
        h("span", { class: "lt-dim", text: t("мин") }),
        h("button", { class: "lt-x", title: t("Удалить пару"), text: "×", disabled: S.pairs.length == 1, on: { click: () => save(n => {
          n.pairs.splice(i, 1);
          n.presets = n.presets.filter(x => x.pairIndex != i).map(x => ({ ...x, pairIndex: x.pairIndex > i ? x.pairIndex - 1 : x.pairIndex }));
        }).then(render) } })), (from, to) => E.reorderSetting("pairs", from, to).then(render)))),
      h("button", { class: "lt-add", text: t("+ Пара"), on: { click: () => save(n => n.pairs.push({ focus: 25, rest: 5 })).then(render) } }),
      field(t("Длинные перерывы, мин (через запятую)"), list(S.longBreaks, E.validMinutes, v => save(n => {
        n.longBreaks = v; n.presets = n.presets.filter(x => v.includes(x.longBreak));
      }).then(render))),
      field(t("Длинный перерыв после N фокусов (через запятую)"), list(S.counts, E.validCount, v => save(n => {
        n.counts = v; n.presets = n.presets.filter(x => v.includes(x.every));
      }).then(render))),
      h("p", { class: "lt-settings-path lt-dim", text: t("Файлы: {0}", store.path("time")) }),
    ];
  }
  function presetSettings(S, render) {
    return [
      h("div", { class: "lt-rows" }, S.presets.length ? S.presets.map((p, i) => h("div", { class: "lt-preset-item" }, h("div", { class: "lt-row lt-preset" },
        h("input", { type: "text", value: presetName(p.name), maxLength: 60, on: { change: e => { const v = e.target.value.trim(); e.target.classList.toggle("lt-bad", !v); if (v) save(n => (n.presets[i].name = v)); } } }),
        select(S.pairs.map((x, j) => [j, `${x.focus}/${x.rest}`]), p.pairIndex, v => save(n => (n.presets[i].pairIndex = Number(v)))),
        select(S.longBreaks.map(x => [x, t("{0} мин", x)]), p.longBreak, v => save(n => (n.presets[i].longBreak = Number(v)))),
        select(S.counts.map(x => [x, `×${x}`]), p.every, v => save(n => (n.presets[i].every = Number(v)))),
        (el => (el.title = t("Тема"), el))(select([["", t("Не менять")], ...[...new Set([...S.topics, ...(p.topic && !S.topics.includes(p.topic) ? [p.topic] : [])])].map(x => [x, topicName(x)])], p.topic ?? "", v => save(n => (n.presets[i].topic = v)))),
        h("button", { class: "lt-x", title: t("Удалить пресет"), text: "×", on: { click: () => save(n => n.presets.splice(i, 1)).then(render) } })),
        h("details", { class: "lt-block", open: p.block.enabled },
          h("summary", { text: p.block.enabled ? t("Блок сайтов · включён") : t("Блок сайтов") }),
          blockEditor(S, i, render)))).map(el => draggable(el, (from, to) => E.reorderSetting("presets", from, to).then(render), el.firstChild))
        : h("p", { class: "lt-dim lt-empty", text: t("Пресетов нет — добавь первый") })),
      h("button", { class: "lt-add", text: t("+ Пресет"), on: { click: () => save(n => n.presets.push({ id: crypto.randomUUID(), name: t("Новый пресет"),
        pairIndex: 0, longBreak: n.longBreaks[0], every: n.counts[0], topic: "", block: { enabled: false, sites: [], breaks: false } })).then(render) } }),
    ];
  }
  function topicSettings(S, render) {
    return [
      h("p", { class: "lt-dim", text: t("Список тем в выпадающем списке таймера. «Новая тема…» там же добавляет тему сюда. Переименование меняет и цели по теме; старые записи журнала остаются под прежним названием.") }),
      h("div", { class: "lt-rows" }, S.topics.map((tp, i) => draggable(h("div", { class: "lt-row" },
        h("button", { class: "lt-swatch lt-swatch-btn" + (topicColor(tp) ? "" : " lt-swatch-none"), title: t("Цвет темы"), "aria-label": t("Цвет темы"), style: topicColor(tp) ? `background:${topicColor(tp)}` : null,
          on: { click: () => { colorOpen = colorOpen === tp ? null : tp; render(); } } }),
        h("input", { type: "text", class: "lt-grow", value: tp, maxLength: 200, on: { change: e => {
          const v = e.target.value.trim(), dup = E.data.settings.topics.some((x, j) => j != i && x.toLocaleLowerCase() == v.toLocaleLowerCase());
          e.target.classList.toggle("lt-bad", !v || dup);
          if (v && !dup) save(n => {
            const old = n.topics[i];
            n.topics[i] = v;
            if (n.topicColors[old]) { n.topicColors[v] = n.topicColors[old]; delete n.topicColors[old]; }
            for (const k of ["topicMonthGoals", "topicWeekGoals", "topicStreakGoals"]) for (const g of n[k]) if (g.topic.toLocaleLowerCase() == old.toLocaleLowerCase()) g.topic = v;
          });
        } } }),
        h("button", { class: "lt-x", title: t("Удалить тему"), text: "×", disabled: S.topics.length == 1, on: { click: () => save(n => { delete n.topicColors[n.topics[i]]; n.topics.splice(i, 1); }).then(render) } }),
        colorOpen === tp && h("div", { class: "lt-palette" }, [...Object.entries(COLORS), [null, null]].map(([k, hex]) => h("button", { class: "lt-swatch" + (k ? "" : " lt-swatch-none") + ((S.topicColors[tp] ?? null) == k ? " on" : ""),
          title: k ? COLOR_NAMES()[k] : t("Без цвета"), "aria-label": k ? COLOR_NAMES()[k] : t("Без цвета"), style: hex ? `background:${hex}` : null,
          on: { click: () => { colorOpen = null; save(n => (k ? (n.topicColors[tp] = k) : delete n.topicColors[tp])).then(render); } } })))), (from, to) => E.reorderSetting("topics", from, to).then(render)))),
      h("button", { class: "lt-add", text: t("+ Тема"), on: { click: () => save(n => {
        let k = n.topics.length + 1;
        while (n.topics.some(x => x.toLocaleLowerCase() == t("Тема {0}", k).toLocaleLowerCase())) k++;
        n.topics.push(t("Тема {0}", k));
      }).then(render) } }),
    ];
  }
  function soundSettings(S, render) {
    return [
      toggle(t("Звук"), S.sound, v => save(n => (n.sound = v))),
      field(t("Сигнал"), select(E.SOUND_PRESETS.map(k => [k, t("Сигнал {0}", k)]), S.soundPreset, v => save(n => (n.soundPreset = v)))),
      h("div", { class: "lt-field" }, h("span", { text: t("Свой файл (заменяет сигнал)") }),
        h("div", { class: "lt-row" },
          h("span", { class: "lt-file", title: S.soundFile, text: S.soundFile ? S.soundFile.split(/[\\/]/).pop() : t("не выбран") }),
          h("button", { text: t("Выбрать…"), on: { click: () => pickSound(render) } }),
          S.soundFile && h("button", { class: "lt-x", title: t("Убрать файл"), text: "×", on: { click: () => save(n => (n.soundFile = "")).then(render) } }))),
      field(t("Громкость: {0}%", S.volume), h("input", { type: "range", min: 0, max: 100, step: 5, value: S.volume,
        on: { input: e => (e.target.previousSibling.textContent = t("Громкость: {0}%", e.target.value)), change: e => save(n => (n.volume = Number(e.target.value))) } })),
      h("div", { class: "lt-row" }, h("button", { text: t("▶ Проверить звук"), on: { click: () => E.playSound() } }), // играет выбранный сигнал
        h("button", { text: t("Проверить уведомление"), on: { click: () => E.notify(t("Уведомления LumiTime работают.")) } })),
      toggle(t("Системные уведомления"), S.systemNotifications, v => save(n => (n.systemNotifications = v)), t("Когда время фокуса или перерыва вышло")),
    ];
  }
  function goalControls(S, render) {
    return [
      goalSettings(t("Цели на серию дней"), "streakGoalsEnabled", "streakGoalHours", "topicStreakGoals", render),
      h("div", { class: "lt-row" }, h("span", { class: "lt-dim", text: t("Серия — дни подряд с фокусом.") }),
        confirmButton(t("Сбросить серию"), t("Точно сбросить?"), () => { E.endStreak(); render(); })),
      field(t("Неделя начинается с"), select([1, 2, 3, 4, 5, 6, 0].map(d => [d, dateTitle(`2024-01-0${d || 7}`, { weekday: "long" })]), S.weekStart, v => save(n => (n.weekStart = Number(v))))),
      goalSettings(t("Цели на неделю"), "weekGoalsEnabled", "weekGoalHours", "topicWeekGoals", render),
      goalSettings(t("Цели на месяц"), "monthGoalsEnabled", "monthGoalHours", "topicMonthGoals", render),
    ];
  }
  function dailySettings(S) {
    return [
      toggle(t("Показывать «Каждый день»"), S.dailyEnabled, v => save(n => (n.dailyEnabled = v)), t("Ежедневные задачи в окне LumiTime и их статистика")),
      dailyBox,
    ];
  }
  function blockingSettings(S) {
    return [
      h("p", { class: "lt-dim", text: t("Блок для каждого пресета настраивается в разделе «Пресеты». Здесь можно задать блок для таймера «Свой», когда длительности выбраны вручную.") }),
      blockEditor(S, -1),
    ];
  }
  // блок сайтов пресета i (или «Свой», i = -1): вкл/выкл, «и в перерывах», список
  function blockEditor(S, i, render) {
    const b = i < 0 ? { enabled: S.blockEnabled, sites: S.blockSites, breaks: S.blockBreaks } : S.presets[i].block;
    const set = (n, k, v) => (i < 0 ? (n[{ enabled: "blockEnabled", sites: "blockSites", breaks: "blockBreaks" }[k]] = v) : (n.presets[i].block[k] = v));
    return h("div", { class: "lt-block-body" },
      toggle(t("Блокировать сайты"), b.enabled, v => save(n => set(n, "enabled", v)).then(render),
        t("Пока идёт фокус (не пауза), эти сайты и их поддомены открываются заглушкой «Фокус — вернись после чч:мм»")),
      toggle(t("Блокировать и в перерывах"), b.breaks, v => save(n => set(n, "breaks", v)), t("Строгий режим: сайты закрыты и во время перерыва. Выключено — только во время фокуса")),
      h("textarea", { class: "lt-sites", rows: 4, placeholder: "youtube.com\nreddit.com", value: b.sites.join("\n"),
        on: { change: e => save(n => set(n, "sites", e.target.value.split(/[\s,]+/).map(E.normDomain).filter(Boolean)))
          .then(() => (e.target.value = (i < 0 ? E.data.settings.blockSites : E.data.settings.presets[i].block.sites).join("\n"))) } }));
  }
  function goalSettings(title, onKey, totalKey, topicsKey, render) {
    const S = E.data.settings;
    return h("div", { class: "lt-goal-settings" },
      h("h3", { text: title }),
      toggle(t("Показывать цели"), S[onKey], v => save(n => (n[onKey] = v)).then(render)),
      S[onKey] && h("div", { class: "lt-rows" },
        h("div", { class: "lt-row" }, h("span", { class: "lt-row-label", text: t("Всего, ч") }),
          num(S[totalKey], 0.25, 744, 0.25, v => (v === null || E.validGoalHours(v)) && !void save(n => (n[totalKey] = v)), "lt-num lt-wide")),
        S[topicsKey].length ? h("div", { class: "lt-rows" }, S[topicsKey].map((g, i) => draggable(h("div", { class: "lt-row" },
          h("input", { type: "text", value: g.topic, list: topicList(), on: { change: e => {
            const v = e.target.value.trim(), dup = E.data.settings[topicsKey].some((x, j) => j != i && x.topic.toLocaleLowerCase() == v.toLocaleLowerCase());
            e.target.classList.toggle("lt-bad", !v || dup);
            if (v && !dup) save(n => (n[topicsKey][i].topic = v));
          } } }),
          num(g.hours, 0.25, 744, 0.25, v => E.validGoalHours(v) && !void save(n => (n[topicsKey][i].hours = v))),
          h("span", { class: "lt-dim", text: t("ч") }),
          h("button", { class: "lt-x", title: t("Удалить цель"), text: "×", on: { click: () => save(n => n[topicsKey].splice(i, 1)).then(render) } })), (from, to) => E.reorderSetting(topicsKey, from, to).then(render))))
          : h("p", { class: "lt-dim lt-empty", text: t("Целей по темам нет") }),
        h("button", { class: "lt-add", text: t("+ Цель по теме"), on: { click: () => save(n => {
          const used = new Set(n[topicsKey].map(x => x.topic.toLocaleLowerCase()));
          n[topicsKey].push({ topic: n.topics.find(x => !used.has(x.toLocaleLowerCase())) ?? t("Тема {0}", n[topicsKey].length + 1), hours: 1 });
        }).then(render) } })));
  }
  function pickSound(render) {
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    fp.init(window.browsingContext, t("Звук LumiTime"), Ci.nsIFilePicker.modeOpen);
    fp.appendFilter(t("Аудио"), "*.mp3;*.wav;*.ogg;*.oga;*.m4a;*.aac;*.flac;*.opus;*.webm");
    fp.open(rv => { if (rv == Ci.nsIFilePicker.returnOK && fp.file) save(n => (n.soundFile = fp.file.path)).then(render); });
  }
  function renderDaily() {
    closeIconPicker();
    daysEditor(daysBox);
    dailyEditor(dailyBox);
  }
  function renderAll() {
    categories.forEach(({ render }) => render());
    renderDaily();
  }
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    window.removeEventListener("unload", stop);
    closeIconPicker();
    stats.stop();
  }

  window.addEventListener("unload", stop, { once: true });
  categories.forEach(({ button, section }) => { nav.append(button); content.append(section); });
  fill(root, h("div", { class: "lt-settings" }, h("div", { class: "lt-settings-layout" }, nav, content)));
  renderAll();
  showSection("timer");
  return {
    showSection,
    update(kind) {
      if (kind == "load") renderAll();
      else if (kind == "daily") renderDaily();
    },
    stop,
  };
}

function statsSettingsControls() {
  const physicsPref = "luminoctis.notes.physics", prefs = Services.prefs;
  const physicsValue = () => prefs.getBoolPref(physicsPref, true);
  const physics = toggle(t("Падающие карточки LumiNotes"), physicsValue(), v => prefs.setBoolPref(physicsPref, v),
    t("Выполненные задачи падают под ряды LumiNotes на главной. На следующий день они скрываются из списка даже без анимации."));
  const checkbox = physics.querySelector("input");
  checkbox.dataset.timePref = physicsPref;
  const refreshPhysics = () => { checkbox.checked = physicsValue(); };
  prefs.addObserver(physicsPref, refreshPhysics);

  return {
    controls: [physics],
    stop() {
      prefs.removeObserver(physicsPref, refreshPhysics);
    },
  };
}

// ---------- Настройки: «Каждый день» (список задач: добавить, переименовать, удалить, порядок перетаскиванием, значок) ----------
function dailyEditor(box) {
  const { daily, dailyError, dailyWriteError } = E.data;
  const hadFocus = box.querySelector(".lt-daily-new") == document.activeElement;
  const add = h("input", { type: "text", class: "lt-daily-new", placeholder: t("Новая задача — Enter"), maxLength: 200, "aria-label": t("Новая ежедневная задача"),
    on: { keydown: e => { if (e.key == "Enter" && e.target.value.trim()) E.dailyAdd(e.target.value); } } });
  const list = h("div", { class: "lt-dl-list" }, daily.tasks.map(k => {
    const del = confirmButton("×", t("Стереть?"), () => E.dailyRemove(k.id), "lt-x");
    del.title = t("Удалить задачу вместе с историей отметок (нажми дважды)");
    const slot = h("button", { class: "lt-dl-icon", title: t("Значок задачи"), "aria-label": t("Значок задачи"), on: { click: () => iconPicker(slot, k) } },
      dailyIcon(k.icon) ?? h("span", { class: "lt-dl-noicon" }));
    const row = h("div", { class: "lt-row lt-dl-row", "data-id": k.id }, slot,
      h("input", { type: "text", class: "lt-grow", value: k.name, maxLength: 200, "aria-label": t("Название задачи"),
        on: { change: e => { if (!E.dailyRename(k.id, e.target.value)) e.target.value = k.name; } } }), del);
    // к каким дням относится задача (дней несколько): кнопки-переключатели; нет списка у задачи = во всех днях
    const cur = k.days ?? daily.presets.map(p => p.id);
    const days = daily.presets.length > 1 && h("div", { class: "lt-dl-days", role: "group", "aria-label": t("В какие дни задача") },
      daily.presets.map(p => h("button", { class: "lt-dl-day", text: dayName(p.name), "data-day": p.id, "aria-pressed": String(cur.includes(p.id)),
        on: { click: () => E.dailyTaskDays(k.id, cur.includes(p.id) ? cur.filter(x => x != p.id) : [...cur, p.id]) } })));
    return draggable(h("div", { class: "lt-dl-item" }, row, days), (from, to) => E.dailyReorder(k.id, to), row);
  }));
  box.replaceChildren(...[dailyError && h("p", { class: "lt-error", text: dailyError }), dailyWriteError && h("p", { class: "lt-error", text: t("Не сохранилось: {0}", dailyWriteError) }),
    !daily.tasks.length && !dailyError && h("p", { class: "lt-dim", text: t("Задач нет — добавь то, что повторяется каждый день") }), list, !dailyError && add].filter(Boolean));
  if (hadFocus) add.focus();
}
// ---------- Настройки: «Дни» (пресеты дня: имя, порядок перетаскиванием, добавить/удалить; последний не удаляется) ----------
function daysEditor(box) {
  const { daily, dailyError } = E.data, last = daily.presets.length < 2;
  const hadFocus = box.querySelector(".lt-day-new") == document.activeElement;
  const add = h("input", { type: "text", class: "lt-day-new", placeholder: t("Новый день — Enter"), maxLength: 60, "aria-label": t("Новый день"),
    on: { keydown: e => { if (e.key == "Enter" && e.target.value.trim()) E.dayAdd(e.target.value); } } });
  const list = h("div", { class: "lt-dl-list lt-days" }, daily.presets.map(p => {
    const del = confirmButton("×", t("Стереть?"), () => E.dayRemove(p.id), "lt-x");
    del.title = last ? t("Последний день удалить нельзя") : t("Удалить день (нажми дважды)"); del.disabled = last;
    return draggable(h("div", { class: "lt-row lt-dl-row", "data-id": p.id },
      h("input", { type: "text", class: "lt-grow", value: dayName(p.name), maxLength: 60, "aria-label": t("Название дня"),
        on: { change: e => { if (!E.dayRename(p.id, e.target.value)) e.target.value = dayName(p.name); } } }), del), (from, to) => E.dayReorder(p.id, to));
  }));
  box.replaceChildren(...[dailyError && h("p", { class: "lt-error", text: dailyError }), list, !dailyError && add].filter(Boolean));
  if (hadFocus) add.focus();
}
// перетаскивание за ручку: строка двигается в списке прямо по ходу (DOM), в движок порядок пишется один раз при отпускании
function dragRow(e, row, list, onDrop) {
  if (e.button) return;
  e.preventDefault();
  const doc = row.ownerDocument, from = [...list.children].indexOf(row); // слушаем документ, а не ручку: курсор уходит за её пределы
  row.classList.add("lt-drag");
  const move = ev => {
    const others = [...list.children].filter(r => r != row);
    const next = others.find(r => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
    if (next) list.insertBefore(row, next); else list.append(row);
  };
  const end = ev => {
    doc.removeEventListener("pointermove", move); doc.removeEventListener("pointerup", end); doc.removeEventListener("pointercancel", end);
    row.classList.remove("lt-drag");
    const to = [...list.children].indexOf(row);
    if (ev.type != "pointercancel" && to != from) onDrop(from, to);
  };
  doc.addEventListener("pointermove", move); doc.addEventListener("pointerup", end); doc.addEventListener("pointercancel", end);
}
// выбор значка: небольшое окошко-сетка у кнопки; клик мимо и Esc закрывают
let iconPop = null;
function closeIconPicker() {
  iconPop?.remove(); iconPop = null;
  document.removeEventListener("pointerdown", iconOutside, true); document.removeEventListener("keydown", iconEsc, true);
}
const iconOutside = e => { if (iconPop && !iconPop.contains(e.target)) closeIconPicker(); };
const iconEsc = e => { if (e.key == "Escape" && iconPop) { e.preventDefault(); e.stopPropagation(); closeIconPicker(); } };
function iconPicker(anchor, task) {
  const was = iconPop && iconPop.dataset.id == task.id;
  closeIconPicker();
  if (was) return;
  const pick = id => { closeIconPicker(); E.dailySetIcon(task.id, id); };
  iconPop = h("div", { class: "lt-icon-pop", role: "dialog", "aria-label": t("Значок задачи"), "data-id": task.id },
    h("button", { class: "lt-icon-none" + (task.icon ? "" : " on"), text: t("Без значка"), on: { click: () => pick("") } }),
    h("div", { class: "lt-icon-grid" }, Object.keys(ICONS).map(id => h("button", { class: "lt-icon-cell" + (task.icon == id ? " on" : ""), "data-icon": id, title: iconName(id), "aria-label": iconName(id), on: { click: () => pick(id) } }, dailyIcon(id)))));
  document.body.append(iconPop);
  const r = anchor.getBoundingClientRect(), w = iconPop.offsetWidth, hh = iconPop.offsetHeight;
  iconPop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
  iconPop.style.top = Math.max(8, r.bottom + 6 + hh > innerHeight - 8 ? r.top - hh - 6 : r.bottom + 6) + "px";
  document.addEventListener("pointerdown", iconOutside, true); document.addEventListener("keydown", iconEsc, true);
}

// идущий цикл входит в итоги панели: пока он идёт и страница видна, перерисовка раз в 5 с; возвращает функцию остановки
function liveTick(render) {
  const id = setInterval(() => { if (document.visibilityState == "visible" && E.data.state.phase != "idle") try { render(); } catch (e) { console.error(e); } }, 5000);
  return () => clearInterval(id);
}

// ---------- Статистика ----------
function chartSeries() {
  return [["focus", "focusMs", t("Фокус")], ["pause", "pauseMs", t("Паузы")], ["break", "breakMs", t("Перерывы")]];
}

function chartBars(bucket, topics, x, width, y) {
  let total = 0;
  const segment = (ms, kind, color = null) => {
    const bottom = y(total), top = y(total += ms);
    return s("rect", { x, width, y: top, height: bottom - top, class: `lt-bar-${kind}`,
      rx: kind == "break" ? 3 : null, style: color && `fill:${color}` });
  };
  return [topics.map(([topic, ms]) => segment(ms, "focus", topicColor(topic))),
    bucket.pauseMs > 0 && segment(bucket.pauseMs, "pause"),
    bucket.breakMs > 0 && segment(bucket.breakMs, "break")];
}

function chartLegend(st) {
  return h("div", { class: "lt-legend" },
    st.topics.map(([tp]) => h("span", { class: "lt-key-focus", style: `--kc:${topicColor(tp) ?? "var(--lumi-accent)"}`, text: topicName(tp) })),
    st.pauseMs > 0 && h("span", { class: "lt-key-pause", text: t("Паузы") }),
    h("span", { class: "lt-key-break", text: t("Перерывы") }));
}

function statsView(root) {
  // вкладка Неделя/Месяц/Год запоминается локально (pref, не синхронизируется); период — всегда текущий
  const RANGE_PREF = "luminoctis.time.stats-range", saved = Services.prefs.getStringPref(RANGE_PREF, "week");
  let period = ["week", "month", "year"].includes(saved) ? saved : "week", at = new Date(E.now());
  const chart = (st, max) => {
    const tasks = E.data.settings.dailyEnabled && !E.data.dailyError ? E.data.daily.tasks : [], CELL = 12, PITCH = 15;
    const W = 640, H = 220, L = tasks.length ? 104 : 34, T = 8, bottom = H - 22;
    const SH = tasks.length ? 8 + tasks.length * PITCH : 0;
    const bw = (W - L) / st.buckets.length, gap = Math.min(6, bw * 0.25);
    const width = bw - gap, xFor = i => L + i * bw + gap / 2, center = i => xFor(i) + width / 2;
    const ticks = E.chartYAxisTicks(max, period);
    const top = (ticks.at(-1) ?? 1) * 3600000, y = ms => bottom - (bottom - T) * ms / top;
    // Отметки «Каждый день» используют те же центры дат во всех режимах.
    const today = E.dailyToday(), { marks } = E.data.daily, onDay = (k, d) => E.wasOnDay(E.data.daily, k, d), anyIco = tasks.some(k => dailyIcon(k.icon)); // имена в одну колонку, даже если значок не у всех
    const stack = () => tasks.map((k, r) => {
      const y0 = H + 8 + r * PITCH, ds = E.dailyStatsOf(k.id), name = k.name.length > 11 ? k.name.slice(0, 10) + "…" : k.name;
      const streak = t("Серия"), streakDays = t("{0} дн", ds.current), allTime = t("За всё время");
      const ico = dailyIcon(k.icon);
      ico?.setAttribute("x", 2); ico?.setAttribute("y", y0 - 1); ico?.setAttribute("width", CELL + 2); ico?.setAttribute("height", CELL + 2);
      return s("g", { class: "lt-dr", "data-id": k.id },
        s("title", {}, `${k.name}\n${streak}: ${streakDays} · ${allTime}: ${ds.pctAll === null ? "—" : ds.pctAll + "%"}`),
        ico, s("text", { x: anyIco ? 20 : 4, y: y0 + CELL - 2, class: "lt-axis" }, name),
        st.buckets.map((b, i) => {
          const cw = Math.min(width, period == "year" ? 30 : CELL), cx = center(i) - cw / 2;
          if (period == "year") {
            let n = 0, m = 0;
            for (let d = b.startDate < k.created ? k.created : b.startDate; d <= today && d < b.endDate; d = E.shiftDate(d, 1)) if (onDay(k, d)) { m++; n += marks[d]?.[k.id] === 1; }
            const count = t("{0} из {1}", n, m);
            return s("g", { class: "lt-dc lt-dc-ro" + (m ? "" : " lt-dc-off"), "data-date": b.key },
              s("title", {}, m ? `${k.name} — ${b.label}: ${count}` : k.name),
              s("rect", { x: cx, y: y0, width: cw, height: CELL, rx: 3, class: "lt-dc-box" }),
              m > 0 && n > 0 && s("rect", { x: cx, y: y0, width: cw, height: CELL, rx: 3, class: "lt-dc-fill", style: `fill-opacity:${(0.2 + 0.8 * n / m).toFixed(2)}` }));
          }
          const date = b.key, v = marks[date]?.[k.id], off = date < k.created || date > today || !onDay(k, date); // дня-пресета без задачи — клетка тусклая
          const flip = () => E.dailyMark(k.id, date, E.cycleMark(v));
          return s("g", { class: `lt-dc${off ? " lt-dc-off" : v === 1 ? " lt-dc-yes" : v === 0 ? " lt-dc-no" : ""}${date == today ? " lt-dc-today" : ""}`, "data-date": date,
            ...(off ? {} : { role: "checkbox", tabindex: 0, "aria-checked": String(v === 1), "aria-label": `${k.name}, ${dateTitle(date)}` }),
            on: off ? {} : { click: flip, keydown: e => { if (e.key == " " || e.key == "Enter") { e.preventDefault(); flip(); } } } },
            s("title", {}, `${k.name}, ${dateTitle(date)}` + (off ? "" : " — " + (v === 1 ? t("сделал") : v === 0 ? t("не сделал") : t("не отмечено")))),
            s("rect", { x: cx, y: y0, width: cw, height: CELL, rx: 3, class: "lt-dc-box" }),
            v !== undefined && s("text", { x: cx + cw / 2, y: y0 + CELL - 3, class: "lt-dc-mark" }, v === 1 ? "✓" : "✗"));
        }));
    });
    return s("svg", { viewBox: `0 0 ${W} ${H + SH}`, class: "lt-chart", role: "group", "aria-label": t("График фокуса и перерывов"), style: SH ? `max-height:${Math.round(260 * (H + SH) / H)}px` : null },
      ticks.map(tk => s("g", {}, s("line", { x1: L, x2: W, y1: y(tk * 3600000), y2: y(tk * 3600000), class: "lt-grid" }),
        s("text", { x: L - 6, y: y(tk * 3600000) + 4, "text-anchor": "end", class: "lt-axis" }, t("{0} ч", tk)))),
      st.buckets.map((b, i) => {
        const topics = st.topics.filter(([tp]) => b.topics[tp] > 0).map(([tp]) => [tp, b.topics[tp]]);
        const date = dateTitle(b.startDate, period == "year" ? { month: "long", year: "numeric" } : undefined);
        const details = [t("{0}: фокус {1}, перерывы {2}", date, hm(b.focusMs), hm(b.breakMs))];
        if (b.pauseMs > 0) details.push(t("Паузы") + ": " + hm(b.pauseMs));
        details.push(...topics.map(([tp, ms]) => topicName(tp) + ": " + hm(ms)));
        return s("g", { class: "lt-chart-bucket lt-bar", "data-date": b.key,
          role: "img", tabindex: 0, "aria-label": details.join(". ") },
          s("title", {}, details.join("\n")),
          chartBars(b, topics, xFor(i), width, y),
          (period != "month" || i % 2 == 0 || st.buckets.length < 20) && s("text", { x: center(i), y: H - 6, "text-anchor": "middle", class: "lt-axis" }, b.label),
          s("rect", { x: L + i * bw, y: T, width: bw, height: bottom - T, class: "lt-chart-hit" }));
      }), stack());
  };
  function render() {
    const active = document.activeElement;
    const st = E.buildStatistics(E.recordsWithLive(), period, at), maxTopic = st.topics[0]?.[1] ?? 0;
    const max = Math.max(...st.buckets.map(b => b.focusMs + b.pauseMs + b.breakMs));
    const go = dir => { at = E.shiftStatisticsDate(at, period, dir); render(); };
    fill(root,
      h("div", { class: "lt-seg" }, [["week", t("Неделя")], ["month", t("Месяц")], ["year", t("Год")]].map(([p, lb]) =>
        h("button", { text: lb, "aria-pressed": String(p == period), on: { click: () => { period = p; Services.prefs.setStringPref(RANGE_PREF, p); render(); } } }))),
      h("div", { class: "lt-period" }, h("button", { class: "lt-nav-arrow", title: t("Назад"), text: "‹", on: { click: () => go(-1) } }),
        h("b", { class: "lt-period-title", text: st.title }),
        h("button", { class: "lt-nav-arrow", title: t("Вперёд"), text: "›", on: { click: () => go(1) } }),
        h("button", { class: "lt-link", text: t("Сейчас"), on: { click: () => { at = new Date(E.now()); render(); } } })),
      h("div", { class: "lt-cards" },
        [[t("Фокус"), clockOf(st.focusMs)], [t("Перерывы"), clockOf(st.breakMs)], ...(st.pauseMs > 0 ? [[t("Паузы"), clockOf(st.pauseMs)]] : []), [t("Сессий фокуса"), String(st.focusSessions)],
          [t("Средняя сессия"), clockOf(st.averageFocusMs)], [t("Дней с фокусом"), String(st.focusDays)]]
          .map(([k, v], i) => h("div", { class: `lt-card${i == 0 ? " lt-card-main" : ""}` }, h("small", { text: k }), h("b", { text: v })))),
      chart(st, max),
      chartLegend(st),
      h("h3", { text: t("По темам") }),
      st.topics.length ? h("div", { class: "lt-topics" }, st.topics.map(([tp, ms]) => h("div", { class: "lt-topic" },
        topicTag(tp), h("span", { class: "lt-dim", text: `${clockOf(ms)} · ${Math.round(ms / st.focusMs * 100)}%` }),
        h("div", { class: "lt-goal-track" }, h("div", { class: "lt-goal-fill", style: `width:${ms / maxTopic * 100}%${topicColor(tp) ? `;background:${topicColor(tp)}` : ""}` })))))
        : h("p", { class: "lt-dim", text: t("За этот период фокуса нет.") }),
      goalsBlock("streak", t("Цели на серию")), goalsBlock("week", t("Цели на неделю")), goalsBlock("month", t("Цели на месяц")),
      dailyStatsBlock(),
      E.data.journalError && h("p", { class: "lt-error", text: E.data.journalError }),
    );
    if (active?.classList.contains("lt-chart-bucket")) {
      root.querySelector(`.lt-chart-bucket[data-date="${active.dataset.date}"]`)?.focus({ preventScroll: true });
    }
  }
  render();
  const stopTick = liveTick(render);
  function stop() {
    document.defaultView?.removeEventListener("unload", stop);
    stopTick();
  }
  document.defaultView?.addEventListener("unload", stop, { once: true });
  return { update(kind) { if (kind != "settings") render(); }, stop };
}

// ---------- Комментарий дня ----------
// файл дня time/days/гггг-мм-дд.json = один текст (E.dayComment/dayDoc); dayCache — последнее известное содержимое (журнал рисует из него сразу)
const dayCache = new Map();
let daySaving = Promise.resolve();
async function readDayComment(date) {
  await daySaving; // своя запись ещё в пути — не читать старое
  const v = await store.readJSON(E.dayFile(date), null);
  if (v != null && typeof v != "object") throw new Error(t("неизвестный формат"));
  const text = E.dayComment(v);
  dayCache.set(date, text);
  return text;
}
function saveDayComment(date, text) {
  const before = dayCache.get(date);
  dayCache.set(date, text);
  if (!text && before === "") return daySaving; // комментария не было и нет — файл не создаём
  const rel = E.dayFile(date), doc = E.dayDoc(date, text);
  daySaving = daySaving.then(() => store.writeJSON(rel, doc)).then(() => { Services.obs.notifyObservers(null, "lumi-time-day-saved", date); E.daySaved(); });
  return daySaving;
}
// поле комментария дня: само сохраняется (через 0,6 с после ввода, при уходе из поля и по flush()); .flush() — для закрытия окошка.
// text — уже известное содержимое (журнал), без него поле читает файл; битый файл не перезаписывается (поле заблокировано)
export function commentField(date, { text, rows = 3, placeholder = t("Комментарий к дню…") } = {}) {
  const ta = h("textarea", { rows, maxLength: 4000, placeholder, "aria-label": t("Комментарий к дню") }), err = h("p", { class: "lt-error", hidden: true });
  let dirty = false, timer = null, ok = text != null;
  const fail = m => { err.textContent = m; err.hidden = !m; };
  const flush = async () => {
    clearTimeout(timer); timer = null;
    if (!dirty || !ok) return;
    dirty = false;
    try { await saveDayComment(date, ta.value); fail(""); } catch (e) { fail(t("Не сохранилось: {0}", e.message ?? e)); }
  };
  ta.addEventListener("input", () => { dirty = true; clearTimeout(timer); timer = setTimeout(flush, 600); });
  ta.addEventListener("blur", flush);
  if (ok) ta.value = text;
  else {
    ta.disabled = true;
    readDayComment(date).then(v => { if (!dirty) ta.value = v; ok = true; ta.disabled = false; ta.dispatchEvent(new CustomEvent("lt-ready")); },
      e => fail(t("Файл дня не читается ({0}): {1}. Он не будет перезаписан.", E.dayFile(date), e.message ?? e)));
  }
  const el = h("div", { class: "lt-cfield" }, ta, err);
  el.flush = flush; el.textarea = ta;
  return el;
}

// ---------- Журнал ----------
function journalView(root) {
  let shown = 14, editing = null; // editing — id записи, чья строка сейчас форма правки
  // задачи дня (постоянные задачи с отметкой за этот день) и комментарий дня; пустой день — без блока. Комментарий — из dayCache, свежее читает refresh()
  function dayBlock(date) {
    const S = E.data, tasks = S.settings.dailyEnabled && !S.dailyError ? S.daily.tasks.filter(k => k.created <= date && E.wasOnDay(S.daily, k, date)) : [], text = dayCache.get(date) ?? "";
    if (!tasks.length && !text) return null;
    return h("div", { class: "lt-dayblock" },
      tasks.length > 0 && h("ul", { class: "lt-tasks" }, tasks.map(k => { const m = S.daily.marks[date]?.[k.id]; return h("li", { class: m === 1 ? "lt-done" : m === 0 ? "lt-no" : "" },
        h("label", {}, h("input", { type: "checkbox", checked: m === 1, title: m === 0 ? t("не сделал") : "", on: { change: e => E.dailyMark(k.id, date, e.target.checked ? 1 : null) } }),
          dailyIcon(k.icon), h("span", { text: k.name }))); })),
      commentField(date, { text, rows: Math.min(6, Math.max(2, text.split("\n").length)) }));
  }
  // свежие комментарии показанных дней из файлов (их могла поменять синхронизация или окошко в другой странице)
  let gen = 0, stopped = false; // stopped: панель сменилась — отложенная перерисовка чужое тело не трогает
  async function refresh() {
    const my = ++gen, dates = E.journalDays().slice(0, shown).map(d => d.date);
    await daySaving;
    let changed = false;
    for (const date of dates) { try { const before = dayCache.get(date); if (await readDayComment(date) !== before) changed = true; } catch (e) { /* битый файл дня — не показываем */ } }
    if (my == gen && changed && !stopped && !root.contains(document.activeElement)) render();
  }
  const p2 = n => String(n).padStart(2, "0");
  const localInput = ms => { const d = new Date(ms); return `${E.localDate(ms)}T${p2(d.getHours())}:${p2(d.getMinutes())}`; }; // значение datetime-local
  // форма правки записи: тип, тема, длительность, начало; «Сохранить» / «Отмена» / «Удалить» (вторым нажатием)
  function editForm(r) {
    const total = Math.round(E.countedRecordMs(r) / 60000);
    let kind = r.kind;
    const kinds = [["Focus", t("Фокус")], ["Break", t("Перерыв")], ...(r.kind == "Long break" ? [["Long break", t("Длинный перерыв")]] : [])];
    const type = select(kinds, kind, v => { kind = v; topic.hidden = v != "Focus"; });
    const topic = h("input", { type: "text", maxLength: 200, list: topicList(), placeholder: t("Тема"), "aria-label": t("Тема"), value: topicName(r.topic), hidden: r.kind != "Focus" });
    const hours = h("input", { type: "number", class: "lt-num", min: 0, max: 24, step: 1, value: Math.floor(total / 60), title: t("часы") });
    const mins = h("input", { type: "number", class: "lt-num", min: 0, max: 59, step: 1, value: total % 60, title: t("минуты") });
    const when = h("input", { type: "datetime-local", class: "lt-when", value: localInput(r.startedAt), max: localInput(E.now()), "aria-label": t("Дата и время начала"), title: t("Дата и время начала") });
    const err = h("p", { class: "lt-error", hidden: true, text: t("Проверь значения: длительность от 1 мин до 24 ч, начало не в будущем.") });
    const save = () => {
      const hh = Number(hours.value), mm = Number(mins.value), minutes = hh * 60 + mm, start = new Date(when.value).getTime();
      const durOk = Number.isInteger(hh) && Number.isInteger(mm) && hh >= 0 && mm >= 0 && minutes >= 1 && minutes <= 1440, startOk = Number.isFinite(start) && start <= E.now();
      hours.classList.toggle("lt-bad", !durOk); mins.classList.toggle("lt-bad", !durOk); when.classList.toggle("lt-bad", !startOk);
      const name = topic.value.trim();
      const done = durOk && startOk && E.editRecord(r.id, { kind, topic: name == t("Фокус") ? "Фокус" : name, minutes, startedAt: start }); // l10n-skip: хранимый ключ темы по умолчанию
      err.hidden = !!done;
      if (done) { editing = null; render(); }
    };
    return h("div", { class: "lt-edit" }, type, topic, hours, h("span", { text: t("ч") }), mins, h("span", { text: t("мин") }), when,
      h("button", { class: "lt-primary", text: t("Сохранить"), on: { click: save } }),
      h("button", { text: t("Отмена"), on: { click: () => { editing = null; render(); } } }),
      confirmButton(t("Удалить"), t("Стереть?"), () => { E.deleteRecord(r.id); editing = null; render(); }), err);
  }
  function render() {
    const days = E.journalDays(), last = E.lastRecord(), S = E.data, formShown = new Set();
    const type = select([["Focus", t("Фокус")], ["Break", t("Перерыв")]], "Focus", v => (topic.hidden = v != "Focus"));
    const topic = h("input", { type: "text", maxLength: 200, list: topicList(), placeholder: t("Тема"), value: S.selection.topic.trim() || S.settings.topics[0] || "" });
    const hours = h("input", { type: "number", class: "lt-num", min: 0, max: 23, step: 1, value: 0, title: t("часы") });
    const mins = h("input", { type: "number", class: "lt-num", min: 0, max: 59, step: 1, value: 25, title: t("минуты") });
    const add = () => {
      const ms = (Number(hours.value) * 60 + Number(mins.value)) * 60000;
      const ok = Number.isInteger(Number(hours.value)) && Number.isInteger(Number(mins.value)) && ms > 0 && ms <= 24 * 3600000;
      mins.classList.toggle("lt-bad", !ok);
      if (ok) E.addManual(type.value, topic.value, ms);
    };
    fill(root, 
      h("div", { class: "lt-box" },
        h("div", { class: "lt-row" },
          h("span", { class: "lt-grow", text: last ? (last.kind == "Focus" ? t("Последняя: {0} · {1} · {2}", KIND()[last.kind], topicName(last.topic), clockOf(E.countedRecordMs(last))) : t("Последняя: {0} · {1}", KIND()[last.kind], clockOf(E.countedRecordMs(last)))) : t("Записей пока нет") }),
          h("button", { title: t("Убрать минуту у последней записи"), text: t("−1 мин"), disabled: !last || !E.adjustRecordDuration(last, -1), on: { click: () => E.adjustLast(-1) } }),
          h("button", { title: t("Добавить минуту к последней записи"), text: t("+1 мин"), disabled: !last, on: { click: () => E.adjustLast(1) } })),
        S.state.phase != "idle" && h("small", { class: "lt-dim", text: t("Пока идёт цикл, ± в кольце правят его время; здесь — последняя запись журнала.") })),
      h("div", { class: "lt-box" }, h("b", { text: t("Добавить время вручную") }),
        h("div", { class: "lt-row lt-manual" }, type, topic, hours, h("span", { text: t("ч") }), mins, h("span", { text: t("мин") }),
          h("button", { class: "lt-primary", text: t("Добавить"), on: { click: add } }))),
      S.journalError && h("p", { class: "lt-error", text: S.journalError }),
      S.writeError && h("p", { class: "lt-error", text: t("Запись не удалась: {0}. Записи ({1}) ждут.", S.writeError, E.pendingCount()) }),
      E.pendingCount() > 0 && h("button", { text: t("Повторить запись ({0})", E.pendingCount()), on: { click: () => E.flushJournal() } }),
      days.length ? days.slice(0, shown).map(d => h("div", { class: "lt-day" },
        h("div", { class: "lt-day-head" }, h("b", { text: dateTitle(d.date, { weekday: "short", day: "numeric", month: "long", year: "numeric" }) }),
          h("span", { class: "lt-dim", text: [t("фокус {0}", clockOf(d.focusMs)), d.breakMs > 0 && t("перерывы {0}", clockOf(d.breakMs)), d.pauseMs > 0 && t("паузы {0}", clockOf(d.pauseMs))].filter(Boolean).join(" · ") })),
        dayBlock(d.date),
        h("table", { class: "lt-table" },
          h("thead", {}, h("tr", {}, [t("Тип"), t("Режим"), t("Тема"), t("Время"), t("Пауза"), t("Итог"), ""].map(lb => h("th", { text: lb })))),
          h("tbody", {}, d.rows.map(({ record: r, ms, pausedMs }) => editing == r.id && !formShown.has(r.id) && formShown.add(r.id)
            ? h("tr", { class: "lt-edit-row" }, h("td", { colSpan: 7 }, editForm(r)))
            : h("tr", { class: r.kind == "Focus" ? "lt-row-focus" : "" },
            h("td", { text: KIND()[r.kind] }), h("td", { text: r.manual ? t("{0} · вручную", MODE()[r.timerMode ?? "Countdown"]) : MODE()[r.timerMode ?? "Countdown"] }),
            r.kind == "Focus" ? topicTag(r.topic, "td") : h("td", { text: "—" }), h("td", { text: clockOf(ms) }),
            h("td", { text: pausedMs ? clockOf(pausedMs) : "—" }), h("td", { text: RESULT()[r.result] }),
            h("td", {}, h("button", { class: "lt-edit-btn", text: "✎", title: t("Изменить запись"), "aria-label": t("Изменить запись"), on: { click: () => { editing = r.id; render(); } } }))))))))
        : h("p", { class: "lt-dim", text: t("Журнал пуст. Сессии от 3 минут записываются сами; короче — можно добавить вручную.") }),
      days.length > shown && h("button", { class: "lt-add", text: t("Показать ещё"), on: { click: () => { shown += 14; render(); } } }),
      h("p", { class: "lt-dim", text: t("Файл: {0}", store.path("time/journal.json")) }),
    );
  }
  render();
  refresh();
  return { stop() { stopped = true; gen++; }, update(kind) {
    if (kind != "settings" && !root.contains(document.activeElement) && !(editing && E.data.records.some(r => r.id == editing))) render();
    if (kind == "day" || kind == "journal" || kind == "load") refresh();
  } };
}

const VIEWS = { settings: settingsView, stats: statsView, journal: journalView };
