/**
 * Lets your job-scout bot send an email from your own Gmail, only after you tap "Send it".
 * It runs in your Google account and may only SEND mail. It cannot read, search or delete any.
 *
 * 1. Paste this into a new project on https://script.google.com and save it.
 * 2. Choose "setup" next to the Run button, press Run and allow it. Copy the key it shows.
 * 3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Copy the web address.
 * 4. On your server, add GMAIL_SCRIPT_URL (the address) and GMAIL_SCRIPT_KEY (the key).
 *
 * "Anyone" only means that no Google sign-in is asked for. Without the key, nothing is sent.
 * To stop it for good: Deploy > Manage deployments > Archive.
 */
var MOST_A_DAY = 10;

/** Run this once. Run it again to replace a key that got out. */
function setup() {
  var key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('key', key);
  console.log('Emails you can still send today: ' + MailApp.getRemainingDailyQuota());
  console.log('GMAIL_SCRIPT_KEY=' + key);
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
