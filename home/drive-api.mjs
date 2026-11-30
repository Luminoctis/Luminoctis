// Google Диск (REST v3) для LumiNotes: тонкая обёртка над fetch. Только стандартный JS: один код у мода (Zen) и у веб-приложения на телефоне.
// Доступ — scope drive.file: видны лишь файлы и папки, созданные самим приложением (поэтому папки Luminoctis/notes ищем и создаём сами).
//   createDrive({ getToken, fetch }) → { folder, list, read, create, update, remove }
//   getToken(force?) — асинхронно отдаёт access token; force === true просят после ответа 401 (обновить токен, а не вернуть кешированный).
//   fetch — как глобальный fetch (в проверках подменяется заглушкой Диска).
// Ответ 401 — один повтор с новым токеном; прочие ошибки бросают Error с полями status и body.
const API = "https://www.googleapis.com/drive/v3/files", UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const FIELDS = "id,name,modifiedTime,version";
const quote = s => `'${String(s).replace(/[\\']/g, "\\$&")}'`;
const mime = name => (/\.json$/i.test(name) ? "application/json" : "text/markdown");

export function createDrive({ getToken, fetch: doFetch = (...a) => fetch(...a) }) {
  async function call(url, init = {}) {
    for (let retry = 0; ; retry++) {
      const token = await getToken(retry > 0);
      const r = await doFetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
      if (r.status == 401 && !retry) continue;
      if (!r.ok) {
        const e = new Error(`Google Drive: HTTP ${r.status}`);
        e.status = r.status;
        e.body = await r.text().catch(() => "");
        throw e;
      }
      return r;
    }
  }
  const json = async (url, init) => (await call(url, init)).json();
  const query = q => `${API}?${new URLSearchParams({ q, fields: `nextPageToken,files(${FIELDS})`, pageSize: "1000", spaces: "drive" })}`;
  async function files(q) {
    const out = [];
    for (let page = "", i = 0; i < 50; i++) { // жёсткий лимит страниц
      const r = await json(query(q) + (page ? `&pageToken=${encodeURIComponent(page)}` : ""));
      out.push(...(r.files ?? []));
      if (!(page = r.nextPageToken)) break;
    }
    return out;
  }
  // multipart/related: метаданные JSON + текст файла
  const multipart = (meta, text) => {
    const b = "lumi" + Math.random().toString(36).slice(2);
    return { body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${meta.mimeType}; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`, type: `multipart/related; boundary=${b}` };
  };
  const known = new Map(); // путь → id папки (на жизнь объекта)
  return {
    // найти или создать вложенные папки ("Luminoctis/notes"), вернуть id последней
    async folder(path) {
      let parent = "root", acc = "";
      for (const name of String(path).split("/").filter(Boolean)) {
        acc += "/" + name;
        let id = known.get(acc);
        if (!id) {
          const hit = (await files(`name = ${quote(name)} and mimeType = '${FOLDER}' and ${quote(parent)} in parents and trashed = false`))[0];
          id = hit?.id ?? (await json(`${API}?fields=id`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }) })).id;
          known.set(acc, id);
        }
        parent = id;
      }
      return parent;
    },
    // [{id, name, modifiedTime, version}] — файлы папки (без вложенных папок и корзины)
    async list(folderId) {
      return (await files(`${quote(folderId)} in parents and trashed = false and mimeType != '${FOLDER}'`)).map(({ id, name, modifiedTime, version }) => ({ id, name, modifiedTime, version }));
    },
    read: async id => (await call(`${API}/${encodeURIComponent(id)}?alt=media`)).text(),
    // → {id, name, modifiedTime, version}
    async create(folderId, name, text) {
      const m = multipart({ name, parents: [folderId], mimeType: mime(name) }, text);
      return json(`${UPLOAD}?uploadType=multipart&fields=${FIELDS}`, { method: "POST", headers: { "Content-Type": m.type }, body: m.body });
    },
    update: (id, text) => json(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=media&fields=${FIELDS}`, { method: "PATCH", headers: { "Content-Type": "text/plain; charset=UTF-8" }, body: text }),
    // в корзину Диска (можно вернуть), не насовсем
    async remove(id) {
      await call(`${API}/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
    },
  };
}
