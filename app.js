'use strict';
/* Meteo SA6 Plus - PWA
   Fonte dati: API Wunderground (PWS). Salvataggio: Google Drive (scope drive.file). */

const $ = s => document.querySelector(s);
const FIELDS = ['temp', 'hum', 'press', 'wind', 'gust', 'dir', 'rain', 'rate', 'uv', 'solar', 'dew'];
const IDX = Object.fromEntries(FIELDS.map((f, i) => [f, i + 1])); // record = [t, ...FIELDS]
const KEY_DATA = 'sa6.data.v1', KEY_SET = 'sa6.settings.v1', KEY_MOD = 'sa6.remoteMod', KEY_DRV = 'sa6.drive';
const FILE_NAME = 'Meteo SA6 Plus - dati.json';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const cfgClient = (window.CONFIG && window.CONFIG.GOOGLE_CLIENT_ID) || '';

let data = [];
let settings = { stationId: '', apiKey: '', interval: 10, clientId: '' };
let state = { metric: 'temp', range: '7d' };
let pollTimer = null, syncTimer = null, hiddenAt = 0, syncing = false;
const drv = { token: null, exp: 0, client: null, fileId: null };

const METRICS = {
  temp:  { label: 'Temperatura', unit: '°C', d: 1, series: [{ k: 'temp', n: 'Temperatura', c: '#ef4444' }, { k: 'dew', n: 'Punto di rugiada', c: '#38bdf8' }] },
  hum:   { label: 'Umidità', unit: '%', d: 0, series: [{ k: 'hum', n: 'Umidità', c: '#0ea5e9' }] },
  press: { label: 'Pressione', unit: 'hPa', d: 1, series: [{ k: 'press', n: 'Pressione', c: '#a855f7' }] },
  wind:  { label: 'Vento', unit: 'km/h', d: 1, series: [{ k: 'wind', n: 'Vento', c: '#22c55e' }, { k: 'gust', n: 'Raffica', c: '#f59e0b' }] },
  rain:  { label: 'Pioggia', unit: 'mm', d: 1, bars: true, series: [{ k: 'rain', n: 'Pioggia giornaliera', c: '#3b82f6' }] },
  uv:    { label: 'UV', unit: '', d: 1, series: [{ k: 'uv', n: 'Indice UV', c: '#f97316' }] },
  solar: { label: 'Radiazione', unit: 'W/m²', d: 0, series: [{ k: 'solar', n: 'Radiazione solare', c: '#eab308' }] }
};
const RANGES = { '24h': ['24 ore', 864e5], '7d': ['7 giorni', 7 * 864e5], '30d': ['30 giorni', 30 * 864e5], '1y': ['1 anno', 365 * 864e5], all: ['Tutto', 0] };

/* ---------- utilità ---------- */
const pad = n => String(n).padStart(2, '0');
const hhmm = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const dmy = t => { const d = new Date(t); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1); };
const nf = (v, d = 1) => (v == null || isNaN(v)) ? '–' : v.toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
const dirTxt = d => d == null ? '' : ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'][Math.round(d / 22.5) % 16];
const dayKey = t => { const d = new Date(t); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 3500); }
const num = v => (v == null || v === '' || isNaN(+v)) ? null : +v;

/* ---------- archivio locale ---------- */
function load() {
  try { data = JSON.parse(localStorage.getItem(KEY_DATA) || '[]'); } catch { data = []; }
  try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY_SET) || '{}')); } catch { }
}
function saveData() { try { localStorage.setItem(KEY_DATA, JSON.stringify(data)); } catch { toast('Memoria piena: esporta i dati in CSV'); } }
function saveSettings() { localStorage.setItem(KEY_SET, JSON.stringify(settings)); }

function addRecords(recs, gapOnly) {
  const have = new Set(data.map(r => r[0]));
  let n = 0;
  for (const r of recs) {
    if (!r || !r[0] || isNaN(r[0]) || have.has(r[0])) continue;
    if (gapOnly && data.some(d => Math.abs(d[0] - r[0]) < 30 * 60e3)) continue;
    data.push(r); have.add(r[0]); n++;
  }
  if (n) data.sort((a, b) => a[0] - b[0]);
  return n;
}

// dati più vecchi di 14 giorni: un record all'ora (così l'archivio resta leggero)
function compact() {
  const cut = Date.now() - 14 * 864e5;
  const keep = [], groups = new Map();
  for (const r of data) {
    if (r[0] >= cut) { keep.push(r); continue; }
    const k = Math.floor(r[0] / 3.6e6);
    (groups.get(k) || groups.set(k, []).get(k)).push(r);
  }
  const out = [];
  for (const [k, rows] of groups) {
    if (rows.length === 1 && rows[0][0] === k * 3.6e6 + 1.8e6) { out.push(rows[0]); continue; }
    const rec = [k * 3.6e6 + 1.8e6];
    for (const f of FIELDS) {
      const vals = rows.map(r => r[IDX[f]]).filter(v => v != null);
      if (!vals.length) { rec.push(null); continue; }
      if (['gust', 'rain', 'rate', 'uv', 'solar'].includes(f)) rec.push(Math.max(...vals));
      else rec.push(+(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));
    }
    out.push(rec);
  }
  data = out.concat(keep).sort((a, b) => a[0] - b[0]);
}

/* ---------- Wunderground ---------- */
async function wu(path, extra) {
  const u = new URL('https://api.weather.com/v2/pws/' + path);
  u.search = new URLSearchParams(Object.assign({
    stationId: settings.stationId.trim().toUpperCase(), format: 'json', units: 'm',
    numericPrecision: 'decimal', apiKey: settings.apiKey.trim()
  }, extra || {}));
  const r = await fetch(u);
  if (r.status === 204) return { observations: [] };
  if (r.status === 401) throw new Error('chiave API non valida');
  if (r.status === 404) throw new Error('stazione non trovata');
  if (!r.ok) throw new Error('Wunderground ' + r.status);
  return r.json();
}
function parseCurrent(o) {
  const m = o.metric || {};
  return [Date.parse(o.obsTimeUtc) || (o.epoch * 1000), num(m.temp), num(o.humidity), num(m.pressure), num(m.windSpeed), num(m.windGust),
    num(o.winddir), num(m.precipTotal), num(m.precipRate), num(o.uv), num(o.solarRadiation), num(m.dewpt)];
}
function parseHourly(o) {
  const m = o.metric || {};
  const p = (num(m.pressureMax) != null && num(m.pressureMin) != null) ? (m.pressureMax + m.pressureMin) / 2 : null;
  return [Date.parse(o.obsTimeUtc) || (o.epoch * 1000), num(m.tempAvg), num(o.humidityAvg), p, num(m.windspeedAvg),
    num(m.windgustHigh != null ? m.windgustHigh : m.windgustAvg), num(o.winddirAvg), num(m.precipTotal), num(m.precipRate),
    num(o.uvHigh), num(o.solarRadiationHigh), num(m.dewptAvg)];
}
async function backfill() {
  try {
    const j = await wu('observations/hourly/7day');
    const n = addRecords((j.observations || []).map(parseHourly), true);
    if (n) { compact(); saveData(); render(); }
  } catch (e) { /* il recupero storico è facoltativo */ }
}
async function refresh(manual) {
  if (!settings.stationId || !settings.apiKey) { if (manual) openSettings(); return; }
  setStatus('Aggiornamento…');
  try {
    const j = await wu('observations/current');
    const o = j.observations && j.observations[0];
    if (!o) throw new Error('nessun dato dalla stazione');
    addRecords([parseCurrent(o)], false);
    compact(); saveData(); render();
    setStatus('Aggiornato alle ' + hhmm(Date.now()));
  } catch (e) { setStatus('Errore: ' + e.message); }
}
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) refresh(false); }, Math.max(1, +settings.interval || 10) * 60e3);
}
function setStatus(t) { $('#status').textContent = t; }

/* ---------- Google Drive ---------- */
const setDrive = t => { $('#driveStatus').textContent = t; };
function gisReady() {
  return new Promise(res => {
    let n = 0;
    const t = setInterval(() => {
      if (window.google && google.accounts && google.accounts.oauth2) { clearInterval(t); res(true); }
      else if (++n > 100) { clearInterval(t); res(false); }
    }, 100);
  });
}
async function driveToken(interactive) {
  if (drv.token && Date.now() < drv.exp) return drv.token;
  const cid = cfgClient || settings.clientId;
  if (!cid) throw new Error('Google Client ID mancante (vedi LEGGIMI)');
  if (!await gisReady()) throw new Error('Google non raggiungibile');
  if (!drv.client) drv.client = google.accounts.oauth2.initTokenClient({ client_id: cid, scope: SCOPE, callback: () => { } });
  return new Promise((res, rej) => {
    drv.client.callback = r => {
      if (r.error) return rej(new Error(r.error));
      drv.token = r.access_token; drv.exp = Date.now() + (r.expires_in - 120) * 1000;
      localStorage.setItem(KEY_DRV, '1'); res(drv.token);
    };
    drv.client.error_callback = e => rej(new Error(e.type || 'autorizzazione annullata'));
    drv.client.requestAccessToken({ prompt: interactive ? '' : 'none' });
  });
}
async function gfetch(url, opt) {
  const r = await fetch(url, opt);
  if (!r.ok) { if (r.status === 401) drv.token = null; throw new Error('Drive ' + r.status); }
  return r;
}
function mergeRemote(remote) {
  if (remote && Array.isArray(remote.data)) addRecords(remote.data, false);
  const s = remote && remote.settings;
  if (s && (!settings.stationId || !settings.apiKey)) {
    settings.stationId = s.stationId || settings.stationId;
    settings.apiKey = s.apiKey || settings.apiKey;
    settings.interval = s.interval || settings.interval;
    saveSettings(); startPolling(); refresh(false);
  }
}
async function syncDrive(interactive) {
  if (syncing) return;
  if (!interactive && !localStorage.getItem(KEY_DRV)) return;
  syncing = true;
  try {
    setDrive('Drive: sincronizzo…');
    const tok = await driveToken(interactive);
    const h = { Authorization: 'Bearer ' + tok };
    const q = encodeURIComponent(`name='${FILE_NAME}' and trashed=false`);
    const lr = await gfetch(`https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=${encodeURIComponent('modifiedTime desc')}&fields=files(id,modifiedTime)`, { headers: h });
    const f = ((await lr.json()).files || [])[0];
    if (f) {
      if (f.id !== drv.fileId || f.modifiedTime !== localStorage.getItem(KEY_MOD)) {
        const dr = await gfetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`, { headers: h });
        mergeRemote(await dr.json());
      }
      drv.fileId = f.id;
    }
    compact(); saveData(); render();
    const payload = JSON.stringify({
      v: 1, saved: new Date().toISOString(), fields: FIELDS,
      settings: { stationId: settings.stationId, apiKey: settings.apiKey, interval: settings.interval }, data
    });
    let res;
    if (drv.fileId) {
      res = await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${drv.fileId}?uploadType=media&fields=id,modifiedTime`,
        { method: 'PATCH', headers: Object.assign({ 'Content-Type': 'application/json' }, h), body: payload });
    } else {
      const b = 'sa6boundary';
      const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: FILE_NAME, mimeType: 'application/json' })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${payload}\r\n--${b}--`;
      res = await gfetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime',
        { method: 'POST', headers: Object.assign({ 'Content-Type': 'multipart/related; boundary=' + b }, h), body });
    }
    const meta = await res.json();
    drv.fileId = meta.id; localStorage.setItem(KEY_MOD, meta.modifiedTime);
    setDrive('Drive: salvato alle ' + hhmm(Date.now()));
  } catch (e) {
    setDrive(localStorage.getItem(KEY_DRV) ? 'Drive: tocca per riconnettere' : 'Drive: non connesso');
    if (interactive) toast('Drive: ' + e.message);
  } finally { syncing = false; }
}

/* ---------- interfaccia: schede ---------- */
function render() {
  const last = data[data.length - 1];
  const sub = $('#sub');
  if (!last) { sub.textContent = settings.stationId ? 'In attesa dei dati…' : 'Configura la stazione (⚙)'; $('#cards').innerHTML = ''; drawChart(); return; }
  const age = Date.now() - last[0];
  sub.textContent = (settings.stationId.toUpperCase() || 'Stazione') + ' · ultimo dato ' + (dayKey(last[0]) === dayKey(Date.now()) ? 'alle ' + hhmm(last[0]) : dmy(last[0]) + ' ' + hhmm(last[0]));
  sub.className = 'muted' + (age > 3 * 3600e3 ? ' stale' : '');
  const v = f => last[IDX[f]];
  const today = data.filter(r => r[0] >= startOfDay(Date.now()) && r[IDX.temp] != null).map(r => r[IDX.temp]);
  const sameDay = dayKey(last[0]) === dayKey(Date.now());
  const cards = [
    ['Temperatura', nf(v('temp')), '°C', today.length ? `↓ ${nf(Math.min(...today))}  ↑ ${nf(Math.max(...today))} oggi` : ''],
    ['Umidità', nf(v('hum'), 0), '%', v('dew') != null ? 'Rugiada ' + nf(v('dew')) + ' °C' : ''],
    ['Pressione', nf(v('press')), 'hPa', ''],
    ['Vento', nf(v('wind')), 'km/h', (v('gust') != null ? 'Raffica ' + nf(v('gust')) + ' · ' : '') + (v('dir') != null ? dirTxt(v('dir')) + ' ' + Math.round(v('dir')) + '°' : '')],
    ['Pioggia oggi', nf(sameDay ? v('rain') : 0), 'mm', v('rate') ? 'Intensità ' + nf(v('rate')) + ' mm/h' : ''],
    ['UV', nf(v('uv')), '', v('solar') != null ? nf(v('solar'), 0) + ' W/m²' : '']
  ];
  $('#cards').innerHTML = cards.map(c => `<div class="card"><div class="l">${c[0]}</div><div class="v">${c[1]}<small>${c[2]}</small></div><div class="s">${c[3] || '&nbsp;'}</div></div>`).join('');
  drawChart();
}

/* ---------- grafici (SVG, nessuna libreria) ---------- */
function niceTicks(min, max, n) {
  if (min === max) { min -= 1; max += 1; }
  const step0 = (max - min) / (n - 1), mag = Math.pow(10, Math.floor(Math.log10(step0))), norm = step0 / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step, t = [];
  for (let v = lo; v <= hi + step / 2; v += step) t.push(+v.toFixed(10));
  return t;
}
function bucket(rows, idx, from, to, nb) {
  const w = (to - from) / nb, m = new Map();
  for (const r of rows) {
    const v = r[idx]; if (v == null) continue;
    const b = Math.floor((r[0] - from) / w);
    let e = m.get(b); if (!e) m.set(b, e = { s: 0, n: 0, t: 0 });
    e.s += v; e.n++; e.t += r[0];
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => ({ t: e.t / e.n, v: e.s / e.n }));
}
function xLabel(t, span) {
  const d = new Date(t);
  if (span <= 36 * 3600e3) return hhmm(t);
  if (span <= 40 * 864e5) return dmy(t);
  return pad(d.getMonth() + 1) + '/' + String(d.getFullYear()).slice(2);
}
function drawChart() {
  const M = METRICS[state.metric], el = $('#chart'), tip = $('#tip');
  tip.hidden = true;
  $('#legend').innerHTML = M.series.map(s => `<span><i style="background:${s.c}"></i>${s.n}${M.unit ? ' (' + M.unit + ')' : ''}</span>`).join('');
  const now = Date.now(), spanMs = RANGES[state.range][1];
  const from = spanMs ? now - spanMs : (data[0] ? data[0][0] : now - 864e5), to = now;
  const rows = data.filter(r => r[0] >= from);
  if (rows.length < 2) { el.innerHTML = '<p class="empty">Nessun dato nel periodo scelto.</p>'; $('#stats').innerHTML = ''; return; }

  let series;
  if (M.bars) {
    const days = new Map();
    for (const r of rows) { const v = r[IDX.rain]; if (v == null) continue; const k = dayKey(r[0]); const e = days.get(k); if (!e || v > e.v) days.set(k, { t: startOfDay(r[0]) + 12 * 3600e3, v }); }
    series = [{ ...M.series[0], pts: [...days.values()].sort((a, b) => a.t - b.t) }];
  } else {
    series = M.series.map(s => ({ ...s, pts: bucket(rows, IDX[s.k], from, to, 240) })).filter(s => s.pts.length);
  }
  if (!series.length || !series[0].pts.length) { el.innerHTML = '<p class="empty">Nessun dato per questa misura.</p>'; $('#stats').innerHTML = ''; return; }

  const W = el.clientWidth || 340, H = Math.round(Math.min(300, Math.max(220, W * 0.62)));
  const L = 44, R = 10, T = 10, B = 24, pw = W - L - R, ph = H - T - B;
  let vmin = Infinity, vmax = -Infinity;
  series.forEach(s => s.pts.forEach(p => { if (p.v < vmin) vmin = p.v; if (p.v > vmax) vmax = p.v; }));
  if (M.bars) vmin = 0;
  const padv = (vmax - vmin) * 0.06 || 1;
  const ticks = niceTicks(M.bars ? 0 : vmin - padv, vmax + padv, 5);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = t => L + (t - from) / (to - from) * pw, Y = v => T + ph - (v - y0) / (y1 - y0) * ph;
  const gapMs = Math.max(3 * (to - from) / 240, 2.5 * 3600e3);

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">`;
  for (const t of ticks) svg += `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${nf(t, t % 1 ? 1 : 0)}</text>`;
  for (let i = 0; i < 5; i++) { const t = from + (to - from) * i / 4; svg += `<text x="${Math.min(Math.max(X(t), L + 12), W - R - 14)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="var(--muted)">${xLabel(t, to - from)}</text>`; }
  if (M.bars) {
    const bw = Math.max(2, Math.min(24, pw / Math.max(1, (to - from) / 864e5) * 0.7));
    for (const p of series[0].pts) svg += `<rect x="${X(p.t) - bw / 2}" y="${Y(p.v)}" width="${bw}" height="${Math.max(0, Y(0) - Y(p.v))}" rx="2" fill="${series[0].c}"/>`;
  } else {
    for (const s of series) {
      let d = '', prev = null;
      for (const p of s.pts) { d += (prev === null || p.t - prev > gapMs ? 'M' : 'L') + X(p.t).toFixed(1) + ' ' + Y(p.v).toFixed(1); prev = p.t; }
      svg += `<path d="${d}" fill="none" stroke="${s.c}" stroke-width="2" stroke-linejoin="round"/>`;
    }
  }
  svg += `<line id="cur" y1="${T}" y2="${T + ph}" stroke="var(--muted)" stroke-dasharray="3 3" visibility="hidden"/></svg>`;
  el.innerHTML = svg;

  const sv = el.querySelector('svg'), cur = sv.querySelector('#cur');
  function nearest(pts, t) { let best = null, bd = Infinity; for (const p of pts) { const d = Math.abs(p.t - t); if (d < bd) { bd = d; best = p; } } return bd <= gapMs ? best : null; }
  function onMove(ev) {
    const rect = sv.getBoundingClientRect(), x = (ev.clientX - rect.left) * (W / rect.width);
    if (x < L || x > W - R) return;
    const t = from + (x - L) / pw * (to - from);
    const anchor = nearest(series[0].pts, t) || series[0].pts[0];
    const cx = X(anchor.t); cur.setAttribute('x1', cx); cur.setAttribute('x2', cx); cur.setAttribute('visibility', 'visible');
    const dt = new Date(anchor.t);
    tip.innerHTML = `<b>${dmy(anchor.t)}${M.bars ? '' : ' ' + hhmm(anchor.t)}</b>` + series.map(s => { const p = nearest(s.pts, anchor.t); return `<br><span style="color:${s.c}">●</span> ${s.n}: ${p ? nf(p.v, M.d) + ' ' + M.unit : '–'}`; }).join('');
    tip.hidden = false;
    const wrapW = el.clientWidth, tw = tip.offsetWidth, px = cx * (wrapW / W);
    tip.style.left = Math.min(Math.max(0, px - tw / 2), wrapW - tw) + 'px';
  }
  sv.addEventListener('pointermove', onMove);
  sv.addEventListener('pointerdown', onMove);
  sv.addEventListener('pointerleave', () => { cur.setAttribute('visibility', 'hidden'); tip.hidden = true; });

  // statistiche del periodo
  let st = '';
  if (M.bars) {
    const vals = series[0].pts.map(p => p.v), tot = vals.reduce((a, b) => a + b, 0);
    st = `<span>Totale <b>${nf(tot)} mm</b></span><span>Giorno più piovoso <b>${nf(Math.max(...vals))} mm</b></span><span>Giorni con pioggia <b>${vals.filter(v => v >= 0.1).length}</b></span>`;
  } else {
    st = series.map(s => { const v = rows.map(r => r[IDX[s.k]]).filter(x => x != null); if (!v.length) return ''; return `<span>${s.n}: min <b>${nf(Math.min(...v), M.d)}</b> · max <b>${nf(Math.max(...v), M.d)}</b> · media <b>${nf(v.reduce((a, b) => a + b, 0) / v.length, M.d)}</b> ${M.unit}</span>`; }).join('');
  }
  $('#stats').innerHTML = st;
}

/* ---------- CSV ---------- */
function exportCsv() {
  const head = ['data_ora', 'temp_C', 'umidita_%', 'pressione_hPa', 'vento_kmh', 'raffica_kmh', 'direzione_gradi', 'pioggia_giorno_mm', 'intensita_pioggia_mm_h', 'uv', 'radiazione_Wm2', 'rugiada_C'];
  const lines = [head.join(';')].concat(data.map(r => [new Date(r[0]).toISOString()].concat(r.slice(1).map(v => v == null ? '' : String(v).replace('.', ','))).join(';')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv' }));
  a.download = 'meteo-sa6plus.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- impostazioni e avvio ---------- */
function openSettings() {
  $('#fStation').value = settings.stationId; $('#fKey').value = settings.apiKey; $('#fInt').value = settings.interval;
  $('#fClient').value = settings.clientId; $('#clientBox').hidden = !!cfgClient;
  $('#dlg').showModal();
}
function buildChips() {
  $('#metricChips').innerHTML = Object.entries(METRICS).map(([k, m]) => `<button data-m="${k}" class="${k === state.metric ? 'on' : ''}">${m.label}</button>`).join('');
  $('#rangeChips').innerHTML = Object.entries(RANGES).map(([k, r]) => `<button data-r="${k}" class="${k === state.range ? 'on' : ''}">${r[0]}</button>`).join('');
}
function init() {
  load(); buildChips(); render();
  $('#metricChips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.metric = b.dataset.m; buildChips(); drawChart(); });
  $('#rangeChips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.range = b.dataset.r; buildChips(); drawChart(); });
  $('#btnRefresh').onclick = () => { refresh(true); syncDrive(false); };
  $('#btnSettings').onclick = openSettings;
  $('#fClose').onclick = () => $('#dlg').close();
  $('#fSave').onclick = () => {
    settings.stationId = $('#fStation').value.trim(); settings.apiKey = $('#fKey').value.trim();
    settings.interval = Math.min(60, Math.max(1, +$('#fInt').value || 10)); settings.clientId = $('#fClient').value.trim();
    saveSettings(); startPolling(); $('#dlg').close(); refresh(false).then(backfill); syncDrive(false);
  };
  $('#fDrive').onclick = () => { settings.clientId = $('#fClient').value.trim() || settings.clientId; saveSettings(); syncDrive(true); };
  $('#driveStatus').onclick = () => syncDrive(true);
  $('#fCsv').onclick = exportCsv;
  $('#fReset').onclick = () => { if (confirm('Cancellare i dati salvati su questo dispositivo? (Quelli su Drive restano)')) { data = []; saveData(); localStorage.removeItem(KEY_MOD); render(); } };
  window.addEventListener('resize', () => { clearTimeout(init.rt); init.rt = setTimeout(drawChart, 150); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); syncDrive(false); }
    else { refresh(false); if (Date.now() - hiddenAt > 30 * 60e3) backfill(); }
  });
  let deferred;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#btnInstall').hidden = false; });
  $('#btnInstall').onclick = async () => { if (deferred) { deferred.prompt(); deferred = null; $('#btnInstall').hidden = true; } };
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });

  setDrive(localStorage.getItem(KEY_DRV) ? 'Drive: tocca per riconnettere' : 'Drive: non connesso');
  if (!settings.stationId || !settings.apiKey) {
    // nuovo dispositivo: se Drive è già stato collegato, prova a ripristinare tutto da lì
    if (localStorage.getItem(KEY_DRV)) syncDrive(false); else openSettings();
  }
  startPolling();
  refresh(false).then(backfill).then(() => syncDrive(false));
  clearInterval(syncTimer); syncTimer = setInterval(() => syncDrive(false), 30 * 60e3);
}
init();
