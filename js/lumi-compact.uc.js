// ==UserScript==
// @name           Luminoctis: Compacting
// @description    Рейка и полоса вкладок прячутся за край окна (настройки luminoctis.compact.sidebar / .tabstrip) и выезжают, когда мышь у своего края — как compact mode Zen. Адресная строка прячется родным compact mode Zen.
// ==/UserScript==

// Прячет и показывает CSS (chrome.css, раздел 12): при настройке элемент за краем окна, при атрибуте корня lumi-show-sidebar / lumi-show-tabstrip — на месте.
// Здесь — только когда показать: мышь (или перетаскиваемая вкладка) у края — у самого края лежит прозрачная «горячая зона»
// (над сайтом: мышь над сайтом до интерфейса не доходит); убрать — через 200 мс после ухода мыши, но не пока открыто меню или панель,
// не пока над элементом идёт перетаскивание и не пока мышь над ним или над выехавшей адресной строкой.
UC_API.Windows.waitWindowLoading(window).then(async () => {
  if (ChromeUtils.importESModule(Components.stack.filename.replace(/[^/]*$/, "lumi-paths.sys.mjs")).isLittleWindow(window)) return; // Little Zen: мод в нём ничего не делает
  const until = id => new Promise(done => {
    const look = () => document.getElementById(id) ? done(document.getElementById(id)) : setTimeout(look, 50);
    look();
  });
  const [rail, strip] = await Promise.all([until("lumi-rail"), until("lumi-tabstrip")]);
  const root = document.documentElement;
  const openPopups = new Set();
  const zones = [];
  // подсказки (tooltip) не держат панели: их popupshown иногда приходит уже после popuphidden, и панель «залипала». Подсказка из страницы настроек шлёт
  // popupshown на корень окна (не tooltip), поэтому запись без пары чистим по состоянию: держит только popup, который сейчас вправду открыт (popupOpen)
  window.addEventListener("popupshown", event => { if (event.target.localName != "tooltip") openPopups.add(event.target); }, true);
  const popupOpen = () => { for (const p of openPopups) if (p.state == "open") return true; else openPopups.delete(p); return false; };
  window.addEventListener("popuphidden", event => {
    openPopups.delete(event.target);
    zones.forEach(zone => zone.later());
  }, true);

  for (const zone of [
    { attr: "lumi-show-sidebar", el: rail, hot: "lumi-hot-left", pref: "luminoctis.compact.sidebar" },
    { attr: "lumi-show-tabstrip", el: strip, hot: "lumi-hot-top", pref: "luminoctis.compact.tabstrip" },
  ]) {
    const hot = Object.assign(document.createElement("div"), { id: zone.hot });
    document.getElementById("browser").append(hot);
    let timer, lastDrag = 0;
    // «своя» область: сам элемент, горячая зона, панель настроек (у рейки), выехавшая под полосой вкладок адресная строка
    const busy = () => popupOpen() || Date.now() - lastDrag < 400 || zone.el.matches(":hover") || hot.matches(":hover") ||
      (zone.el === strip && document.getElementById("zen-appcontent-navbar-wrapper").matches(":hover")) ||
      (zone.el === rail && document.getElementById("lumi-settings")?.matches(":not([hidden]):hover"));
    zone.later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => (busy() ? zone.later() : root.removeAttribute(zone.attr)), 200);
    };
    const show = () => {
      // атрибут lumi-show-tabstrip ещё и раскрывает адресную строку (chrome.css, раздел 2) — только если полоса вправду прячется
      if (zone.pref && !Services.prefs.getBoolPref(zone.pref, false)) return;
      root.setAttribute(zone.attr, "");
      zone.later(); // убирать сразу, как только мышь уйдёт и перетаскивание кончится (busy ниже), а не ждать события «ушла»
    };
    for (const target of [zone.el, hot]) {
      target.addEventListener("mouseenter", show);
      target.addEventListener("mouseleave", zone.later);
      target.addEventListener("dragover", () => { lastDrag = Date.now(); show(); }); // вкладку тянут над краем или над самим элементом
      target.addEventListener("dragleave", zone.later);
    }
    zones.push(zone);
  }

  // Родной compact mode Zen (атрибут корня zen-compact-mode) — не отдельное состояние, а следствие наших трёх переключателей «Прятать панели»:
  // рейка (luminoctis.compact.sidebar), полоса вкладок (.tabstrip), адресная строка (zen.view.compact.hide-toolbar — её прячет сам Zen, chrome.css разделы 2 и 12).
  // Режим включён ⇔ включён хоть один; держим его таким (при запуске, при смене любой из трёх настроек). Режим выключили руками (кнопка, Ctrl+Alt+C, команда «Compact mode»,
  // галочка в меню панели инструментов) — все три гаснут, комбинация запоминается (luminoctis.compact.restore: буквы s/t/a), включили — возвращается она (по умолчанию — только адрес).
  // Меню Zen (правый клик по панели / значку расширения → «Compact Mode»): «Hide sidebar» = рейка, «Hide toolbar» = адрес, «Hide both» = оба; полоса вкладок в эту
  // тройку не входит (в Zen такой панели нет) — её меню не трогает. Родные обработчики пунктов заменены своими, потому что они пишут zen.view.compact.hide-tabbar=true
  // (родной боковой панели Zen у нас нет, а Zen при этом сдвигает сайт на 8px) и не знают о рейке и полосе.
  const HIDE = "zen.view.compact.hide-toolbar", RESTORE = "luminoctis.compact.restore";
  const PREF = { s: "luminoctis.compact.sidebar", t: "luminoctis.compact.tabstrip", a: HIDE };
  const on = key => Services.prefs.getBoolPref(PREF[key], false);
  const anyOn = () => on("s") || on("t") || on("a");
  const zen = window.gZenCompactModeManager;
  let keepTimer, ownTimer, own = 0, bulk = false; // own — сколько событий Toggled ждём от наших же переключений режима (это не руки пользователя)
  const keepCompact = (left = 40) => {
    clearTimeout(keepTimer);
    const want = anyOn();
    if (!left || !zen || root.hasAttribute("popup-window") || (root.getAttribute("zen-compact-mode") === "true") === want) return;
    // пока Zen сам применяет запомненный режим при запуске (_wasInCompactMode) или идёт анимация, setter молча ничего не делает — ждём и проверяем снова
    if (zen._wasInCompactMode === undefined && !root.hasAttribute("zen-compact-animating")) { own++; clearTimeout(ownTimer); ownTimer = setTimeout(() => (own = 0), 3000); zen.preference = want; }
    keepTimer = setTimeout(() => keepCompact(left - 1), 500);
  };
  // что показывают пункты меню Zen: «Hide sidebar» — только рейка, «Hide toolbar» — только адрес, «Hide both» — оба; прочие сочетания — ни одного
  const updateMenu = () => {
    const [s, a] = [on("s"), on("a")], check = (id, value) => document.getElementById("zen-context-menu-compact-mode-" + id)?.toggleAttribute("checked", value);
    check("toggle", anyOn()); check("hide-sidebar", s && !a); check("hide-toolbar", a && !s); check("hide-both", s && a);
  };
  // одним действием: несколько настроек сразу, без промежуточных состояний (запоминаем итог, а не середину)
  const setPrefs = values => {
    bulk = true;
    try { for (const [key, value] of Object.entries(values)) Services.prefs.setBoolPref(PREF[key], value); } finally { bulk = false; }
    onPref();
  };
  const onPref = () => {
    if (bulk) return;
    if (anyOn()) Services.prefs.setStringPref(RESTORE, Object.keys(PREF).filter(on).join(""));
    updateMenu();
    keepCompact();
  };
  if (zen) {
    for (const key in PREF) Services.prefs.addObserver(PREF[key], onPref);
    window.addEventListener("unload", () => { for (const key in PREF) Services.prefs.removeObserver(PREF[key], onPref); }, { once: true });
    zen.updateContextMenu = updateMenu;
    zen.toggle = ignoreHover => { // команда «Compact mode» и сочетания клавиш зовут именно его
      if (anyOn()) setPrefs({ s: false, t: false, a: false });
      else {
        const saved = Services.prefs.getStringPref(RESTORE, "a") || "a";
        zen._ignoreNextHover = !!ignoreHover && !zen.preference;
        setPrefs({ s: saved.includes("s"), t: saved.includes("t"), a: saved.includes("a") });
      }
    };
    for (const [id, values] of [["sidebar", { s: true, a: false }], ["toolbar", { a: true, s: false }], ["both", { s: true, a: true }]]) {
      const item = document.getElementById("zen-context-menu-compact-mode-hide-" + id);
      if (!item) continue;
      const mine = item.cloneNode(true); // клон без родных обработчиков
      item.replaceWith(mine);
      mine.addEventListener("command", () => setPrefs(values));
    }
    updateMenu();
  }
  // Включили режим, пока в строке что-то было открыто / в фокусе (при запуске), — Zen ставит ей zen-compact-mode-active и снимает только при следующей
  // мутации (фокус атрибутов не меняет): строка оставалась раскрытой навсегда. Снимаем отметку сами, если держать её нечему (тот же селектор, что у Zen).
  const unstick = () => {
    const bar = document.getElementById("zen-appcontent-navbar-wrapper");
    if (bar.hasAttribute("zen-compact-mode-active") && !bar.querySelector(":where([panelopen], [open], #urlbar:focus-within, [breakout-extend]):not(.zen-compact-mode-ignore)"))
      window.gZenCompactModeManager._setElementExpandAttribute(bar, false, "zen-compact-mode-active");
  };
  // режим выключился не через toggle (прямой setter Zen): гасим все переключатели, чтобы вид не расходился с режимом
  window.addEventListener("ZenCompactMode:Toggled", event => {
    if (event.detail) setTimeout(unstick, 1000);
    if (own) { own--; keepCompact(); } else if (!event.detail && anyOn()) setPrefs({ s: false, t: false, a: false }); // переключили режим сами, а пока он менялся, настройки успели измениться — подгоняем снова
  });
  SessionStore.promiseAllWindowsRestored.then(() => keepCompact());

  // Прозрачный режим окна ([lumi-glass]): сквозь выехавшую панель видно то, что за окном, а не сайт. Для этого область сайтов
  // (#tabbrowser-tabpanels — она же Split view и закреп-окошко) режется clip-path ровно под панелями: рейка слева, полоса вкладок / адресная строка сверху.
  // Сайт не двигается и не перерисовывается. Размер реза считаем по живым прямоугольникам панелей на каждом кадре, пока идёт их
  // анимация (transitionrun / атрибуты) — клип едет синхронно с выездом, любое сочетание панелей и reduced-motion обходятся одинаково.
  // chrome.css, раздел 14: clip-path: var(--lumi-cut); вне стекла и в fullscreen переменная не действует.
  // Где работает размытие сайта (js/lumi-site-blur.uc.js, корню [lumi-site-blur]), клип не нужен: те же прямоугольники отдаются фильтру — под панелью виден размытый сайт.
  const nav = document.getElementById("zen-appcontent-navbar-wrapper"), panels = document.getElementById("tabbrowser-tabpanels");
  let cutUntil = 0, running = false, last = "";
  const cut = () => {
    let l = 0, t = 0, tp, right = root.hasAttribute("lumi-rail-right"); // рейка справа: её рез — у правого края
    if (root.hasAttribute("lumi-glass") && root.getAttribute("inDOMFullscreen") !== "true") {
      tp = panels.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      const rr = rail.getBoundingClientRect();
      l = right ? tp.right - rr.left : rr.right - tp.left;
      t = Math.max(strip.getBoundingClientRect().bottom, n.height > 20 ? n.bottom : 0) - tp.top; // свёрнутая строка (8px) — лишь невидимая зона показа
    }
    window.lumiSiteBlur?.set("compact-rail", l >= 1 ? (right ? { left: tp.right - l, top: tp.top, right: tp.right, bottom: tp.bottom } : { left: tp.left, top: tp.top, right: tp.left + l, bottom: tp.bottom }) : null);
    window.lumiSiteBlur?.set("compact-top", t >= 1 ? { left: tp.left, top: tp.top, right: tp.right, bottom: tp.top + t } : null);
    const value = l >= 1 || t >= 1 ? (right ? `inset(${Math.max(t, 0)}px ${Math.max(l, 0)}px 0 0)` : `inset(${Math.max(t, 0)}px 0 0 ${Math.max(l, 0)}px)`) : "";
    if (value != last) { last = value; value ? panels.style.setProperty("--lumi-cut", value) : panels.style.removeProperty("--lumi-cut"); }
  };
  const frame = () => { cut(); const dl = window.lumiDownloadsFx; if (dl && (dl.fx.hasAttribute("run") || dl.fx.querySelector(".lumi-dlfx-wave"))) dl.layout(); /* эффект загрузок едет за панелями */ if (Date.now() < cutUntil) requestAnimationFrame(frame); else running = false; };
  const kick = () => { cutUntil = Date.now() + 450; if (!running) { running = true; requestAnimationFrame(frame); } };
  new MutationObserver(kick).observe(root, { attributes: true });
  new MutationObserver(kick).observe(nav, { attributes: true, attributeFilter: ["zen-has-hover", "zen-has-implicit-hover", "style"] });
  for (const el of [rail, strip, nav]) el.addEventListener("transitionrun", kick);
  const prefs = ["luminoctis.compact.sidebar", "luminoctis.compact.tabstrip", "zen.view.compact.hide-toolbar", "luminoctis.rail.side"];
  for (const name of prefs) Services.prefs.addObserver(name, kick);
  window.addEventListener("unload", () => { for (const name of prefs) Services.prefs.removeObserver(name, kick); }, { once: true });
  window.addEventListener("resize", kick);
  kick();
});
