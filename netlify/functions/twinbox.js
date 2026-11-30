// Inbox API (behind the site login AND each user's access code).
//   GET  ?action=list&account=NAME                   -> conversations of that user (newest first)
//   GET  ?action=thread&account=NAME&contact=+1...   -> the messages (marks them read)
//   POST {action:"reply", account, contact, text}    -> answers from the number the person texted
const { open } = require("./lib/blobs");
const { json, checkCode, pick, e164 } = require("./lib/rc");
const { twNumbers, twSend } = require("./lib/tw");
const { addMsg, thKey, idxKey } = require("./lib/inbox");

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
      return json(400, { error: "Unknown action." });
    }
    if (ev.httpMethod !== "POST") return json(405, { error: "Method not allowed." });
    const b = JSON.parse(ev.body || "{}"), a = pick(b.account); checkCode(a, given);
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
    await twSend(a, from, c, text);
    const t2 = await addMsg(st, a.name, c, from, "out", text);
    return json(200, { thread: t2 });
  } catch (e) {
    return json(e.status || 500, { error: e.message || "Server error" });
  }
};
