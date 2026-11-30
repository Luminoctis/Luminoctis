// ==UserScript==
// @name           Luminoctis: звуки
// @description    Звуки браузера: смена пространства/LumiTime/библиотека (nav), открытие/закрытие/переключение вкладок, клики по рейке, конец загрузки. Выключено по умолчанию (luminoctis.sounds.enabled).
// ==/UserScript==

// Файлы — sounds/<действие>.ogg: бывший пак «GX», синтезирован для Luminoctis (dev/make-gx-sounds.sh); glitch.ogg — Freesound CC0.
// Один файл на действие, при каждом проигрывании высота и громкость чуть гуляют (как в Opera GX).
// Играем через Web Audio: один AudioContext на окно, файлы декодированы заранее (HTMLAudioElement стартовал ~100 мс и глотал звуки по 10–20 мс).
// Chrome-документ не подпадает под запрет автозапуска — достаточно resume(). Контекст создаётся, только когда включены звуки или звук глитча (тогда разбирается только glitch.ogg, а между проигрываниями контекст на suspend()).
// Тестовый крючок: window.lumiSounds.log — последние события {action, src, rate, volume, played, ended}:
// played — звук реально запущен (контекст running, start() вызван), ended — графом отыгран до конца.
(() => {
  if (ChromeUtils.importESModule(Components.stack.filename.replace(/[^/]*$/, "lumi-paths.sys.mjs")).isLittleWindow(window)) return; // Little Zen: мод в нём ничего не делает
  if (!window.gBrowser) return; // окно без вкладок (всплывающее без панели): сюда нельзя падать — fx-autoconfig навсегда отключит скрипт для всех следующих окон
  const { pageUrl } = ChromeUtils.importESModule(Components.stack.filename.replace(/[^/]*$/, "lumi-paths.sys.mjs"));
  const { BrowserWindowTracker } = ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs");
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const P = "luminoctis.sounds.", START = "luminoctis.look.startup-glitch";
  const prefs = Services.prefs;
  // действие -> [множитель громкости, минимальный интервал мс, разброс высоты (доля), разброс громкости (доля)]
  const ACTIONS = {
    "tab-open": [1, 80, 0.01, 0.03], "tab-close": [1, 80, 0.01, 0.03], "tab-switch": [0.7, 80, 0.01, 0.03],
    click: [0.8, 60, 0.01, 0.03], download: [1, 300, 0, 0],
    nav: [1, 400, 0.01, 0.03], // смена пространства, LumiTime, библиотека Zen
    "task-done": [0.9, 150, 0.01, 0.03], // галочка у задачи в LumiNotes (играет страница Home)
    glitch: [0.8, 0, 0, 0],
  };
  const t0 = Date.now();
  const lastAt = {};
  const log = [];
  let count = 0; // всего событий (журнал обрезается до 50)
  let ctx = null;
  const bufs = new Map(); // src -> AudioBuffer | null (null: файл не читается/не декодируется)
  const loading = new Map(); // src -> Promise

  const sources = action => [pageUrl(`sounds/${action}.ogg`)];

  function load(src) {
    if (!loading.has(src) && !bufs.has(src)) {
      loading.set(src, fetch(src).then(r => r.arrayBuffer()).then(d => ctx.decodeAudioData(d))
        .then(b => bufs.set(src, b), () => bufs.set(src, null)).finally(() => loading.delete(src)));
    }
    return loading.get(src);
  }
  const preload = action => Promise.all(sources(action).map(load));
  const master = () => prefs.getBoolPref(P + "enabled", false);
  // звук глитча живёт отдельно от общего выключателя; нужен, только пока включён редкий или стартовый глитч
  const glitchOn = () => prefs.getBoolPref(P + "glitch.enabled", true) && prefs.getBoolPref(START, true);
  const wanted = () => master() ? Object.keys(ACTIONS) : glitchOn() ? ["glitch"] : [];

  function ensure(list = wanted()) {
    if (!ctx) ctx = new AudioContext();
    list.forEach(preload);
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    return ctx;
  }

  function play(action, { force = false, ignoreFocus = false, startup = false } = {}) {
    const cfg = ACTIONS[action];
    if (!cfg) return;
    if (!force && !(action === "glitch" ? prefs.getBoolPref(P + "glitch.enabled", true) : master() && prefs.getBoolPref(P + action + ".enabled", true))) return;
    const now = performance.now();
    if (now - (lastAt[action] ?? -1e9) < cfg[1]) return;
    lastAt[action] = now;
    const list = sources(action);
    const jitter = j => 1 + (Math.random() * 2 - 1) * j;
    // ×0.1: при той же отметке ползунка в 10 раз тише (просьба пользователя после 0.5.5)
    const volume = Math.min(1, Math.max(0, prefs.getIntPref(P + "volume", 10) / 100 * 0.1 * cfg[0] * jitter(cfg[3])));
    const rate = jitter(cfg[2]);
    // download — в одном окне (последнем активном), даже если браузер не в фокусе; остальное — только в активном окне
    // startup (стартовый глитч): первое окно процесса, но BrowserWindowTracker его в этот момент ещё может не знать — окно считаем «своим»
    const mine = startup || (ignoreFocus ? (BrowserWindowTracker.getTopWindow() ?? BrowserWindowTracker.orderedWindows[0]) === window : document.hasFocus());
    const entry = { action, src: list[0], rate, volume, played: false, ended: false };
    log.push(entry);
    count++;
    if (log.length > 50) log.shift();
    if (!mine || !volume) return;
    try {
      ensure(master() ? undefined : [action]);
      const go = () => {
        const buf = bufs.get(entry.src);
        if (!buf) return;
        const s = ctx.createBufferSource(), g = ctx.createGain();
        s.buffer = buf;
        s.playbackRate.value = rate;
        g.gain.value = volume;
        s.connect(g).connect(ctx.destination);
        s.onended = () => { entry.ended = true; };
        s.start();
        entry.played = true;
      };
      const run = () => ctx.state === "running" ? go() : ctx.resume().then(go, () => {});
      // файл ещё не декодирован: событие пропускаем (иначе звук запоздает), кроме «▶» в настройках и стартового глитча — их ждём
      if (bufs.has(entry.src)) run(); else if (force || startup) load(entry.src).then(run);
      // «▶» и глитч при выключенных общих звуках: потом снова отпустить устройство
      if ((force || action === "glitch") && !master()) setTimeout(() => { if (!master()) ctx?.suspend(); }, 3000);
    } catch {}
  }

  // применить настройки: общие звуки — всё и устройство занято; только звук глитча — глитч разобран, контекст на suspend(); иначе отпустить устройство
  function sync() {
    if (master()) return void ensure();
    const list = wanted();
    if (list.length) ctx ??= new AudioContext();
    list.forEach(preload);
    ctx?.suspend();
  }
  const prefObserver = { observe: sync };
  prefs.addObserver(P, prefObserver);
  prefs.addObserver(START, prefObserver);
  window.addEventListener("unload", () => { prefs.removeObserver(P, prefObserver); prefs.removeObserver(START, prefObserver); ctx?.close(); }, { once: true });
  sync();

  const settled = () => Date.now() - t0 > 5000; // восстановление сессии открывает десятки вкладок разом
  let openedAt = 0, navAt = -1e9;
  // nav: пока он недавно играл, tab-open/tab-switch/click молчат (иначе звуки накладываются)
  const nav = () => { if (!settled()) return; navAt = performance.now(); play("nav"); };
  const navNow = () => performance.now() - navAt < 250 || gZenWorkspaces.isChangingWorkspace; // только эхо самой смены: её TabSelect идёт сразу за слушателем
  const isTime = tab => tab?.hasAttribute("lumi-time-full") || tab?.linkedBrowser?.currentURI?.spec.startsWith(pageUrl("home/time.html"));
  gBrowser.tabContainer.addEventListener("TabOpen", e => { if (settled()) { openedAt = performance.now(); if (!isTime(e.target)) play("tab-open"); } });
  gBrowser.tabContainer.addEventListener("TabClose", () => { if (settled()) play("tab-close"); });
  // глитч (lumi-glitch) решает в своём TabSelect, порядок обработчиков не гарантирован — проверяем после них; при глитче играет только glitch
  gBrowser.tabContainer.addEventListener("TabSelect", () => { if (settled() && performance.now() - openedAt > 200) { const tab = gBrowser.selectedTab, ws = gZenWorkspaces.isChangingWorkspace; setTimeout(() => { if (ws || navNow()) return; if (isTime(tab)) nav(); else play("tab-switch"); }, 0); } });
  // смена пространства (родной слушатель Zen: один раз на реальную смену), мини-окно LumiTime, библиотека Zen
  gZenWorkspaces.addChangeListeners(() => nav());
  new MutationObserver(list => { if (list.some(m => [...m.addedNodes].some(n => n.id == "lumi-time-frame"))) nav(); }).observe(gBrowser.tabbox, { childList: true });
  const lib = document.querySelector("zen-library");
  let libOpen = false; // nav только при переходе «закрыта → открыта»
  if (lib) new MutationObserver(() => { const o = lib.hasAttribute("open"); if (o && !libOpen) nav(); libOpen = o; }).observe(lib, { attributes: true, attributeFilter: ["open"] });

  document.addEventListener("click", e => {
    if (e.target.closest?.("#lumi-time-tile") && !document.getElementById("lumi-time-frame")) return; // открытие: сыграет nav от появления окна
    if (e.target.closest?.("#lumi-spaces-button") && !lib?.hasAttribute("open")) return; // открывает библиотеку Zen: сыграет nav
    if (e.target.closest?.("#lumi-rail button, #lumi-rail toolbarbutton, #lumi-rail .lumi-pin, #lumi-pins .lumi-pin")) play("click");
  }, true);

  UC_API.Windows.waitWindowLoading(window).then(async () => {
    const list = await Downloads.getList(Downloads.ALL);
    const seen = new WeakSet(); // отметка своя у каждого окна: загрузка общая, играть может любое
    const view = { onDownloadChanged(d) { if (d.succeeded && !seen.has(d)) (seen.add(d), play("download", { ignoreFocus: true })); } };
    await list.addView(view);
    window.addEventListener("unload", () => list.removeView(view), { once: true });
  });

  window.lumiSounds = { play, ready: action => ctx ? preload(action) : Promise.resolve(), log, get count() { return count; }, ACTIONS, sources, get ctx() { return ctx; }, get decoded() { return bufs; } };
})();
