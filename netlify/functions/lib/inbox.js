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
  th.msgs.push({ d: dir, t: new Date(now).toISOString(), text: String(text).slice(0, 1600), ...extra });
  if (th.msgs.length > 200) th.msgs = th.msgs.slice(-200);
  if (dir === "in") th.unread = (th.unread || 0) + 1;
  if (extra.stop) th.stop = true;
  await st.setJSON(k, th);
  const ik = idxKey(acc), idx = (await st.get(ik, { type: "json" })) || {};
  idx[contact] = { last: now, preview: String(text).slice(0, 90), unread: th.unread || 0, to: th.to, dir, stop: !!th.stop };
  await st.setJSON(ik, idx);
  return th;
}
module.exports = { addMsg, thKey, idxKey, digits, STOP_RX };
