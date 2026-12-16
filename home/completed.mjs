// Общая для окон привязка выполненных карточек. Markdown остаётся источником задач.
import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import * as store from "./store.js";

const PHYSICS = "luminoctis.notes.physics";
const listeners = new Set();
let active, queue = Promise.resolve(), midnight;
export const enabled = () => Services.prefs.getBoolPref(PHYSICS, true);
export const whenSaved = () => queue;
const day = () => new Date().toDateString();
function notify() {
  for (const listener of listeners) {
    try { listener(); } catch (error) { console.error(error); }
  }
}
export function subscribe(listener) {
  listeners.add(listener);
  ready().then(listener);
  return () => listeners.delete(listener);
}
function scheduleDay() {
  clearTimeout(midnight);
  const next = new Date();
  next.setHours(24, 0, 0, 50);
  midnight = setTimeout(() => {
    notify();
    scheduleDay();
  }, Math.max(100, next.getTime() - Date.now()));
}
export function ready() {
  const path = store.path("completed.json");
  if (active?.path == path) return active.ready;
  const state = active = { path, items: [], positions: {} };
  state.ready = queue.then(async () => {
    try {
      const data = await IOUtils.readJSON(path);
      state.items = data.items.filter(item => item?.id && typeof item.text == "string" && item.day);
      if (data.day == day()) state.positions = data.positions ?? {};
    } catch (error) {
      if (error.name != "NotFoundError") {
        state.readOnly = true;
        console.error(error);
      }
    }
    scheduleDay();
  });
  return state.ready;
}
function persist() {
  const { path, readOnly, items, positions } = active;
  if (readOnly) return;
  const snapshot = { day: day(), items, positions };
  queue = queue.then(() => IOUtils.writeJSON(path, snapshot, { tmpPath: path + ".tmp" })).catch(console.error);
}
export function getCards() {
  if (!enabled() || !active) return [];
  const today = day();
  return active.items.filter(item => item.day == today).map(({ id, text }) => ({ id, text }));
}
export const getPositions = () => active?.positions ?? {};
export function savePositions(positions) {
  if (!active || !enabled()) return;
  active.positions = structuredClone(positions);
  persist();
}

// В .md нет ID. При перечитывании различаем одинаковые тексты номером в листе,
// при перемещении и редактировании в текущем окне сохраняем ID самого объекта.
const records = new WeakMap();
export function toggle(card) {
  records.set(card, card.check ? { id: Services.uuid.generateUUID().toString(), day: day() } : null);
}
export const expired = card => !!records.get(card) && records.get(card).day != day();
export function pileId(card) {
  const record = records.get(card);
  return card.check && record?.day == day() && enabled() ? record.id : null;
}
export function reconcile(boards) {
  if (!active || active.path != store.path("completed.json")) return;
  const key = item => JSON.stringify([item.sheet, item.text, item.index]);
  const saved = new Map(active.items.map(item => [key(item), item]));
  const items = [];
  for (const board of boards) {
    const counts = new Map();
    function visit(card) {
      const index = counts.get(card.text) ?? 0;
      counts.set(card.text, index + 1);
      if (card.check) {
        const info = { sheet: board.name, text: card.text, index };
        const match = (records.has(card) ? records.get(card) : saved.get(key(info))) ??
          (enabled() ? { id: Services.uuid.generateUUID().toString(), day: day() } : null);
        records.set(card, match);
        if (match) items.push({ id: match.id, day: match.day, ...info });
      } else records.delete(card);
      card.children.forEach(visit);
    }
    board.cards.forEach(visit);
  }
  if (JSON.stringify(items) == JSON.stringify(active.items)) return;
  active.items = items;
  const ids = new Set(getCards().map(item => item.id));
  active.positions = Object.fromEntries(Object.entries(active.positions).filter(([id]) => ids.has(id)));
  persist();
  notify();
}
Services.prefs.addObserver(PHYSICS, notify);
Services.prefs.addObserver(store.PREF, () => {
  active = null;
  if (listeners.size) ready().then(notify);
});
Services.obs.addObserver(() => { scheduleDay(); notify(); }, "wake_notification");
