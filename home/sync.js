// Плашка «Синхронизация…» на Home: состояние — pref luminoctis.sync.state ("busy" пока идёт синхронизация после запуска или ручная; пишет js/lumi-sync.sys.mjs).
// Появляется с задержкой 0,35 с: очень короткая синхронизация не мигает. Ошибка — плашка тихо гаснет (строка в настройках мода).
import { JS } from "./paths.js";
const { t } = ChromeUtils.importESModule(JS("lumi-i18n.sys.mjs"));
const STATE = "luminoctis.sync.state";
const pill = Object.assign(document.createElement("div"), { id: "lumi-sync" });
pill.append(Object.assign(document.createElement("span"), { className: "lumi-sync-ring" }), Object.assign(document.createElement("span"), { textContent: t("Синхронизация…") }));
pill.setAttribute("role", "status");
document.body.append(pill);
let later = 0;
const apply = () => {
  clearTimeout(later);
  if (Services.prefs.getStringPref(STATE, "") == "busy") later = setTimeout(() => pill.setAttribute("data-on", ""), 350);
  else pill.removeAttribute("data-on");
};
Services.prefs.addObserver(STATE, apply);
window.addEventListener("unload", () => { clearTimeout(later); Services.prefs.removeObserver(STATE, apply); });
apply();
