// Background job: copies a user's earlier Twilio messages (both directions) into the inbox. Started by twinbox.js.
const crypto = require("crypto");
const { open } = require("./lib/blobs");
const { accounts, nameKey } = require("./lib/rc");
const { twList } = require("./lib/tw");
const { thKey, idxKey, mergeInto, STOP_RX } = require("./lib/inbox");

async function run(ev) {
  const H = ev.headers || {}, b = JSON.parse(ev.body || "{}"), name = String(b.account || ""), days = Math.min(365, Math.max(1, +b.days || 30)), ts = String(b.ts || "");
  const want = crypto.createHmac("sha256", process.env.SESSION_SECRET || "").update("imp:" + name + ":" + ts).digest();
  const got = Buffer.from(String(H["x-run-token"] || ""), "hex");
  if (!process.env.SESSION_SECRET || got.length !== want.length || !crypto.timingSafeEqual(got, want)) { console.log("import: token rejected"); return { statusCode: 401 }; }
  const a = accounts().find(x => x.name === name); if (!a) return { statusCode: 404 };
  const st = open(ev), pk = "imp-" + nameKey(name), prog = { status: "running", started: Date.now(), updated: Date.now(), days, found: 0, done: 0, total: 0, added: 0, truncated: false, error: "" };
  const save = async () => { prog.updated = Date.now(); await st.setJSON(pk, prog); };
  try {
    await save();
    const { msgs, truncated } = await twList(a, days, Date.now() + 12 * 60 * 1000);
    prog.found = msgs.length; prog.truncated = truncated; await save();
    const by = {}; for (const m of msgs) { if (STOP_RX.test(m.text) && m.d === "in") m.stop = true; (by[m.contact] = by[m.contact] || []).push(m); }
    const contacts = Object.keys(by); prog.total = contacts.length; await save();
    const dnc = (await st.get("dnc", { type: "json" })) || {}; let dncChanged = false; const upd = {};
    for (const c of contacts) {
      const k = thKey(name, c), th = (await st.get(k, { type: "json" })) || { contact: c, to: by[c][0].ours, msgs: [], unread: 0 };
      prog.added += mergeInto(th, by[c]);
      if (by[c].some(m => m.stop)) { th.stop = true; if (!dnc[c]) { dnc[c] = { d: Date.now(), by: "stop-reply" }; dncChanged = true; } }
      th.to = th.to || by[c][0].ours; await st.setJSON(k, th);
      const last = th.msgs[th.msgs.length - 1];
      upd[c] = { last: Date.parse(last.t), preview: last.text.slice(0, 90) || (last.media && last.media.length ? "Picture" : ""), unread: th.unread || 0, to: th.to, dir: last.d, stop: !!th.stop };
      if (++prog.done % 10 === 0) await save();
    }
    if (dncChanged) await st.setJSON("dnc", dnc);
    const ik = idxKey(name), idx = (await st.get(ik, { type: "json" })) || {};
    for (const c of Object.keys(upd)) if (!idx[c] || upd[c].last >= idx[c].last) idx[c] = { ...upd[c], unread: (idx[c] && idx[c].unread) || upd[c].unread };
    await st.setJSON(ik, idx);
    prog.status = "done"; await save();
  } catch (e) {
    console.log("import failed:", e && e.stack || e);
    prog.status = "failed"; prog.error = String(e && e.message || e).slice(0, 300); try { await save(); } catch (x) {}
  }
  return { statusCode: 200 };
}
exports.handler = run;
