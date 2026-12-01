// Daily sending allowance: counts only texts that were ACTUALLY SENT (never reserved in advance), per user, per day in SMS_TZ
// (default America/New_York). Failed texts do not count.
const { nameKey } = require("./rc");
const TZ = process.env.SMS_TZ || "America/New_York";
const CAP = +process.env.SMS_DAILY_CAP || 200;
const today = (t = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(t);
const key = name => "sent-" + nameKey(name) + "-" + today();
async function used(st, name) { return +(await st.get(key(name), { type: "text" }) || 0); }
async function set(st, name, n) { await st.set(key(name), String(n)); }
// Errors that say something is wrong with the account/setup (not with that one phone number): such failures must not mark the number as "bad".
const SYSTEMIC = /credential|permission|authenticat|not set|not one of|unauthori[sz]ed|forbidden|token|rate|limit|suspend|balance|insufficient|20003|20429|21606|21608|21609|21611|21612|21408|OutboundSMS|HTTP 5|network|timeout|fetch failed/i;
module.exports = { CAP, today, used, set, SYSTEMIC };
