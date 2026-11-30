// ==UserScript==
// @name           Luminoctis: глитч
// @description    При запуске браузера (всю загрузку Zen первого окна, со звуком) и при закрытии настроек интерфейс «ломается»: RGB-сдвиг, дрожание, шум. Выключатель luminoctis.look.startup-glitch. window.lumiGlitch.run() — запустить сразу.
// ==/UserScript==

// Оверлей #lumi-glitch и атрибут lumi-glitch на корне живут только на время глитча (chrome.css, «Глитч»); в покое их нет совсем.
(() => {
  if (ChromeUtils.importESModule(Components.stack.filename.replace(/[^/]*$/, "lumi-paths.sys.mjs")).isLittleWindow(window)) return; // Little Zen: мод в нём ничего не делает
  const MS = 150;
  const root = document.documentElement;
  let busy = false, timer = 0;
  // RGB-сдвиг: красный канал уезжает на d px вправо, зелёный+синий влево, склейка screen; три силы — chrome.css крутит их по steps()
  const filters = () => {
    const NS = "http://www.w3.org/2000/svg", el = (t, a, ...k) => { const e = document.createElementNS(NS, t); for (const x in a) e.setAttribute(x, a[x]); e.append(...k); return e; };
    return el("svg", {}, ...[3, -4, 2].map((d, i) => el("filter", { id: `lumi-glitch-f${i + 1}`, x: 0, y: 0, width: "100%", height: "100%", "color-interpolation-filters": "sRGB" },
      el("feColorMatrix", { in: "SourceGraphic", values: "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0", result: "r" }),
      el("feOffset", { in: "r", dx: d, result: "ro" }),
      el("feColorMatrix", { in: "SourceGraphic", values: "0 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0", result: "c" }),
      el("feOffset", { in: "c", dx: -d, result: "co" }),
      el("feBlend", { in: "ro", in2: "co", mode: "screen" }))));
  };
  const stop = () => { clearTimeout(timer); busy = false; root.removeAttribute("lumi-glitch"); document.getElementById("lumi-glitch")?.remove(); };
  const run = (ms = MS, { silent = false } = {}) => {
    if (busy) return;
    busy = true;
    if (!silent) window.lumiSounds?.play("glitch");
    const fx = Object.assign(document.createElement("div"), { id: "lumi-glitch" });
    fx.append(filters(), ...["lumi-glitch-noise", "lumi-glitch-band", "lumi-glitch-band b2"].map(c => Object.assign(document.createElement("i"), { className: c })));
    const n = Math.max(1, Math.round(ms / MS)); // длиннее 150 мс — не медленное движение, а n быстрых всплесков (chrome.css крутит те же кадры n раз)
    root.style.setProperty("--lumi-glitch-ms", `${ms / n}ms`);
    root.style.setProperty("--lumi-glitch-n", n);
    root.append(fx);
    root.setAttribute("lumi-glitch", "");
    timer = setTimeout(stop, ms + 40); // таймер, а не animationend: при reduced-motion и в свёрнутом окне анимаций нет
  };
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Стартовый глитч: часть загрузки. Раз за запуск Zen, в первом окне (флаг — в default-ветке prefs, в профиль не пишется, живёт на процесс).
  // Zen держит интерфейс на opacity 0 (:root[zen-before-loaded]) до конца восстановления сессии; пока идёт глитч, корень несёт lumi-startup-glitch
  // и chrome.css отменяет это скрытие. Глитч стартует сразу при загрузке окна, идёт быстрыми всплесками по 150 мс и гаснет в конце всплеска после снятия
  // zen-before-loaded (не короче 300 мс и не дольше 6 с). Звук — в начале (после разбора glitch.ogg, не дольше 1 с, пока глитч идёт) и ещё раз в конце, если загрузка шла дольше 1,2 с.
  const DONE = "luminoctis.internal.startup-glitch-done", START = "luminoctis.look.startup-glitch", SND = "luminoctis.sounds.glitch.enabled";
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const startup = async ({ force = false } = {}) => {
    const G = window.lumiGlitch, def = Services.prefs.getDefaultBranch("");
    if (!force) {
      if (Services.prefs.getBoolPref(DONE, false)) return;
      def.setBoolPref(DONE, true);
    }
    if (!Services.prefs.getBoolPref(START, true) || reduced()) return;
    const sound = (wait = false) => Services.prefs.getBoolPref(SND, true) && (async () => {
      for (let i = 0; i < 20 && !window.lumiSounds; i++) await sleep(50); // lumi-sounds грузится после этого скрипта
      const S = window.lumiSounds;
      if (wait) await Promise.race([S?.ready("glitch"), sleep(1000)]); // файл разбирается дольше — звук с опозданием до ~1 с
      if (S && busy) S.play("glitch", { startup: true }); // глитч уже кончился — тишина; startup: окно ещё без фокуса и может не числиться верхним
    })();
    const zenDone = new Promise(res => {
      if (!root.hasAttribute("zen-before-loaded")) return res();
      const mo = new MutationObserver(() => { if (!root.hasAttribute("zen-before-loaded")) (mo.disconnect(), res()); });
      mo.observe(root, { attributes: true, attributeFilter: ["zen-before-loaded"] });
    });
    G.startupAt = Date.now(); G.zenAt = G.endAt = 0;
    root.setAttribute("lumi-startup-glitch", "");
    run(6000, { silent: true });
    const soundP = sound(true);
    await Promise.race([zenDone.then(() => { G.zenAt = Date.now(); }), sleep(6000)]); // потолок 6 с
    if (soundP) await Promise.race([soundP, sleep(Math.max(0, 1000 - (Date.now() - G.startupAt)))]); // быстрый старт Zen: глитч дотягивается до начала звука (не дольше 1 с), звук не теряется
    root.removeAttribute("lumi-startup-glitch");
    const el = Date.now() - G.startupAt, end = Math.max(300, Math.ceil(el / MS) * MS); // не короче 300 мс, гаснем в конце всплеска
    if (el > 1200) sound();
    clearTimeout(timer);
    timer = setTimeout(() => { G.endAt = Date.now(); stop(); }, end - el);
  };
  window.lumiGlitch = { startup, startupAt: 0, zenAt: 0, endAt: 0, run, stop, get active() { return busy; } };
  startup();
})();
