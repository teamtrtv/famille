/* Pont Supabase : remplace la base, les photos et le téléchargement de Claude.
   Connexion par lien envoyé par e-mail ; seules les adresses de la table allowed_users accèdent aux données. */
(() => {
  const URL_ = "https://iurvwafryqqdxswptmmm.supabase.co";
  const KEY = "sb_publishable_IiwTXCYaLA0t0zCQ6g8unw_94PGnGaT";
  const sb = window.supabase.createClient(URL_, KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  /* ---------- connexion ---------- */
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function overlay(html) {
    let o = document.getElementById("sb-gate");
    if (!o) {
      o = document.createElement("div");
      o.id = "sb-gate";
      o.setAttribute("role", "dialog");
      o.setAttribute("aria-modal", "true");
      o.style.cssText =
        "position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg,#F6F1E9);color:var(--tx,#22203A);font-family:'Plus Jakarta Sans',system-ui,sans-serif";
      document.body.appendChild(o);
    }
    o.innerHTML = `<div style="width:min(420px,100%);display:flex;flex-direction:column;gap:14px">${html}</div>`;
    return o;
  }
  const btn =
    "min-height:48px;border:0;border-radius:24px;background:var(--ac,#22203A);color:var(--on,#fff);font:inherit;font-weight:700;padding:0 20px;cursor:pointer";

  function showLogin(msg) {
    const o = overlay(`
      <h1 style="font-family:Fraunces,Georgia,serif;font-size:36px;margin:0">Famille</h1>
      <p style="margin:0;line-height:1.45">Entrez votre adresse e-mail : vous recevrez un lien pour vous connecter, sans mot de passe.</p>
      <form id="sb-f" style="display:flex;flex-direction:column;gap:10px">
        <label for="sb-e" style="font-weight:700">Adresse e-mail</label>
        <input id="sb-e" type="email" required autocomplete="email" inputmode="email" style="height:48px;border:1px solid var(--ln,#E4DDD2);border-radius:24px;padding:0 16px;font:inherit;background:var(--cd,#fff);color:inherit">
        <button style="${btn}">Recevoir mon lien</button>
      </form>
      <p id="sb-m" role="status" style="margin:0;min-height:1.4em">${msg ? esc(msg) : ""}</p>`);
    o.querySelector("#sb-f").onsubmit = async (ev) => {
      ev.preventDefault();
      const email = o.querySelector("#sb-e").value.trim().toLowerCase();
      const m = o.querySelector("#sb-m");
      m.textContent = "Envoi en cours…";
      const { error } = await sb.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: location.origin + location.pathname },
      });
      m.textContent = error
        ? "Le lien n’a pas pu être envoyé : " + error.message
        : "C’est envoyé. Ouvrez le lien reçu par e-mail (pensez aux courriers indésirables).";
    };
  }
  function showDenied(email) {
    const o = overlay(`
      <h1 style="font-family:Fraunces,Georgia,serif;font-size:30px;margin:0">Accès non autorisé</h1>
      <p style="margin:0;line-height:1.45">L’adresse <b>${esc(email)}</b> n’est pas autorisée à ouvrir cette appli. Demandez à son propriétaire de l’ajouter.</p>
      <button id="sb-o" style="${btn}">Changer d’adresse</button>`);
    o.querySelector("#sb-o").onclick = async () => {
      await sb.auth.signOut();
      location.reload();
    };
  }

  let signedIn = false;
  sb.auth.onAuthStateChange((ev, s) => {
    if (ev === "SIGNED_IN" && s && !signedIn && document.getElementById("sb-gate")) location.reload();
    if (ev === "SIGNED_OUT" && signedIn) location.reload();
  });

  const ready = (async () => {
    const { data } = await sb.auth.getSession();
    if (!data.session) {
      showLogin();
      return false;
    }
    const { data: ok, error } = await sb.rpc("is_member");
    if (error || !ok) {
      showDenied(data.session.user.email || "");
      return false;
    }
    signedIn = true;
    return true;
  })();

  /* ---------- base de données (même interface que celle de Claude) ---------- */
  const fail = (e) => {
    const st = e && (e.status || e.statusCode);
    const denied = (e && e.code === "42501") || st === 401 || st === 403 || /row-level security|jwt|not authorized/i.test((e && e.message) || "");
    const err = new Error((e && e.message) || "erreur réseau");
    err.code = denied ? "permission-denied" : "unavailable";
    return err;
  };
  const canon = (v) =>
    JSON.stringify(v, (k, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.keys(x).sort().reduce((o, kk) => ((o[kk] = x[kk]), o), {})
        : x
    );
  const ownSet = new Map(), ownDel = new Map();
  const sweep = () => {
    const lim = Date.now() - 60000;
    for (const m of [ownSet, ownDel]) for (const [k, v] of m) if (v.t < lim) m.delete(k);
  };
  const mkDoc = (id, data, pend) => ({ id, exists: true, data: () => data, metadata: { hasPendingWrites: !!pend } });

  const listeners = new Map();
  let channel = null, subscribedOnce = false, lastSync = 0;

  async function fetchAll(L) {
    const out = [], PAGE = 1000, lim = L.q.limit || Infinity;
    for (let from = 0; out.length < lim; from += PAGE) {
      let r = sb.from("docs").select("id,data").eq("collection", L.col);
      r = L.q.f ? r.order("data->" + L.q.f, { ascending: L.q.dir !== "desc" }) : r.order("id");
      const to = Math.min(from + PAGE, lim) - 1;
      const { data, error } = await r.range(from, to);
      if (error) throw fail(error);
      out.push(...data);
      if (data.length < to - from + 1) break;
    }
    return out;
  }
  const emit = (L, changes) => {
    if (L.dead) return;
    L.cb({
      empty: L.known.size === 0,
      size: L.known.size,
      docChanges: () => changes,
      docs: [...L.known.keys()].map((id) => mkDoc(id, L.data.get(id))),
    });
  };
  async function load(L) {
    try {
      const rows = await fetchAll(L);
      const seen = new Set(), changes = [];
      rows.forEach((r) => {
        seen.add(r.id);
        const j = canon(r.data);
        const had = L.known.has(r.id);
        if (had && L.known.get(r.id) === j) return;
        L.known.set(r.id, j);
        L.data.set(r.id, r.data);
        changes.push({ type: had ? "modified" : "added", doc: mkDoc(r.id, r.data) });
      });
      [...L.known.keys()].forEach((id) => {
        if (seen.has(id)) return;
        L.known.delete(id);
        L.data.delete(id);
        changes.push({ type: "removed", doc: mkDoc(id, {}) });
      });
      if (L.first || changes.length) {
        L.first = false;
        emit(L, changes);
      }
    } catch (e) {
      if (L.err) L.err(e);
    }
  }
  function onChange(p) {
    const row = p.eventType === "DELETE" ? p.old : p.new;
    if (!row || !listeners.has(row.collection)) return;
    sweep();
    const key = row.collection + "/" + row.id;
    let pend = false;
    if (p.eventType === "DELETE") {
      pend = ownDel.delete(key);
    } else {
      const o = ownSet.get(key);
      if (o && o.j === canon(row.data)) {
        pend = true;
        ownSet.delete(key);
      }
    }
    listeners.get(row.collection).forEach((L) => {
      if (L.first) return; // le chargement initial va le couvrir
      if (p.eventType === "DELETE") {
        if (!L.known.has(row.id)) return;
        L.known.delete(row.id);
        L.data.delete(row.id);
        emit(L, [{ type: "removed", doc: mkDoc(row.id, {}, pend) }]);
      } else {
        const had = L.known.has(row.id);
        L.known.set(row.id, canon(row.data));
        L.data.set(row.id, row.data);
        emit(L, [{ type: had ? "modified" : "added", doc: mkDoc(row.id, row.data, pend) }]);
      }
    });
  }
  const resyncAll = () => {
    if (Date.now() - lastSync < 3000) return;
    lastSync = Date.now();
    listeners.forEach((set) => set.forEach((L) => !L.first && load(L)));
  };
  function ensureChannel() {
    if (channel) return;
    channel = sb
      .channel("docs-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "docs" }, onChange)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          if (subscribedOnce) resyncAll();
          subscribedOnce = true;
        }
      });
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && resyncAll());
    addEventListener("online", resyncAll);
  }
  function listen(col, q, cb, err) {
    const L = { col, q, cb, err, known: new Map(), data: new Map(), first: true, dead: false };
    if (!listeners.has(col)) listeners.set(col, new Set());
    listeners.get(col).add(L);
    ensureChannel();
    load(L);
    return () => {
      L.dead = true;
      listeners.get(col).delete(L);
    };
  }

  const docRef = (col, id) => ({
    id,
    async set(data) {
      sweep();
      const key = col + "/" + id;
      ownSet.set(key, { j: canon(data), t: Date.now() });
      const { error } = await sb.from("docs").upsert({ collection: col, id, data, updated_at: new Date().toISOString() });
      if (error) {
        ownSet.delete(key);
        throw fail(error);
      }
    },
    async delete() {
      sweep();
      const key = col + "/" + id;
      ownDel.set(key, { t: Date.now() });
      const { error } = await sb.from("docs").delete().eq("collection", col).eq("id", id);
      if (error) {
        ownDel.delete(key);
        throw fail(error);
      }
    },
    async get() {
      const { data, error } = await sb.from("docs").select("data").eq("collection", col).eq("id", id).maybeSingle();
      if (error) throw fail(error);
      return { exists: !!data, id, data: () => (data ? data.data : undefined) };
    },
  });
  const query = (col, q) => ({
    orderBy: (f, dir) => query(col, { ...q, f, dir }),
    limit: (n) => query(col, { ...q, limit: n }),
    onSnapshot: (cb, err) => listen(col, q, cb, err),
  });
  const db = {
    collection: (col) => ({ doc: (id) => docRef(col, id), ...query(col, {}) }),
    doc: (path) => {
      const i = path.indexOf("/");
      return docRef(path.slice(0, i), path.slice(i + 1));
    },
  };

  /* ---------- photos ---------- */
  const assets = {
    async upload(blob) {
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[blob.type];
      if (!ext) {
        const e = new Error("Format de photo non accepté (JPEG, PNG ou WebP).");
        e.code = "unsupported_type";
        throw e;
      }
      const id = crypto.randomUUID() + "." + ext;
      const { error } = await sb.storage.from("photos").upload(id, blob, { contentType: blob.type });
      if (error) throw fail(error);
      return { id };
    },
  };
  window.__phUrl = (id) => sb.storage.from("photos").getPublicUrl(id).data.publicUrl;

  /* ---------- enregistrement de fichiers ---------- */
  const downloads = {
    async save({ filename, data }) {
      const a = document.createElement("a");
      const u = URL.createObjectURL(new Blob([data], { type: "text/plain;charset=utf-8" }));
      a.href = u;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 10000);
    },
  };

  window.claude = {
    async use(name) {
      if (!(await ready)) return null;
      return { db, assets, downloads }[name] || null; // sample, mcp… : non disponibles hors de Claude
    },
  };
})();
