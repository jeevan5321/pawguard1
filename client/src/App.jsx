import { useState, useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

const API = import.meta.env.VITE_API_URL || 'http://localhost:4000'

async function api(path, token, body) {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Something went wrong.')
  return data
}

const shrink = (file, max = 1400) => new Promise((resolve) => {
  const img = new Image()
  img.onload = () => {
    const s = Math.min(1, max / Math.max(img.width, img.height))
    const c = document.createElement('canvas')
    c.width = img.width * s; c.height = img.height * s
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    resolve(c.toDataURL('image/jpeg', 0.7))
  }
  img.src = URL.createObjectURL(file)
})

// Pet photos are stored encrypted on the server. They are fetched once and kept in memory.
const photoCache = new Map()
function usePetPhoto(pet, token, stamp = 0) {
  const [src, setSrc] = useState(photoCache.get(pet.id) || null)
  useEffect(() => {
    if (photoCache.has(pet.id)) return setSrc(photoCache.get(pet.id))
    if (!pet.has_photo) return setSrc(null)
    api(`/api/pets/${pet.id}/photo`, token).then((r) => {
      if (r.image) photoCache.set(pet.id, r.image)
      setSrc(r.image)
    }).catch(() => {})
  }, [pet.id, pet.has_photo, token, stamp])
  return src
}

const b64 = (k) => {
  const raw = atob((k + '='.repeat((4 - k.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)))
}

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000)
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'
}

function Logo({ size = 40, light }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2l9 3.5v6c0 5-4 9-9 10.5C7 20.5 3 16.5 3 11.5v-6z" fill={light ? '#f3eedc' : '#1f4d3a'} />
      <ellipse cx="12" cy="14.2" rx="3" ry="2.5" fill={light ? '#1f4d3a' : '#f3eedc'} />
      {[[8.2, 10.6], [10.6, 8.6], [13.4, 8.6], [15.8, 10.6]].map(([x, y], i) =>
        <circle key={i} cx={x} cy={y} r="1.3" fill={light ? '#1f4d3a' : '#f3eedc'} />)}
    </svg>
  )
}

const ICONS = {
  home: 'M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  paw: 'M12 21c-3 0-5-2-5-4 0-2 2-4 5-4s5 2 5 4c0 2-2 4-5 4zM5 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM9 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM15 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM19 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  bell: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  back: 'M15 18l-6-6 6-6',
  plus: 'M12 5v14M5 12h14',
  camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
}
const Icon = ({ n, size = 22 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[n]} /></svg>
)

function Battery({ pct }) {
  if (pct == null) return null
  const tone = pct < 25 ? 'red' : pct < 50 ? 'amber' : 'green'
  return (
    <span className="batt">
      <svg width="30" height="16" viewBox="0 0 30 16" aria-hidden="true">
        <rect x=".75" y=".75" width="25" height="14.5" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <rect x="27" y="5" width="2.5" height="6" rx="1" fill="currentColor" />
        <rect x="3" y="3" width={Math.max(1, pct * 0.21)} height="10" rx="1.5" className={tone} />
      </svg>
      {pct}%
    </span>
  )
}

const LABELS = { ok: 'All good', low: 'Low battery', cut: 'Cut alert', none: 'No collar', docs: 'Records missing', offline: 'Collar offline' }
const Flag = ({ kind }) => <span className={'flag ' + kind}>{LABELS[kind]}</span>
const flagsFor = (p, flagged) => [
  !p.collar_code ? 'none' : p.battery != null && p.battery < 25 ? 'low' : 'ok',
  ...(flagged.has(p.id) ? ['docs'] : []),
]

function Avatar({ pet, token, size = 56 }) {
  const src = usePetPhoto(pet, token)
  return src
    ? <img className="avatar" style={{ width: size, height: size }} src={src} alt={pet.name} />
    : <span className="avatar ph" style={{ width: size, height: size, fontSize: size / 2.4 }}>{pet.name[0]}</span>
}

function PetCard({ pet, token, flags, onClick }) {
  return (
    <button className="petcard" onClick={onClick}>
      <Avatar pet={pet} token={token} />
      <div className="info">
        <strong>{pet.name}</strong>
        <span className="muted">{[pet.species, pet.breed].filter(Boolean).join(', ')}</span>
        <div className="flags">{flags.map((k) => <Flag key={k} kind={k} />)}</div>
      </div>
      <Battery pct={pet.battery} />
    </button>
  )
}

export default function App() {
  const [token, setToken] = useState(localStorage.getItem('token'))
  const [page, setPage] = useState({ name: 'home' })
  const login = (t) => { localStorage.setItem('token', t); setToken(t) }
  const logout = () => { localStorage.removeItem('token'); setToken(null); setPage({ name: 'home' }) }
  if (!token) return <Welcome onAuth={login} />
  const p = { token, page, go: setPage, logout }
  return page.name === 'add' ? <AddPet {...p} /> : page.name === 'pet' ? <PetProfile {...p} id={page.id} /> : <TabPage {...p} />
}

function Welcome({ onAuth }) {
  const [mode, setMode] = useState('login') // login, signup or reset
  const [step, setStep] = useState('details')
  const [f, setF] = useState({ name: '', phone: '', email: '', password: '', code: '' })
  const [error, setError] = useState('')
  const [devCode, setDevCode] = useState('')
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const to = (m) => { setMode(m); setStep('details'); setError(''); setDevCode('') }

  async function submit(e) {
    e.preventDefault(); setError('')
    try {
      if (mode === 'login') onAuth((await api('/api/login', null, { email: f.email, password: f.password })).token)
      else if (step === 'details') {
        const r = await api('/api/otp/request', null, { mode, ...f })
        setDevCode(r.devCode || ''); setStep('otp')
      } else onAuth((await api('/api/otp/verify', null, f)).token)
    } catch (err) { setError(err.message) }
  }

  return (
    <div className="welcome" style={{ backgroundImage: 'linear-gradient(rgba(31,77,58,.75), rgba(20,50,38,.95))' }}>
      <div className="brandblock">
        <Logo size={72} light />
        <h1>PawGuard</h1>
        <p>Keep them safe</p>
      </div>
      <section className="card">
        {step === 'details' && mode !== 'reset' && (
          <div className="seg">
            <button className={mode === 'login' ? 'on' : ''} onClick={() => to('login')}>Log in</button>
            <button className={mode === 'signup' ? 'on' : ''} onClick={() => to('signup')}>Sign up</button>
          </div>
        )}
        <form onSubmit={submit}>
          {step === 'details' ? (
            <>
              {mode === 'reset' && <p className="muted" style={{ margin: 0 }}>Choose a new password. We will email you a code to confirm it is you.</p>}
              {mode === 'signup' && <>
                <label>Full name <input value={f.name} onChange={set('name')} required /></label>
                <label>Phone number <input type="tel" value={f.phone} onChange={set('phone')} required /></label>
              </>}
              <label>Email <input type="email" autoComplete="email" value={f.email} onChange={set('email')} required /></label>
              <label>{mode === 'reset' ? 'New password' : 'Password'}
                <input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'login' ? undefined : 8}
                  value={f.password} onChange={set('password')} required />
              </label>
              {mode !== 'login' && <p className="muted" style={{ margin: 0 }}>At least 8 characters.</p>}
              <button type="submit">{mode === 'login' ? 'Log in' : 'Send my code'}</button>
              {mode === 'login' && <button type="button" className="link" onClick={() => to('reset')}>Forgot password?</button>}
              {mode === 'reset' && <button type="button" className="link" onClick={() => to('login')}>Back to log in</button>}
            </>
          ) : (
            <>
              <p className="muted">Enter the 6-digit code sent to {f.email}.</p>
              {devCode && <p className="hint">Test mode: your code is {devCode}</p>}
              <label>Code <input inputMode="numeric" maxLength={6} value={f.code} onChange={set('code')} required /></label>
              <button type="submit">{mode === 'signup' ? 'Create my account' : 'Save new password'}</button>
              <button type="button" className="link" onClick={() => to(mode)}>Use a different email</button>
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
        </form>
      </section>
    </div>
  )
}

const TABS = [['home', 'Home', 'home'], ['pets', 'Pets', 'paw'], ['alerts', 'Alerts', 'bell'], ['me', 'Profile', 'user']]

function Shell({ page, go, children }) {
  const active = ['add', 'pet'].includes(page.name) ? 'pets' : page.name
  return (
    <div className="app">
      <main>{children}</main>
      <nav className="nav">
        {TABS.map(([key, label, icon]) => (
          <button key={key} className={active === key ? 'on' : ''} onClick={() => go({ name: key })}>
            <Icon n={icon} /><span>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

function useLoad(path, token, logout) {
  const [data, setData] = useState(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    api(path, token).then(setData).catch((e) => e.message.includes('log in') && logout())
  }, [tick, path])
  return [data, () => setTick(tick + 1)]
}

function TabPage({ token, page, go, logout }) {
  const [d] = useLoad('/api/dashboard', token, logout)
  const tab = page.name
  if (!d) return <Shell page={page} go={go}><p className="muted">Loading...</p></Shell>
  const flagged = new Set(d.alerts.map((a) => a.petId))
  const card = (p) => <PetCard key={p.id} pet={p} token={token} flags={flagsFor(p, flagged)} onClick={() => go({ name: 'pet', id: p.id })} />
  const add = <button className="round" aria-label="Add a pet" onClick={() => go({ name: 'add' })}><Icon n="plus" /></button>
  const empty = <p className="muted">No pets yet. Tap + to add your first pet.</p>
  return (
    <Shell page={page} go={go}>
      {tab === 'home' && <>
        <header className="hello"><div><span className="muted">Welcome back</span><h2>{d.name.split(' ')[0]}</h2></div>{add}</header>
        <div className="stats">
          <div><Icon n="paw" /><b>{d.pets.length}</b><span>Pets</span></div>
          <div><Icon n="bell" /><b>{d.alerts.length}</b><span>Medical alerts</span></div>
        </div>
        <h3>My pets</h3>
        {d.pets.length ? <div className="stack">{d.pets.slice(0, 3).map(card)}</div> : empty}
        <h3>Recent activity</h3>
        <ul className="plain">{d.notes.map((n, i) => <li key={i}>{n.text}</li>)}</ul>
      </>}
      {tab === 'pets' && <>
        <header className="hello"><h2>My pets</h2>{add}</header>
        {d.pets.length ? <div className="stack">{d.pets.map(card)}</div> : empty}
      </>}
      {tab === 'alerts' && <>
        <h2>Alerts</h2>
        <h3>Medical</h3>
        {d.alerts.length ? <ul className="plain">{d.alerts.map((a) => <li key={a.petId}><Flag kind="docs" /> {a.text}</li>)}</ul> : <p className="muted">Nothing needs attention.</p>}
        <h3>Notifications</h3>
        <ul className="plain">{d.notes.map((n, i) => <li key={i}>{n.text}</li>)}</ul>
      </>}
      {tab === 'me' && <>
        <div className="me"><Logo size={64} /><h2>{d.name}</h2><p className="muted">Your data is encrypted and private.</p></div>
        <PushCard token={token} />
        <button className="wide" onClick={logout}>Log out</button>
      </>}
    </Shell>
  )
}

const Back = ({ go, to }) => <button className="round back" aria-label="Back" onClick={() => go(to)}><Icon n="back" /></button>

function PhotoPicker({ value, name, onChange, size = 96 }) {
  const pick = async (e) => {
    const file = e.target.files[0]
    if (file) onChange(await shrink(file, 800))
    e.target.value = ''
  }
  return (
    <div className="picker">
      {value
        ? <img className="avatar" style={{ width: size, height: size }} src={value} alt="Your pet" />
        : <span className="avatar ph" style={{ width: size, height: size, fontSize: size / 2.4 }}>{name?.[0] || '?'}</span>}
      <div className="pickbtns">
        <label className="photo"><Icon n="camera" /> Take a photo
          <input type="file" accept="image/*" capture="environment" onChange={pick} hidden /></label>
        <label className="photo alt">Choose from gallery
          <input type="file" accept="image/*" onChange={pick} hidden /></label>
      </div>
    </div>
  )
}

function PushCard({ token }) {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone
  const needsInstall = /iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone
  const [on, setOn] = useState(supported && Notification.permission === 'granted')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  async function enable() {
    setBusy(true); setMsg('')
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked. Turn them on for this app in your phone settings.')
      const reg = await navigator.serviceWorker.register('/sw.js')
      await navigator.serviceWorker.ready
      const { key } = await api('/api/push/key', token)
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) })
      await api('/api/push/subscribe', token, sub.toJSON())
      await api('/api/push/test', token, {})
      setOn(true); setMsg('Alerts are on. A test alert is on its way.')
    } catch (err) { setMsg(err.message) }
    setBusy(false)
  }

  return (
    <div className="card">
      <strong>Alert notifications</strong>
      <p className="muted" style={{ margin: 0 }}>Get an alert on this phone when a collar is cut, a pet leaves its safe zone, a battery runs low, or a collar goes offline.</p>
      {!supported ? <p className="error">This browser cannot show push alerts.</p>
        : needsInstall ? <p className="hint">On iPhone, tap Share, then Add to Home Screen. Open PawGuard from its icon, then come back here to turn alerts on.</p>
        : <button onClick={enable} disabled={busy}>{busy ? 'Setting up...' : on ? 'Send a test alert' : 'Enable alerts'}</button>}
      {msg && <p className="muted" role="status" style={{ margin: 0 }}>{msg}</p>}
    </div>
  )
}

function useLive(id, token) {
  const [live, setLive] = useState(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let on = true
    const go = () => api(`/api/pets/${id}/live`, token).then((r) => on && setLive(r)).catch(() => {})
    go()
    const t = setInterval(go, 15000)
    return () => { on = false; clearInterval(t) }
  }, [id, token, tick])
  return [live, () => setTick((n) => n + 1)]
}

function ZonePanel({ token, id, linked, live, reload, logout }) {
  const mapEl = useRef(null), map = useRef(null), layers = useRef(null)
  const fitted = useRef(false), fitNext = useRef(false)
  const [draft, setDraft] = useState(null)
  const [acc, setAcc] = useState(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const m = L.map(mapEl.current).setView([20.59, 78.96], 4)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap contributors',
    }).addTo(m)
    layers.current = L.layerGroup().addTo(m)
    map.current = m
    return () => { m.remove(); map.current = null; fitted.current = false }
  }, [])

  // While setting a zone, tapping the map moves its centre.
  useEffect(() => {
    const m = map.current
    if (!m || !draft) return
    const h = (e) => setDraft((d) => d && { ...d, lat: e.latlng.lat, lng: e.latlng.lng })
    m.on('click', h)
    return () => m.off('click', h)
  }, [!!draft])

  useEffect(() => {
    const m = map.current
    if (!m) return
    const g = layers.current
    g.clearLayers()
    const bounds = L.latLngBounds([])
    const shown = draft || live?.zone
    if (shown) {
      const c = L.circle([shown.lat, shown.lng], {
        radius: shown.radius, color: draft ? '#d99a1e' : '#1f4d3a', weight: 2, fillOpacity: 0.12, dashArray: draft ? '6 6' : null,
      }).addTo(g)
      L.circleMarker([shown.lat, shown.lng], { radius: 4, color: draft ? '#d99a1e' : '#1f4d3a', fillOpacity: 1 }).addTo(g)
      bounds.extend(c.getBounds())
    }
    if (live?.trail?.length > 1) L.polyline(live.trail.map((t) => [t.lat, t.lng]), { color: '#6b8f5e', weight: 3 }).addTo(g)
    if (live?.last) {
      L.circleMarker([live.last.lat, live.last.lng], {
        radius: 9, color: '#fff', weight: 3, fillColor: live.last.outside ? '#c0533a' : '#1f4d3a', fillOpacity: 1,
      }).addTo(g)
      bounds.extend([live.last.lat, live.last.lng])
    }
    if (bounds.isValid() && (fitNext.current || !fitted.current)) {
      m.fitBounds(bounds, { padding: [24, 24], maxZoom: 18 })
      fitted.current = true
    }
    fitNext.current = false
  }, [live, draft])

  function here() {
    setMsg('')
    if (!navigator.geolocation) return setMsg('This phone cannot share its location.')
    navigator.geolocation.getCurrentPosition(
      (p) => {
        fitNext.current = true
        setAcc(Math.round(p.coords.accuracy))
        setDraft({ lat: p.coords.latitude, lng: p.coords.longitude, radius: live?.zone?.radius || 100 })
      },
      () => setMsg('Could not get your location. Allow location access and try again.'),
      { enableHighAccuracy: true, timeout: 20000 },
    )
  }

  function pick() {
    setMsg(''); setAcc(null)
    const c = map.current.getCenter()
    setDraft({ lat: c.lat, lng: c.lng, radius: live?.zone?.radius || 100 })
  }

  async function run(path, body, done) {
    setBusy(true); setMsg('')
    try { await api(path, token, body); done() }
    catch (err) { err.message.includes('log in') ? logout() : setMsg(err.message) }
    setBusy(false)
  }
  const save = () => run(`/api/pets/${id}/zone`, draft, () => { setDraft(null); reload() })
  const find = () => run(`/api/pets/${id}/find`, {}, () => setMsg('Find sent. The collar will blink the next time it checks in, within about a minute.'))

  return (
    <>
      <h3>Location and safe zone</h3>
      <div className="map" ref={mapEl} />
      <p className="muted">
        {live?.last ? `Last seen ${ago(live.last.created)}${live.last.outside ? ', outside the safe zone' : ''}.` : 'No location from the collar yet.'}
        {live?.zone && !draft ? ` Safe zone: ${live.zone.radius} m.` : ''}
      </p>
      {draft ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            The orange circle is your safe zone. Tap the map to put its centre where you want it, then set how many metres the pet may go from that centre.
            {acc != null && ` Your phone's accuracy is about ${acc} m, so stand outside for the best result.`}
          </p>
          <label>Distance from the centre (metres)
            <input type="number" min="20" max="5000" step="10" value={draft.radius || ''}
              onChange={(e) => setDraft({ ...draft, radius: Number(e.target.value) })} />
          </label>
          <input type="range" min="20" max="1000" step="10" value={Math.min(draft.radius || 20, 1000)} aria-label="Radius slider"
            onChange={(e) => setDraft({ ...draft, radius: Number(e.target.value) })} />
          <div className="btnrow">
            <button onClick={save} disabled={busy || !(draft.radius >= 20 && draft.radius <= 5000)}>{busy ? 'Saving...' : 'Save safe zone'}</button>
            <button className="alt" onClick={() => setDraft(null)} disabled={busy}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="btnrow">
          <button onClick={here}>{live?.zone ? 'Move zone to where I am' : 'Set zone where I am'}</button>
          <button className="alt" onClick={pick}>Pick a spot on the map</button>
          {linked && <button className="alt" onClick={find} disabled={busy}>Find</button>}
        </div>
      )}
      {msg && <p className="error" role="status">{msg}</p>}
      {live?.alerts?.length > 0 && <>
        <h3>Collar alerts</h3>
        <ul className="plain">{live.alerts.map((a, i) => <li key={i}><Flag kind={a.kind === 'cut' ? 'cut' : a.kind === 'battery' ? 'low' : 'offline'} /> {a.text} <span className="muted">{ago(a.created)}</span></li>)}</ul>
      </>}
    </>
  )
}

function AddPet({ token, page, go, logout }) {
  const [f, setF] = useState({ name: '', species: 'Dog', breed: '', birth_date: '', collar_code: '' })
  const [photo, setPhoto] = useState(null)
  const [error, setError] = useState('')
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  async function save(e) {
    e.preventDefault()
    try {
      const { id } = await api('/api/pets', token, f)
      if (photo) { await api(`/api/pets/${id}/photo`, token, { image: photo }); photoCache.set(id, photo) }
      go({ name: 'pet', id })
    } catch (err) { err.message.includes('log in') ? logout() : setError(err.message) }
  }
  return (
    <Shell page={page} go={go}>
      <header className="hello"><Back go={go} to={{ name: 'pets' }} /><h2>New pet</h2><span /></header>
      <form className="card" onSubmit={save}>
        <PhotoPicker value={photo} name={f.name} onChange={setPhoto} />
        <label>Name <input value={f.name} onChange={set('name')} required /></label>
        <label>Species <select value={f.species} onChange={set('species')}><option>Dog</option><option>Cat</option><option>Other</option></select></label>
        <label>Breed <input value={f.breed} onChange={set('breed')} /></label>
        <label>Date of birth <input type="date" value={f.birth_date} onChange={set('birth_date')} /></label>
        <label>Collar code <input value={f.collar_code} onChange={set('collar_code')} placeholder="Printed on the collar, or link later" /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit">Create pet ID</button>
      </form>
    </Shell>
  )
}

// TEST ONLY: use this phone as the collar. Sends the phone's GPS and battery every 10 seconds.
const PHONE_TEST = import.meta.env.DEV || import.meta.env.VITE_PHONE_TEST === 'true'

function PhoneCollar({ token, id, reload }) {
  const [on, setOn] = useState(false)
  const [msg, setMsg] = useState('')
  const watch = useRef(null), timer = useRef(null), pos = useRef(null), lock = useRef(null)

  async function send(extra = {}) {
    const p = pos.current
    if (!p) return setMsg('Waiting for a GPS fix...')
    let battery = 80
    try { if (navigator.getBattery) battery = Math.round((await navigator.getBattery()).level * 100) } catch {}
    try {
      const r = await api(`/api/pets/${id}/phone-report`, token, { lat: p.lat, lng: p.lng, battery, ...extra })
      setMsg(`Sent at ${new Date().toLocaleTimeString()} (GPS accuracy ${Math.round(p.acc)} m)`)
      if (r.command === 'find') { navigator.vibrate?.([300, 150, 300, 150, 300]); setMsg('Find received. The phone is buzzing.') }
      reload()
    } catch (e) { setMsg(e.message) }
  }

  function stop() {
    if (watch.current != null) navigator.geolocation.clearWatch(watch.current)
    clearInterval(timer.current)
    try { lock.current?.release() } catch {}
    watch.current = null; lock.current = null; pos.current = null
    setOn(false)
  }

  function start() {
    if (!navigator.geolocation) return setMsg('This phone cannot share its location.')
    watch.current = navigator.geolocation.watchPosition(
      (p) => { pos.current = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy } },
      (e) => setMsg(e.code === 1 ? 'Location is blocked. Allow it in the browser settings.' : 'No GPS: ' + e.message),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 })
    timer.current = setInterval(() => {
      const p = pos.current
      if (!p) return
      if (p.acc > 150) setMsg(`GPS is not accurate enough yet (${Math.round(p.acc)} m). Move near a window or outside.`)
      else send()
    }, 10000)
    navigator.wakeLock?.request('screen').then((l) => { lock.current = l }).catch(() => {}) // keep the screen on
    setOn(true); setMsg('Getting a GPS fix...')
  }

  useEffect(() => stop, [])

  return (
    <div className="card">
      <h3>Test: use this phone as the collar</h3>
      <p className="muted">Sends this phone's GPS and battery every 10 seconds. Keep this page open and the screen on.</p>
      {on ? <button onClick={stop}>Stop phone collar</button> : <button onClick={start}>Start phone collar</button>}
      {on && <>
        <button onClick={() => send({ cut: true })}>Simulate collar cut</button>
        <button onClick={() => send({ battery: 10 })}>Simulate low battery</button>
      </>}
      {msg && <p className="muted">{msg}</p>}
    </div>
  )
}

function PetProfile({ token, page, go, logout, id }) {
  const [d, reload] = useLoad('/api/pets/' + id, token, logout)
  const [images, setImages] = useState({})
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [live, reloadLive] = useLive(id, token)
  const [stamp, setStamp] = useState(0)
  const cover = usePetPhoto(d ? d.pet : { id, has_photo: false }, token, stamp)

  useEffect(() => {
    d?.docs.forEach((doc) => images[doc.id] ||
      api('/api/docs/' + doc.id, token).then((r) => setImages((m) => ({ ...m, [doc.id]: r.image }))))
  }, [d])

  async function upload(e) {
    const file = e.target.files[0]; if (!file) return
    setBusy(true)
    await api(`/api/pets/${id}/docs`, token, { title, image: await shrink(file) })
    setTitle(''); setBusy(false); e.target.value = ''; reload()
  }

  async function changePhoto(e) {
    const file = e.target.files[0]; if (!file) return
    const image = await shrink(file, 800)
    await api(`/api/pets/${id}/photo`, token, { image })
    photoCache.set(id, image); setStamp((n) => n + 1); reload()
    e.target.value = ''
  }

  if (!d) return <Shell page={page} go={go}><p className="muted">Loading...</p></Shell>
  const p = d.pet
  const flags = flagsFor(p, new Set(d.docs.length ? [] : [p.id]))
  if (live?.alerts.some((a) => a.kind === 'cut' && Date.now() - a.created < 86400000)) flags.push('cut')
  if (p.collar_code && live?.last && Date.now() - live.last.created > 10 * 60000) flags.push('offline')
  return (
    <Shell page={page} go={go}>
      <div className="cover">
        {cover ? <img src={cover} alt={p.name} /> : <div className="coverph">{p.name[0]}</div>}
        <Back go={go} to={{ name: 'pets' }} />
        <label className="photo changephoto"><Icon n="camera" size={18} /> {cover ? 'Change photo' : 'Add photo'}
          <input type="file" accept="image/*" onChange={changePhoto} hidden /></label>
      </div>
      <div className="row"><h2>{p.name}</h2><span className="tag">{p.id}</span></div>
      <div className="flags">{flags.map((k) => <Flag key={k} kind={k} />)}</div>
      <dl className="facts">
        <div><dt>Species</dt><dd>{p.species || 'Not set'}</dd></div>
        <div><dt>Breed</dt><dd>{p.breed || 'Not set'}</dd></div>
        <div><dt>Born</dt><dd>{p.birth_date || 'Not set'}</dd></div>
        <div><dt>Collar</dt><dd>{p.collar_code || 'Not linked'}</dd></div>
      </dl>
      {p.battery != null && <div className="bigbatt"><Battery pct={p.battery} /> <span className="muted">Collar battery</span></div>}
      <ZonePanel token={token} id={id} linked={!!p.collar_code} live={live} reload={reloadLive} logout={logout} />
      {PHONE_TEST && !!p.collar_code && <PhoneCollar token={token} id={id} reload={reloadLive} />}
      <h3>Medical documents</h3>
      <div className="card">
        <label>What is it? <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Rabies vaccination receipt" /></label>
        <label className="photo"><Icon n="camera" /> {busy ? 'Saving...' : 'Take a photo'}
          <input type="file" accept="image/*" capture="environment" onChange={upload} disabled={busy} hidden />
        </label>
      </div>
      <ul className="docs">
        {d.docs.map((doc) => (
          <li key={doc.id}>{images[doc.id] ? <img src={images[doc.id]} alt={doc.title} /> : <div className="ph" />}
            <strong>{doc.title}</strong><span className="muted">{new Date(doc.created).toLocaleDateString()}</span></li>
        ))}
      </ul>
      {d.docs.length === 0 && <p className="muted">No documents yet. Photos are encrypted and visible only to you.</p>}
    </Shell>
  )
}
