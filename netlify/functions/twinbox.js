// Inbox API (behind the site login AND each user's access code).
//   GET  ?action=list&account=NAME                   -> conversations of that user (newest first)
//   GET  ?action=thread&account=NAME&contact=+1...   -> the messages (marks them read)
//   POST {action:"reply", account, contact, text}    -> answers from the number the person texted
const { open } = require("./lib/blobs");
const crypto = require("crypto");
const { json, checkCode, pick, e164, nameKey } = require("./lib/rc");
const { twNumbers, twSend } = require("./lib/tw");
const { addMsg, thKey, idxKey } = require("./lib/inbox");
const cap = require("./lib/cap");
const DAY = 86400000, CAP = cap.CAP;

exports.handler = async (ev) => {
  try {
    const H = ev.headers || {}, given = H["x-access-code"] || H["X-Access-Code"], q = ev.queryStringParameters || {}, st = open(ev);
    if (ev.httpMethod === "GET") {
      const a = pick(q.account); checkCode(a, given);
      if (q.action === "list") {
        const idx = (await st.get(idxKey(a.name), { type: "json" })) || {};
        const threads = Object.keys(idx).map(c => ({ contact: c, ...idx[c] })).sort((x, y) => y.last - x.last).slice(0, 300);
        return json(200, { account: a.name, threads, unread: threads.reduce((n, t) => n + (t.unread || 0), 0) });
      }
      if (q.action === "thread") {
        const c = e164(q.contact); if (!c) return json(400, { error: "Bad number." });
        const th = await st.get(thKey(a.name, c), { type: "json" });
        if (!th) return json(200, { thread: null });
        if (th.unread) {
          th.unread = 0; await st.setJSON(thKey(a.name, c), th);
          const ik = idxKey(a.name), idx = (await st.get(ik, { type: "json" })) || {};
          if (idx[c]) { idx[c].unread = 0; await st.setJSON(ik, idx); }
        }
        return json(200, { thread: th });
      }
      if (q.action === "media") {                                       // a received picture/file, fetched with the Twilio login so it can be shown
        const sid = process.env.TWILIO_ACCOUNT_SID, user = process.env.TWILIO_API_KEY_SID || sid, pass = process.env.TWILIO_API_KEY_SECRET || process.env.TWILIO_AUTH_TOKEN, url = String(q.url || "");
        if (!sid || !pass) return json(500, { error: "Twilio is not set up in Netlify." });
        if (!url.startsWith(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages/`) || url.includes("..")) return json(400, { error: "Not a picture of this account." });
        const r = await fetch(url, { headers: { authorization: "Basic " + Buffer.from(user + ":" + pass).toString("base64") } });
        if (!r.ok) return json(502, { error: "Twilio could not give the picture (HTTP " + r.status + ")." });
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 4 * 1024 * 1024) return json(413, { error: "The picture is too large to show here (" + Math.round(buf.length / 1048576) + " MB). Open it in the Twilio Console." });
        return { statusCode: 200, headers: { "content-type": r.headers.get("content-type") || "application/octet-stream", "cache-control": "private, max-age=3600" }, isBase64Encoded: true, body: buf.toString("base64") };
      }
      if (q.action === "numbers") return json(200, { account: a.name, numbers: twNumbers(a) });
      if (q.action === "importstatus") return json(200, { progress: (await st.get("imp-" + nameKey(a.name), { type: "json" })) || null });
      return json(400, { error: "Unknown action." });
    }
    if (ev.httpMethod !== "POST") return json(405, { error: "Method not allowed." });
    const b = JSON.parse(ev.body || "{}"), a = pick(b.account); checkCode(a, given);
    if (b.action === "import") {                                      // copy earlier Twilio messages into the inbox (background job)
      const pk = "imp-" + nameKey(a.name), cur = await st.get(pk, { type: "json" });
      if (cur && cur.status === "running" && Date.now() - cur.updated < 5 * 60000) return json(200, { progress: cur });
      if ((process.env.SESSION_SECRET || "").length < 16) return json(500, { error: "SESSION_SECRET is not set in Netlify." });
      const ts = String(Date.now()), days = Math.min(365, Math.max(1, +b.days || 30)), host = H["x-forwarded-host"] || H.host;
      const token = crypto.createHmac("sha256", process.env.SESSION_SECRET).update("imp:" + a.name + ":" + ts).digest("hex");
      const prog = { status: "running", started: Date.now(), updated: Date.now(), days, found: 0, done: 0, total: 0, added: 0, truncated: false, error: "" };
      await st.setJSON(pk, prog);
      let r; try { r = await fetch(`https://${host}/.netlify/functions/twimport-background`, { method: "POST", headers: { "content-type": "application/json", "x-run-token": token }, body: JSON.stringify({ account: a.name, days, ts }) }); } catch (e) { r = { status: 0 }; }
      if (r.status !== 202 && r.status !== 200) { prog.status = "failed"; prog.error = `Could not start the import (HTTP ${r.status}). Make sure the latest files are deployed.`; await st.setJSON(pk, prog); return json(502, { error: prog.error }); }
      return json(200, { progress: prog });
    }
    if (b.action === "new") {                                         // a brand new message to any number
      const to = e164(b.to), from = e164(b.from), text = String(b.text || "").trim();
      if (!to) return json(400, { error: "Enter a valid US phone number." });
      if (!twNumbers(a).includes(from)) return json(403, { error: `${from || "That number"} is not one of ${a.name}'s Twilio numbers.` });
      if (!text || text.length > 1000) return json(400, { error: "Message must be 1-1000 characters." });
      const dnc = (await st.get("dnc", { type: "json" })) || {}, old = await st.get(thKey(a.name, to), { type: "json" });
      if (dnc[to] || (old && old.stop)) return json(403, { error: "This person asked to stop (or is on the do-not-text list). You cannot text them." });
      const used = await cap.used(st, a.name);
      if (used + 1 > CAP) return json(400, { error: `Daily limit: ${a.name} can send ${CAP} texts per day and has none left today.` });
      const out = await twSend(a, from, to, text);
      await cap.set(st, a.name, used + 1);
      const hk = "hist-" + nameKey(a.name), hist = (await st.get(hk, { type: "json" })) || {}; hist[to] = { d: Date.now(), ok: true }; await st.setJSON(hk, hist);   // so campaigns skip them later
      const th = await addMsg(st, a.name, to, from, "out", text, { sid: (out && out.id) || "" });
      return json(200, { thread: th });
    }
    if (b.action !== "reply") return json(400, { error: "Unknown action." });
    const c = e164(b.contact), text = String(b.text || "").trim();
    if (!c) return json(400, { error: "Bad number." });
    if (!text || text.length > 1000) return json(400, { error: "Message must be 1-1000 characters." });
    const th = await st.get(thKey(a.name, c), { type: "json" });
    if (!th) return json(404, { error: "No conversation with that number." });
    const dnc = (await st.get("dnc", { type: "json" })) || {};
    if (th.stop || dnc[c]) return json(403, { error: "This person asked to stop (or is on the do-not-text list). You cannot text them." });
    const from = e164(th.to);
    if (!twNumbers(a).includes(from)) return json(403, { error: `${from} is not one of ${a.name}'s Twilio numbers.` });
    const out = await twSend(a, from, c, text);
    const t2 = await addMsg(st, a.name, c, from, "out", text, { sid: (out && out.id) || "" });
    return json(200, { thread: t2 });
  } catch (e) {
    return json(e.status || 500, { error: e.message || "Server error" });
  }
};
