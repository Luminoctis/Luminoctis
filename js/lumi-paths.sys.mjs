// Адреса файлов мода для двух способов установки: fx-autoconfig (chrome://userscripts, chrome://userchrome) и Sine (chrome://sine/content/<id>/…).
// Без побочных эффектов. jsUrl — файл из js/ (рядом с этим); pageUrl — файл страниц (settings/…, home/…).
const sine = import.meta.url.startsWith("chrome://sine/");
export const jsUrl = name => new URL(name, import.meta.url).href;
export const pageUrl = rel => (sine ? new URL("../" + rel, import.meta.url).href : "chrome://userchrome/content/luminoctis/" + rel);
// Little Zen (маленькое окно Zen 1.25, Ctrl+Alt+клик по ссылке): обычный browser.xhtml с [zen-little-window] на корне. Мод в нём ничего не делает —
// скрипты окон выходят сразу, модули на всё приложение его пропускают. Корень Zen помечает до скриптов мода (ZenPreloadedScripts.js), запасной признак — аргументы окна.
export const isLittleWindow = win => {
  try {
    if (win?.document?.documentElement?.hasAttribute("zen-little-window")) return true;
    const a = win?.arguments?.[1];
    return a instanceof Ci.nsIPropertyBag2 && a.hasKey("zen-little-window");
  } catch { return false; }
};
