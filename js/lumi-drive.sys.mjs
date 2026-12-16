// ==UserScript==
// @name           Luminoctis: LumiNotes ↔ Google Диск
// @description    Вход в Google (Desktop-клиент, loopback + PKCE) и синхронизация папки notes с папкой Luminoctis/notes на Google Диске пользователя.
// ==/UserScript==

// Один экземпляр на приложение; грузит js/lumi-00-shim.uc.js. Логика слияния — home/drive-sync.mjs (общая с веб-приложением), REST — home/drive-api.mjs.
// Вход: nsIServerSocket на 127.0.0.1:<случайный порт> + вкладка Zen на accounts.google.com (code + PKCE S256, access_type=offline, scope drive.file);
// код меняется на токены на oauth2.googleapis.com/token. Refresh-токен — в хранилище паролей (origin chrome://weave — «хост учётных данных Sync»:
// движок паролей Sync такие записи не выгружает, about:logins их не показывает; свой realm), access-токен — только в памяти.
// Когда синхронизируем (пока подключено, как движок Mozilla): при запуске (после первого окна), ~3 с после записи листа/раскладки (lumi-notes-saved), при выходе (AsyncShutdown, не дольше tune.quitMs),
// при возврате сети и пробуждении, при фокусе окна (не чаще раза в tune.focusGap), раз в 5 минут, по кнопке. Проходы не параллельны: запрос во время прохода — один следующий.
// Свои записи в локальные листы SAVED не запускают (selfWrites); запись движком Mozilla — обычная локальная правка. Состояние — notes/.drive-sync.json.
import { setTimeout, clearTimeout, setInterval } from "resource://gre/modules/Timer.sys.mjs";
import { pageUrl, isLittleWindow } from "./lumi-paths.sys.mjs";
import { t, dir } from "./lumi-i18n.sys.mjs";

// Desktop-клиент проекта Google Cloud Luminoctis. Для приложений типа «Desktop» Google секретом его не считает (он есть в любой копии программы).
export const CLIENT_ID = "886157348485-hh67l00mvsedt1sss1otk68ggnfk8n8v.apps.googleusercontent.com";
export const CLIENT_SECRET = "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";
export const SCOPE = "https://www.googleapis.com/auth/drive.file";
export const APP_URL = "https://luminoctis.github.io/";
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth", TOKEN = "https://oauth2.googleapis.com/token", REVOKE = "https://oauth2.googleapis.com/revoke";
const ORIGIN = "chrome://weave", REALM = "Luminoctis Drive";
const STATE_FILE = "notes/.drive-sync.json", SAVED = "lumi-notes-saved", CHANGED = "lumi-notes-changed", TOPIC = "lumi-drive-status";
const LOGIN_TIMEOUT = 5 * 60_000, EVERY = 5 * 60_000, DELAY = 3000;
export const tune = { quitMs: 6000, focusGap: 45_000 }; // в проверках подменяются

// в проверках подменяются: fetch — вместо сети, open(url) — вместо вкладки Zen
export const net = { fetch: (...a) => fetch(...a), open: null };
const mod = rel => ChromeUtils.importESModule(pageUrl(rel));

let abortConnect = null, connected = false, running = null, again = false, timer = 0, dirty = false, lastRun = 0, access = null, refresh = null, connecting = false;
let quitAttempt = null, notesRevision = 0;
const status = { state: "idle", error: "", email: "", last: 0 }; // state: idle | syncing | error | offline | expired
const selfWrites = new Set();
const notify = () => Services.obs.notifyObservers(null, TOPIC, "");
const set = patch => { Object.assign(status, patch); notify(); };
const isNet = e => e?.name == "TypeError" || e?.name == "NetworkError";

// ---------- хранилище refresh-токена ----------
const findLogin = async () => { await Services.logins.initializationPromise; return (await Services.logins.searchLoginsAsync({ origin: ORIGIN, httpRealm: REALM }))[0] ?? null; };
async function saveLogin(email, token) {
  const info = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
  info.init(ORIGIN, null, REALM, email || "google", token, "", "");
  const old = await findLogin();
  if (old) await Services.logins.modifyLoginAsync(old, info); else await Services.logins.addLoginAsync(info);
  refresh = token;
}
async function dropLogin() {
  const old = await findLogin();
  if (old) await Services.logins.removeLoginAsync(old);
  refresh = access = null;
  connected = false;
}

// ---------- токены ----------
const form = o => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
async function accessToken(force = false) {
  if (!force && access && access.exp > Date.now() + 60_000) return access.token;
  refresh ??= (await findLogin())?.password ?? null;
  if (!refresh) throw Object.assign(new Error(t("Google Диск не подключён")), { expired: true });
  const r = await net.fetch(TOKEN, form({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: refresh, grant_type: "refresh_token" }));
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    if (j.error == "invalid_grant") { // отозван или истёк (в режиме тестирования Google — через 7 дней)
      await dropLogin();
      set({ state: "expired", email: "", error: t("Вход в Google истёк — подключите Диск заново") });
      throw Object.assign(new Error(status.error), { expired: true });
    }
    throw new Error(t("Google не принял вход: {0}", j.error ?? r.status));
  }
  access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
  return access.token;
}

// ---------- вход ----------
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const rand = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const esc = s => s.replace(/[^ -~]|[<>&"]/gu, c => `&#${c.codePointAt(0)};`); // страница-ответ — чистый ASCII
const page = (ok, text) => {
  const body = `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><title>Luminoctis</title></head><body style="font:18px system-ui,sans-serif;max-width:30em;margin:20vh auto;padding:0 1em;text-align:center"><h1 style="font-size:1.3em">${ok ? "&#10003; " : ""}Luminoctis</h1><p>${esc(text)}</p></body></html>`;
  return `HTTP/1.1 ${ok ? 200 : 400} OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n${body}`;
};
function serve(srv, onRequest) { // разбирает первую строку запроса; ответ возвращает onRequest(URL) (строка HTTP или null — 404)
  srv.asyncListen({
    onSocketAccepted(_, transport) {
      const input = transport.openInputStream(0, 0, 0), sis = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(Ci.nsIScriptableInputStream);
      sis.init(input);
      let data = "", handled = false;
      const reply = text => {
        try { const out = transport.openOutputStream(Ci.nsITransport.OPEN_BLOCKING, 0, 0); out.write(text, text.length); out.close(); } catch {}
        try { input.close(); transport.close(0); } catch {}
      };
      const handle = () => {
        if (handled) return;
        handled = true;
        let res = null;
        try { res = onRequest(new URL(/^GET (\S+)/.exec(data)?.[1] ?? "/", "http://127.0.0.1")); } catch {}
        reply(res ?? "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      };
      const pump = {
        onInputStreamReady(s) {
          try { data += sis.read(s.available()); } catch { return handle(); }
          if (data.includes("\r\n") || data.length > 8192) handle(); else s.asyncWait(pump, 0, 0, Services.tm.mainThread);
        },
      };
      input.asyncWait(pump, 0, 0, Services.tm.mainThread);
    },
    onStopListening() {},
  });
}
// Открывает вход Google во вкладке окна win; возвращает {email}. Ошибки: Error с понятным текстом (вкладку закрыли, отказ, таймаут 5 минут).
export async function connect(win) {
  if (connecting) throw new Error(t("Вход в Google уже идёт"));
  connecting = true;
  const srv = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  let tab = null, timeout = 0, finished = false;
  try {
    srv.init(-1, true, -1);
    const redirect = `http://127.0.0.1:${srv.port}/`, verifier = rand(48), state = rand(16);
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const url = `${AUTH}?${new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: redirect, response_type: "code", scope: SCOPE, code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent", state })}`;
    const code = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(t("Время ожидания входа вышло (5 минут)"))), LOGIN_TIMEOUT);
      abortConnect = () => reject(new Error(t("Вход отменён: вкладка закрыта")));
      serve(srv, u => {
        if (u.searchParams.get("state") != state || finished) return null; // чужие запросы (иконка, старые вкладки) — 404, ждём дальше
        if (u.searchParams.has("error")) { reject(new Error(t("Вход отменён в Google"))); return page(false, t("Не удалось подключить Google Диск. Закройте вкладку и попробуйте ещё раз.")); }
        const c = u.searchParams.get("code");
        if (!c) return null;
        resolve(c);
        return page(true, t("Google Диск подключён. Можно закрыть вкладку и вернуться в Zen."));
      });
      if (net.open) net.open(url);
      else {
        tab = win.gBrowser.addTrustedTab(url, { inBackground: false });
        win.gBrowser.selectedTab = tab;
        tab.addEventListener("TabClose", () => { if (!finished) reject(new Error(t("Вход отменён: вкладка закрыта"))); }, { once: true });
      }
    });
    finished = true;
    const r = await net.fetch(TOKEN, form({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, code, code_verifier: verifier, redirect_uri: redirect, grant_type: "authorization_code" }));
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.refresh_token) throw new Error(t("Google не принял вход: {0}", j.error ?? r.status));
    access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 };
    let email = "";
    try { // scope только drive.file: адрес — из about Диска
      const a = await net.fetch("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)", { headers: { Authorization: "Bearer " + access.token } });
      email = (await a.json()).user?.emailAddress ?? "";
    } catch {}
    await saveLogin(email, j.refresh_token);
    connected = true;
    set({ state: "idle", error: "", email });
    schedule(500);
    return { email };
  } finally {
    finished = true;
    connecting = false;
    abortConnect = null;
    clearTimeout(timeout);
    try { srv.close(); } catch {}
    if (tab && !tab.closing) try { win.gBrowser.removeTab(tab); } catch {}
  }
}
export const cancelConnect = () => abortConnect?.();
export async function disconnect() {
  clearTimeout(timer);
  timer = 0;
  const token = refresh ?? (await findLogin())?.password;
  await dropLogin();
  if (token) { const ctl = new AbortController(), k = setTimeout(() => ctl.abort(), 8000); try { await net.fetch(REVOKE, { ...form({ token }), signal: ctl.signal }); } catch {} clearTimeout(k); }
  try { await IOUtils.remove(mod("home/store.js").path(STATE_FILE), { ignoreAbsent: true }); } catch {} // без базы чужой список не прочитается как «всё удалено»
  set({ state: "idle", error: "", email: "", last: 0 });
}

// ---------- синхронизация ----------
function localAdapter() {
  const store = mod("home/store.js"), md = mod("home/notes-md.mjs");
  const ok = n => n == "boards.json" || /\.md$/i.test(n);
  return {
    async list() {
      const out = [];
      for (const name of (await store.list("notes")).filter(ok)) {
        let mtime = 0;
        try { mtime = (await IOUtils.stat(store.path("notes/" + name))).lastModified; } catch {}
        out.push({ name, mtime });
      }
      return out;
    },
    read: name => store.readText("notes/" + name, null),
    async write(name, text) {
      if (name == "boards.json") { selfWrites.add(name); return void (await md.writeLayout(JSON.parse(text))); }
      const stem = name.replace(/\.md$/i, "");
      if (!ok(name) || stem != md.cleanName(stem) || !stem) throw new Error("bad name: " + name); // l10n-skip: внутренняя ошибка
      selfWrites.add(stem);
      await md.writeRaw(stem, text);
    },
    async remove(name) {
      const stem = name.replace(/\.md$/i, "");
      selfWrites.add(stem);
      await md.trashFile(store.path("notes/" + name), stem);
    },
  };
}
async function doSync() {
  if (!connected) throw new Error(t("Google Диск не подключён"));
  dirty = false; // новые записи во время прохода снова выставят dirty
  lastRun = Date.now();
  set({ state: "syncing", error: "" });
  const store = mod("home/store.js"), { syncNotes, driveNotesAdapter } = mod("home/drive-sync.mjs"), { createDrive } = mod("home/drive-api.mjs");
  const saved = (await store.readJSON(STATE_FILE, null).catch(() => null)) ?? {};
  const files = saved.account == status.email && saved.files ? saved.files : {}; // другой аккаунт — прежняя база не годится
  const drive = createDrive({ getToken: accessToken, fetch: (...a) => net.fetch(...a) });
  try {
    const res = await syncNotes({ local: localAdapter(), remote: driveNotesAdapter(drive), state: { files } });
    const last = Date.now();
    await store.writeJSON(STATE_FILE, { version: 1, account: status.email, last, files: res.state.files });
    if (res.pulled.length || res.removedLocal.length) Services.obs.notifyObservers(null, CHANGED, ""); // открытые Home перечитают листы
    const bad = res.errors[0];
    set(bad ? { state: "error", error: t("Ошибка синхронизации: {0}", `${bad.name}: ${bad.error?.message ?? bad.error}`), last } : { state: "idle", error: "", last });
    return res;
  } finally {
    selfWrites.clear();
  }
}
// Запрос синхронизации: один проход за раз, запрос во время прохода — ещё один потом. auto — тихо глотает ошибки сети.
function request(auto) {
  if (!connected) return Promise.resolve(null);
  if (running) { again = true; return running; }
  // Сначала публикуем running: уведомление о старте может синхронно вызвать новый запрос.
  running = Promise.resolve().then(doSync).catch(e => {
    if (isNet(e)) set({ state: "offline", error: t("Нет связи с Google") });
    else if (!e?.expired) set({ state: "error", error: e?.message ?? String(e) });
    if (!auto) throw e;
    return null;
  }).finally(() => { running = null; if (again) { again = false; schedule(DELAY); } });
  return running;
}
export const syncNow = () => request(false);
function schedule(ms = DELAY) {
  if (connected && !timer) timer = setTimeout(() => { timer = 0; request(true); }, ms); // уже ждёт — не откладываем (при непрерывной правке проход всё равно случится)
}
export const getStatus = () => ({ ...status, connected, connecting });
export const TOPIC_STATUS = TOPIC;

Services.obs.addObserver({
  observe(_s, _t, name) {
    if (selfWrites.delete(name) || !connected) return;
    dirty = true;
    notesRevision++;
    schedule(DELAY);
  },
}, SAVED);
setInterval(() => { if (connected && !running) request(true); }, EVERY);

// Сеть вернулась / компьютер проснулся / вернулись в окно — как у Mozilla Sync
const wakeUp = () => { if (connected) schedule(DELAY); };
Services.obs.addObserver({ observe: (_s, topic, data) => { if (topic != "network:link-status-changed" || data == "up" || data == "changed") wakeUp(); } }, "network:link-status-changed");
Services.obs.addObserver({ observe: (_s, _t, data) => { if (data == "online") wakeUp(); } }, "network:offline-status-changed");
Services.obs.addObserver({ observe: wakeUp }, "wake_notification");
export const onFocus = () => { if (connected && Date.now() - lastRun > tune.focusGap) schedule(500); };
const hook = win => { try { if (!isLittleWindow(win)) win.addEventListener("focus", onFocus); } catch {} };
Services.obs.addObserver({ observe: hook }, "browser-delayed-startup-finished");
for (const win of Services.wm.getEnumerator("navigator:browser")) hook(win);

// Ждём идущий проход и сразу отправляем правки, появившиеся за время ожидания.
async function flushForQuit(attempt) {
  while (connected && !attempt.stopped) {
    if (running) {
      await running.catch(() => {});
    } else {
      if (!dirty && status.state == "idle") break;
      clearTimeout(timer);
      timer = 0;
      await request(true);
      if (status.state != "idle") break; // сбой повторит обычное расписание
    }
  }
  attempt.notesRevision = notesRevision;
}

function waitForQuit(attempt) {
  attempt.notesRevision = null;
  attempt.promise = Promise.race([flushForQuit(attempt), attempt.deadline]).catch(() => {});
  return attempt.promise;
}

// У попытки выхода один срок ожидания, даже если ранний проход уже завершился.
export function prepareQuit() {
  if (quitAttempt) return quitAttempt.promise;
  const { promise: deadline, resolve } = Promise.withResolvers();
  const attempt = {
    deadline,
    stopped: false,
    stop() {
      clearTimeout(timeout);
      attempt.stopped = true;
      resolve();
    },
  };
  const timeout = setTimeout(attempt.stop, tune.quitMs);
  quitAttempt = attempt;
  return waitForQuit(attempt);
}

export function cancelQuit() {
  quitAttempt?.stop();
  quitAttempt = null;
}

export function quitBlocker() {
  const attempt = quitAttempt;
  // Если после подготовки записали что-то ещё, ждём только до исходного срока.
  if (attempt && !attempt.stopped && attempt.notesRevision != null && attempt.notesRevision != notesRevision) {
    return waitForQuit(attempt);
  }
  return prepareQuit();
}
try { ChromeUtils.importESModule("resource://gre/modules/AsyncShutdown.sys.mjs").AsyncShutdown.profileBeforeChange.addBlocker("Luminoctis: Google Drive sync", quitBlocker); } catch (e) { console.warn("Luminoctis drive:", e); }

(async () => {
  try {
    const l = await findLogin();
    if (!l) return;
    connected = true;
    refresh = l.password;
    const st = await mod("home/store.js").readJSON(STATE_FILE, null).catch(() => null);
    set({ email: l.username == "google" ? "" : l.username, last: st?.last ?? 0 });
    // запуск: сразу, но после первого окна (его старт не задерживаем)
    if ([...Services.wm.getEnumerator("navigator:browser")].some(w => w.gBrowserInit?.delayedStartupFinished)) schedule(300);
    else { const o = { observe() { Services.obs.removeObserver(o, "browser-delayed-startup-finished"); schedule(1000); } }; Services.obs.addObserver(o, "browser-delayed-startup-finished"); }
  } catch (e) { console.warn("Luminoctis drive:", e); }
})();
