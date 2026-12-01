// Background sender (Netlify "-background" function, may run up to 15 minutes). Sends the queued texts one by one with
// the chosen pause, checking before EVERY text whether the job was stopped. Long jobs hand over to a fresh run.
const crypto = require("crypto");
const { open } = require("./lib/blobs");
const { accounts, sendSms } = require("./lib/rc");
const { twSend } = require("./lib/tw");
const { addMsg } = require("./lib/inbox");
const cap = require("./lib/cap");

const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY = 86400000;
const RUN_MS = +process.env.SMS_RUN_MS || 12 * 60 * 1000;

async function run(ev) {
  const t0 = Date.now();
  const H = ev.headers || {}, b = JSON.parse(ev.body || "{}"), id = String(b.id || "").replace(/[^a-z0-9-]/gi, ""), seq = +b.seq;
  const want = crypto.createHmac("sha256", process.env.SESSION_SECRET || "").update("run:" + id + ":" + seq).digest();
  const got = Buffer.from(String(H["x-run-token"] || ""), "hex");
  if (!id || !process.env.SESSION_SECRET || got.length !== want.length || !crypto.timingSafeEqual(got, want)) { console.log("runner: token rejected for job", id); return { statusCode: 401 }; }
  console.log("runner: start job", id);
  const st = open(ev);
  const meta0 = await st.get("meta-" + id, { type: "json" });
  if (!meta0) return { statusCode: 404 };
  const acct = accounts().find(x => x.name === meta0.account);
  let res = (await st.get("res-" + id, { type: "json" })) || { pos: 0, results: [] };
  const hk = "hist-" + String(meta0.account).toUpperCase().replace(/[^A-Z0-9]/g, "_");
  let hist = (await st.get(hk, { type: "json" })) || {};
  for (const k of Object.keys(hist)) if (Date.now() - hist[k].d > 90 * DAY) delete hist[k];
  let usedBase = await cap.used(st, meta0.account), usedRun = 0;
  const live = async () => { const m = await st.get("meta-" + id, { type: "json" }); return m && m.status === "running" && m.seq === seq; };
  const save = async () => { res.beat = Date.now(); await st.setJSON("res-" + id, res); };

  res.started = res.started || Date.now(); await save();
  if (!acct) { res.fin = "failed"; res.err = "RingCentral user no longer configured."; await save(); return { statusCode: 200 }; }
  while (res.pos < meta0.recips.length) {
    if (!(await live())) return { statusCode: 200 };                                  // stopped (or superseded)
    if (Date.now() - t0 > RUN_MS) {                                                    // hand over to a fresh 15-minute run
      const host = H["x-forwarded-host"] || H.host;
      await save();
      await fetch(`https://${host}/.netlify/functions/sms-run-background`, { method: "POST", headers: { "content-type": "application/json", "x-run-token": ev.headers["x-run-token"] }, body: JSON.stringify({ id, seq }) });
      return { statusCode: 200 };
    }
    const r = meta0.recips[res.pos]; let rec = { s: "sent", e: "", t: new Date().toISOString() }, sid = "";
    for (let a = 0; a < 3; a++) {
      try { const out = await (meta0.provider === "twilio" ? twSend : sendSms)(acct, meta0.from, r.n, meta0.text); sid = (out && out.id) || ""; break; }
      catch (e) {
        if (e.status === 429 && a < 2) { await sleep(8000 * (a + 1)); continue; }
        rec = { s: "failed", e: String(e.message || e).slice(0, 300), t: new Date().toISOString() }; break;
      }
    }
    if (rec.s === "failed" && /21610|unsubscribed|opted out/i.test(rec.e)) {           // the person replied STOP: never text them again
      try { const dnc = (await st.get("dnc", { type: "json" })) || {}; dnc[r.n] = { d: Date.now(), by: "stop-reply" }; await st.setJSON("dnc", dnc); } catch (e) {}
    }
    if (rec.s === "sent" && meta0.provider === "twilio") { try { await addMsg(st, meta0.account, r.n, meta0.from, "out", meta0.text, { sid }); } catch (e) {} }   // so the inbox shows what was sent
    res.results[res.pos] = rec; res.pos++;
    if (rec.s === "sent") { usedRun++; try { await cap.set(st, meta0.account, usedBase + usedRun); } catch (e) {} }          // only real sends use up the daily allowance
    if (rec.s === "sent" || !cap.SYSTEMIC.test(rec.e)) { hist[r.n] = { d: Date.now(), ok: rec.s === "sent", ...(rec.s === "sent" ? {} : { bad: true }) }; await st.setJSON(hk, hist); }   // a failure caused by the setup (not the number) does not blacklist the number
    res.cf = rec.s === "failed" ? (res.cf || 0) + 1 : 0;
    const nf = res.results.filter(x => x && x.s === "failed").length;
    if (res.cf >= 3 || (res.pos >= 8 && nf * 100 / res.pos >= 25)) {                // too many failures: stop before the account gets flagged
      res.fin = "failed"; res.err = `Stopped automatically: ${nf} of ${res.pos} texts failed${res.cf >= 3 ? " (3 in a row)" : ""}. Last error: ${rec.e}`;
      await save(); return { statusCode: 200 };
    }
    if (rec.s === "failed" && /credential|login failed|not set|permission|authenticate|not one of/i.test(rec.e)) { res.fin = "failed"; res.err = rec.e; await save(); return { statusCode: 200 }; }
    await save();
    if (res.pos >= meta0.recips.length) break;
    const total = meta0.pause * 1000 * (0.7 + Math.random() * 0.6);
    for (let w = 0; w < total; w += 3000) { await sleep(Math.min(3000, total - w)); if (!(await live())) return { statusCode: 200 }; }
  }
  res.fin = "done"; await save();
  return { statusCode: 200 };
};

exports.handler = async (ev) => {
  try { return await run(ev); }
  catch (e) {
    console.log("runner crashed:", e && e.stack || e);
    try {
      const id = String((JSON.parse(ev.body || "{}")).id || "").replace(/[^a-z0-9-]/gi, "");
      const st = open(ev), res = (await st.get("res-" + id, { type: "json" })) || { pos: 0, results: [] };
      res.fin = "failed"; res.err = "Sender crashed: " + String(e && e.message || e).slice(0, 300); res.beat = Date.now(); await st.setJSON("res-" + id, res);
    } catch (e2) { console.log("could not record crash:", e2 && e2.message); }
    return { statusCode: 500 };
  }
};
