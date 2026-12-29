/**
 * Lets your job-scout bot send an email from your own Gmail, only after you tap "Send it".
 * It runs in your Google account and may only SEND mail. It cannot read, search or delete any.
 *
 * 1. Paste this into a new project on https://script.google.com and save it.
 * 2. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Allow it, and copy the web address.
 * 3. On your server, add GMAIL_SCRIPT_URL with that address. The bot then pairs with this script by itself.
 *
 * "Anyone" only means that no Google sign-in is asked for. The first bot to connect sets a long secret key,
 * and from then on nothing is sent without it. If your bot ever says "wrong key", run "setup" here once.
 * To stop it for good: Deploy > Manage deployments > Archive.
 */
var MOST_A_DAY = 10;

/** Forgets the paired bot, so the next one to connect is paired instead. */
function setup() {
  PropertiesService.getScriptProperties().deleteProperty('key');
  console.log('Ready to pair. Emails you can still send today: ' + MailApp.getRemainingDailyQuota());
}

function doPost(e) {
  var answer;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    answer = handle(JSON.parse(e.postData.contents), PropertiesService.getScriptProperties());
  } catch (err) {
    answer = { ok: false, error: String((err && err.message) || err).slice(0, 200) };
  } finally {
    lock.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify(answer)).setMimeType(ContentService.MimeType.JSON);
}

function handle(m, store) {
  var key = store.getProperty('key');
  if (!key && m.test && typeof m.key === 'string' && m.key.length >= 32) {
    store.setProperty('key', m.key);
    key = m.key;
  }
  if (!key || m.key !== key) return { ok: false, error: 'wrong key' };
  if (m.test) return { ok: true, left: MailApp.getRemainingDailyQuota() };

  // One plain address, so a mistake can never reach a list of people.
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[a-z]{2,}$/i.test(m.to || '')) return { ok: false, error: 'not one plain email address' };
  if (!m.id || !m.subject || !m.body) return { ok: false, error: 'something is missing' };

  var log = JSON.parse(store.getProperty('log') || '[]'); // [id, time], newest last
  if (log.some(function (x) { return x[0] === m.id; })) return { ok: true, already: true };
  var day = Date.now() - 24 * 60 * 60 * 1000;
  if (log.filter(function (x) { return x[1] > day; }).length >= MOST_A_DAY) return { ok: false, error: MOST_A_DAY + ' emails in one day is the limit' };

  var more = { name: m.name };
  if (m.file) more.attachments = [Utilities.newBlob(Utilities.base64Decode(m.file.data), 'application/pdf', m.file.name)];
  // Written down first: if anything fails half way, the same email can never go out twice.
  store.setProperty('log', JSON.stringify(log.concat([[m.id, Date.now()]]).slice(-150)));
  try {
    MailApp.sendEmail(m.to, m.subject, m.body, more);
  } catch (err) {
    store.setProperty('log', JSON.stringify(log));
    throw err;
  }
  return { ok: true };
}
