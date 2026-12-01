// Twilio "a message comes in" webhook: saves replies in the inbox. NOT behind the site login (Twilio calls it),
// so every request is checked with Twilio's signature (X-Twilio-Signature, made with TWILIO_AUTH_TOKEN).
// In Twilio: Phone Numbers -> your number -> Messaging -> "A message comes in" -> Webhook, HTTP POST ->
//   https://YOUR-SITE/.netlify/functions/twin
const crypto = require("crypto");
const { open } = require("./lib/blobs");
const { accounts, e164 } = require("./lib/rc");
const { twNumbers } = require("./lib/tw");
const { addMsg, STOP_RX } = require("./lib/inbox");

const xml = (code, body) => ({ statusCode: code, headers: { "content-type": "text/xml" }, body });
const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function signatureOk(ev, params) {
  const tok = process.env.TWILIO_AUTH_TOKEN, got = String((ev.headers || {})["x-twilio-signature"] || (ev.headers || {})["X-Twilio-Signature"] || "");
  if (!tok || !got) return false;
  const H = ev.headers || {}, host = H["x-forwarded-host"] || H.host, path = (ev.path || "/.netlify/functions/twin").split("?")[0];
  const urls = [ev.rawUrl, `https://${host}${path}`, `https://${host}/.netlify/functions/twin`].filter(Boolean);
  const data = Object.keys(params).sort().map(k => k + params[k]).join("");
  return urls.some(u => {
    const want = crypto.createHmac("sha1", tok).update(u + data).digest("base64");
    return want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
  });
}

exports.handler = async (ev) => {
  try {
    if (ev.httpMethod !== "POST") return xml(405, EMPTY);
    const raw = ev.isBase64Encoded ? Buffer.from(ev.body || "", "base64").toString("utf8") : (ev.body || "");
    const params = Object.fromEntries(new URLSearchParams(raw));
    if (!signatureOk(ev, params)) { console.log("twin: bad signature"); return xml(403, EMPTY); }
    const from = e164(params.From), to = e164(params.To), text = String(params.Body || "").trim(), media = [];
    for (let i = 0; i < Math.min(10, +params.NumMedia || 0); i++) if (params["MediaUrl" + i]) media.push({ url: params["MediaUrl" + i], type: params["MediaContentType" + i] || "" });
    if (!from || (!text && !media.length)) return xml(200, EMPTY);
    const list = accounts(), owner = list.find(a => twNumbers(a).includes(to)) || list[0];   // which user owns the number that was texted
    if (!owner) return xml(200, EMPTY);
    const st = open(ev), stop = STOP_RX.test(text);
    await addMsg(st, owner.name, from, to, "in", text, { sid: params.MessageSid || "", ...(media.length ? { media } : {}), ...(stop ? { stop: true } : {}) });
    if (stop) {                                                       // they asked to stop: never text them again
      const dnc = (await st.get("dnc", { type: "json" })) || {}; dnc[from] = { d: Date.now(), by: "stop-reply" }; await st.setJSON("dnc", dnc);
    }
    return xml(200, EMPTY);
  } catch (e) {
    console.log("twin error:", e && e.stack || e);
    return xml(200, EMPTY);                                          // never make Twilio retry in a loop
  }
};
