// Громкость медиа на странице (<video>/<audio>): миниплеер на рейке (js/lumi-rail.uc.js) спрашивает и меняет её через этот актор.
// Работает в каждом фрейме страницы (allFrames), в том числе во встроенных плеерах (YouTube embed).
// Выбранную на рейке громкость держим: сайт (реклама, смена сегмента) нередко возвращает свою — возвращаем нашу,
// пока пользователь сам не тронул громкость на странице (недавний настоящий ввод = его воля, наша забывается).
// Кроме самих медиа выставляем громкость самого сайта (его состояние и ползунок): через API плеера, иначе — ползунок громкости на странице.

// Сайты с API плеера: [хост, set(w, v) — выставить громкость 0..1, get(w) — прочитать]; w — окно страницы (wrappedJSObject).
// Не бросило — сайт обработан; бросило/нет такого API — запасной путь (ползунок). Остальным (YouTube Music, SoundCloud, Spotify, Tidal, Amazon…) — запасной путь.
const API = [
  [/^(www\.|m\.)?youtube(-nocookie)?\.com$/, () => {}], // у YouTube свой плеер (movie_player, см. site()) и ползунок за ним следует
  [/(^|\.)deezer\.com$/, (w, v) => w.dzPlayer.control.setVolume(v), w => w.dzPlayer.getVolume()],
  [/(^|\.)music\.yandex\.\w+$/, (w, v) => w.externalAPI.setVolume(v), w => w.externalAPI.getVolume()],
  [/(^|\.)(vk\.com|vk\.ru)$/, (w, v) => w.getAudioPlayer().setVolume(v)],
  [/(^|\.)music\.apple\.com$/, (w, v) => { w.MusicKit.getInstance().volume = v; }, w => w.MusicKit.getInstance().volume],
];
// Ползунок громкости: range / role=slider / tp-yt-paper-slider, у которого (или у предка) в названии volume/громкость; чужие ползунки не трогаем — берём, только если он один.
const SLIDER = "input[type=range], [role=slider], tp-yt-paper-slider";
const VOL = /volume|громк|(^|[^a-z])vol([^a-z]|$)/i;
const VOL_UP = '[data-testid*="volume" i], [data-test*="volume" i], [aria-label*="volume" i], [aria-label*="громк" i], [id*="volume" i]';
const sleep = (win, ms) => new Promise(r => win.setTimeout(r, ms));

export class LumiMediaChild extends JSWindowActorChild {
  want = new WeakMap(); // media -> {v: выбранная громкость на шкале сайта, mv: что стало у media.volume (у сайта с нормализацией/кривой оно другое)}
  lastInput = 0;
  quietUntil = 0; // пока сайт применяет нашу громкость, его volumechange не «чужой»
  hooked = false;
  sliding = false;
  pending = null;
  tabGain = 1; // громкость вкладки (меню вкладки): GainNode на каждом <audio>/<video>, 1 = без усиления
  tabCtx = null;
  tabNodes = new Map(); // media -> GainNode (Map, чтобы перебирать); createMediaElementSource у элемента можно вызвать один раз
  detachedNodes = new WeakMap(); // detached <audio> -> {source, gain}; ключ не удерживается сильно
  detachedGains = new Set(); // WeakRef на gain узлы коротких звуков
  detachedHooked = false;

  // new Audio() остаётся вне DOM. Ловим только play detached same-origin audio и не трогаем page volume.
  tabHookDetachedAudio() {
    if (this.detachedHooked) return;
    const doc = this.document, docUrl = doc?.location;
    if (!docUrl || !/^https?:$/.test(docUrl.protocol) || !this.isLoopback(docUrl.hostname)) return;
    const win = this.contentWindow, pageProto = win.wrappedJSObject.HTMLMediaElement?.prototype;
    const proto = win.HTMLMediaElement?.prototype, nativePlay = proto?.play, nativePause = proto?.pause;
    if (!pageProto || !nativePlay || !nativePause || !Cu?.exportFunction) return;
    const owner = this;
    Cu.exportFunction(function (...args) {
      const media = XPCNativeWrapper(this);
      try { if (media instanceof win.HTMLAudioElement) owner.attachDetached(media); } catch {}
      return Reflect.apply(nativePlay, media, args);
    }, pageProto, { defineAs: "play" });
    Cu.exportFunction(function (...args) {
      const media = XPCNativeWrapper(this);
      try { if (media instanceof win.HTMLAudioElement) owner.disconnectDetached(media); } catch {}
      return Reflect.apply(nativePause, media, args);
    }, pageProto, { defineAs: "pause" });
    this.detachedHooked = true;
  }

  attachDetached(media) {
    const doc = this.document, win = this.contentWindow;
    if (media.isConnected || media.localName != "audio" || !media.src) return;
    let url;
    try { url = new win.URL(media.currentSrc || media.src, doc.location.href); } catch { return; }
    const host = url.hostname.toLowerCase();
    if (!/^https?:$/.test(url.protocol) || !this.isLoopback(host) || url.origin != doc.location.origin) return;
    let nodes = this.detachedNodes.get(media), ctx = this.tabCtx;
    if (!nodes) {
      ctx ??= this.tabCtx = new win.AudioContext();
      const source = ctx.createMediaElementSource(media), gain = ctx.createGain();
      gain.gain.value = this.tabGain;
      source.connect(gain); gain.connect(ctx.destination);
      nodes = { source, gain, connected: true }; this.detachedNodes.set(media, nodes);
      this.detachedGains.add(new WeakRef(gain));
      media.addEventListener("ended", () => this.disconnectDetached(media));
    } else {
      nodes.gain.gain.value = this.tabGain;
      if (!nodes.connected) { nodes.source.connect(nodes.gain); nodes.gain.connect(ctx.destination); nodes.connected = true; }
    }
    if (ctx.state == "suspended") ctx.resume();
  }

  isLoopback(host) { host = host.toLowerCase(); return host == "localhost" || host == "::1" || host == "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host); }

  disconnectDetached(media) {
    const nodes = this.detachedNodes.get(media);
    if (!nodes?.connected) return;
    try { nodes.source.disconnect(); nodes.gain.disconnect(); nodes.connected = false; } catch {}
  }

  // Вешаем GainNode на media (и на добавленные позже — по событию play). shortcut: чужой источник без CORS после createMediaElementSource немеет — на 100% не трогаем
  tabAttach(m) {
    if (this.tabNodes.has(m) || !/^(audio|video)$/i.test(m.localName)) return;
    const win = this.contentWindow;
    this.tabCtx ??= new win.AudioContext();
    const g = this.tabCtx.createGain();
    this.tabCtx.createMediaElementSource(m).connect(g);
    g.connect(this.tabCtx.destination);
    this.tabNodes.set(m, g);
  }

  tabApply(gain) {
    this.tabGain = gain;
    this.tabHookDetachedAudio();
    for (const ref of this.detachedGains) { const node = ref.deref(); if (node) node.gain.value = gain; else this.detachedGains.delete(ref); }
    if (gain == 1 && !this.tabCtx) return 0; // ни разу не трогали — не перехватываем звук страницы
    if (!this.tabHooked) {
      this.tabHooked = true;
      this.document.addEventListener("play", e => { try { this.tabAttach(e.target); this.tabNodes.get(e.target).gain.value = this.tabGain; this.tabCtx.resume(); } catch {} }, true);
    }
    for (const m of this.document.querySelectorAll("video, audio")) try { this.tabAttach(m); } catch {}
    for (const g of this.tabNodes.values()) g.gain.value = gain;
    if (this.tabCtx?.state == "suspended") { // сайт без жеста пользователя держит контекст «на паузе»; выбор в меню — жест
      try { this.document.notifyUserGestureActivation(); } catch {}
      this.tabCtx.resume();
    }
    return this.tabNodes.size;
  }

  hook() {
    if (this.hooked) return;
    this.hooked = true;
    const doc = this.document;
    const seen = e => { if (e.isTrusted && (e.type != "pointermove" || e.buttons)) this.lastInput = Date.now(); };
    for (const t of ["pointerdown", "pointermove", "keydown", "wheel"]) doc.addEventListener(t, seen, true);
    doc.addEventListener("volumechange", e => {
      const m = e.target, w = this.want.get(m);
      if (!w || w.mv === undefined || (m.volume == w.mv && m.muted == (w.mv == 0)) || Date.now() < this.quietUntil) return;
      if (Date.now() - this.lastInput < 1500) this.want.delete(m); // менял пользователь на странице
      else if (this.site(w.v)) this.quietUntil = Date.now() + 600; // сайт сам пересчитает в media.volume
      else this.apply(m, w.v);
    }, true);
  }

  apply(m, v) {
    m.volume = v;
    m.muted = v == 0;
  }

  // Громкость самого сайта. true — нашли, чем выставить (API или ползунок); ползунок двигается асинхронно.
  site(v) {
    const w = this.contentWindow?.wrappedJSObject, host = this.document?.location?.hostname ?? "";
    if (!w) return false;
    let done = false;
    try { // плеер YouTube (и YouTube Music) хранит громкость сам и иначе вернёт её
      const p = w.document.getElementById("movie_player");
      if (p?.setVolume) { p.setVolume(Math.round(v * 100)); if (v) p.unMute(); done = true; }
    } catch {}
    const api = API.find(([re]) => re.test(host));
    try { if (api) { api[1](w, v); return true; } } catch {}
    try { return this.slider(v) || done; } catch { return done; }
  }

  // Подписанные ползунки громкости (все, их может быть два — YouTube Music); без своей подписи — только если у предка метка громкости и ползунок один.
  find() {
    const all = [...this.document.querySelectorAll(SLIDER)].filter(el => !el.disabled);
    const own = all.filter(el => VOL.test(["aria-label", "title", "id", "class", "name", "data-testid", "data-test"].map(a => el.getAttribute(a) ?? "").join(" ") + [...(el.labels ?? [])].map(l => l.textContent)));
    if (own.length) return own;
    const up = all.filter(el => el.parentElement?.closest(VOL_UP));
    return up.length == 1 ? up : [];
  }

  // Выставить ползунок так, как это делает пользователь: range/paper-slider — значение + input/change; div[role=slider] — мышь (hover, нажатие в нужной точке).
  // Подряд идущие значения склеиваются: пока идёт движение, запоминается только последнее.
  slider(v) {
    const els = this.find();
    if (!els.length) return false;
    this.pending = v;
    if (this.sliding) return true;
    this.sliding = true;
    (async () => {
      const win = this.contentWindow, ev = (T, type, o) => new win[T](type, { bubbles: true, cancelable: true, view: win, ...o });
      try {
        while (this.pending != null) {
          const v = this.pending;
          this.pending = null;
          for (const el of els) if (el.localName == "input") {
            const min = +el.min || 0, max = el.max ? +el.max : 100;
            el.value = min + v * (max - min);
            for (const t of ["input", "change"]) el.dispatchEvent(ev("Event", t));
          } else if (el.localName == "tp-yt-paper-slider") {
            el.wrappedJSObject.value = Math.round(v * (el.wrappedJSObject.max || 100));
            el.dispatchEvent(ev("Event", "change"));
          } else {
            el.dispatchEvent(ev("MouseEvent", "mouseover"));
            await sleep(win, 300); // ползунок раскрывается по наведению
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue; // не раскрылся — пропускаем
            const pos = r.height > r.width ? { clientX: r.left + r.width / 2, clientY: r.bottom - v * r.height } : { clientX: r.left + v * r.width, clientY: r.top + r.height / 2 };
            el.dispatchEvent(ev("MouseEvent", "mousedown", { ...pos, buttons: 1 }));
            this.document.dispatchEvent(ev("MouseEvent", "mouseup", pos));
            el.dispatchEvent(ev("MouseEvent", "mouseout"));
          }
        }
      } catch {}
      this.sliding = false;
    })();
    return true;
  }

  // Громкость на шкале сайта (API или ползунок); без неё у SoundCloud/Deezer, чьи <audio> вне документа, плеер не знал бы громкость вовсе
  read() {
    try {
      const get = API.find(([re]) => re.test(this.document.location.hostname))?.[2];
      if (get) return get(this.contentWindow.wrappedJSObject);
    } catch {}
    const el = this.find()[0];
    if (!el) return null;
    const num = a => parseFloat(el.getAttribute(a));
    const isIn = el.localName == "input";
    const min = (isIn ? +el.min : num("aria-valuemin")) || 0, max = (isIn ? +el.max : num("aria-valuemax")) || 100;
    const v = ((isIn ? +el.value : num("aria-valuenow")) - min) / (max - min);
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
  }

  receiveMessage({ name, data }) {
    const media = [...(this.document?.querySelectorAll("video, audio") ?? [])];
    if (name == "tabVolume") { // число 0..2 — выставить; без числа — прочитать {gain, nodes, state}
      if (typeof data == "number") this.tabApply(data);
      return { gain: this.tabGain, nodes: this.tabNodes.size, detached: [...this.detachedGains].map(r => r.deref()?.gain.value).filter(Number.isFinite), state: this.tabCtx?.state ?? null, real: [...this.tabNodes.values()].map(g => g.gain.value) };
    }
    if (name == "get") {
      const m = media.find(m => !m.paused) ?? media[0], site = this.read(); // шкала сайта первична: у YouTube Music громкость медиа — пересчёт ползунка (кривая)
      if (m) return { volume: site ?? (m.muted ? 0 : m.volume), playing: !m.paused };
      return site == null ? null : { volume: site, playing: true };
    }
    if (name == "set") { // число — итог (удерживаем); {v, drag} — ползунок ещё тянут: ставим, но не удерживаем (иначе наш же volumechange откатывает)
      // Где у сайта есть громкость (API/ползунок) — меняем её через сайт и во время перетаскивания: прямой media.volume ушёл бы мимо его кривой/нормализации и при отпускании громкость скакала бы.
      this.hook();
      const v = data?.v ?? data, drag = !!data?.drag, via = this.site(v);
      for (const m of media) {
        if (drag) this.want.delete(m); else this.want.set(m, { v, mv: via ? undefined : v });
        if (!via && (m.volume != v || m.muted != (v == 0))) this.apply(m, v);
      }
      if (via && media.length) { // своё изменение через сайт — не «чужое»
        this.quietUntil = Date.now() + 600;
        if (!drag) this.contentWindow.setTimeout(() => { for (const m of media) { const w = this.want.get(m); if (w?.v == v) w.mv = m.muted ? 0 : m.volume; } }, 700);
      }
      return media.length;
    }
    return null;
  }
}
