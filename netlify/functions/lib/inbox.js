// Text conversations (Twilio replies). One blob per conversation + one small index per user for the list.
const { nameKey } = require("./rc");
const digits = v => String(v || "").replace(/\D/g, "");
const thKey = (acc, contact) => "th-" + nameKey(acc) + "-" + digits(contact);
const idxKey = acc => "inbox-" + nameKey(acc);
const STOP_RX = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|optout|opt out)\s*[.!]*\s*$/i;

async function addMsg(st, acc, contact, ourNumber, dir, text, extra = {}) {
  const k = thKey(acc, contact), now = Date.now();
  const th = (await st.get(k, { type: "json" })) || { contact, to: ourNumber, msgs: [], unread: 0 };
  th.to = ourNumber || th.to;
  th.msgs.push({ d: dir, t: new Date(now).toISOString(), text: String(text).slice(0, 1600), ...extra });   // extra may hold sid, media, stop
  if (th.msgs.length > 200) th.msgs = th.msgs.slice(-200);
  if (dir === "in") th.unread = (th.unread || 0) + 1;
  if (extra.stop) th.stop = true;
  await st.setJSON(k, th);
  const ik = idxKey(acc), idx = (await st.get(ik, { type: "json" })) || {};
  idx[contact] = { last: now, preview: String(text).slice(0, 90) || (extra.media && extra.media.length ? "Picture" : ""), unread: th.unread || 0, to: th.to, dir, stop: !!th.stop };
  await st.setJSON(ik, idx);
  return th;
}
// merge old messages into a conversation without duplicates (same sid, or same direction+text within 2 minutes)
function mergeInto(th, list) {
  let added = 0;
  for (const m of list) {
    const tm = Date.parse(m.t);
    if (th.msgs.some(x => (m.sid && x.sid === m.sid) || (x.d === m.d && x.text === m.text && Math.abs(Date.parse(x.t) - tm) < 120000))) {
      if (m.sid) for (const x of th.msgs) {
        if (!x.sid && x.d === m.d && x.text === m.text && Math.abs(Date.parse(x.t) - tm) < 120000) x.sid = m.sid;
        if (x.sid === m.sid && m.media && m.media.length && !(x.media && x.media.length)) { x.media = m.media; if (x.text === "[picture or file received]") x.text = m.text; }   // fix pictures saved before pictures were supported
      }
      continue;
    }
    th.msgs.push({ d: m.d, t: m.t, text: String(m.text).slice(0, 1600), sid: m.sid || "", ...(m.media && m.media.length ? { media: m.media } : {}), ...(m.stop ? { stop: true } : {}) }); added++;
  }
  th.msgs.sort((x, y) => Date.parse(x.t) - Date.parse(y.t));
  if (th.msgs.length > 200) th.msgs = th.msgs.slice(-200);
  return added;
}
module.exports = { mergeInto, addMsg, thKey, idxKey, digits, STOP_RX };
