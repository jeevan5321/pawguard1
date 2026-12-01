// Fake collar for testing without hardware.
// Usage: node collar-sim.js COLLAR_CODE LAT LNG [normal|outside|cut|low]
// Set ENC_KEY (and API) the same as on the server you are testing.
const crypto = require('crypto')
const [code, lat, lng, mode = 'normal'] = process.argv.slice(2)
if (!code || !lat || !lng) { console.log('Usage: node collar-sim.js COLLAR_CODE LAT LNG [normal|outside|cut|low]'); process.exit(1) }

const API = process.env.API || 'http://localhost:4000'
const K = crypto.scryptSync(process.env.ENC_KEY || 'dev-enc-key-change-me', 'pawguard', 32)
const key = crypto.createHmac('sha256', K).update('collar:' + code).digest('hex').slice(0, 16)

const body = { code, key, lat: Number(lat), lng: Number(lng), battery: 80, cut: false }
if (mode === 'outside') body.lat += 0.01        // about 1.1 km north
if (mode === 'cut') body.cut = true
if (mode === 'low') body.battery = 10

fetch(API + '/api/collar/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => console.log(r.status, await r.text()))
  .catch((e) => console.log('Failed:', e.message))
