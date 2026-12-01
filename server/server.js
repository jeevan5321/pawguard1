const express = require('express')
const cors = require('cors')
const jwt = require('jsonwebtoken')
const crypto = require('crypto')
const Database = require('better-sqlite3')
const path = require('path')

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me'
const KEY = crypto.scryptSync(process.env.ENC_KEY || 'dev-enc-key-change-me', 'pawguard', 32)
const PROD = process.env.NODE_ENV === 'production'

// Email sending for login codes. Works with any SMTP provider (Brevo, Gmail app password, a self-hosted server...).
// Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM. Without SMTP_HOST the server runs in test mode.
const mailer = process.env.SMTP_HOST
  ? require('nodemailer').createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true' || Number(process.env.SMTP_PORT) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null
// Push notifications (Web Push). Create keys once with:  npx web-push generate-vapid-keys
// then set VAPID_PUBLIC and VAPID_PRIVATE. Without them, alerts still show inside the app.
const webpush = process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE ? require('web-push') : null
if (webpush) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@pawguard.app', process.env.VAPID_PUBLIC, process.env.VAPID_PRIVATE)

const sendCode = (to, code) => mailer.sendMail({
  from: process.env.SMTP_FROM || process.env.SMTP_USER,
  to,
  subject: `Your PawGuard code: ${code}`,
  text: `Your PawGuard login code is ${code}.\n\nIt expires in 5 minutes. If you did not ask for it, ignore this email.`,
})

// Simple in-memory limits per IP address, per hour
const limit = (max) => {
  const hits = new Map()
  return (ip) => {
    const now = Date.now(), list = (hits.get(ip) || []).filter((t) => now - t < 3600000)
    list.push(now); hits.set(ip, list)
    return list.length > max
  }
}
const tooMany = limit(10)        // code emails
const tooManyLogins = limit(30)  // password tries

// AES-256-GCM encryption for sensitive data stored in the database
const enc = (t) => {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv)
  const d = Buffer.concat([c.update(String(t), 'utf8'), c.final()])
  return [iv, c.getAuthTag(), d].map((b) => b.toString('base64')).join('.')
}
const dec = (s) => {
  const [iv, tag, d] = s.split('.').map((x) => Buffer.from(x, 'base64'))
  const c = crypto.createDecipheriv('aes-256-gcm', KEY, iv)
  c.setAuthTag(tag)
  return Buffer.concat([c.update(d), c.final()]).toString('utf8')
}
const hash = (t) => crypto.createHmac('sha256', KEY).update(t).digest('hex')

// Passwords are stored as salted scrypt hashes, never as text
const hashPwd = (pw) => {
  const salt = crypto.randomBytes(16)
  return 'scrypt$' + salt.toString('base64') + '$' + crypto.scryptSync(pw, salt, 64).toString('base64')
}
const checkPwd = (pw, stored) => {
  try {
    const [, salt, h] = stored.split('$')
    const a = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 64), b = Buffer.from(h, 'base64')
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  } catch { return false }
}

// On Railway, a mounted volume keeps the database safe across redeploys
const db = new Database(path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH || '.', 'pawguard.db'))
db.exec(`
 CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email_hash TEXT UNIQUE, name_enc TEXT, phone_enc TEXT);
 CREATE TABLE IF NOT EXISTS otps (email_hash TEXT PRIMARY KEY, code_hash TEXT, expires INTEGER, tries INTEGER DEFAULT 0, name_enc TEXT, phone_enc TEXT);
 CREATE TABLE IF NOT EXISTS pets (id TEXT PRIMARY KEY, owner_id INTEGER, name TEXT, species TEXT, breed TEXT, birth_date TEXT, collar_code TEXT, battery INTEGER);
 CREATE TABLE IF NOT EXISTS docs (id INTEGER PRIMARY KEY AUTOINCREMENT, pet_id TEXT, owner_id INTEGER, title TEXT, image_enc TEXT, created INTEGER);
 CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER, text TEXT, created INTEGER);
`)
const note = (uid, text) => db.prepare('INSERT INTO notes (owner_id, text, created) VALUES (?,?,?)').run(uid, text, Date.now())


// ---- Collar, safe zone and pet photo support ----
db.exec(`
 CREATE TABLE IF NOT EXISTS zones (pet_id TEXT PRIMARY KEY, lat REAL, lng REAL, radius INTEGER);
 CREATE TABLE IF NOT EXISTS positions (id INTEGER PRIMARY KEY AUTOINCREMENT, pet_id TEXT, lat REAL, lng REAL, battery INTEGER, outside INTEGER, created INTEGER);
 CREATE TABLE IF NOT EXISTS commands (id INTEGER PRIMARY KEY AUTOINCREMENT, pet_id TEXT, type TEXT, done INTEGER DEFAULT 0, created INTEGER);
 CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, pet_id TEXT, owner_id INTEGER, kind TEXT, text TEXT, created INTEGER);
 CREATE TABLE IF NOT EXISTS photos (pet_id TEXT PRIMARY KEY, image_enc TEXT);
 CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER, endpoint TEXT UNIQUE, sub_enc TEXT);
 CREATE TABLE IF NOT EXISTS seen (pet_id TEXT PRIMARY KEY, ts INTEGER);
`)
try { db.exec('ALTER TABLE users ADD COLUMN pwd_hash TEXT') } catch {}
try { db.exec('ALTER TABLE otps ADD COLUMN pwd_hash TEXT') } catch {}
try { db.exec('ALTER TABLE users ADD COLUMN email_enc TEXT') } catch {} // already there

// Each collar gets a secret key derived from its code. Flash it into the collar firmware.
const collarKey = (code) => hash('collar:' + code).slice(0, 16)

const distance = (lat1, lng1, lat2, lng2) => {
  const R = 6371000, r = (d) => d * Math.PI / 180
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 +
    Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

// Sends a push to every phone the owner enabled alerts on, plus an email backup for serious alerts.
const notify = async (ownerId, title, text, email) => {
  if (webpush) {
    const subs = db.prepare('SELECT id, sub_enc FROM push_subs WHERE owner_id = ?').all(ownerId)
    for (const sub of subs) {
      try { await webpush.sendNotification(JSON.parse(dec(sub.sub_enc)), JSON.stringify({ title, body: text }), { TTL: 3600, urgency: 'high' }) }
      catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE id = ?').run(sub.id) // phone unsubscribed
        else console.error('Push failed:', err.statusCode || err.message)
      }
    }
  }
  if (email && mailer) {
    const u = db.prepare('SELECT email_enc FROM users WHERE id = ?').get(ownerId)
    if (u?.email_enc) {
      try { await mailer.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: dec(u.email_enc), subject: title, text }) }
      catch (err) { console.error('Alert email failed:', err.message) }
    }
  }
}

// Saves an alert, shows it in the app, and notifies the owner.
// The same kind of alert is not repeated within windowMs (10 minutes unless said otherwise).
const TITLES = { cut: 'Collar cut!', fence: 'Left the safe zone', battery: 'Low collar battery', offline: 'Collar offline' }
const raise = (pet, kind, text, windowMs = 10 * 60 * 1000) => {
  const recent = db.prepare('SELECT 1 FROM alerts WHERE pet_id = ? AND kind = ? AND created > ?').get(pet.id, kind, Date.now() - windowMs)
  if (recent) return
  db.prepare('INSERT INTO alerts (pet_id, owner_id, kind, text, created) VALUES (?,?,?,?,?)').run(pet.id, pet.owner_id, kind, text, Date.now())
  note(pet.owner_id, text)
  notify(pet.owner_id, `PawGuard: ${TITLES[kind] || 'Alert'}`, text, kind !== 'battery').catch((e) => console.error(e.message))
}

const app = express()
app.set('trust proxy', 1) // Railway and most hosts sit behind a proxy
app.use(cors())
app.use(express.json({ limit: '8mb' }))

const auth = (req, res, next) => {
  try { req.uid = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET).uid; next() }
  catch { res.status(401).json({ error: 'Please log in again.' }) }
}

app.post('/api/otp/request', async (req, res) => {
  if (PROD && !mailer) return res.status(503).json({ error: 'Email sending is not set up on the server yet.' })
  if (tooMany(req.ip)) return res.status(429).json({ error: 'Too many requests. Try again in an hour.' })
  const email = (req.body.email || '').trim().toLowerCase()
  const { mode, name, phone, password } = req.body
  if (!email.includes('@')) return res.status(400).json({ error: 'Enter a valid email.' })
  if (!['signup', 'reset'].includes(mode)) return res.status(400).json({ error: 'Log in with your email and password.' })
  if (typeof password !== 'string' || password.length < 8 || password.length > 100) return res.status(400).json({ error: 'Choose a password of at least 8 characters.' })
  const eh = hash(email)
  const exists = db.prepare('SELECT id FROM users WHERE email_hash = ?').get(eh)
  if (mode === 'signup') {
    if (!name?.trim() || !phone?.trim()) return res.status(400).json({ error: 'Enter your name and phone number.' })
    if (exists) return res.status(409).json({ error: 'That email already has an account. Try logging in.' })
  } else if (!exists) return res.status(404).json({ error: 'No account with that email. Create one first.' })
  const old = db.prepare('SELECT expires FROM otps WHERE email_hash = ?').get(eh)
  if (old && old.expires - 4 * 60 * 1000 > Date.now()) return res.status(429).json({ error: 'A code was just sent. Wait a minute before asking again.' })
  const code = String(crypto.randomInt(100000, 1000000))
  db.prepare('INSERT OR REPLACE INTO otps (email_hash, code_hash, expires, tries, name_enc, phone_enc, pwd_hash) VALUES (?,?,?,0,?,?,?)')
    .run(eh, hash(code), Date.now() + 5 * 60 * 1000, name ? enc(name.trim()) : null, phone ? enc(phone.trim()) : null, hashPwd(password))
  if (mailer) {
    try { await sendCode(email, code) }
    catch (err) {
      console.error('Could not send login email:', err.message)
      db.prepare('DELETE FROM otps WHERE email_hash = ?').run(eh)
      return res.status(502).json({ error: 'Could not send the email. Please try again.' })
    }
    return res.json({ ok: true })
  }
  console.log(`[test mode] login code for ${email}: ${code}`)
  res.json({ ok: true, devCode: PROD ? undefined : code })
})

app.post('/api/otp/verify', (req, res) => {
  const eh = hash((req.body.email || '').trim().toLowerCase())
  const row = db.prepare('SELECT * FROM otps WHERE email_hash = ?').get(eh)
  if (!row || row.expires < Date.now()) return res.status(400).json({ error: 'Code expired. Request a new one.' })
  if (row.tries >= 5) return res.status(429).json({ error: 'Too many attempts. Request a new code.' })
  if (row.code_hash !== hash(String(req.body.code || '').trim())) {
    db.prepare('UPDATE otps SET tries = tries + 1 WHERE email_hash = ?').run(eh)
    return res.status(400).json({ error: 'That code is not right.' })
  }
  db.prepare('DELETE FROM otps WHERE email_hash = ?').run(eh)
  let user = db.prepare('SELECT id FROM users WHERE email_hash = ?').get(eh)
  if (!user) {
    const r = db.prepare('INSERT INTO users (email_hash, name_enc, phone_enc, pwd_hash) VALUES (?,?,?,?)').run(eh, row.name_enc, row.phone_enc, row.pwd_hash)
    user = { id: r.lastInsertRowid }
    note(user.id, 'Welcome to PawGuard. Add your first pet to get started.')
  } else if (row.pwd_hash) {
    db.prepare('UPDATE users SET pwd_hash = ? WHERE id = ?').run(row.pwd_hash, user.id) // password reset
    fails.delete(eh) // a reset also clears any login lock
  }
  db.prepare('UPDATE users SET email_enc = ? WHERE id = ?').run(enc((req.body.email || '').trim().toLowerCase()), user.id)
  res.json({ token: jwt.sign({ uid: user.id }, SECRET, { expiresIn: '7d' }) })
})

// ---- Log in with email and password (the emailed code is only for sign-up and password reset) ----
const fails = new Map()
app.post('/api/login', (req, res) => {
  if (tooManyLogins(req.ip)) return res.status(429).json({ error: 'Too many tries. Try again later.' })
  const email = (req.body.email || '').trim().toLowerCase(), password = String(req.body.password || '')
  const eh = hash(email), f = fails.get(eh)
  if (f && f.until > Date.now()) return res.status(429).json({ error: 'Too many wrong passwords. Try again in 10 minutes.' })
  const user = db.prepare('SELECT id, pwd_hash FROM users WHERE email_hash = ?').get(eh)
  if (!user?.pwd_hash || !checkPwd(password, user.pwd_hash)) {
    const n = ((f && !f.until ? f.n : 0) || 0) + 1
    fails.set(eh, { n, until: n >= 5 ? Date.now() + 10 * 60000 : 0 })
    return res.status(401).json({ error: 'Email or password is not right. If you signed up before passwords existed, use Forgot password.' })
  }
  fails.delete(eh)
  res.json({ token: jwt.sign({ uid: user.id }, SECRET, { expiresIn: '7d' }) })
})

app.get('/api/dashboard', auth, (req, res) => {
  const user = db.prepare('SELECT name_enc FROM users WHERE id = ?').get(req.uid)
  const pets = db.prepare('SELECT p.*, EXISTS(SELECT 1 FROM photos WHERE pet_id = p.id) AS has_photo FROM pets p WHERE owner_id = ? ORDER BY p.rowid DESC').all(req.uid)
  const notes = db.prepare('SELECT text, created FROM notes WHERE owner_id = ? ORDER BY id DESC LIMIT 6').all(req.uid)
  const alerts = pets
    .filter((p) => !db.prepare('SELECT 1 FROM docs WHERE pet_id = ?').get(p.id))
    .map((p) => ({ petId: p.id, text: `${p.name} has no medical records yet. Add a vaccination receipt.` }))
  res.json({ name: dec(user.name_enc), pets, notes, alerts })
})

app.post('/api/pets', auth, (req, res) => {
  const { name, species, breed, birth_date, collar_code } = req.body
  if (!name?.trim()) return res.status(400).json({ error: 'Give your pet a name.' })
  if (collar_code?.trim() && db.prepare('SELECT 1 FROM pets WHERE collar_code = ?').get(collar_code.trim()))
    return res.status(400).json({ error: 'That collar code is already linked to a pet.' })
  const id = 'PET-' + crypto.randomBytes(3).toString('hex').toUpperCase()
  const battery = null // filled in by the collar's first report
  db.prepare('INSERT INTO pets VALUES (?,?,?,?,?,?,?,?)')
    .run(id, req.uid, name.trim(), species || '', breed || '', birth_date || '', collar_code?.trim() || '', battery)
  note(req.uid, collar_code?.trim() ? `Collar linked to ${name.trim()}.` : `${name.trim()} added. Link a collar when you have one.`)
  res.json({ id })
})

const ownPet = (req, res) => {
  const pet = db.prepare('SELECT * FROM pets WHERE id = ? AND owner_id = ?').get(req.params.id, req.uid)
  if (!pet) res.status(404).json({ error: 'Pet not found.' })
  return pet
}

app.get('/api/pets/:id', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  const docs = db.prepare('SELECT id, title, created FROM docs WHERE pet_id = ? ORDER BY id DESC').all(pet.id)
  res.json({ pet: { ...pet, has_photo: !!db.prepare('SELECT 1 FROM photos WHERE pet_id = ?').get(pet.id) }, docs })
})

app.post('/api/pets/:id/docs', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  const { title, image } = req.body
  if (!image?.startsWith('data:image/')) return res.status(400).json({ error: 'Choose a photo.' })
  db.prepare('INSERT INTO docs (pet_id, owner_id, title, image_enc, created) VALUES (?,?,?,?,?)')
    .run(pet.id, req.uid, title?.trim() || 'Medical receipt', enc(image), Date.now())
  note(req.uid, `Document added for ${pet.name}.`)
  res.json({ ok: true })
})

app.get('/api/docs/:id', auth, (req, res) => {
  const d = db.prepare('SELECT image_enc FROM docs WHERE id = ? AND owner_id = ?').get(req.params.id, req.uid)
  if (!d) return res.status(404).json({ error: 'Not found.' })
  res.json({ image: dec(d.image_enc) })
})


// ---- Pet photo (stored encrypted, like the medical documents) ----
app.post('/api/pets/:id/photo', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  const { image } = req.body
  if (!image?.startsWith('data:image/')) return res.status(400).json({ error: 'Choose a photo.' })
  db.prepare('INSERT OR REPLACE INTO photos (pet_id, image_enc) VALUES (?,?)').run(pet.id, enc(image))
  res.json({ ok: true })
})

app.get('/api/pets/:id/photo', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  const p = db.prepare('SELECT image_enc FROM photos WHERE pet_id = ?').get(pet.id)
  res.json({ image: p ? dec(p.image_enc) : null })
})

// ---- Safe zone, live status and Find (used by the app) ----
app.post('/api/pets/:id/zone', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  const lat = Number(req.body.lat), lng = Number(req.body.lng), radius = Math.round(Number(req.body.radius))
  if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return res.status(400).json({ error: 'Location is not valid.' })
  if (!(radius >= 20 && radius <= 5000)) return res.status(400).json({ error: 'Radius must be 20 to 5000 metres.' })
  db.prepare('INSERT OR REPLACE INTO zones (pet_id, lat, lng, radius) VALUES (?,?,?,?)').run(pet.id, lat, lng, radius)
  note(req.uid, `Safe zone set for ${pet.name}: ${radius} m.`)
  res.json({ ok: true })
})

app.get('/api/pets/:id/live', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  const zone = db.prepare('SELECT lat, lng, radius FROM zones WHERE pet_id = ?').get(pet.id) || null
  const last = db.prepare('SELECT lat, lng, battery, outside, created FROM positions WHERE pet_id = ? ORDER BY id DESC LIMIT 1').get(pet.id) || null
  const trail = db.prepare('SELECT lat, lng FROM positions WHERE pet_id = ? ORDER BY id DESC LIMIT 50').all(pet.id)
  const alerts = db.prepare('SELECT kind, text, created FROM alerts WHERE pet_id = ? ORDER BY id DESC LIMIT 10').all(pet.id)
  res.json({ zone, last, trail, alerts })
})

app.post('/api/pets/:id/find', auth, (req, res) => {
  const pet = ownPet(req, res); if (!pet) return
  if (!pet.collar_code) return res.status(400).json({ error: 'Link a collar first.' })
  db.prepare('INSERT INTO commands (pet_id, type, created) VALUES (?,?,?)').run(pet.id, 'find', Date.now())
  res.json({ ok: true })
})

// ---- Collar reports (called by the collar, protected by its code and secret key) ----
// Shared by the real collar and the phone test below.
const processReport = (pet, { lat, lng, battery, cut }) => {
  db.prepare('INSERT INTO seen (pet_id, ts) VALUES (?,?) ON CONFLICT(pet_id) DO UPDATE SET ts = excluded.ts').run(pet.id, Date.now())
  const bat = battery != null && isFinite(Number(battery)) ? Math.max(0, Math.min(100, Math.round(Number(battery)))) : null
  if (bat !== null) db.prepare('UPDATE pets SET battery = ? WHERE id = ?').run(bat, pet.id)
  const hasFix = lat != null && lng != null && lat !== '' && lng !== '' && isFinite(Number(lat)) && isFinite(Number(lng)) &&
    Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180
  let outside = 0
  if (hasFix) {
    const zone = db.prepare('SELECT * FROM zones WHERE pet_id = ?').get(pet.id)
    if (zone && distance(Number(lat), Number(lng), zone.lat, zone.lng) > zone.radius) outside = 1
    db.prepare('INSERT INTO positions (pet_id, lat, lng, battery, outside, created) VALUES (?,?,?,?,?,?)').run(pet.id, Number(lat), Number(lng), bat, outside, Date.now())
  }
  if (cut) raise(pet, 'cut', `Collar cut on ${pet.name}. Possible theft. Check the last location now.`)
  if (outside) raise(pet, 'fence', `${pet.name} has left the safe zone.`)
  if (bat !== null && bat <= 15) raise(pet, 'battery', `${pet.name}'s collar battery is low (${bat}%).`)
  const cmd = db.prepare('SELECT id, type FROM commands WHERE pet_id = ? AND done = 0 ORDER BY id LIMIT 1').get(pet.id)
  if (cmd) db.prepare('UPDATE commands SET done = 1 WHERE id = ?').run(cmd.id)
  return { ok: true, command: cmd ? cmd.type : null, fast: !!outside }
}

app.post('/api/collar/report', (req, res) => {
  const { code, key } = req.body || {}
  const pet = code ? db.prepare('SELECT * FROM pets WHERE collar_code = ?').get(String(code)) : null
  if (!pet || key !== collarKey(pet.collar_code)) return res.status(401).json({ error: 'Unknown collar.' })
  res.json(processReport(pet, req.body))
})

// TEST ONLY: lets the owner's own phone act as the collar (phone GPS and phone battery).
// Off in production unless ALLOW_PHONE_COLLAR=true. Remove or leave off once real collars are used.
if (!PROD || process.env.ALLOW_PHONE_COLLAR === 'true') {
  app.post('/api/pets/:id/phone-report', auth, (req, res) => {
    const pet = ownPet(req, res); if (!pet) return
    if (!pet.collar_code) return res.status(400).json({ error: 'Give this pet a collar code first (any text, for example PHONE1).' })
    res.json(processReport(pet, req.body || {}))
  })
}

// ---- Push notification setup (used by the app) ----
app.get('/api/push/key', auth, (req, res) => {
  if (!webpush) return res.status(503).json({ error: 'Push alerts are not set up on the server yet.' })
  res.json({ key: process.env.VAPID_PUBLIC })
})

app.post('/api/push/subscribe', auth, (req, res) => {
  const sub = req.body
  if (!webpush) return res.status(503).json({ error: 'Push alerts are not set up on the server yet.' })
  if (!sub?.endpoint?.startsWith('https://') || !sub?.keys?.p256dh || !sub?.keys?.auth) return res.status(400).json({ error: 'That subscription is not valid.' })
  db.prepare('INSERT INTO push_subs (owner_id, endpoint, sub_enc) VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET owner_id = excluded.owner_id, sub_enc = excluded.sub_enc')
    .run(req.uid, sub.endpoint, enc(JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys })))
  res.json({ ok: true })
})

app.post('/api/push/test', auth, async (req, res) => {
  await notify(req.uid, 'PawGuard', 'Alerts are on. You will be told here if a collar is cut, a pet leaves its safe zone, or a battery runs low.', false)
  res.json({ ok: true })
})

// ---- Offline watcher: a collar that stops reporting raises an alert ----
const OFFLINE_MS = Number(process.env.OFFLINE_MINUTES || 10) * 60000
setInterval(() => {
  const rows = db.prepare("SELECT p.*, s.ts FROM pets p JOIN seen s ON s.pet_id = p.id WHERE p.collar_code != '' AND s.ts < ?").all(Date.now() - OFFLINE_MS)
  for (const p of rows) raise(p, 'offline', `${p.name}'s collar has stopped reporting. It may be switched off, out of signal, or removed.`, 6 * 3600000)
}, Number(process.env.CHECK_SECONDS || 120) * 1000).unref()

app.listen(process.env.PORT || 4000, () => console.log('PawGuard server running on port ' + (process.env.PORT || 4000)))
