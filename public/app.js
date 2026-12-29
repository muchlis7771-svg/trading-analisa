'use strict';

// ===== Utilitas =====
const $app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n, d) => (n === null || n === undefined || Number.isNaN(n) ? '–' : d === undefined && n !== 0 && Math.abs(n) < 1 ? Number(n).toLocaleString('id-ID', { maximumSignificantDigits: 4 }) : Number(n).toLocaleString('id-ID', { maximumFractionDigits: d ?? 2 }));
/** Kurs USD/IDR terakhir (untuk menampilkan harga kripto dalam rupiah). */
const usdIdr = () => (typeof lastCtx !== 'undefined' && lastCtx && lastCtx.usdidr && lastCtx.usdidr.price) || 16500;
const idrOf = (usd) => (usd ? '≈ Rp ' + Math.round(usd * usdIdr()).toLocaleString('id-ID') : '');
/** Kode tampilan: tanpa ".JK", dan angka tambahan Yahoo pada koin dibuang (UNI7083-USD → UNI-USD). */
const sy = (s) => JT.displaySymbol(String(s ?? '')).replace('.JK', '');
const MARKET_TAB = { IDX: '🇮🇩 Saham Indonesia', US: '🇺🇸 Saham AS', CRYPTO: '🪙 Kripto' };
const rupiah = (n) => 'Rp ' + fmt(n, 0);
const timeStr = (ts) => (ts ? new Date(ts * 1000).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
const pct = (a, b) => (a && b ? ((a - b) / b) * 100 : null);

let me = null;

// ===== Kalender bursa & jam perangkat =====
// Semua jam ditampilkan dalam zona waktu HP/komputer pengguna (WIB/WITA/WIT otomatis).
const devTime = (ts, withDay) =>
  new Date(ts * 1000).toLocaleString('id-ID', { ...(withDay ? { weekday: 'long', day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
const deviceNow = () => devTime(Math.floor(Date.now() / 1000), true);
const PHASE_TEXT = { 'akhir pekan': 'libur akhir pekan', 'libur bursa': 'libur bursa (hari libur resmi)', 'sebelum buka': 'belum buka', 'sudah tutup': 'sudah tutup hari ini', istirahat: 'istirahat siang', buka: 'buka' };
function mStatus(market) {
  return JT.marketStatus(market);
}
/** Label kolom perubahan harga: "Hari ini" hanya bila sesi hari ini sudah berjalan. */
function dayCol(market) {
  const st = mStatus(market);
  if (st.lastSession === st.today) return 'Hari ini';
  return 'Sesi ' + JT.dateLabel(st.lastSession).replace(/ \d{4}$/, '');
}
function marketBanner(market) {
  const st = mStatus(market);
  const name = market === 'IDX' ? 'Bursa Efek Indonesia' : market === 'CRYPTO' ? 'Pasar kripto' : 'Bursa AS';
  if (market === 'CRYPTO') return `<p class="small">🟢 <b>Pasar kripto buka 24 jam, 7 hari</b> · harga hampir real-time (US$, dengan perkiraan rupiah kurs ${Math.round(usdIdr()).toLocaleString('id-ID')}) · <span class="muted">Jam HP Anda: ${esc(deviceNow())}</span></p>`;
  const now = `<span class="muted">Jam HP Anda: ${esc(deviceNow())}</span>`;
  const outdated = st.today > JT.CALENDAR_UNTIL ? '<br><b>Kalender libur bursa perlu diperbarui</b> (data libur hanya sampai ' + JT.CALENDAR_UNTIL + ').' : '';
  if (st.open)
    return `<p class="small">🟢 <b>${name} ${PHASE_TEXT[st.phase]}</b> · sesi ${esc(JT.dateLabel(st.today))} · ${now}${outdated}</p>`;
  return `<p class="warn small">🔴 <b>${name} ${PHASE_TEXT[st.phase]}</b> (${esc(JT.dateLabel(st.today))}). Angka di halaman ini dari <b>sesi terakhir: ${esc(JT.dateLabel(st.lastSession))}</b>, bukan pergerakan hari ini.
    Sesi berikutnya: <b>${esc(JT.dateLabel(st.nextSession))}</b>, buka ${esc(devTime(st.nextOpenTs))}.<br>${now}${outdated}</p>`;
}

function toast(msg, err = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = 'toast hidden'), 3500);
}

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || 'Gagal (' + res.status + ')');
    e.status = res.status;
    throw e;
  }
  return data;
}

const has = (f) => me && me.features.includes(f);
const isAdmin = () => me && me.user.role === 'headadmin';

function renderNav() {
  const nav = document.getElementById('nav');
  const h = location.hash || '#/';
  const link = (href, text) => `<a href="${href}" class="${h === href || (href !== '#/' && h.startsWith(href)) ? 'active' : ''}">${text}</a>`;
  if (!me) {
    nav.innerHTML = link('#/', 'Beranda') + link('#/login', 'Masuk') + link('#/register', 'Daftar');
    return;
  }
  // Menu dikelompokkan; semua halaman lama tetap ada.
  const group = (title, items) => {
    const list = items.filter(Boolean);
    if (!list.length) return '';
    const on = list.some(([href]) => h.startsWith(href));
    return `<details class="navg"><summary class="${on ? 'active' : ''}">${title}</summary><div class="navm">${list.map(([href, text]) => link(href, text)).join('')}</div></details>`;
  };
  const sig = has('signals_idx') || has('signals_global') || has('signals_crypto');
  nav.innerHTML =
    link('#/', 'Dashboard') +
    group('Analisa', sig ? [['#/scanner', 'Pemindai'], ['#/swing', 'Harian–Bulanan'], ['#/tren', 'Tren pendek'], ['#/cuan', 'Cuan 2–5%']] : []) +
    group('Hasil', [['#/akurasi', 'Akurasi'], isAdmin() && ['#/evolusi', 'Perkembangan']]) +
    (has('watchlist') ? link('#/watchlist', 'Watchlist') : '') +
    (isAdmin() ? link('#/admin', 'Headadmin' + (me.inbox ? ` <span class="badge SELL">${me.inbox}</span>` : '')) : '') +
    `<details class="navg"><summary class="${/^#\/(panduan|langganan|kontak)/.test(h) ? 'active' : ''}">Lainnya</summary><div class="navm">${link('#/panduan', 'Panduan')}${isAdmin() ? '' : link('#/langganan', 'Langganan')}<button id="logout">Keluar</button></div></details>`;
  const groups = [...nav.querySelectorAll('details.navg')];
  groups.forEach((g) => {
    g.addEventListener('toggle', () => g.open && groups.forEach((o) => o !== g && (o.open = false)));
    g.querySelectorAll('a').forEach((x) => x.addEventListener('click', () => (g.open = false)));
  });
  document.getElementById('logout').onclick = async () => {
    await api('/auth/logout', { method: 'POST' });
    me = null;
    location.hash = '#/';
    router();
  };
}

// ===== Router =====
const routes = [
  [/^#\/login$/, () => viewAuth('login')],
  [/^#\/register$/, () => viewAuth('register')],
  [/^#\/kontak$/, viewContact],
  [/^#\/stock\/(.+)$/, viewStock],
  [/^#\/watchlist$/, viewWatchlist],
  [/^#\/scanner$/, viewScanner],
  [/^#\/cuan$/, viewCuan],
  [/^#\/tren$/, viewTrend],
  [/^#\/swing$/, viewSwing],
  [/^#\/evolusi$/, viewEvolution],
  [/^#\/akurasi$/, viewAccuracy],
  [/^#\/panduan$/, viewGuide],
  [/^#\/admin$/, viewAdmin],
  [/^#\/langganan$/, viewSubscription],
  [/^#?\/?$/, viewDashboard],
];

async function router() {
  const h = location.hash || '#/';
  if (!me && !/^#\/(login|register)$/.test(h)) {
    try {
      me = await api('/me');
    } catch {
      me = null;
      if (/^#?\/?$/.test(h)) {
        renderNav();
        trackVisit();
        renderContactFab();
        return viewLanding();
      }
      location.hash = '#/login';
      return;
    }
  }
  renderNav();
  trackVisit();
  renderContactFab();
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) {
      try {
        await fn(...m.slice(1).map(decodeURIComponent));
      } catch (e) {
        if (e.status === 401) {
          me = null;
          location.hash = '#/login';
          return;
        }
        $app.innerHTML = `<div class="card"><h2>Tidak bisa dibuka</h2><p class="muted">${esc(e.message)}</p><a href="#/">Kembali</a></div>`;
      }
      return;
    }
  }
  $app.innerHTML = '<p class="center muted">Halaman tidak ditemukan</p>';
}
// Sumber kunjungan: ?ref=lynkid / ?ref=hometech di link, atau situs asal (dicatat sekali per kunjungan).
const visitRef = new URLSearchParams(location.search).get('ref') || document.referrer || '';
if (/^\/(daftar|register)\/?$/i.test(location.pathname)) history.replaceState(null, '', '/#/register');
else if (location.search) history.replaceState(null, '', '/' + location.hash);
let lastVisit = { k: '', at: 0 }, refSent = false;
function trackVisit() {
  try {
    let vid = localStorage.getItem('jt_vid');
    if (!vid) { vid = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('jt_vid', vid); }
    const h = location.hash || '#/';
    const m = h.match(/^#\/stock\/(.+)$/);
    const path = m ? '#/stock' : h === '#/' || h === '#' ? (me ? '#/ (dashboard)' : '#/ (beranda)') : h.split('?')[0].slice(0, 30);
    const k = path + (m ? m[1] : '');
    if (k === lastVisit.k && Date.now() - lastVisit.at < 30000) return;
    lastVisit = { k, at: Date.now() };
    fetch('/api/public/visit', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', keepalive: true,
      body: JSON.stringify({ vid, path, detail: m ? decodeURIComponent(m[1]) : null, ref: refSent ? '' : visitRef, screen: screen.width + 'x' + screen.height }) }).catch(() => {});
    refSent = true;
  } catch { /* monitoring opsional */ }
}
// Setelah refresh: kembali ke halaman, tab, dan posisi gulir terakhir.
const SCROLL_KEY = () => 'jt_scroll:' + (location.hash || '#/');
let scrollSaveT = 0;
window.addEventListener('scroll', () => {
  clearTimeout(scrollSaveT);
  scrollSaveT = setTimeout(() => sessionStorage.setItem(SCROLL_KEY(), String(Math.round(window.scrollY))), 200);
}, { passive: true });
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
async function restoreScroll() {
  const y = Number(sessionStorage.getItem(SCROLL_KEY()) || 0);
  if (!y) return;
  // Isi halaman dimuat bertahap: coba beberapa kali sampai halaman cukup tinggi.
  for (let i = 0; i < 20; i++) {
    if (document.documentElement.scrollHeight - window.innerHeight >= y - 5) return window.scrollTo(0, y);
    await new Promise((r) => setTimeout(r, 250));
  }
  window.scrollTo(0, y);
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); router(); });
window.addEventListener('DOMContentLoaded', () => router().then(restoreScroll));

// ===== Halaman awal publik =====
async function viewLanding() {
  $app.innerHTML = `
    <section class="hero">
      <h1 style="font-size:28px;margin-bottom:6px">Analisa saham IDX & AS, <span style="color:var(--accent)">dalam satu layar</span></h1>
      <p class="muted" style="margin-top:0">JTRADING memantau harga, pola candlestick, aliran dana (akumulasi/distribusi), berita, dan kondisi IHSG/Wall Street,
      lalu memberi rencana entry, target, dan stop-loss untuk swing 1–5 hari bursa (saham AS: intraday, maks. 1 hari bursa).</p>
      <p><a class="btn reg-cta" href="#/register">🚀 Daftar gratis</a> <a class="btn ghost-link" href="#/login">Masuk</a> <a class="btn ghost-link" href="/panduan.pdf" target="_blank" rel="noopener">📖 Panduan PDF</a></p>
    </section>
    <div class="card"><h2>🔥 Saham dengan skor beli tertinggi saat ini</h2><div id="top"><p class="muted">Memuat…</p></div>
      <p class="small muted">Entry, target, stop-loss, proyeksi 1–5 jam, dan uji akurasi tersedia setelah masuk.</p></div>
    <div class="grid g3">
      <div class="card"><h2>📊 13+ faktor analisa</h2><p class="muted small">Tren, VWAP, RSI, MACD, ADX, Stochastic, Bollinger, breakout, volume, candlestick, akumulasi/distribusi, berita, IHSG & rupiah.</p></div>
      <div class="card"><h2>🔮 Proyeksi 1·2·5 jam</h2><p class="muted small">Rentang harga yang dikalibrasi dan diuji pada data 60 hari tiap saham, ditampilkan apa adanya.</p></div>
      <div class="card"><h2>🧪 Uji akurasi</h2><p class="muted small">Cek dulu hasil sinyal di masa lalu untuk setiap saham sebelum Anda memakainya.</p></div>
    </div>
    <p class="warn small">Peringatan risiko: sinyal adalah alat bantu keputusan, <b>bukan jaminan untung</b>. Hasil uji kami pada saham besar IDX menunjukkan sinyal bisa salah dan merugi. Gunakan stop-loss dan modal yang siap Anda tanggung risikonya.</p>`;
  try {
    const d = await api('/public/top');
    const el = document.getElementById('top');
    if (!d.items.length) {
      el.innerHTML = '<p class="muted">Belum ada saham dengan sinyal beli saat ini.</p>';
      return;
    }
    el.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Harga</th><th>${dayCol('IDX')}</th><th>Skor</th><th>Aliran dana</th><th>Rencana</th></tr></thead><tbody>${d.items
      .map((r) => {
        const ch = pct(r.price, r.prev_close);
        return `<tr><td><b>${esc(sy(r.symbol))}</b> <span class="muted small">${r.market}</span><div class="muted small">${esc(r.name)}</div></td>
          <td>${fmt(r.price)}</td><td class="${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}">${ch === null ? '–' : (ch > 0 ? '+' : '') + fmt(ch, 2) + '%'}</td>
          <td><span class="badge BUY">${fmt(r.score, 0)}</span></td><td class="small ${flowClass(r.flow)}">${esc(r.flow || '–')}</td>
          <td><a href="#/register" class="small">🔒 Lihat entry & target</a></td></tr>`;
      })
      .join('')}</tbody></table></div>
      ${marketBanner('IDX')}`;
  } catch (e) {
    document.getElementById('top').innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
}

// ===== Halaman daftar yang menarik (dipakai juga dari link HomeTech: /daftar) =====
function regLayout(formCard) {
  const f = (ic, t, d) => `<div class="reg-f"><div class="reg-ic">${ic}</div><div><b>${t}</b><p>${d}</p></div></div>`;
  return `<section class="reg-hero">
    <div class="reg-copy">
      <span class="reg-badge">🇮🇩 Saham Indonesia · 🇺🇸 Saham AS</span>
      <h1>Trading lebih tenang dengan <span>asisten analisa</span> yang jujur</h1>
      <p class="reg-lead">JTRADING membaca puluhan parameter tiap saham, lalu menyimpulkan mana yang <b>layak</b>, perlu <b>dipantau</b>, atau sebaiknya <b>dihindari</b> hari ini, lengkap dengan entry, target, dan stop-loss.</p>
      <div class="reg-stats" id="regstats">
        <div><b id="rs-mon">20+</b><span>saham dipantau live</span></div>
        <div><b>4×</b><span>mesin belajar tiap hari bursa</span></div>
        <div><b>20 th</b><span>riwayat krisis & pemilu dipelajari</span></div>
      </div>
    </div>
    ${formCard}
  </section>
  <div id="regtop"></div>
  <h2 class="reg-h">Yang Anda dapat setelah daftar</h2>
  <div class="reg-grid">
    ${f('📋', 'Layak trading hari ini', 'Kesimpulan per saham dari sinyal, candlestick, tren, aliran dana, isu berita lokal & global, dan riwayat.')}
    ${f('🛡️', 'Mode Ketat', 'Hanya saran beli bila semua syarat lolos. Hitung lot otomatis dari modal Anda, risiko 1–2%, stop-loss wajib.')}
    ${f('⚡', 'Peluang 1–2 jam saat live', 'Saran mempertimbangkan tunda data, jadi tidak mengejar harga yang sudah lari.')}
    ${f('🔎', 'Pemindai ±70 saham', '7 strategi siap pakai, masing-masing dengan hasil uji yang ditampilkan apa adanya.')}
    ${f('🧠', 'Mesin yang terus belajar', 'Setiap analisa yang benar dan salah langsung jadi pelajaran. Aturan baru dipakai hanya bila terbukti lebih baik.')}
    ${f('📊', 'Akurasi terbuka', 'Persentase menang dan kalah per saham, jam, dan hari. Tanpa angka yang ditutupi.')}
  </div>
  <h2 class="reg-h">Mulai dalam 3 langkah</h2>
  <div class="reg-steps"><div><b>1</b>Daftar dengan email, 30 detik</div><div><b>2</b>Atur modal & batas risiko Anda</div><div><b>3</b>Buka kartu "Layak trading hari ini" tiap pagi</div></div>
  <div class="reg-grid reg-faq">
    <details class="card"><summary><b>Apakah gratis? Bagaimana berlangganan?</b></summary><p class="small muted">Daftar gratis. Setelah masuk, buka menu <b>Langganan</b>: pilih paket, transfer/QRIS, kirim foto bukti, dan lisensi aktif setelah dicek admin. Ada pertanyaan? <a href="#/kontak">Hubungi admin</a>.</p></details>
    <details class="card"><summary><b>Apakah pasti untung?</b></summary><p class="small muted">Tidak. Tidak ada analisa yang menang 100%. JTRADING membantu Anda disiplin: masuk dengan rencana, pasang stop-loss, dan batasi risiko.</p></details>
    <details class="card"><summary><b>Datanya live?</b></summary><p class="small muted">Data bursa gratis tertunda ±10–15 menit; saran sudah memperhitungkan tundaan ini.</p></details>
    <details class="card"><summary><b>Ada aplikasi Android?</b></summary><p class="small muted">Ada. Setelah masuk, aplikasi bisa diunduh dari menu yang tersedia.</p></details>
  </div>
  <p class="center"><a class="btn reg-cta" href="#/register" onclick="window.scrollTo({top:0,behavior:'smooth'});document.querySelector('input[name=email]')?.focus();return false">🚀 Daftar gratis sekarang</a></p>
  <p class="warn small">Peringatan risiko: JTRADING adalah alat bantu analisa, bukan ajakan membeli/menjual dan tidak menjamin keuntungan. Trading saham berisiko; gunakan modal yang siap Anda tanggung.</p>`;
}
async function loadRegStats() {
  try {
    const d = await api('/public/top');
    const m = document.getElementById('rs-mon');
    if (m && d.monitored) m.textContent = d.monitored;
    const el = document.getElementById('regtop');
    if (el && d.items.length) el.innerHTML = `<div class="card"><h2>🔥 Skor beli tertinggi saat ini</h2><div class="pill-row">${d.items.slice(0, 6).map((r) => `<span class="pill">${esc(sy(r.symbol))} · skor ${fmt(r.score, 0)}</span>`).join('')}</div><p class="small muted" style="margin-bottom:0">🔒 Entry, target, stop-loss, dan alasan lengkapnya terbuka setelah daftar.</p></div>`;
  } catch { /* opsional */ }
}

// ===== Masuk / Daftar (satu halaman) =====
function viewAuth(mode) {
  const reg = mode === 'register';
  const formCard = `<div class="card auth${reg ? ' reg-form' : ''}">
    <div class="tabs"><button class="${reg ? 'ghost' : ''}" data-go="login">Masuk</button><button class="${reg ? '' : 'ghost'}" data-go="register">Daftar</button></div>
    <form id="f" novalidate>
      <label>${reg ? 'Email' : 'Email / username'}</label><input name="email" type="${reg ? 'email' : 'text'}" inputmode="email" autocapitalize="none" spellcheck="false" autocomplete="${reg ? 'email' : 'username'}" required autofocus />
      ${reg ? '<label>Nama (opsional)</label><input name="name" autocomplete="name" />' : ''}
      <label>Password ${reg ? '(min. 6 karakter)' : ''}</label>
      <div style="position:relative"><input name="password" type="password" minlength="6" required autocomplete="${reg ? 'new-password' : 'current-password'}" />
        <button type="button" id="eye" class="ghost" style="position:absolute;right:4px;top:4px;padding:5px 8px">👁</button></div>
      <p id="err" class="down small"></p>
      <p><button style="width:100%" id="go">${reg ? '🚀 Buat akun gratis' : 'Masuk'}</button></p>
    </form>
    <p class="muted small center">${reg ? 'Sudah punya akun? <a href="#/login">Masuk</a>' : 'Belum punya akun? <a href="#/register">Daftar gratis</a>'}</p>
    <p class="muted small center">Sekali masuk, Anda tetap login selama 30 hari di perangkat ini.</p>
    ${reg ? '<p class="muted small center" style="font-size:11px">🔒 Privasi: kami mencatat halaman yang dibuka, jenis perangkat/browser, dan perkiraan kota/negara untuk statistik penggunaan. Alamat IP tidak disimpan dan data tidak dijual.</p>' : ''}</div>`;
  $app.innerHTML = reg ? regLayout(formCard) : formCard;
  if (reg) loadRegStats();
  $app.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => (location.hash = '#/' + b.dataset.go)));
  const f = document.getElementById('f');
  document.getElementById('eye').onclick = () => (f.password.type = f.password.type === 'password' ? 'text' : 'password');
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const err = document.getElementById('err');
    const btn = document.getElementById('go');
    const fd = Object.fromEntries(new FormData(f));
    if (!(!reg && /^\s*headadmin\s*$/i.test(fd.email || '')) && !/^\s*[^\s@]+@[^\s@]+\.[^\s@]+\s*$/.test(fd.email || '')) return (err.textContent = 'Email belum benar.');
    if ((fd.password || '').length < 6) return (err.textContent = 'Password minimal 6 karakter.');
    err.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Memproses…';
    try {
      await api(reg ? '/auth/register' : '/auth/login', { method: 'POST', body: fd });
      me = await api('/me');
      location.hash = '#/';
      router();
    } catch (e) {
      err.textContent = e.message;
      btn.disabled = false;
      btn.textContent = reg ? '🚀 Buat akun gratis' : 'Masuk';
    }
  };
}


// Teks kartu ditulis untuk saham; di tab Kripto ganti istilahnya (termasuk kartu yang dimuat belakangan).
const CRYPTO_WORDS = [
  ['Data harga tertunda ±10–15 menit.', 'Harga kripto hampir real-time (dicek ulang ±tiap 4 menit).'],
  ['Harga gratis tertunda ±10–15 menit', 'Harga kripto hampir real-time'],
  ['data tertunda ±10–15 menit', 'data ±4 menit'],
  ['dengan tunda data', 'dengan jeda data'],
  ['uji 60 hari', 'uji 30 hari'], ['Uji 60 hari', 'Uji 30 hari'], ['60 hari terakhir', '30 hari terakhir'],
  ['kondisi pasar 20 tahun', 'kondisi pasar kripto & global'], ['aliran dana, asing,', 'aliran dana,'],
  [' bursa:', ' WIB:'],
  ['Saham', 'Koin'], ['saham', 'koin'],
];
function cryptoWords(root, keepDays) {
  if (!root) return;
  const words = keepDays ? CRYPTO_WORDS.filter(([a]) => !a.includes('60 hari')) : CRYPTO_WORDS;
  const fix = (node) => {
    const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      let v = t.nodeValue, o = v;
      for (const [a, b] of words) if (v.includes(a)) v = v.split(a).join(b);
      if (v !== o) t.nodeValue = v;
    }
  };
  fix(root);
  if (keepDays) return; // halaman statis (Akurasi): tanpa pengamat, supaya halaman lain tidak ikut berubah
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => (n.nodeType === 1 ? fix(n) : n.nodeType === 3 && fix(n.parentNode))))).observe(root, { childList: true, subtree: true });
}

/** Peluang terkalibrasi: % sinyal BELI dengan skor serupa yang untung setelah biaya di data uji. */
function renderChance(d) {
  const main = JT.MAIN_PLAN[d.market], isMain = !!(d.calibration && d.calibration[main]);
  const cal = d.calibration && (d.calibration[main] || d.calibration.day);
  if (!cal) return '';
  const hot = d.items.filter((r) => r.action === 'BUY' && r.prob != null && r.prob >= 50 && r.entry && todayVerdict[r.symbol] === 'LAYAK');
  const rows = cal.filter((b) => b.n + b.trainN > 0);
  const lbl = (b) => (b.min <= -1000 ? `< ${b.max}` : b.max >= 1000 ? `≥ ${b.min}` : `${b.min}–${b.max - 1}`);
  return `<div class="card"><h2>🎯 Peluang ≥50% (dari uji mesin)</h2>
    ${hot.length ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Peluang</th><th>Masuk</th><th>Ambil untung</th><th>Stop-loss</th></tr></thead><tbody>${hot.map((r) => `<tr class="click" data-s="${esc(r.symbol)}"><td><b>${esc(sy(r.symbol))}</b></td><td class="up"><b>${fmt(r.prob, 0)}%</b></td><td>${fmt(r.entry)}${r.market === 'CRYPTO' ? `<div class="muted small">${idrOf(r.entry)}</div>` : ''}</td><td class="up">${fmt(r.target)}</td><td class="down">${fmt(r.stop_loss)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="small">⏸️ <b>Belum ada sinyal dengan peluang ≥50%</b> saat ini. Mesin terus memeriksa; bila muncul, tampil di sini (dan dikirim ke Telegram untuk kripto).</p>'}
    ${isMain ? '' : '<p class="small muted">Tabel di bawah masih dari uji <b>aturan intraday lama</b>. Uji aturan yang baru tersedia setelah mesin latihan berjalan lagi.</p>'}<details><summary class="small">Peluang menurut skor sinyal (uji ${rows.reduce((a, b) => a + b.n, 0)} transaksi)</summary>
    <div class="table-wrap"><table><thead><tr><th>Skor</th><th>Uji</th><th>Untung</th><th>Kena target</th><th>Rata²/transaksi</th><th>Latih</th></tr></thead><tbody>${rows.map((b) => `<tr><td>${lbl(b)}</td><td>${b.n}</td><td class="${b.winRate >= 50 ? 'up' : 'down'}"><b>${fmt(b.winRate, 1)}%</b></td><td>${fmt(b.targetRate, 1)}%</td><td class="${b.exp > 0 ? 'up' : 'down'}">${sgn(b.exp)}</td><td class="muted">${b.trainN}× ${fmt(b.trainWin, 1)}%</td></tr>`).join('')}</tbody></table></div>
    <p class="small muted">Peluang = berapa % sinyal BELI dengan skor serupa yang berakhir untung setelah biaya, pada 40% data terakhir yang tidak dipakai saat latihan (dengan tunda data). Angka yang dipakai adalah yang lebih kecil antara latih & uji, minimal 20 transaksi. Dihitung ulang terus-menerus (±6–15 menit sekali). Peluang 50% berarti masih bisa rugi separuh waktu: tetap pasang stop-loss.</p></details></div>`;
}

// ===== Sinyal bayangan: BELI yang ditahan tetap dinilai & dipelajari =====
async function renderShadow(market) {
  const el = document.getElementById('shadowbox');
  if (!el) return;
  let d;
  try { d = await api('/shadow?market=' + market); } catch { el.innerHTML = ''; return; }
  const T = d.total;
  const row = (x) => `<tr><td><b>${esc(sy(x.symbol))}</b></td><td>${x.n}</td><td>${x.done ? `${fmt((x.wins / x.done) * 100, 1)}%` : '–'}</td><td class="${x.pnl >= 0 ? 'up' : 'down'}">${x.done ? sgn(x.pnl) : '–'}</td></tr>`;
  el.innerHTML = `<details class="card"><summary style="cursor:pointer"><b>👻 Sinyal yang ditahan tetap dipelajari</b> <span class="muted small">${T.n} sinyal bayangan${T.done ? ` · menang ${T.winRate}% · total ${sgn(T.pnl)}` : ''} · ketuk untuk tampilkan</span></summary>
    <p class="small muted">Saat BELI ditahan (pasar sedang rugi di uji mesin, filter masuk, atau saham diblokir), JTRADING tetap mencatatnya sebagai <b>sinyal bayangan</b> dan menilainya dengan aturan yang sama (target/stop/kedaluwarsa). Hasilnya ikut menggeser bobot faktor saham itu dan pasarnya, jadi mesin tetap belajar walau tidak menyarankan beli. Jika sinyal bayangan ternyata sering untung, artinya penahan terlalu ketat; jika sering rugi, penahan menyelamatkan modal.</p>
    ${T.done ? `<div class="grid g4"><div class="stat"><span class="muted small">Selesai dinilai</span><b>${T.done}</b></div><div class="stat"><span class="muted small">Akan menang</span><b class="${T.winRate >= 50 ? 'up' : 'down'}">${T.winRate}%</b></div><div class="stat"><span class="muted small">Total bila dibeli</span><b class="${T.pnl >= 0 ? 'up' : 'down'}">${sgn(T.pnl)}</b></div><div class="stat"><span class="muted small">Kesimpulan</span><b class="small">${T.pnl < 0 ? '🛡️ Penahan menyelamatkan modal' : '⚠️ Penahan mungkin terlalu ketat'}</b></div></div>` : '<p class="small muted">Belum ada sinyal bayangan yang selesai. Pencatatan dimulai sejak fitur ini aktif.</p>'}
    ${d.bySymbol.length ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Bayangan</th><th>Akan menang</th><th>Total bila dibeli</th></tr></thead><tbody>${d.bySymbol.map(row).join('')}</tbody></table></div>` : ''}</details>`;
  if (market === 'CRYPTO') cryptoWords(el, true);
}

// ===== Pelacak penyebab penurunan =====
function dropEventHtml(e, showSym) {
  const t = new Date(e.at * 1000).toLocaleString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const after = e.after_pct == null ? '<span class="muted">sesudahnya: masih dipantau</span>' : `sesudahnya ${e.after_pct < 0 ? '<span class="down">lanjut turun ' + fmt(e.after_pct) + '%</span>' : '<span class="up">memantul ' + sgn(e.after_pct) + '</span>'}`;
  let pr = null; try { pr = e.pred ? JSON.parse(e.pred) : null; } catch { /* rusak */ }
  const predTxt = pr ? `<div class="small" style="margin-top:2px">🔮 Perkiraan saat itu: turun lagi ${fmt(pr.q50, 2)}% (rentang ${fmt(pr.q75, 2)}% s/d ${fmt(pr.q25, 2)}%), dasar ±${fmt(pr.t50, 1)} ${esc(pr.unit)} · ${e.low_pct == null ? '<span class="muted">hasil: masih dipantau</span>' : `nyata terendah <b>${fmt(e.low_pct, 2)}%</b> ${e.low_pct >= pr.q25 && e.low_pct <= pr.q75 ? '<span class="up">✅ masuk rentang</span>' : e.low_pct < pr.q25 ? '<span class="down">❌ lebih dalam dari perkiraan</span>' : '<span class="up">❌ turunnya lebih ringan</span>'}`}</div>` : '';
  return `<div style="border-bottom:1px solid #1f2937;padding:8px 0">
    <div class="small">${showSym ? `<a href="#/stock/${encodeURIComponent(e.symbol)}"><b>${esc(e.symbol)}</b></a> · ` : ''}<b class="down">${fmt(e.drop_pct, 2)}%</b> ${e.kind === 'jam' ? 'dalam ±1 jam' : e.market === 'CRYPTO' ? 'dalam 24 jam' : 'hari ini'} · ${esc(t)} · harga ${fmt(e.price)} · ${after}</div>
    ${predTxt}<ol class="small" style="margin:4px 0 0;padding-left:18px">${e.causes.slice(0, 5).map((c) => `<li><b>${esc(c.label)}</b> <span class="pill">${c.share}% bukti</span><br><span class="muted">${esc(c.evidence)}</span></li>`).join('')}</ol></div>`;
}
function dropStatsHtml(st) {
  if (!st || !st.length) return '<p class="small muted">Belum ada penurunan yang sudah selesai dipantau. Setelah beberapa jam, mesin mencatat apakah harga lanjut turun atau memantul untuk tiap penyebab.</p>';
  return `<div style="overflow-x:auto"><table><thead><tr><th>Penyebab</th><th>Kasus</th><th>Lanjut turun</th><th>Rata-rata sesudahnya</th></tr></thead><tbody>${st.slice(0, 15).map((x) => `<tr><td>${esc(x.label)}</td><td>${x.n}</td><td class="${x.cont >= 50 ? 'down' : 'up'}"><b>${fmt(x.cont, 1)}%</b></td><td class="${x.avgAfter < 0 ? 'down' : 'up'}">${sgn(x.avgAfter)}</td></tr>`).join('')}</tbody></table></div>
    <p class="small muted">"Lanjut turun" = % kasus yang harganya masih turun beberapa jam sesudahnya (±3 jam saham, ±6 jam kripto). Bila sebuah penyebab ≥60% lanjut turun dari ≥8 kasus, sinyal BELI saat penyebab itu aktif diberi peringatan ⚠️.</p>`;
}
const DROP_NOTE = '<p class="small muted" style="margin-top:0">Saat harga turun melewati batas wajar (disesuaikan dengan volatilitas tiap aset), JTRADING memeriksa semua yang dilacaknya: pasar (IHSG/S&P/Bitcoin), sektor sejenis, VIX, rupiah, berita aset & ekonomi/politik, isu besar, distribusi/asing, volume jual, tren, support, pola candle, ambil untung, gap, dan indikatornya sendiri. "% bukti" = porsi kekuatan bukti, <b>bukan kepastian</b>. Data order book/broker detail tidak tersedia gratis, jadi aksi bandar tidak terlihat langsung.</p>';
// Tren turun: perkiraan seberapa jauh lagi & berapa lama sampai dasar, dengan hasil ujinya (jujur).
function downTestTxt(m, label) {
  if (!m) return '';
  const t = m.test || {};
  return `<li><b>${label}</b>: ${m.trained} kejadian dipelajari. Biasanya turun lagi <b>${fmt(m.base.q50, 2)}%</b> (separuh kasus antara ${fmt(m.base.q75, 2)}% dan ${fmt(m.base.q25, 2)}%), titik terendah ±${m.unit === 'hari' ? m.base.t50 + ' hari bursa' : fmt(m.base.t50 * 15 / 60, 1) + ' jam'} kemudian; ${fmt(m.base.rebound, 1)}% akhirnya kembali di atas harga awal. Uji di ${t.n} kejadian baru: selisih rata-rata ${fmt(t.mae, 2)}% (patokan ${fmt(t.baseMae, 2)}%), masuk rentang ${fmt(t.coverage, 1)}% (idealnya ±50%). ${m.accepted ? '✅ Perkiraan per keadaan dipakai.' : '⚪ Per keadaan belum lebih akurat → pakai rata-rata pasar.'}</li>`;
}
function downHtml(d, showSym) {
  const dn = d.down;
  if (!dn) return '';
  const now = dn.now || [];
  const rows = now.map((f) => `<tr><td>${showSym ? `<a href="#/stock/${encodeURIComponent(f.symbol)}"><b>${esc(f.symbol)}</b></a>` : esc(f.scope === 'harian' ? 'beberapa hari' : 'dalam hari')}</td><td class="down">${fmt(f.soFar, 2)}%</td><td class="down"><b>${fmt(f.q50, 2)}%</b><br><span class="small muted">${fmt(f.q75)}..${fmt(f.q25, 2)}%</span></td><td><b>${fmt(f.priceMid)}</b><br><span class="small muted">${fmt(f.priceHigh)}..${fmt(f.priceLow)}</span></td><td>±${fmt(f.t50, 1)} ${esc(f.unit)}</td><td class="small">${f.fromModel ? '🎯 keadaan' : 'rata-rata pasar'} (${f.n} kasus)</td></tr>`).join('');
  const lv = dn.live;
  return `<h3 style="margin-bottom:4px">🔮 Tren turun: sampai berapa & sampai kapan?</h3>
    ${now.length ? `<div style="overflow-x:auto"><table><thead><tr><th>${showSym ? 'Aset' : 'Jenis'}</th><th>Sudah turun</th><th>Perkiraan turun lagi</th><th>Perkiraan dasar (harga)</th><th>Dasar dalam</th><th>Dasar perkiraan</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="small muted">Tidak ada yang sedang dalam tren turun tajam saat ini.</p>'}
    <ul class="small" style="padding-left:18px">${downTestTxt(dn.model?.harian, 'Turun beberapa hari (hingga 20 hari bursa)')}${downTestTxt(dn.model?.intraday, 'Turun dalam hari (hingga 1 hari bursa)')}${lv && lv.n ? `<li><b>Hasil live</b>: ${lv.n} perkiraan sudah selesai dipantau, ${fmt(lv.inBand, 1)}% titik terendahnya masuk rentang, ${fmt(lv.deeper, 1)}% lebih dalam dari perkiraan, selisih rata-rata ${fmt(lv.mae, 2)}%.</li>` : '<li class="muted">Hasil live: belum ada perkiraan yang selesai dipantau.</li>'}</ul>
    <p class="small muted">Perkiraan ini dipelajari dari riwayat dan diuji di data yang belum pernah dilihat mesin; <b>bukan kepastian</b>. Harga bisa turun lebih dalam (lihat "lebih dalam dari perkiraan"). Mesin melatihnya ulang terus-menerus.</p>`;
}
async function renderDrops(el, q, showSym, openDefault) {
  if (!el) return;
  let d;
  try { d = await api('/drops?' + q); } catch { el.innerHTML = ''; return; }
  const recent = d.events.filter((e) => Date.now() / 1000 - e.at < 86400);
  const nowDown = d.down?.now?.length || 0;
  el.innerHTML = `<details class="card" ${openDefault && (recent.length || nowDown) ? 'open' : ''}><summary style="cursor:pointer"><b>📉 Penurunan, penyebab & perkiraan dasar</b> <span class="muted small">${recent.length ? `${recent.length} dalam 24 jam` : 'tidak ada dalam 24 jam'}${nowDown ? ` · ${nowDown} sedang tren turun` : ''} · ketuk untuk tampilkan</span></summary>
    ${downHtml(d, showSym)}<h3 style="margin-bottom:4px">Riwayat penurunan & penyebab</h3>${DROP_NOTE}${d.events.length ? d.events.slice(0, showSym ? 15 : 10).map((e) => dropEventHtml(e, showSym)).join('') : '<p class="small muted">Belum ada penurunan tercatat. Pelacakan dimulai sejak fitur ini aktif.</p>'}
    <h3 style="margin-bottom:4px">Yang dipelajari mesin (${esc(MARKET_TAB[d.market] ?? d.market)})</h3>${dropStatsHtml(d.stats)}</details>`;
  if (d.market === 'CRYPTO') cryptoWords(el, true);
}

// Grafik garis kecerdasan dari waktu ke waktu (SVG sederhana, tanpa pustaka luar).
function lineChart(lines, opt = {}) {
  const W = 340, H = 170, P = { l: 30, r: 8, t: 10, b: 22 };
  const pts = lines.flatMap((l) => l.pts);
  if (pts.length < 2) return '<p class="small muted">Belum cukup titik untuk grafik. Titik bertambah tiap jam saat mesin berlatih.</p>';
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
  let y0 = Math.floor(Math.min(...ys) - 2), y1 = Math.ceil(Math.max(...ys) + 2);
  if (opt.ref != null) { y0 = Math.min(y0, opt.ref - 2); y1 = Math.max(y1, opt.ref + 2); }
  const X = (x) => P.l + ((x - x0) / (x1 - x0 || 1)) * (W - P.l - P.r), Y = (y) => H - P.b - ((y - y0) / (y1 - y0 || 1)) * (H - P.t - P.b);
  const grid = [y0, (y0 + y1) / 2, y1].map((v) => `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#1f2937"/><text x="2" y="${Y(v) + 3}" font-size="9" fill="#9ca3af">${Math.round(v)}%</text>`).join('');
  const ref = opt.ref != null ? `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(opt.ref)}" y2="${Y(opt.ref)}" stroke="#6b7280" stroke-dasharray="3 3"/><text x="${W - P.r - 2}" y="${Y(opt.ref) - 3}" font-size="9" text-anchor="end" fill="#9ca3af">${esc(opt.refLabel || '')}</text>` : '';
  const dt = (x) => new Date(x).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const paths = lines.filter((l) => l.pts.length).map((l) => `<polyline fill="none" stroke="${l.color}" stroke-width="2" points="${l.pts.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ')}"/><circle cx="${X(l.pts[l.pts.length - 1].x)}" cy="${Y(l.pts[l.pts.length - 1].y)}" r="3" fill="${l.color}"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:640px;height:auto">${grid}${ref}${paths}<text x="${P.l}" y="${H - 6}" font-size="9" fill="#9ca3af">${esc(dt(x0))}</text><text x="${W - P.r}" y="${H - 6}" font-size="9" text-anchor="end" fill="#9ca3af">${esc(dt(x1))}</text></svg>
    <div class="small">${lines.filter((l) => l.pts.length).map((l) => `<span style="color:${l.color}">● ${esc(l.name)} ${fmt(l.pts[l.pts.length - 1].y, 1)}%</span>`).join(' &nbsp; ')}</div>`;
}
const smoothPts = (pts, a = 0.3) => { let e = null; return pts.map((p) => ({ x: p.x, y: (e = e == null ? p.y : e + a * (p.y - e)) })); };
const IQ_COL = { ALL: '#a855f7', IDX: '#ef4444', US: '#3b82f6', CRYPTO: '#f59e0b' };
function iqChartHtml(d) {
  const ser = d.iqSeries || [];
  const mk = evoMarket === 'SEMUA' ? ['ALL', 'IDX', 'US', 'CRYPTO'] : [evoMarket];
  const lines = mk.map((k) => ({ name: k === 'ALL' ? 'Semua' : MARKET_TAB[k] ?? k, color: IQ_COL[k], pts: smoothPts(ser.filter((p) => p[k]?.iq != null).map((p) => ({ x: Date.parse(p.at), y: p[k].iq }))) }));
  const swM = evoMarket === 'SEMUA' ? 'IDX' : evoMarket;
  const swCol = { harian: '#22c55e', mingguan: '#3b82f6', bulanan: '#a855f7' };
  const swLines = ['harian', 'mingguan', 'bulanan'].map((h) => ({ name: h, color: swCol[h], pts: ser.filter((p) => p.swing?.[swM]?.[h] != null).map((p) => ({ x: Date.parse(p.at), y: p.swing[swM][h] })) }));
  const sl = d.swingLive?.[swM] || {};
  return `<details class="card" data-open="sec|iqchart" ${evoOpen.has('sec|iqchart') ? 'open' : ''}><summary style="cursor:pointer"><b>📈 Grafik kecerdasan JTRADING</b> <span class="muted small">ketuk untuk tampilkan</span></summary>
    <p class="small muted">% menang di data uji baru memakai algoritma aktif, per latihan (dihaluskan). Naik = mesin makin pintar di data terbaru.</p>${lineChart(lines, { ref: 50, refLabel: '50%' })}
    <h3 style="margin-bottom:4px">📅 Harian / mingguan / bulanan (${esc(MARKET_TAB[swM] ?? swM)}): ketepatan arah di uji</h3>${lineChart(swLines, { ref: 50, refLabel: '50%' })}
    <p class="small">Live: ${['harian', 'mingguan', 'bulanan'].map((h) => `${h} ${sl[h]?.calls ? `<b>${fmt(sl[h].acc, 1)}%</b> (${sl[h].calls}x)` : sl[h]?.n ? `semua ${fmt(sl[h].all, 1)}% (${sl[h].n}x)` : '<span class="muted">menunggu</span>'}`).join(' · ')}</p></details>`;
}
function stratHtml(d) {
  const S = d.strategies;
  if (!S) return '';
  const mk = evoMarket === 'SEMUA' ? ['IDX', 'US', 'CRYPTO'] : [evoMarket];
  const body = mk.filter((m) => S[m]).map((m) => {
    const x = S[m], per = Object.entries(x.per || {}).sort((a, b) => (b[1].test?.exp ?? -9) - (a[1].test?.exp ?? -9));
    return `<h3 style="margin-bottom:4px">${esc(MARKET_TAB[m] ?? m)}: ${x.accepted ? `<span class="up">✅ dipakai: ${esc(x.ids.join(' + '))} (${x.votes} suara)</span>` : '<span class="muted">belum ada gabungan yang lolos uji</span>'}</h3>
      <div style="overflow-x:auto"><table><thead><tr><th>Strategi</th><th>Latih</th><th>Uji data baru</th></tr></thead><tbody>${per.map(([id, v]) => `<tr><td>${esc(METHOD_LABEL[id] || id)}${METHOD_SRC[id] ? `<div class="small muted">${esc(METHOD_SRC[id])}</div>` : ''}</td><td class="small">${v.train ? `${v.train.trades}x, ${fmt(v.train.winRate, 1)}%, <span class="${v.train.exp > 0 ? 'up' : 'down'}">${sgn(v.train.exp)}</span>` : '–'}</td><td class="small">${v.test ? `${v.test.trades}x, ${fmt(v.test.winRate, 1)}%, <b class="${v.test.exp > 0 ? 'up' : 'down'}">${sgn(v.test.exp)}</b>` : '–'}</td></tr>`).join('')}</tbody></table></div>`;
  }).join('');
  return `<details class="card" data-open="sec|strat" ${evoOpen.has('sec|strat') ? 'open' : ''}><summary style="cursor:pointer"><b>📚 Perpustakaan strategi (termasuk dari luar)</b> <span class="muted small">diuji ulang terus-menerus · ketuk untuk tampilkan</span></summary>
    <p class="small muted">Strategi terkenal dari trader/analis luar ditulis ulang dari rumus publiknya, lalu diuji otomatis tiap latihan di data 15 menit (tunda data, biaya, stop/target ATR). Angka = transaksi, % menang, rata-rata per transaksi setelah biaya. Strategi hanya dipakai live bila untung di data latih <b>dan</b> data uji baru (juara vs penantang). Juga dicoba per saham/koin di "Algoritma khusus".</p>${body}</details>`;
}
const METHOD_LABEL = { rsi_bounce: 'Pantulan RSI jenuh jual', bb_revert: 'Kembali dari Bollinger bawah', breakout: 'Breakout 20 bar + volume', ema_pullback: 'Koreksi ke EMA20', gap_fill: 'Pantulan setelah turun tajam', momentum3: 'Momentum 3 candle hijau', turtle: 'Turtle (tembus tertinggi 55 bar)', supertrend: 'Supertrend berbalik naik', ichimoku: 'Ichimoku Tenkan/Kijun di atas awan', keltner: 'Tembus Keltner atas', williams_r: 'Williams %R keluar jenuh jual', connors_rsi2: 'Connors RSI-2 < 10', macd_cross: 'MACD potong ke atas di bawah nol', golden_cross: 'Golden cross EMA9/EMA21' };
const METHOD_SRC = { turtle: 'Richard Dennis & William Eckhardt', supertrend: 'Olivier Seban', ichimoku: 'Goichi Hosoda', keltner: 'Chester Keltner / Linda Raschke', williams_r: 'Larry Williams', connors_rsi2: 'Larry Connors', macd_cross: 'Gerald Appel', golden_cross: 'klasik' };

// ===== Hasil belajar & perkembangan algoritma (khusus headadmin) =====
let evoMarket = localStorage.getItem('jt_m_evo') || 'SEMUA', evoTl = localStorage.getItem('jt_evo_tl') || 'hour', evoTimer = 0;
const EVO_TL = { minute: 'Menit', hour: 'Jam', day: 'Hari', week: 'Minggu', month: 'Bulan' };
const EVO_SPAN = { minute: '60 menit', hour: '48 jam', day: '30 hari', week: '12 minggu', month: '12 bulan' };
const EVO_KIND = { swing: '📅 Harian–bulanan', tren: '⏱️ Tren pendek', turun: '📉 Tren turun', ml: '🤖 Machine learning', metode: '🔑 Algoritma khusus', bayangan: '👻 Bayangan', latihan: '🏋️ Latihan', bobot: '⚖️ Bobot', live: '⚡ Live', 'stop/target': '🎯 Stop/target', filter: '🚦 Filter', 'mode ketat': '🛡️ Mode Ketat' };
function evoKey(k, tl) {
  if (tl === 'minute' || tl === 'hour') {
    const d = new Date(k.replace(' ', 'T') + (tl === 'hour' ? ':00' : '') + 'Z');
    return d.toLocaleString('id-ID', tl === 'minute' ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  }
  if (tl === 'day') return new Date(k + 'T12:00:00Z').toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
  if (tl === 'week') return 'Minggu ke-' + Number(k.split('W')[1]) + ' ' + k.slice(0, 4);
  return new Date(k + '-15T12:00:00Z').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
}
// Chip perubahan kecerdasan: hijau berdenyut bila naik, merah bila turun; berkedip cepat saat angkanya berubah.
const evoOpen = new Set(JSON.parse(localStorage.getItem('jt_evo_open') || '[]'));
function dChip(key, d, unit = ' poin') {
  if (d === null || d === undefined || !isFinite(d)) return '<span class="muted small">–</span>';
  const cls = d > 0 ? 'up tick-up' : d < 0 ? 'down tick-down' : 'muted';
  return `<span class="${cls}" data-dk="${esc(key)}" data-dv="${d}" style="padding:0 4px;font-weight:600">${d > 0 ? '+' : ''}${fmt(d, 1)}${unit} ${d > 0 ? '▲' : d < 0 ? '▼' : '='}</span>`;
}
function applyDelta(root) {
  let st = {};
  try { st = JSON.parse(sessionStorage.getItem('jt_dflash') || '{}'); } catch { /* baru */ }
  root.querySelectorAll('[data-dk]').forEach((el) => {
    const k = el.dataset.dk, v = Number(el.dataset.dv);
    if (k in st && st[k] !== v) { el.classList.add(v > st[k] ? 'blink-up' : 'blink-down'); el.addEventListener('animationend', () => el.classList.remove('blink-up', 'blink-down'), { once: true }); }
    st[k] = v;
  });
  sessionStorage.setItem('jt_dflash', JSON.stringify(st));
}
function evoExplain(p) {
  const f = (x) => `${esc(x.label)}${x.hit != null ? ` (benar ${x.hit}% dari ${x.n}x)` : ''}`;
  const parts = [];
  if (p.best.length) parts.push(`Di ${esc(p.symbol)}, petunjuk yang paling sering <span class="up">benar</span>: ${p.best.map(f).join(', ')}.`);
  if (p.worst.length) parts.push(`${p.best.length ? 'Yang' : `Di ${esc(p.symbol)}, petunjuk yang`} paling sering <span class="down">salah</span>: ${p.worst.map(f).join(', ')}.`);
  if (p.up.length || p.down.length) parts.push(`Karena itu mesin ${p.up.length ? `<span class="up">memperbesar</span> ${p.up.map((x) => `${esc(x.label)} ×${fmt(x.w)}`).join(', ')}` : ''}${p.up.length && p.down.length ? ' dan ' : ''}${p.down.length ? `<span class="down">memperkecil</span> ${p.down.map((x) => `${esc(x.label)} ×${fmt(x.w)}`).join(', ')}` : ''}.`);
  else parts.push('Semua bobot masih standar (×1): belum ada faktor yang terbukti berbeda di aset ini.');
  if (!p.accepted) parts.push('Bobot khusus dari latihan <b>belum dipakai</b> karena di data uji tidak lebih baik dari standar' + (p.live?.n >= 3 ? '; yang bergeser hanya dari hasil live.' : '.'));
  return parts.join(' ');
}
const ML_NAMES = { linreg: 'Regresi linear', logreg: 'Regresi logistik', svm: 'SVM', tree: 'Decision Tree', forest: 'Random Forest', knn: 'KNN (pola mirip)', lstm: 'LSTM (deep learning)', ensemble: 'Ensemble (gabungan)' };
const ML_FEAT = { ret1: 'Gerak 15 menit', ret4: 'Gerak 1 jam', ret16: 'Gerak 4 jam', ret96: 'Gerak ±1 hari', rsi: 'RSI', ema20: 'Jarak ke EMA20', ema20_50: 'Tren EMA20 vs EMA50', bb: 'Posisi Bollinger', vol: 'Volume', atrPct: 'Volatilitas', hi20: 'Jarak ke tertinggi 20 bar', lo20: 'Jarak ke terendah 20 bar', hourSin: 'Jam', hourCos: 'Jam' };
function mlHtml(ml, market) {
  const intro = '<p class="small muted">Terus-menerus (±6–15 menit sekali), server latihan melatih 7 model pada ±70 saham/koin per pasar: <b>regresi linear, regresi logistik, SVM, Decision Tree, Random Forest, KNN, LSTM</b>, plus <b>Ensemble</b> (gabungan model yang untung di data latih). Model belajar dari 60% data lama, lalu diuji <b>sekali</b> di 40% data terbaru (biaya & tunda data dihitung). Model ambil 10% kesempatan dengan skor tertinggi. Dipakai live hanya bila untung di data uji DAN lebih baik dari "beli asal" (dasar). Bila dipakai, sinyalnya bertanda 🤖.</p>';
  if (!ml) return intro + '<p class="small muted">Belum ada hasil. Muncul setelah latihan berikutnya (paling lambat ±1 jam).</p>';
  const ms = market === 'SEMUA' ? ['IDX', 'US', 'CRYPTO'] : [market];
  return intro + ms.filter((m) => ml[m]).map((m) => {
    const x = ml[m];
    const rows = Object.entries(x.results).sort((a, b) => b[1].test.exp - a[1].test.exp).map(([k, v]) => `<tr><td>${k === x.chosen ? '⭐ ' : ''}${esc(ML_NAMES[k] || k)}</td><td>${v.train.trades}x · ${fmt(v.train.winRate, 1)}% · <span class="${v.train.exp > 0 ? 'up' : 'down'}">${sgn(v.train.exp)}</span></td><td>${v.test.trades}x · ${fmt(v.test.winRate, 1)}% · <b class="${v.test.exp > 0 ? 'up' : 'down'}">${sgn(v.test.exp)}</b></td><td>${v.accepted ? '<span class="up">✅ lolos</span>' : '<span class="muted">✘</span>'}</td></tr>`).join('');
    return `<h3 style="margin-bottom:4px">${esc(MARKET_TAB[m])}</h3><p class="small" style="margin:0">${x.chosen ? `Dipakai live: <b class="up">${esc(ML_NAMES[x.chosen])}</b>` : '<b>Belum ada model yang lolos uji</b>, jadi tidak dipakai live.'} · data ${x.samples?.train ?? '–'} latih / ${x.samples?.test ?? '–'} uji · "beli asal" di data uji: <span class="${(x.base?.exp ?? 0) > 0 ? 'up' : 'down'}">${sgn(x.base?.exp ?? 0)}</span>/transaksi</p>
      <div class="table-wrap"><table><thead><tr><th>Model</th><th>Data latih</th><th>Data uji (baru)</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${x.importance?.length ? `<p class="small muted">Petunjuk paling berpengaruh (regresi logistik): ${x.importance.map((f) => `${esc(ML_FEAT[f.f] || f.f)} ${f.w > 0 ? '▲' : '▼'}`).join(', ')}</p>` : ''}`;
  }).join('') + `<p class="small muted">Latihan terakhir: ${ml.trainedAt ? esc(new Date(ml.trainedAt).toLocaleString('id-ID')) : '–'}. Sentimen berita (NLP sederhana) memakai kamus kata Indonesia & Inggris, termasuk aksi korporasi: dividen, buyback, RUPS, rights issue, laba naik/turun, suspensi, gagal bayar.</p>`;
}
async function viewEvolution() {
  clearInterval(evoTimer);
  if (!isAdmin()) { $app.innerHTML = '<div class="card"><p>Halaman ini khusus headadmin.</p></div>'; return; }
  const markets = ['SEMUA', 'IDX', 'US', 'CRYPTO'];
  const label = { SEMUA: '🌐 Semua', ...MARKET_TAB };
  $app.innerHTML = `<h1>🧬 Hasil belajar & perkembangan algoritma <span class="pill">khusus headadmin</span></h1>
    <div class="tabs">${markets.map((m) => `<button class="${m === evoMarket ? '' : 'ghost'}" data-em="${m}">${label[m]}</button>`).join('')}</div>
    <details class="card"><summary><b>📖 Cara membaca halaman ini</b></summary>
      <p class="small"><b>Apa yang berkembang dan seberapa sering:</b></p>
      <ul class="small">
        <li><b>Tiap menit</b>: harga dan analisa diperbarui (kripto ±4 menit, saham saat bursa buka, data saham tertunda ±15 menit). Ini <i>memakai</i> algoritma, belum mengubahnya.</li>
        <li><b>Setiap sinyal live selesai</b> (kena target atau stop): bobot faktor aset itu dan pasarnya langsung bergeser ±4%. Faktor yang mendukung analisa yang <span class="up">benar</span> naik, faktor yang mendukung analisa yang <span class="down">salah</span> turun. Tercatat sebagai ⚡ Live.</li>
        <li><b>Terus-menerus (±6–15 menit sekali)</b>: mesin latihan mengulang uji semua aset (60% data untuk belajar, 40% data baru untuk menguji). Bobot khusus aset hanya dipakai bila <b>lolos uji</b>. Stop/target, filter masuk, dan Mode Ketat per pasar juga diuji ulang.</li>
        <li><b>Perubahan kecerdasan</b>: tiap latihan, mesin mengukur % transaksi menang di data uji baru. Angka <span class="up">+ ▲ hijau</span> = lebih pintar dari periode sebelumnya, <span class="down">− ▼ merah</span> = menurun. Untuk live, sinyal terbaru dibandingkan dengan sinyal sebelumnya.</li>
        <li><b>Hari / minggu / bulan</b>: jumlah semua perubahan dan hasil live dirangkum agar terlihat apakah algoritma makin tepat atau tidak.</li>
      </ul>
      <p class="small"><b>Kenapa algoritma tiap saham/koin berbeda (faktor X):</b> tiap aset punya sifat sendiri. Contohnya likuiditas (BBCA ramai, saham kecil sepi), volatilitas (kripto bisa 5% sehari, bank besar 1%), pelaku pasar (asing vs ritel), jam perdagangan (kripto 24 jam tanpa libur, BEI dan bursa AS punya sesi), kepekaan terhadap berita dan kurs, serta biaya transaksi. Karena itu satu petunjuk, misalnya RSI, bisa sering benar di satu saham tapi sering salah di koin. Mesin mencatat seberapa sering tiap petunjuk benar per aset, lalu memisahkan bobotnya per aset.</p>
      <p class="small"><b>Jika analisa benar:</b> hasilnya dipakai untuk memperkuat petunjuk yang benar di aset itu, jadi makin banyak sinyal selesai, makin banyak aset yang punya algoritma sendiri. <b>Jika analisa salah:</b> petunjuk itu dilemahkan. Perubahan dari latihan yang tidak lolos uji <b>ditolak</b>, supaya mesin tidak sekadar menghafal masa lalu.</p>
      <p class="small warn">Jujur: berkembang tidak sama dengan pasti untung. Angka di bawah adalah hasil nyata, termasuk yang rugi.</p>
    </details>
    <div id="evo"><p class="muted">Memuat…</p></div>`;
  $app.querySelectorAll('[data-em]').forEach((b) => (b.onclick = () => { evoMarket = b.dataset.em; localStorage.setItem('jt_m_evo', evoMarket); viewEvolution(); }));
  const draw = async () => {
    const box = document.getElementById('evo');
    if (!box) return clearInterval(evoTimer);
    let d;
    try { d = await api('/admin/evolution' + (evoMarket === 'SEMUA' ? '' : '?market=' + evoMarket)); } catch (e) { box.innerHTML = `<p class="down">${esc(e.message)}</p>`; return; }
    const tl = d.timeline[evoTl] ?? [];
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
    const lastCh = d.changes[0];
    const olderIq = (i) => { for (let j = i + 1; j < tl.length; j++) if (tl[j].iq != null) return tl[j].iq; return null; };
    const olderLive = (i) => { for (let j = i + 1; j < tl.length; j++) if (tl[j].outcomes) return pct(tl[j].right, tl[j].outcomes); return null; };
    // Rumus & rentang yang sama dengan Headadmin (dihitung sekali di server).
    const tq = d.iq?.tested ?? {};
    const iqT = tq.jam?.now ?? tq.hari?.now ?? null, iqDelta = tq.jam?.delta ?? null;
    const tlRows = tl.length ? tl.map((r, i) => `<tr><td>${esc(evoKey(r.k, evoTl))}</td>
        <td>${r.iq != null ? `<b>${fmt(r.iq, 1)}%</b> ${olderIq(i) != null ? dChip(`tl|${evoMarket}|${evoTl}|${r.k}`, Math.round((r.iq - olderIq(i)) * 10) / 10) : ''}` : '–'}</td>
        <td data-k="evo|${evoTl}|${r.k}|c" data-v="${r.changes}">${r.changes}${r.live ? ` <span class="muted small">(${r.live} live)</span>` : ''}</td>
        <td data-k="evo|${evoTl}|${r.k}|r" data-v="${r.runs}">${r.runs ? `${r.runs} <span class="muted small">(${r.accepted} lolos)</span>` : '–'}</td>
        <td data-k="evo|${evoTl}|${r.k}|o" data-v="${pct(r.right, r.outcomes) ?? ''}">${r.outcomes ? `${r.outcomes} · <b class="${pct(r.right, r.outcomes) >= 50 ? 'up' : 'down'}">${pct(r.right, r.outcomes)}%</b> ${olderLive(i) != null ? dChip(`tll|${evoMarket}|${evoTl}|${r.k}`, pct(r.right, r.outcomes) - olderLive(i)) : ''}` : '–'}</td></tr>`).join('')
      : `<tr><td colspan="5" class="muted">Belum ada catatan di rentang ini. Pencatatan perubahan dimulai sejak fitur ini aktif; latihan berikutnya berjalan terus-menerus (±6–15 menit sekali).</td></tr>`;
    const tot = tl.reduce((a, r) => ({ o: a.o + r.outcomes, r: a.r + r.right, c: a.c + r.changes }), { o: 0, r: 0, c: 0 });
    const prof = d.profiles.slice(0, 60).map((p) => `<details class="card" style="margin:6px 0;padding:8px 12px" data-open="a|${esc(p.symbol)}">
        <summary style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center;cursor:pointer"><b>${esc(sy(p.symbol))} <span class="muted small">${esc(p.name ?? '')}</span></b>
        <span class="small">${p.iq?.test != null ? `uji ${fmt(p.iq.test, 1)}%` : ''} ${dChip('ps0|' + p.symbol, p.iq?.sinceLast ?? null)} ${p.iq?.live?.delta != null ? `· live ${dChip('pl|' + p.symbol, p.iq.live.delta)}` : ''}</span></summary>
        <div class="small" style="margin:6px 0"><span class="pill ${p.accepted ? 'BUY' : ''}">${p.accepted ? 'Algoritma khusus' : p.live?.n >= 3 ? 'Standar + belajar live' : 'Standar'}</span> <a href="#/stock/${encodeURIComponent(p.symbol)}">buka analisa ›</a></div>
        <p class="small" style="margin:6px 0">Kecerdasan uji: ${p.iq?.test != null ? `<b>${fmt(p.iq.test, 1)}%</b> menang` : '–'}; dibanding algoritma standar ${dChip('pg2|' + p.symbol, p.iq?.gain ?? null)}; dibanding 3 latihan sebelumnya ${dChip('ps|' + p.symbol, p.iq?.sinceLast ?? null)}.${p.iq?.live?.delta != null ? ` Live (dihaluskan): ${fmt(p.iq.live.now, 1)}% vs ${fmt(p.iq.live.prev, 1)}% sebelum ${p.iq.live.window} sinyal terakhir ${dChip('pl2|' + p.symbol, p.iq.live.delta)} (nyata ${fmt(p.iq.live.raw, 1)}% dari ${p.iq.live.n}).` : ''}</p>
        ${p.special ? `<p class="small" style="margin:6px 0">🧬 <b>Sifat:</b> ${esc(p.special.character.label)} <span class="muted">(volatilitas harian ${fmt(p.special.character.dailyVol, 2)}%, ${p.special.character.trendShare}% waktu di atas EMA50, autokorelasi ${p.special.character.autocorr})</span>. ${esc(p.special.character.note)}<br>🔑 <b>Algoritma khusus:</b> ${p.special.accepted ? `<span class="up">DIPAKAI</span> ${esc(p.special.best.name)} · stop ${p.special.best.k}×ATR · target ${p.special.best.rr}×risiko · uji ${p.special.best.test.trades}x menang ${p.special.best.test.winRate}% (${sgn(p.special.best.test.exp)}/transaksi)` : `<span class="muted">belum ada (${p.special.tried} kombinasi dicoba${p.special.best ? `; terbaik di latihan: ${esc(p.special.best.name)}, uji ${p.special.best.test.trades}x ${sgn(p.special.best.test.exp)}/transaksi` : ''}: ${esc(p.special.why)})</span>`}</p>` : ''}
        ${p.shadow ? `<p class="small muted" style="margin:6px 0">👻 Sinyal bayangan (BELI ditahan, tetap dipelajari): ${p.shadow.n}, selesai ${p.shadow.done ?? 0}${p.shadow.done ? `, harga naik setelahnya ${fmt(((p.shadow.up ?? 0) / p.shadow.done) * 100, 0)}%` : ''}</p>` : ''}
        <p class="small" style="margin:6px 0">${evoExplain(p)}</p>
        <p class="small muted" style="margin:0">${p.test?.base ? `Uji data baru: standar ${p.test.base.trades}x menang ${fmt(p.test.base.winRate, 1)}% (${sgn(p.test.base.totalPnlPct)}) → belajar ${p.test.learned?.trades ?? 0}x menang ${fmt(p.test.learned?.winRate, 1)}% (${sgn(p.test.learned?.totalPnlPct)})` : 'Belum ada uji'}${p.live ? ` · Live: ${p.live.n} hasil, menang <b data-k="evo|live|${esc(p.symbol)}" data-v="${p.live.n ? Math.round((p.live.wins / p.live.n) * 100) : ''}">${p.live.n ? Math.round((p.live.wins / p.live.n) * 100) : 0}%</b>, total ${sgn(p.live.pnl)}` : ''} · dilatih ${esc(timeStr(Date.parse(p.trainedAt.replace(' ', 'T') + 'Z') / 1000))}</p>
      </details>`).join('');
    const chg = d.changes.length ? d.changes.map((c) => `<div style="border-bottom:1px solid #1f2937;padding:8px 0">
        <div class="small muted">${esc(new Date(c.at.replace(' ', 'T') + 'Z').toLocaleString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))} · <span class="pill">${esc(c.scope)}</span> ${esc(EVO_KIND[c.kind] ?? c.kind)}</div>
        <div><b>${esc(c.title)}</b></div>
        ${c.before || c.after ? `<div class="small">Sebelum: <span class="muted">${esc(c.before || '–')}</span><br>Sesudah: <span>${esc(c.after || '–')}</span></div>` : ''}
        ${c.result ? `<div class="small muted">Hasil uji: ${esc(c.result)}</div>` : ''}</div>`).join('')
      : '<p class="muted small">Belum ada perubahan tercatat. Catatan dimulai sejak fitur ini aktif: latihan berikutnya (±6–15 menit sekali) dan setiap sinyal live yang selesai akan muncul di sini.</p>';
    const L = d.iq?.live ?? {};
    // Naik/turun < 1 poin = derau dari jendela uji yang bergeser ke data pasar baru, dihitung "stabil".
    const withIq = d.profiles.filter((p) => p.iq?.sinceLast != null);
    const upN = withIq.filter((p) => p.iq.sinceLast >= 1).length, dnN = withIq.filter((p) => p.iq.sinceLast <= -1).length, stN = withIq.length - upN - dnN;
    const keptN = d.profiles.filter((p) => p.kept).length;
    const spN = d.profiles.filter((p) => p.special?.accepted).length;
    const mlTxt = d.ml ? ['IDX', 'US', 'CRYPTO'].filter((m) => d.ml[m]).map((m) => `${m}: ${d.ml[m].chosen ? '<span class="up">' + esc(ML_NAMES[d.ml[m].chosen]) + '</span>' : 'belum lolos'}`).join(' · ') : 'menunggu latihan';
    box.innerHTML = `<details class="card" data-open="sec|nexus" style="border:1px solid #a855f7"><summary style="cursor:pointer"><b>🧬 Algoritma aktif: JT-NEXUS</b> <span class="muted small">gabungan 17 lapisan · ketuk untuk tampilkan</span></summary>
      <p class="small">JT-NEXUS adalah nama gabungan semua algoritma JTRADING. Semuanya berjalan di server <b>walau HP dan halaman tidak dibuka</b>: analisa harga tiap menit (kripto 24 jam), latihan ulang terus-menerus (±6–15 menit sekali), dan belajar langsung dari setiap sinyal live yang selesai. Lapisan yang belum lolos uji tetap belajar, tapi tidak dipakai untuk menyarankan beli.</p>
      <ol class="small">
        <li><b>Skor 17 faktor</b> (tren, RSI, MACD, volume, candlestick, akumulasi/distribusi, asing, berita, konteks pasar…) dengan bobot khusus tiap aset: ${d.profiles.filter((p) => p.accepted).length} aset memakai bobot hasil belajar.</li>
        <li><b>Belajar live</b>: tiap sinyal selesai menggeser bobot ±4% (termasuk sinyal bayangan yang ditahan).</li>
        <li><b>Mode Ketat & filter masuk</b> yang disetel ulang dari uji.</li>
        <li><b>Stop/target & cara keluar</b> disetel otomatis per pasar (kripto terpisah).</li>
        <li><b>Gerbang pasar</b>: BELI ditahan di pasar yang ujinya masih rugi.</li>
        <li><b>Peluang terkalibrasi</b> (% sinyal per skor yang untung setelah biaya).</li>
        <li><b>6 metode aturan</b> (pantulan RSI, Bollinger, breakout, koreksi EMA, pantulan tajam, momentum) + gabungannya.</li>
        <li><b>Algoritma khusus per saham/koin</b> berdasarkan sifat aset: ${spN} aset lolos uji.</li>
        <li><b>Machine learning</b>: regresi linear & logistik, SVM, Decision Tree, Random Forest, KNN. Status: ${mlTxt}.</li>
        <li><b>Deep learning LSTM</b> + <b>Ensemble</b> (gabungan model).</li>
        <li><b>Sentimen berita</b> (aksi korporasi, ekonomi, politik, isu global) & risiko peristiwa.</li>
        <li><b>Pelacak penyebab penurunan</b> + peringatan BELI dari penyebab yang terbukti berlanjut.</li>
        <li><b>Pembelajar tren turun</b>: saat harga turun, perkiraan turun lagi berapa % dan kapan titik terendahnya (dalam hari & beberapa hari), diuji di data baru dan dinilai live.</li>
        <li><b>Tren jangka pendek</b> ±1 & ±3 jam: naik dan turun dinilai dengan cara yang sama, live dan di data uji.</li>
        <li><b>Trading harian, mingguan, bulanan</b> dari grafik harian, dinilai live saat jangka waktunya habis.</li>
        <li><b>Perpustakaan strategi terkenal dari luar</b> (Turtle, Supertrend, Ichimoku, Keltner, Williams %R, Connors RSI-2, MACD, golden cross) diuji terus; dipakai hanya bila lolos.</li>
        <li><b>Juara vs penantang</b>: algoritma aktif hanya diganti bila penantangnya terbukti lebih baik di data uji terbaru.</li>
      </ol>
      <p class="small warn">Jujur: berkembang terus tidak sama dengan pasti untung. Angka di halaman ini adalah hasil nyata, termasuk yang masih rugi.</p></details>
      ${iqChartHtml(d)}${stratHtml(d)}
      <div class="card" style="border:1px solid var(--accent, #3b82f6)"><h2 style="margin-top:0">🧠 Perubahan kecerdasan mesin</h2>
      <div class="grid g4">
        <div class="stat"><span class="muted small">Kecerdasan algoritma (uji data baru)</span><b data-k="evo|iq|${evoMarket}" data-v="${iqT ?? ''}">${iqT != null ? fmt(iqT, 1) + '%' : '–'}</b><span class="small">${dChip('iqd|' + evoMarket, iqDelta)} <span class="muted">vs jam latihan sebelumnya · angka sama dengan Headadmin</span></span></div>
        <div class="stat"><span class="muted small">Kecerdasan live (arah benar, ${d.iq?.periodDays ?? 365} hari, ${d.iq?.n ?? 0} sinyal)</span><b data-k="evo|lv|${evoMarket}" data-v="${L.now ?? ''}">${L.now != null ? fmt(L.now, 1) + '%' : '–'}</b><span class="small">${dChip('lvd|' + evoMarket, L.delta)} <span class="muted">${L.prev != null ? `vs sebelum ${L.window} sinyal terakhir · nyata ${fmt(L.raw, 1)}%` : 'butuh ≥2 sinyal selesai'}</span></span></div>
        <div class="stat"><span class="muted small">Aset makin pintar sejak latihan lalu</span><b class="up" data-k="evo|upn|${evoMarket}" data-v="${upN}">${upN} ▲</b><span class="small muted">menurun: <span class="down">${dnN} ▼</span> · stabil: ${stN}${keptN ? ` · 🛡️ juara dipertahankan: ${keptN}` : ''}</span><br><span class="small muted">Turun di sini = data pasar baru lebih sulit, bukan mesin lupa. Algoritma aktif hanya diganti bila penantang terbukti lebih baik.</span></div>
        <div class="stat"><span class="muted small">Aset dengan algoritma sendiri</span><b data-k="evo|sp" data-v="${d.now.specialized}">${d.now.specialized} / ${d.now.symbols}</b><span class="small muted">bobot khusus atau belajar live</span></div>
      </div><p class="small muted" style="margin:6px 0 0">Kecerdasan mesin = % transaksi menang di data uji baru, memakai algoritma yang sedang aktif tiap aset. ▲ hijau = naik, ▼ merah = turun (dalam poin persen). Semua angka dihaluskan (rata-rata bergerak + rata-rata Bayes) agar 1–2 hasil tidak membuatnya naik/turun tajam; tetap jujur, tidak dipaksa naik. 50% live = setara lempar koin.</p></div>
      <div class="grid g4">
        <div class="stat"><span class="muted small">Analisa diperbarui 1 jam terakhir</span><b data-k="evo|an" data-v="${d.now.analysesLastHour}">${d.now.analysesLastHour}</b><span class="small muted">terakhir ${d.now.lastAnalysis ? esc(timeStr(d.now.lastAnalysis)) : '–'}</span></div>
        <div class="stat"><span class="muted small">Perubahan ${EVO_SPAN[evoTl]} terakhir</span><b data-k="evo|tc|${evoTl}" data-v="${tot.c}">${tot.c}</b><span class="small muted">${lastCh ? 'terbaru ' + esc(new Date(lastCh.at.replace(' ', 'T') + 'Z').toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })) : 'belum ada'}</span></div>
        <div class="stat"><span class="muted small">Analisa live benar (${EVO_SPAN[evoTl]})</span><b class="${pct(tot.r, tot.o) >= 50 ? 'up' : 'down'}" data-k="evo|tr|${evoTl}" data-v="${pct(tot.r, tot.o) ?? ''}">${pct(tot.r, tot.o) ?? '–'}%</b><span class="small muted">${tot.o} sinyal selesai · 50% = lempar koin</span></div>
      </div>
      <div class="card"><h2 style="margin-top:0">📈 Linimasa perkembangan</h2>
        <div class="tabs">${Object.entries(EVO_TL).map(([k, v]) => `<button class="${k === evoTl ? '' : 'ghost'}" data-et="${k}">${v}</button>`).join('')}</div>
        <div style="overflow-x:auto"><table><thead><tr><th>Waktu</th><th>Kecerdasan mesin (uji)</th><th>Perubahan parameter</th><th>Latihan (aset diuji)</th><th>Hasil live · arah benar</th></tr></thead><tbody>${tlRows}</tbody></table></div>
      </div>
      <details class="card" data-open="sec|ml"><summary style="cursor:pointer"><b>🤖 Model machine learning & deep learning</b> <span class="muted small">${d.ml ? Object.entries(d.ml).filter(([k]) => k !== 'trainedAt').map(([m, x]) => `${m}: ${x.chosen ? 'dipakai ' + x.chosen : 'belum lolos'}`).join(' · ') : 'menunggu latihan'} · ketuk untuk tampilkan</summary>${mlHtml(d.ml, evoMarket)}</details>
      <details class="card" data-open="sec|drop"><summary style="cursor:pointer"><b>📉 Penyebab penurunan yang dipelajari</b> <span class="muted small">ketuk untuk tampilkan</span></summary><div id="evodrop"><p class="small muted">Memuat…</p></div></details>
      <details class="card" data-open="sec|chg"><summary style="cursor:pointer"><b>🧾 Catatan perubahan algoritma</b> <span class="muted small">(${d.changes.length}) · ketuk untuk tampilkan</span></summary><p class="small muted">Setiap parameter yang ditambah, dikurangi, atau diubah, dengan nilai sebelum → sesudah dan hasil ujinya. ▲ = bobot dinaikkan, ▼ = diturunkan.</p>${chg}</details>
      <details class="card" data-open="sec|prof"><summary style="cursor:pointer"><b>🧩 Algoritma per ${evoMarket === 'CRYPTO' ? 'koin' : evoMarket === 'SEMUA' ? 'saham & koin' : 'saham'}</b> <span class="muted small">(${d.profiles.length}) · ketuk untuk tampilkan</span></summary><p class="small muted">Ketuk satu aset untuk melihat rinciannya. Angka hijau ▲ / merah ▼ di samping nama = perubahan kecerdasan aset itu dibanding latihan sebelumnya. ×1 = bobot standar, ×1,2 = petunjuk itu dipercaya 20% lebih, ×0,8 = 20% kurang.</p>${prof || '<p class="muted small">Belum ada hasil latihan untuk pasar ini.</p>'}</details>`;
    box.querySelectorAll('details[data-open]').forEach((el) => {
      if (evoOpen.has(el.dataset.open)) el.open = true;
      el.addEventListener('toggle', () => { el.open ? evoOpen.add(el.dataset.open) : evoOpen.delete(el.dataset.open); localStorage.setItem('jt_evo_open', JSON.stringify([...evoOpen])); });
    });
    box.querySelectorAll('[data-et]').forEach((b) => (b.onclick = () => { evoTl = b.dataset.et; localStorage.setItem('jt_evo_tl', evoTl); draw(); }));
    applyFlash(box);
    applyDelta(box);
    {
      const ed = document.getElementById('evodrop');
      const ms = evoMarket === 'SEMUA' ? ['IDX', 'US', 'CRYPTO'] : [evoMarket];
      Promise.all(ms.map((m) => api('/drops?market=' + m).catch(() => null))).then((rs) => {
        if (!document.getElementById('evodrop')) return;
        ed.innerHTML = DROP_NOTE + rs.map((r, i) => r ? `<h3 style="margin-bottom:4px">${esc(MARKET_TAB[ms[i]])} <span class="muted small">${r.events.length} penurunan terakhir tercatat</span></h3>${dropStatsHtml(r.stats)}${r.events.slice(0, 3).map((e) => dropEventHtml(e, true)).join('')}` : '').join('');
      });
    }
  };
  await draw();
  evoTimer = setInterval(() => { if (!document.getElementById('evo')) return clearInterval(evoTimer); if (!document.hidden) draw(); }, 30000);
}

// ===== Trading harian / mingguan / bulanan (grafik harian, terpisah dari sinyal live) =====
let swMarket = localStorage.getItem('jt_m_sw') || 'IDX', swTimer = 0;
const SW_H = [['harian', 'Harian (besok)'], ['mingguan', 'Mingguan (5 hari bursa)'], ['bulanan', 'Bulanan (±21 hari bursa)']];
async function viewSwing() {
  clearInterval(swTimer);
  const markets = [has('signals_idx') && 'IDX', has('signals_global') && 'US', has('signals_crypto') && 'CRYPTO'].filter(Boolean);
  if (!markets.length) return viewNoLicense();
  if (!markets.includes(swMarket)) swMarket = markets[0];
  $app.innerHTML = `<h1>📅 Trading harian, mingguan, bulanan</h1>
    <div class="tabs">${markets.map((m) => `<button class="${m === swMarket ? '' : 'ghost'}" data-sm="${m}">${MARKET_TAB[m]}</button>`).join('')}</div>
    <div id="swing"><p class="muted">Menghitung…</p></div>`;
  $app.querySelectorAll('[data-sm]').forEach((b) => (b.onclick = () => { swMarket = b.dataset.sm; localStorage.setItem('jt_m_sw', swMarket); viewSwing(); }));
  const draw = async () => {
    const box = document.getElementById('swing');
    if (!box) return clearInterval(swTimer);
    const r = await api('/swing?market=' + swMarket).catch((e) => ({ error: e.message }));
    if (r.error) return (box.innerHTML = `<p class="muted">Gagal memuat: ${esc(r.error)}</p>`);
    const isC = swMarket === 'CRYPTO', T = r.test || {}, L = r.live || {};
    const tiles = SW_H.map(([k, lab]) => {
      const t = T[k], l = L[k];
      return `<div class="stat"><span class="muted small">${lab}</span><b data-k="sw|${swMarket}|${k}" data-v="${t?.acc ?? ''}" class="${t && t.calls ? (t.acc > 52 ? 'up' : 'down') : ''}">${t && t.calls ? fmt(t.acc, 1) + '%' : '–'}</b>
        <span class="small muted">${t && t.calls ? `tepat di uji (${t.calls}x, selalu-naik ${fmt(t.base, 1)}%)` : 'belum ada keadaan lolos uji'}</span>
        <span class="small">Live: ${l && l.calls ? `<b>${fmt(l.acc, 1)}%</b> tepat (${l.calls}x)` : l && l.n ? `semua analisa ${fmt(l.all, 1)}% (${l.n}x), belum ada arah teruji` : '<span class="muted">menunggu jangka waktunya habis</span>'}</span></div>`;
    }).join('');
    const cell = (c) => !c ? '<td class="muted">–</td>' : `<td>${c.dir === 'naik' ? '<b class="up">▲ NAIK</b>' : c.dir === 'turun' ? '<b class="down">▼ TURUN</b>' : '<span class="muted">◆ netral</span>'}<div class="small muted">peluang naik ${fmt(c.p, 1)}% · rata ${sgn(c.avg)}</div>${c.dir === 'naik' ? `<div class="small">target ${fmt(c.target)} · stop ${fmt(c.stop)}</div>` : c.dir === 'turun' ? '<div class="small" style="color:#f59e0b">hindari beli / pertimbangkan jual</div>' : ''}${c.trusted ? `<div class="small up">✅ teruji ${fmt(c.testAcc, 1)}%</div>` : ''}</td>`;
    const items = r.items.filter((x) => x.swing).sort((a, b) => (b.swing.mingguan?.p ?? 0) - (a.swing.mingguan?.p ?? 0));
    box.innerHTML = `<div class="card"><h2 style="margin-top:0">🎯 Ketepatan analisa</h2><div class="grid g3">${tiles}</div>
      <p class="small muted">Dihitung dari grafik harian (tren EMA20/EMA50, momentum 20 hari, RSI), dipelajari dari riwayat bertahun-tahun dan diuji di 40% data terakhir yang belum dilihat mesin. Arah NAIK/TURUN hanya ditampilkan bila keadaan itu tepat &gt;52% di uji <b>dan</b> lebih tepat dari patokan "selalu bilang naik"; selain itu "netral". Setiap hari analisanya dicatat, lalu dinilai live saat jangka waktunya habis (besok, minggu depan, bulan depan). Fitur ini terpisah: tidak mengubah sinyal BELI/TUNGGU live.</p></div>
      <div class="card"><div style="overflow-x:auto"><table><thead><tr><th>Aset</th><th>Harga</th>${SW_H.map(([, l]) => `<th>${l.split(' ')[0]}</th>`).join('')}</tr></thead><tbody>
      ${items.map((x) => `<tr><td><a href="#/stock/${encodeURIComponent(x.symbol)}"><b>${esc(sy(x.symbol))}</b></a><div class="muted small">${esc(x.name || '')}</div></td><td data-k="sw|${esc(x.symbol)}|p" data-v="${x.price}">${fmt(x.price)}${isC ? `<div class="muted small">${idrOf(x.price)}</div>` : ''}<div class="muted small">${esc(timeStr(x.at))}</div></td>${SW_H.map(([k]) => cell(x.swing[k])).join('')}</tr>`).join('') || '<tr><td colspan="5" class="muted">Belum ada data. Muncul setelah latihan mesin berikutnya (±6–15 menit) dan analisa berikutnya.</td></tr>'}
      </tbody></table></div>
      <p class="small warn">Jujur: ketepatan di atas 50% belum tentu untung setelah biaya, dan pasar bisa berubah. Ini alat bantu keputusan, bukan jaminan penghasilan.</p></div>`;
    applyFlash(box);
    if (isC) cryptoWords(box, true);
  };
  draw();
  swTimer = setInterval(() => { if (!document.getElementById('swing')) return clearInterval(swTimer); if (!document.hidden) draw(); }, 120000);
}

// ===== Tren jangka pendek (±1 jam & ±3 jam): naik dan turun dinilai dengan cara yang sama =====
let trMarket = localStorage.getItem('jt_m_tr') || 'IDX', trTimer = 0;
const TR_ICON = { naik: '<b class="up">▲ NAIK</b>', turun: '<b class="down">▼ TURUN</b>', datar: '<span class="muted">◆ datar</span>' };
function trCmp(label, s) { return s && s.n ? `${label} <b>${fmt(s.cont, 1)}%</b> lanjut <span class="muted">(${s.n}x, rata ${sgn(s.avg)})</span>` : `${label} <span class="muted">belum ada data</span>`; }
async function viewTrend() {
  clearInterval(trTimer);
  const markets = [has('signals_idx') && 'IDX', has('signals_global') && 'US', has('signals_crypto') && 'CRYPTO'].filter(Boolean);
  if (!markets.length) return viewNoLicense();
  if (!markets.includes(trMarket)) trMarket = markets[0];
  $app.innerHTML = `<h1>⏱️ Tren jangka pendek</h1>
    <div class="tabs">${markets.map((m) => `<button class="${m === trMarket ? '' : 'ghost'}" data-tm="${m}">${MARKET_TAB[m]}</button>`).join('')}</div>
    <div id="tren"><p class="muted">Menghitung…</p></div>`;
  $app.querySelectorAll('[data-tm]').forEach((b) => (b.onclick = () => { trMarket = b.dataset.tm; localStorage.setItem('jt_m_tr', trMarket); viewTrend(); }));
  const draw = async () => {
    const box = document.getElementById('tren');
    if (!box) return clearInterval(trTimer);
    const r = await api('/trend?market=' + trMarket).catch((e) => ({ error: e.message }));
    if (r.error) return (box.innerHTML = `<p class="muted">Gagal memuat: ${esc(r.error)}</p>`);
    const isC = trMarket === 'CRYPTO', m = r.model, lv = r.live || {};
    const ord = { naik: 0, turun: 1, datar: 2 };
    const items = r.items.filter((x) => x.trend).sort((a, b) => ord[a.trend.dir] - ord[b.trend.dir] || ((b.trend.h?.['4']?.cont ?? 0) - (a.trend.h?.['4']?.cont ?? 0)));
    const hCell = (h) => !h ? '<td class="muted">–</td>' : `<td><b class="${h.trusted ? (h.cont > 50 ? 'up' : 'down') : ''}">${fmt(h.cont, 1)}%</b><div class="small muted">uji ${fmt(h.testCont, 1)}% · rata ${sgn(h.avg)}</div>${h.trusted ? '<div class="small up">✅ teruji</div>' : '<div class="small muted">belum teruji</div>'}</td>`;
    const act = (x) => x.trend.dir === 'turun' ? `<span style="color:#f59e0b">hindari beli / pertimbangkan jual</span>${x.down ? `<div class="small">perkiraan dasar ${fmt(x.down.priceMid)} (${fmt(x.down.q50, 2)}%) ±${fmt(x.down.t50, 1)} ${esc(x.down.unit)}</div>` : ''}` : x.trend.dir === 'naik' ? (x.action === 'BUY' ? '<span class="up">ada sinyal BELI</span>' : '<span class="muted">naik, tapi belum sinyal BELI</span>') : '<span class="muted">tunggu arah jelas</span>';
    const cmp = m ? ['4', '12'].map((h) => `<tr><td>±${h === '4' ? '1' : '3'} jam</td><td>${trCmp('▲ naik', m.compare[h]?.naik)}</td><td>${trCmp('▼ turun', m.compare[h]?.turun)}</td></tr>`).join('') : '';
    const lvRow = (d) => d && d.n ? `${d.n}x · ±1 jam <b>${fmt(d.c1, 1)}%</b> · ±3 jam <b>${fmt(d.c3, 1)}%</b> lanjut` : '<span class="muted">belum ada yang selesai dinilai</span>';
    box.innerHTML = `<div class="card"><p class="small" style="margin-top:0">Tren pendek dari grafik 15 menit (EMA9 vs EMA21 + arahnya). "% lanjut" = seberapa sering tren seperti ini berlanjut ±1 jam / ±3 jam ke depan menurut riwayat. "Teruji" = tepat &gt;52% di data latih <b>dan</b> data uji baru. ${trMarket === 'IDX' ? 'Saham IDX biasa tidak bisa jual kosong (short) untuk ritel, jadi tren TURUN dipakai sebagai tanda <b>hindari beli atau pertimbangkan jual</b> bila sudah punya.' : 'Tren TURUN dipakai sebagai tanda <b>hindari beli atau pertimbangkan jual</b>. JTRADING tidak menyarankan jual kosong (short): risikonya bisa lebih besar dari modal.'}</p>
      <div style="overflow-x:auto"><table><thead><tr><th>Aset</th><th>Harga</th><th>Tren</th><th>±1 jam</th><th>±3 jam</th><th>Arti</th></tr></thead><tbody>
      ${items.map((x) => `<tr><td><a href="#/stock/${encodeURIComponent(x.symbol)}"><b>${esc(sy(x.symbol))}</b></a><div class="muted small">${esc(x.name || '')}</div></td>
        <td data-k="tr|${esc(x.symbol)}|p" data-v="${x.price}">${fmt(x.price)}${isC ? `<div class="muted small">${idrOf(x.price)}</div>` : ''}<div class="muted small">${esc(timeStr(x.at))}</div></td>
        <td data-k="tr|${esc(x.symbol)}|d" data-v="${x.trend.dir}">${TR_ICON[x.trend.dir]}<div class="small muted">${esc(x.trend.strength)}</div></td>${x.trend.dir === 'datar' ? '<td class="muted">–</td><td class="muted">–</td>' : hCell(x.trend.h?.['4']) + hCell(x.trend.h?.['12'])}<td class="small">${act(x)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Belum ada data.</td></tr>'}
      </tbody></table></div></div>
      <div class="card"><h2 style="margin-top:0">⚖️ Analisa naik vs turun: mana yang lebih tepat?</h2>
        ${m ? `<p class="small muted" style="margin-top:0">Uji mesin di data baru (${m.trained} kejadian dipelajari):</p><div style="overflow-x:auto"><table><tbody>${cmp}</tbody></table></div>` : '<p class="small muted">Mesin belum selesai melatih tren pendek. Muncul setelah latihan berikutnya (±6–15 menit).</p>'}
        <p class="small"><b>Live</b> (dinilai otomatis tiap tren yang tercatat):<br>▲ Tren naik: ${lvRow(lv.naik)}<br>▼ Tren turun: ${lvRow(lv.turun)}<br>${r.downLive && r.downLive.n ? `🔮 Perkiraan dasar turun: ${r.downLive.n}x, ${fmt(r.downLive.inBand, 1)}% titik terendah masuk rentang, ${fmt(r.downLive.deeper, 1)}% lebih dalam` : '🔮 Perkiraan dasar turun: belum ada yang selesai dinilai'}<br>🟢 Sinyal BELI (90 hari): ${r.buyLive ? `${r.buyLive.n}x, ${fmt(r.buyLive.win, 1)}% kena target` : 'belum ada'}</p>
        <p class="small warn">Jujur: di atas 50% berarti tren lebih sering berlanjut daripada berbalik, belum tentu untung setelah biaya (${isC ? '±0,3%' : trMarket === 'IDX' ? '±0,4%' : 'biaya broker'} sekali beli-jual). Ini alat bantu keputusan, bukan jaminan penghasilan.</p></div>`;
    applyFlash(box);
    if (isC) cryptoWords(box, true);
  };
  draw();
  trTimer = setInterval(() => { if (!document.getElementById('tren')) return clearInterval(trTimer); if (!document.hidden) draw(); }, trMarket === 'CRYPTO' ? 30000 : 60000);
}

// ===== Peluang cuan +2% / +3% / +5% =====
let cuanMarket = localStorage.getItem('jt_m_cuan') || 'CRYPTO', cuanTimer = 0;
const STATE_TEXT = { 'naik|rsi<40': 'tren pendek naik, RSI rendah', 'naik|rsi40-60': 'tren pendek naik, RSI sedang', 'naik|rsi>60': 'tren pendek naik, RSI tinggi', 'turun|rsi<40': 'tren pendek turun, RSI rendah', 'turun|rsi40-60': 'tren pendek turun, RSI sedang', 'turun|rsi>60': 'tren pendek turun, RSI tinggi' };
async function viewCuan() {
  clearInterval(cuanTimer);
  const markets = [has('signals_idx') && 'IDX', has('signals_global') && 'US', has('signals_crypto') && 'CRYPTO'].filter(Boolean);
  if (!markets.length) return viewNoLicense();
  if (!markets.includes(cuanMarket)) cuanMarket = markets[0];
  $app.innerHTML = `<h1>🎯 Peluang cuan 2–5%</h1>
    <div class="tabs">${markets.map((m) => `<button class="${m === cuanMarket ? '' : 'ghost'}" data-cm="${m}">${MARKET_TAB[m]}</button>`).join('')}</div>
    <div id="cuan"><p class="muted">Menghitung…</p></div>`;
  $app.querySelectorAll('[data-cm]').forEach((b) => (b.onclick = () => { cuanMarket = b.dataset.cm; localStorage.setItem('jt_m_cuan', cuanMarket); viewCuan(); }));
  const draw = async () => {
    const box = document.getElementById('cuan');
    if (!box) return clearInterval(cuanTimer);
    const r = await api('/targets?market=' + cuanMarket).catch((e) => ({ error: e.message }));
    if (r.error) return (box.innerHTML = `<p class="muted">Gagal memuat: ${esc(r.error)}</p>`);
    const isC = cuanMarket === 'CRYPTO';
    const items = r.items.filter((x) => x.chances).sort((a, b) => (b.chances[0].p - b.chances[0].breakEven) - (a.chances[0].p - a.chances[0].breakEven));
    const cell = (c, sym) => {
      const edge = c.p - c.breakEven;
      return `<td><b class="${edge > 0 ? 'up' : 'down'}" data-k="cuan|${esc(sym)}|${c.x}" data-v="${c.p}">${fmt(c.p, 1)}%</b>
        <div class="muted small">impas ≥${fmt(c.breakEven, 1)}% · ${c.n} kejadian</div>
        <div class="small">jual ${fmt(c.target)} · stop ${fmt(c.stop)}</div></td>`;
    };
    const good = items.filter((x) => x.chances.some((c) => c.p > c.breakEven && c.n >= 25));
    box.innerHTML = `<div class="card"><p class="small" style="margin-top:0">Untuk tiap ${isC ? 'koin' : 'saham'}: berapa % kejadian di riwayat ±60 hari terakhir harga naik <b>+2%, +3%, atau +5%</b> dalam ±1 hari ${isC ? '(24 jam)' : 'bursa'} <b>sebelum</b> turun separuh jaraknya (stop −1%, −1,5%, −2,5%). Dihitung pada kondisi yang sama dengan sekarang (tren pendek & RSI), dengan tunda data 1 bar. <b>Hijau</b> = di atas batas impas setelah biaya ${fmt(r.fee, 2)}%; <b>merah</b> = di bawahnya (rata-rata rugi).</p>
      <p class="small ${good.length ? 'up' : 'warn'}" style="margin:0">${good.length ? `✅ ${good.length} ${isC ? 'koin' : 'saham'} punya peluang di atas batas impas untuk kondisi sekarang.` : '⏸️ Saat ini belum ada yang peluangnya di atas batas impas. Tidak membeli juga keputusan yang baik.'}</p>
      <p class="small muted" style="margin-bottom:0">Dilatih ulang terus-menerus (±6–15 menit sekali) oleh mesin belajar (terakhir ${esc(timeStr(r.trainedAt ? Date.parse(r.trainedAt) / 1000 : null))}); kondisi sekarang diperbarui tiap ±${isC ? '4' : '5–15'} menit. Ini peluang dari riwayat, bukan jaminan.</p></div>
      ${items.length ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>${isC ? 'Koin' : 'Saham'}</th><th>Harga sekarang</th><th>+2% (stop −1%)</th><th>+3% (stop −1,5%)</th><th>+5% (stop −2,5%)</th></tr></thead><tbody>${items
        .map((x) => `<tr class="click" data-s="${esc(x.symbol)}"><td><b>${esc(sy(x.symbol))}</b><div class="muted small">${esc(STATE_TEXT[x.state] || 'kondisi belum terbaca')}</div></td>
          <td data-k="cuan|${esc(x.symbol)}|p" data-v="${x.price}">${fmt(x.price)}${isC ? `<div class="muted small">${idrOf(x.price)}</div>` : ''}<div class="muted small">${esc(timeStr(x.at))}</div></td>
          ${x.chances.map((c) => cell(c, x.symbol)).join('')}</tr>`).join('')}</tbody></table></div>
        <p class="small muted">Contoh baca: "+2% 45% · impas ≥46,7%" artinya dari kejadian serupa, 45% sempat naik 2% sebelum turun 1%; karena di bawah batas impas, rata-rata masih rugi setelah biaya. Masuk di harga sekarang, pasang jual (target) dan stop seperti di tabel. Hanya peluang dari data masa lalu.</p></div>`
        : '<p class="muted">Belum ada data. Mesin belajar menghitung peluang ini terus-menerus; tunggu hasil pelatihan berikutnya.</p>'}`;
    box.querySelectorAll('tr[data-s]').forEach((tr) => (tr.onclick = () => (location.hash = '#/stock/' + encodeURIComponent(tr.dataset.s))));
    applyFlash(box);
  };
  await draw();
  cuanTimer = setInterval(() => { if (!document.getElementById('cuan')) return clearInterval(cuanTimer); if (!document.hidden) draw(); }, cuanMarket === 'CRYPTO' ? 30000 : 60000);
}

// ===== Dashboard =====
let currentMarket = localStorage.getItem('jt_m_dash') || 'IDX';

// Entry/target/stop: BELI layak = normal; BELI belum layak = ada tanda tunggu; TUNGGU = level acuan abu-abu "jangan masuk dulu".
let todayVerdict = {};
function levelCells(r) {
  if (r.action === 'BUY' || r.action === 'SELL') {
    const v = todayVerdict[r.symbol];
    if (r.action === 'BUY' && v !== 'LAYAK') return `<td class="muted">${fmt(r.entry)}<div class="small" style="color:#f59e0b">⛔ jangan masuk dulu</div><div class="small">belum layak menurut semua parameter</div></td><td class="muted">${fmt(r.target)}</td><td class="muted">${fmt(r.stop_loss)}</td>`;
    if (JT.isAvoid(r.market, r.action)) return '<td class="muted">–<div class="small">hindari beli, uang tetap tunai</div></td><td>–</td><td>–</td>';
    return `<td>${fmt(r.entry)}</td><td class="up">${fmt(r.target)}</td><td class="down">${fmt(r.stop_loss)}</td>`;
  }
  if (r.ref_entry == null) return '<td>–</td><td>–</td><td>–</td>';
  return `<td class="muted">${fmt(r.ref_entry)}<div class="small" style="color:#f59e0b">⛔ jangan masuk dulu</div><div class="small">acuan${r.ref_rough ? ' kasar' : ''}, belum sinyal BELI</div></td><td class="muted">${fmt(r.ref_target)}</td><td class="muted">${fmt(r.ref_stop)}</td>`;
}
/** Lencana sinyal di daftar: BELI hijau hanya bila juga LAYAK, supaya sama dengan kartu Rencana beli. */
const shownAction = (r) => (r.action === 'BUY' && todayVerdict[r.symbol] !== 'LAYAK' ? 'HOLD' : r.action);
function actBadge(r) {
  if (!r.action) return '<span class="muted small">belum ada data</span>';
  if (r.action === 'BUY' && shownAction(r) === 'HOLD') return '<span class="badge HOLD">PANTAU</span>';
  const held = r.action === 'HOLD' && r.gate && r.gate.wanted && r.gate.blocks.length;
  return `<span class="badge ${r.action}">${labelAction(r.action, r.market)}</span>${held ? '<div class="small muted">ditahan</div>' : ''}`;
}
/** Satu kalimat status Mode Ketat, dipakai sama persis di Dashboard dan Akurasi. */
function strictStatus(market, test, regime) {
  const name = { IDX: 'saham Indonesia', US: 'saham AS', CRYPTO: 'kripto' }[market];
  const why = [];
  if (regime && regime.mode === 'WAIT') why.push(...regime.why);
  if (test && test.trades >= 100 && test.exp !== null && test.exp <= 0) why.push(`uji ${test.trades} transaksi${test.rule ? ' (' + test.rule + ')' : ''} rata-rata ${sgn(test.exp)} setelah biaya`);
  return why.length
    ? { hold: true, html: `🛡️ <b>Mode Ketat MENAHAN BELI di ${name}</b>: ${esc(why.join('; '))}.` }
    : { hold: false, html: `🛡️ <b>Mode Ketat AKTIF di ${name}</b>: BELI boleh tampil hanya bila lolos semua syarat (skor minimal ${JT.MIN_BUY_SCORE}).` };
}
function regimeBanner(d) {
  const r = d.regime;
  if (!r || r.mode !== 'WAIT') return '';
  return `<div class="card waitbox"><b>⏸️ MODE WAIT / CASH</b><p class="small" style="margin:4px 0 0">${esc(r.why.join('; '))}. Semua BELI ditahan otomatis. Simpan uang tunai sampai kondisi pasar membaik.</p></div>`;
}
function sigTableHtml(d) {
  const acc = d.accuracy
    ? `Sinyal ${d.market === 'US' ? 'live' : 'BELI live'} yang sudah selesai: <b>${fmt(d.accuracy.winRate, 2)}%</b> untung setelah biaya (${d.accuracy.wins} dari ${d.accuracy.closed}), total ${sgn(d.accuracy.pnl)}.`
    : 'Akurasi sinyal akan tampil setelah ada sinyal yang selesai (kena target atau stop).';
  const avoid = d.avoid && d.avoid.n ? ` Filter hindari: ${fmt(d.avoid.rate, 2)}% tepat dari ${d.avoid.n} (tidak dihitung sebagai untung/rugi).` : '';
  const counts = { BUY: 0, SELL: 0, HOLD: 0 };
  d.items.forEach((r) => r.action && counts[shownAction(r)]++);
  return `<div class="grid g4" style="margin-bottom:16px">
      <div class="stat click ${sigFilter === 'BUY' ? 'sel' : ''}" data-sf="BUY"><span class="muted small">Beli ›</span><b class="up">${counts.BUY}</b></div>
      <div class="stat click ${sigFilter === 'SELL' ? 'sel' : ''}" data-sf="SELL"><span class="muted small">Jual / hindari ›</span><b class="down">${counts.SELL}</b></div>
      <div class="stat click ${sigFilter === 'HOLD' ? 'sel' : ''}" data-sf="HOLD"><span class="muted small">Tunggu ›</span><b>${counts.HOLD}</b></div>
      <div class="stat click ${sigFilter === 'ALL' ? 'sel' : ''}" data-sf="ALL"><span class="muted small">Saham dipantau ›</span><b>${d.items.length}</b></div>
    </div>
    ${renderChance(d)}
    <div class="card"><p class="muted small" style="margin-top:0">${acc}${avoid} ${d.market === 'CRYPTO' ? 'Harga hampir real-time.' : 'Data harga tertunda ±10–15 menit.'}</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Saham</th><th>Harga</th><th>${dayCol(d.market)}</th><th>Sinyal</th><th>Skor</th>${d.calibration ? '<th>Peluang (uji)</th>' : ''}<th>Aliran dana</th><th>Entry</th><th>Target</th><th>Stop-loss</th><th>Update</th></tr></thead>
      <tbody>${d.items
        .map((r) => {
          const ch = pct(r.price, r.prev_close);
          return `<tr class="click" data-s="${esc(r.symbol)}" data-act="${shownAction(r) || ''}" ${sigFilter !== 'ALL' && shownAction(r) !== sigFilter ? 'style="display:none"' : ''}>
            <td><b>${esc(sy(r.symbol))}</b><div class="muted small">${esc(r.name)}</div></td>
            <td data-k="${esc(r.symbol)}|p" data-v="${r.price ?? ''}">${fmt(r.price)}${r.market === 'CRYPTO' ? `<div class="muted small">${idrOf(r.price)}</div>` : ''}</td>
            <td data-k="${esc(r.symbol)}|c" data-v="${ch ?? ''}" class="${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}">${ch === null ? '–' : (ch > 0 ? '+' : '') + fmt(ch, 2) + '%'}</td>
            <td>${actBadge(r)}</td>
            <td data-k="${esc(r.symbol)}|s" data-v="${r.score ?? ''}">${fmt(r.score, 0)}</td>${d.calibration ? `<td data-k="${esc(r.symbol)}|o" data-v="${r.prob ?? ''}">${r.prob != null ? `<b class="${r.prob >= 50 ? 'up' : 'down'}">${fmt(r.prob, 0)}%</b><div class="muted small">${r.prob_n} uji</div>` : '<span class="muted small">–</span>'}</td>` : ''}<td class="small ${flowClass(r.flow)}">${esc(r.flow || '–')}</td>${levelCells(r)}
            <td class="muted small">${timeStr(r.generated_at)}</td></tr>`;
        })
        .join('')}</tbody></table></div></div>`;
}

// Kedip hijau bila nilai naik, merah bila turun; warna bertahan sampai nilai berubah lagi (disimpan per sesi).
const FLASH_KEY = 'jt_flash';
function applyFlash(root) {
  let st = {};
  try { st = JSON.parse(sessionStorage.getItem(FLASH_KEY) || '{}'); } catch { /* baru */ }
  root.querySelectorAll('[data-k]').forEach((el) => {
    const k = el.dataset.k, v = el.dataset.v === '' ? null : Number(el.dataset.v);
    if (v === null || !isFinite(v)) return;
    const prev = st[k];
    let dir = prev ? prev.d : 0;
    if (prev && prev.v !== v) dir = v > prev.v ? 1 : -1;
    if (prev && prev.v !== v) { el.classList.add(dir > 0 ? 'blink-up' : 'blink-down'); el.addEventListener('animationend', () => el.classList.remove('blink-up', 'blink-down'), { once: true }); }
    if (dir) el.classList.add(dir > 0 ? 'tick-up' : 'tick-down');
    st[k] = { v, d: dir };
  });
  sessionStorage.setItem(FLASH_KEY, JSON.stringify(st));
}
let sigTimer = 0, sigFilter = 'ALL';

async function viewDashboard() {
  const markets = [has('signals_idx') && 'IDX', has('signals_global') && 'US', has('signals_crypto') && 'CRYPTO'].filter(Boolean);
  if (!markets.length) return viewNoLicense();
  if (!markets.includes(currentMarket)) currentMarket = markets[0];
  $app.innerHTML = `<h1>Sinyal terbaru</h1>
    <div class="tabs">${markets.map((m) => `<button class="${m === currentMarket ? '' : 'ghost'}" data-m="${m}">${MARKET_TAB[m]}</button>`).join('')}</div>
    <div id="sig"><p class="muted">Memuat sinyal…</p></div>`;
  $app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => ((currentMarket = b.dataset.m), localStorage.setItem('jt_m_dash', currentMarket), window.scrollTo(0, 0), viewDashboard())));
  const [d, cx] = await Promise.all([api('/signals?market=' + currentMarket), api('/context').catch(() => null), loadToday(currentMarket).catch(() => null)]);
  document.getElementById('sig').innerHTML = `
    ${marketBanner(d.market)}
    ${regimeBanner(d)}
    <div id="plan"></div>
    <div id="today"></div>
    <div id="drops"></div>
    ${(lastCtx = cx && cx.context, '')}${contextStrip(cx)}
    <div id="sigtbl">${sigTableHtml(d)}</div>`;
  const bindRows = () => {
    document.querySelectorAll('#sigtbl tr[data-s]').forEach((tr) => (tr.onclick = () => (location.hash = '#/stock/' + encodeURIComponent(tr.dataset.s))));
    // Ketuk Beli / Jual / Tunggu / dipantau: tabel hanya menampilkan pilihan itu (ketuk lagi = semua).
    document.querySelectorAll('#sigtbl [data-sf]').forEach((b) => (b.onclick = () => {
      sigFilter = sigFilter === b.dataset.sf ? 'ALL' : b.dataset.sf;
      document.querySelectorAll('#sigtbl [data-sf]').forEach((o) => o.classList.toggle('sel', o.dataset.sf === sigFilter && sigFilter !== 'ALL'));
      document.querySelectorAll('#sigtbl tr[data-act]').forEach((tr) => (tr.style.display = sigFilter === 'ALL' || tr.dataset.act === sigFilter ? '' : 'none'));
      const tbl = document.querySelector('#sigtbl table');
      if (tbl) tbl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
  };
  bindRows();
  applyFlash(document.getElementById('sigtbl'));
  if (d.market === 'CRYPTO') cryptoWords(document.getElementById('sig'));
  // Live: perbarui tabel tiap 30 detik (kripto) / 60 detik (saham) selama halaman ini terbuka.
  clearInterval(sigTimer);
  const mk = d.market;
  sigTimer = setInterval(async () => {
    const box = document.getElementById('sigtbl');
    if (!box || currentMarket !== mk) return clearInterval(sigTimer);
    if (document.hidden) return;
    const nd = await api('/signals?market=' + mk).catch(() => null);
    if (!nd || !document.getElementById('sigtbl')) return;
    box.innerHTML = sigTableHtml(nd);
    bindRows();
    applyFlash(box);
    // Rencana beli digambar ulang hanya bila daftar BELI berubah dan panel modal tidak sedang diisi.
    const rk = document.getElementById('riskpanel');
    if (planKey(nd) !== planShown && !(rk && rk.open)) renderBuyPlan(nd);
  }, mk === 'CRYPTO' ? 30000 : 60000);
  renderToday(d.market);
  renderBuyPlan(d);
  renderDrops(document.getElementById('drops'), 'market=' + d.market, true, false);
  if (isAdmin()) setTimeout(() => autoLearn(false), 8000);
  if (cx && cx.news && cx.news.length) {
    const box = document.createElement('div');
    box.className = 'grid g2';
    const col = (key, title) => {
      const items = cx.news.filter((n) => n.symbol === key).slice(0, 8);
      return `<div class="card news"><h2>${title}</h2>${
        items.length
          ? `<ul>${items.map((n) => `<li><a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a><div class="meta">${esc(n.source)} · ${timeStr(n.published_at)} · sentimen <span class="${n.sentiment > 0 ? 'up' : n.sentiment < 0 ? 'down' : ''}">${fmt(n.sentiment)}</span></div></li>`).join('')}</ul>`
          : '<p class="muted">Belum ada.</p>'
      }</div>`;
    };
    box.innerHTML = col('MACRO_ID', '🇮🇩 Isu ekonomi dalam negeri') + col('MACRO_GLOBAL', '🌍 Isu global');
    document.getElementById('sig').appendChild(box);
  }
}

// ===== Mesin belajar & akurasi jujur =====
let learning = false;
/** Headadmin: latih bobot faktor tiap saham di HP/browser (Worker gratis terlalu terbatas CPU-nya). */
async function autoLearn(force) {
  if (learning || !isAdmin()) return;
  learning = true;
  try {
    let due = await api('/admin/learning/due');
    if (force) due = (await api('/signals?market=IDX').catch(() => ({ items: [] }))).items.concat((await api('/signals?market=US').catch(() => ({ items: [] }))).items);
    if (!due.length) return;
    let ok = 0, better = 0;
    for (let k = 0; k < due.length; k++) {
      const sym = due[k].symbol;
      toast(`🧠 Mesin belajar: melatih ${sy(sym)} (${k + 1}/${due.length})…`);
      try {
        const raw = await getBars(sym, '15m');
        const r = JT.learnWeights(raw.bars, raw.daily, raw.market, JT.PROFILES.day);
        if (!r) continue;
        await api('/admin/learning/' + encodeURIComponent(sym), { method: 'POST', body: r });
        ok++;
        if (r.accepted) better++;
      } catch (e) {
        /* lanjut ke saham berikutnya */
      }
      await new Promise((res) => setTimeout(res, 300));
    }
    toast(`🧠 Selesai: ${ok} saham dilatih, ${better} memakai bobot baru (lolos uji).`);
  } catch (e) {
    toast('Mesin belajar gagal: ' + e.message, true);
  } finally {
    learning = false;
  }
}

function winCell(g) {
  if (!g || !g.n) return '<span class="muted">–</span>';
  return `<b class="${g.winRate >= 50 ? 'up' : 'down'}">${g.winRate ?? '–'}%</b> <span class="small muted">(${g.n})</span>`;
}
function liveRow(g) {
  return `<tr><td>${esc(sy(g.key))}</td><td>${g.n}</td><td class="up">${g.target}</td><td class="down">${g.stop}</td><td class="muted">${g.expired}</td>
    <td>${winCell(g)}</td><td class="${g.totalPnl >= 0 ? 'up' : 'down'}">${sgn(g.totalPnl)}</td></tr>`;
}
const LIVE_HEAD = '<thead><tr><th></th><th>Sinyal</th><th>Kena target</th><th>Kena stop</th><th>Kedaluwarsa</th><th>Menang</th><th>Total hasil</th></tr></thead>';

async function renderLearnCard(d) {
  const el = document.getElementById('learn');
  if (!el) return;
  try {
    const r = await api('/learning?symbol=' + encodeURIComponent(d.symbol));
    const l = r.learning[0];
    const live = r.live.all;
    let html = `<h2>🧠 Yang dipelajari JTRADING untuk saham ini</h2>`;
    html += live.n
      ? `<p>Hasil sinyal <b>live</b> saham ini: menang ${winCell(live)}, total ${sgn(live.totalPnl)} setelah biaya (${live.target} kena target, ${live.stop} kena stop, ${live.expired} kedaluwarsa; ${r.live.open} masih berjalan).</p>`
      : `<p class="muted">Belum ada sinyal live yang selesai untuk saham ini${r.live.open ? ` (${r.live.open} masih berjalan)` : ''}. Angka menang live akan terkumpul otomatis.</p>`;
    if (!l) {
      html += '<p class="muted">Saham ini belum dilatih. Mesin belajar berjalan otomatis di server tiap hari bursa (setelah sesi BEI dan setelah sesi AS), tanpa perlu membuka aplikasi.</p>';
    } else {
      const t = l.stats.test || {};
      const cats = (l.stats.cats || []).filter((c) => c.n >= 20).sort((a, b) => b.weight - a.weight);
      const up = cats.filter((c) => c.weight > 1.05).slice(0, 4), down = cats.filter((c) => c.weight < 0.95).slice(-4).reverse();
      html += `<p class="small">Dilatih ${esc(ago(l.trained_at))} dari ${l.stats.samples ?? '–'} titik data. Uji pada data yang tidak dilihat saat belajar (${t.fromTs ? esc(new Date(t.fromTs * 1000).toLocaleDateString('id-ID')) : '–'} s/d sekarang):
        bobot standar menang ${t.base ? fmt(t.base.winRate) + '% · ' + sgn(t.base.totalPnlPct) : '–'} → bobot belajar menang ${t.learned ? fmt(t.learned.winRate) + '% · ' + sgn(t.learned.totalPnlPct) : '–'}.
        <b class="${l.accepted ? 'up' : 'muted'}">${l.accepted ? 'Bobot belajar DIPAKAI untuk sinyal saham ini.' : 'Tidak lebih baik, jadi tetap bobot standar.'}</b></p>
        ${up.length ? `<p class="small">Faktor yang paling bisa dipercaya di saham ini: ${up.map((c) => `<b>${esc(c.label)}</b> (benar ${c.hitRate}%, bobot ${c.weight}×)`).join(', ')}.</p>` : ''}
        ${down.length ? `<p class="small">Faktor yang sering menipu di saham ini (dikecilkan): ${down.map((c) => `<b>${esc(c.label)}</b> (benar ${c.hitRate}%, bobot ${c.weight}×)`).join(', ')}.</p>` : ''}`;
      if (r.runs.length > 1)
        html += `<details><summary class="small">Riwayat pelatihan (${r.runs.length})</summary><div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Standar</th><th>Belajar</th><th>Dipakai</th></tr></thead><tbody>${r.runs
          .slice(0, 20)
          .map((x) => `<tr><td class="small">${esc(ago(x.trained_at))}</td><td>${fmt(x.base_win, 2)}% · ${sgn(x.base_pnl)}</td><td>${fmt(x.new_win, 2)}% · ${sgn(x.new_pnl)}</td><td>${x.accepted ? '✅' : '–'}</td></tr>`)
          .join('')}</tbody></table></div></details>`;
    }
    html += renderOnline(r.online || {}, d.symbol, d.market);
    if (l && l.stats.daily) html += renderLongHistory(l.stats.daily);
    html += '<p class="muted small">Data uji hanya ±24 hari bursa terakhir, jadi hasilnya masih bisa berubah banyak. Bobot dilatih ulang tiap hari dengan data terbaru.</p>';
    el.innerHTML = html;
  } catch (e) {
    el.innerHTML = `<h2>🧠 Pembelajaran</h2><p class="muted">${esc(e.message)}</p>`;
  }
}

/** Pembelajaran langsung: penyesuaian bobot dari setiap sinyal live yang selesai. */
const MARKET_NAME = { IDX: 'Seluruh saham IDX', US: 'Seluruh saham AS', CRYPTO: 'Seluruh kripto' };
function renderOnline(on, symbol, market) {
  const row = (st, name, minN) => {
    if (!st || !st.n) return `<li class="muted">${esc(name)}: belum ada sinyal live yang selesai.</li>`;
    const adj = Object.entries(st.adj || {}).filter(([, v]) => Math.abs(v - 1) >= 0.03).sort((a, b) => b[1] - a[1]);
    const lbl = (k) => (JT.FACTOR_CATS[k] || k);
    const up = adj.filter(([, v]) => v > 1).slice(0, 3), dn = adj.filter(([, v]) => v < 1).slice(-3).reverse();
    return `<li><b>${esc(name)}</b>: ${st.n} hasil (menang ${Math.round((st.wins / st.n) * 100)}%, total ${sgn(st.pnl)}).${st.n < minN ? ` <span class="muted">Mulai dipakai setelah ${minN} hasil.</span>` : ' <span class="up">Sudah dipakai.</span>'}
      ${up.length ? `<br>Makin dipercaya: ${up.map(([k, v]) => `${esc(lbl(k))} ×${fmt(v)}`).join(', ')}.` : ''}${dn.length ? `<br>Dikurangi: ${dn.map(([k, v]) => `${esc(lbl(k))} ×${fmt(v)}`).join(', ')}.` : ''}
      ${st.last ? `<br><span class="muted">Terakhir: ${esc(st.last)}</span>` : ''}</li>`;
  };
  return `<h3 style="margin-top:14px">⚡ Belajar langsung dari sinyal live</h3>
    <p class="small muted" style="margin:0">Setiap sinyal yang selesai (kena target, kena stop, atau kedaluwarsa) langsung mengubah bobot faktor saat itu juga, tanpa menunggu pelatihan harian. Faktor yang benar naik ±4%, yang salah turun ±4% (batas ×0,5–×1,5).</p>
    <ul class="reasons small">${symbol ? row(on[symbol], sy(symbol), 3) : ''}${row(on[market], MARKET_NAME[market] || market, 10)}${!symbol && market !== 'CRYPTO' ? row(on[market === 'IDX' ? 'US' : 'IDX'], market === 'IDX' ? 'Seluruh saham AS' : 'Seluruh saham IDX', 10) : ''}</ul>`;
}

const REGIME_TEXT = { krisis: '🔴 Krisis / panik', volatil: '🟠 Bergejolak', turun: '🟡 Tren turun', normal: '🟢 Normal' };
function renderLongHistory(d) {
  const t = d.test || {};
  const pct = (v) => (v === null || v === undefined ? '–' : fmt(v, 2) + '%');
  let h = `<h3 style="margin-top:14px">📚 Pelajaran ${fmt(d.years)} tahun (sejak ${esc(d.from)}, ${d.days} hari bursa)</h3>
    <p class="small">Kondisi pasar terakhir menurut pelatihan: <b>${REGIME_TEXT[d.currentRegime] || esc(d.currentRegime)}</b>. Uji arah harian pada ${t.calls ?? '–'} hari sejak ${esc(t.from || '–')}: bobot standar benar ${pct(t.baseAcc)} → bobot per kondisi pasar ${pct(t.newAcc)}.
    <b class="${d.accepted ? 'up' : 'muted'}">${d.accepted ? 'Bobot per kondisi pasar DIPAKAI untuk faktor harian saham ini.' : 'Tidak lebih baik, jadi tidak dipakai (jujur: riwayat panjang belum tentu menambah akurasi).'}</b></p>`;
  const row = (r) => `<tr><td>${esc(r.label)}</td><td>${r.days}</td><td class="${r.avgRetPct > 0 ? 'up' : r.avgRetPct < 0 ? 'down' : ''}">${sgn(r.avgRetPct)}</td><td>${r.upPct}%</td><td>${fmt(r.volPct, 2)}%</td><td>${pct(r.signalAcc)}</td></tr>`;
  const head = '<thead><tr><th>Kondisi</th><th>Hari</th><th>Rata²/hari</th><th>Hari naik</th><th>Gejolak</th><th>Sinyal benar</th></tr></thead>';
  if (d.regimes && d.regimes.length) h += `<div class="table-wrap"><table>${head}<tbody>${d.regimes.map(row).join('')}</tbody></table></div>`;
  if (d.kinds && d.kinds.length) h += `<p class="small" style="margin-top:8px"><b>Saat ada peristiwa</b> (pemilu Indonesia & AS, krisis, perang, demo besar, keputusan bunga):</p><div class="table-wrap"><table>${head.replace('Kondisi', 'Peristiwa')}<tbody>${d.kinds.map(row).join('')}</tbody></table></div>`;
  if (d.events && d.events.length)
    h += `<details><summary class="small">Dampak tiap peristiwa (${d.events.length})</summary><div class="table-wrap"><table><thead><tr><th>Peristiwa</th><th>Mulai</th><th>Perubahan</th><th>Turun terdalam</th></tr></thead><tbody>${d.events
      .slice()
      .reverse()
      .map((e) => `<tr><td class="small">${esc(e.name)}</td><td class="small">${esc(e.start)}</td><td class="${e.changePct >= 0 ? 'up' : 'down'}">${sgn(e.changePct)}</td><td class="down">${fmt(e.maxDrawdownPct, 2)}%</td></tr>`)
      .join('')}</tbody></table></div></details>`;
  h += '<p class="muted small">Kalender peristiwa (krisis, pemilu, perang, demo besar) disusun manual; peristiwa baru dideteksi dari kata kunci berita. Data harian gratis dari Yahoo, panjangnya beda tiap saham.</p>';
  return h;
}

/** Saham yang berhasil vs gagal: % berhasil/gagal live, uji 60 hari, faktor penyebab gagal, dan status di Mode Ketat. */
function todayReason(x) {
  return x ? (x.blockers[0] || (x.verdict === 'LAYAK' ? x.pros[0] : x.cons[0]) || '') : '';
}
function renderWinLoss(r, today) {
  const on = r.online || {};
  const tmap = new Map(((today && today.items) || []).map((x) => [x.symbol, x]));
  const bySym = new Map(r.live.bySymbol.map((x) => [x.key, x]));
  const rows = r.learning.map((l) => {
    const live = bySym.get(l.symbol);
    const o = on[l.symbol];
    const bt = l.stats && l.stats.strict && l.stats.strict.day && (l.stats.strict.day.normalDelayed || l.stats.strict.day.normal);
    const n = live ? live.n : 0, wr = n ? live.winRate : null, pnl = n ? live.totalPnl : null;
    const worst = o ? Object.entries(o.adj || {}).filter(([, v]) => v < 0.97).sort((a, b) => a[1] - b[1]).slice(0, 2).map(([k]) => JT.FACTOR_CATS[k] || k) : [];
    const status = n < 5 ? '<span class="muted">⏳ data live belum cukup</span>' : pnl < 0 && wr < 40 ? '<span class="down">⛔ diblokir Mode Ketat</span>' : pnl > 0 ? '<span class="up">✅ dipercaya</span>' : '<span>⚠️ diawasi</span>';
    return { sym: l.symbol, n, wr, pnl, bt, worst, status, td: tmap.get(l.symbol), sort: n ? pnl : -999 + (bt ? bt.totalPnlPct : 0) };
  }).sort((a, b) => b.sort - a.sort);
  if (!rows.length) return '';
  return `<div class="card"><h2>🎯 Saham berhasil vs gagal <span class="pill">live</span></h2>
    <p class="small muted" style="margin-top:0">${r.live.periodDays ?? 365} hari terakhir, angka sama dengan tabel "Per saham" di bawah. Setiap sinyal live yang selesai langsung dihitung: berhasil (untung setelah biaya) atau gagal. JUAL/HINDARI ${accMarket === 'US' ? '' : 'tidak masuk di sini, lihat Keberhasilan Filter Hindari'}. Saham yang terus gagal otomatis diblokir di Mode Ketat; faktor yang sering salah di saham itu bobotnya dikurangi. <b>Rekam jejak</b> = hasil masa lalu; <b>Hari ini</b> = penilaian mesin saat ini (sama dengan kartu "Layak trading hari ini" di Dashboard). Saham bisa dipercaya dari rekam jejak tapi belum layak hari ini bila sinyal saat ini belum kuat. Diperbarui otomatis tiap menit.</p>
    <div class="table-wrap"><table><thead><tr><th>Saham</th><th>Sinyal live</th><th>Berhasil</th><th>Gagal</th><th>Total live</th><th>Uji 60 hari (tertunda)</th><th>Sering salah</th><th>Rekam jejak</th><th>Hari ini (live)</th></tr></thead><tbody>${rows
      .map((x) => `<tr class="click" onclick="location.hash='#/stock/${encodeURIComponent(x.sym)}'"><td><b>${esc(sy(x.sym))}</b></td><td>${x.n}</td>
        <td class="up">${x.wr === null ? '–' : fmt(x.wr, 2) + '%'}</td><td class="down">${x.wr === null ? '–' : fmt(100 - x.wr, 2) + '%'}</td>
        <td class="${x.pnl > 0 ? 'up' : x.pnl < 0 ? 'down' : ''}">${x.pnl === null ? '–' : sgn(x.pnl)}</td>
        <td>${x.bt ? `${x.bt.trades}x, berhasil ${fmt(x.bt.winRate, 2)}%, <span class="${x.bt.totalPnlPct >= 0 ? 'up' : 'down'}">${sgn(x.bt.totalPnlPct)}</span>` : '–'}</td>
        <td class="small">${x.worst.length ? esc(x.worst.join(', ')) : '–'}</td><td class="small">${x.status}</td>
        <td class="small">${x.td ? `<b class="${VERDICT[x.td.verdict][1]}" data-k="wl|${esc(x.sym)}|score" data-v="${x.td.points ?? ''}">${VERDICT[x.td.verdict][0]} ${VERDICT[x.td.verdict][2]}</b>${x.td.points != null ? ` <span class="muted">nilai ${x.td.points}</span>` : ''}<br><span class="muted">${esc(todayReason(x.td))}</span>` : '<span class="muted">–</span>'}</td></tr>`)
      .join('')}</tbody></table></div></div>`;
}

/** Keberhasilan Filter Hindari: JUAL di IDX & kripto spot bukan posisi short, jadi tidak ada untung/rugi. */
function avoidCard(a, market) {
  if (market === 'US' || !a) return '';
  const row = (x) => `<tr><td><b>${esc(sy(x.key))}</b></td><td>${x.n}</td><td class="${x.rate >= 50 ? 'up' : 'down'}">${fmt(x.rate, 2)}%</td><td>${x.avgAvoided === null ? '–' : '-' + fmt(x.avgAvoided, 2) + '%'}</td><td>${x.avgMissed === null ? '–' : sgn(x.avgMissed)}</td></tr>`;
  return `<div class="card" style="margin-top:16px"><h2>🛑 Keberhasilan Filter Hindari</h2>
    <p class="small muted" style="margin-top:0">JUAL/HINDARI di ${market === 'IDX' ? 'saham Indonesia' : 'kripto spot'} berarti tidak membeli dan uang tetap tunai (0%, tanpa biaya). Tepat = harga memang turun setelahnya. Angka ini terpisah dari tingkat menang, total hasil, dan bobot belajar.</p>
    ${a.n ? `<div class="grid g4"><div class="stat"><span class="muted small">Selesai dinilai</span><b>${a.n}</b></div><div class="stat"><span class="muted small">Tepat dihindari</span><b class="${a.rate >= 50 ? 'up' : 'down'}">${fmt(a.rate, 2)}%</b></div><div class="stat"><span class="muted small">Rata-rata penurunan yang terhindar</span><b>${a.avgAvoided === null ? '–' : fmt(a.avgAvoided, 2) + '%'}</b></div><div class="stat"><span class="muted small">Rata-rata kenaikan yang terlewat</span><b>${a.avgMissed === null ? '–' : fmt(a.avgMissed, 2) + '%'}</b></div></div>
    <details><summary class="small">Per ${market === 'IDX' ? 'saham' : 'koin'} (${a.bySymbol.length})</summary><div class="table-wrap"><table><thead><tr><th>${market === 'IDX' ? 'Saham' : 'Koin'}</th><th>Dinilai</th><th>Tepat</th><th>Turun rata²</th><th>Naik rata² (terlewat)</th></tr></thead><tbody>${a.bySymbol.map(row).join('')}</tbody></table></div></details>` : '<p class="muted small">Belum ada sinyal hindari yang selesai dinilai.</p>'}
    ${a.open ? `<p class="small muted" style="margin-bottom:0">${a.open} masih berjalan.</p>` : ''}</div>`;
}

// ===== Panduan penggunaan, dengan contoh nyata & persentase jujur =====
async function viewGuide() {
  $app.innerHTML = '<h1>📖 Panduan JTRADING</h1><p class="muted">Memuat angka nyata…</p>';
  const r = await api('/learning').catch(() => null);
  const L = r && r.live;
  const all = L ? L.all : { n: 0, winRate: null, totalPnl: 0 };
  const wins = L ? L.recent.filter((x) => x.pnl > 0).sort((a, b) => b.pnl - a.pnl).slice(0, 3) : [];
  // Uji 60 hari per saham (dengan tunda data 15 menit, setelah biaya).
  const bt = (r ? r.learning : []).map((x) => ({ s: x.symbol, n: x.name, d: x.stats && x.stats.strict && x.stats.strict.day && (x.stats.strict.day.normalDelayed || x.stats.strict.day.normal) })).filter((x) => x.d && x.d.trades >= 3);
  const tTr = bt.reduce((a, x) => a + x.d.trades, 0), tWin = bt.reduce((a, x) => a + (x.d.wins ?? Math.round((x.d.winRate / 100) * x.d.trades)), 0);
  const best = bt.filter((x) => x.d.totalPnlPct > 0).sort((a, b) => b.d.totalPnlPct - a.d.totalPnlPct).slice(0, 3);
  const pos = bt.filter((x) => x.d.totalPnlPct > 0).length;
  const sec = (t, body) => `<div class="card"><h2>${t}</h2>${body}</div>`;
  $app.innerHTML = `<h1>📖 Panduan JTRADING</h1>
  <p class="muted">JTRADING membantu memilih saham Indonesia (IDX), saham AS, dan kripto untuk swing pendek 1–5 hari bursa (saham AS: intraday, maks. 1 hari bursa), dengan peluang ±1 jam sebagai pilihan kedua. Semua saran adalah alat bantu keputusan, bukan jaminan untung.</p>
  <p><a class="btn" href="/panduan.pdf" target="_blank" rel="noopener">📥 Unduh panduan lengkap (PDF, 16 halaman)</a> <span class="small muted">Semua tombol dijelaskan dengan gambar.</span></p>
  ${sec('🎯 Seberapa sering JTRADING benar? (angka nyata)', `
    <div class="grid g4" style="margin-bottom:8px">
      <div class="stat"><span class="muted small">Sinyal live selesai</span><b>${all.n}</b></div>
      <div class="stat"><span class="muted small">Benar (untung) live</span><b class="${(all.winRate ?? 0) >= 50 ? 'up' : 'down'}">${all.winRate ?? 0}%</b></div>
      <div class="stat"><span class="muted small">Uji 60 hari: menang</span><b>${tTr ? fmt((tWin / tTr) * 100, 1) : '–'}%</b></div>
      <div class="stat"><span class="muted small">Saham untung di uji</span><b>${pos}/${bt.length}</b></div>
    </div>
    <p class="small">${all.n ? `Dari <b>${all.n}</b> sinyal live yang sudah selesai, <b>${all.winRate ?? 0}%</b> berakhir untung, total <b class="${all.totalPnl >= 0 ? 'up' : 'down'}">${sgn(all.totalPnl)}</b> setelah biaya.` : 'Belum ada sinyal live yang selesai.'} ${tTr ? `Pada uji 60 hari terakhir (${tTr} transaksi di ${bt.length} saham, dengan tunda data 15 menit dan biaya), sinyal benar <b>${fmt((tWin / tTr) * 100, 1)}%</b>.` : ''}</p>
    <p class="small warn">Jujur: peluang benar JTRADING saat ini sekitar ${tTr ? fmt((tWin / tTr) * 100, 0) : '45–50'}%, mirip lempar koin, dan hasil live awal masih rugi. Tidak ada sistem yang menang 100%. Keuntungan hanya mungkin bila rugi dipotong cepat (stop-loss) dan untung dibiarkan berjalan.</p>`)}
  ${sec('✅ Contoh analisa yang benar', `
    ${wins.length ? `<p class="small muted">Sinyal live nyata yang berakhir untung:</p><ul class="reasons small">${wins.map((w) => `<li><b>${esc(sy(w.symbol))}</b> ${esc(new Date(w.generated_at * 1000).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }))}: <span class="badge ${w.action}">${labelAction(w.action, w.market)}</span> ${fmt(w.entry)} → keluar ${fmt(w.exit_price ?? w.target)}${w.action === 'SELL' ? ' (arah turun benar)' : ''} (<span class="up">${sgn(w.pnl)}</span> setelah biaya)</li>`).join('')}</ul>` : '<p class="small">Belum ada sinyal live yang berakhir untung. Contoh di bawah berasal dari uji 60 hari (data nyata masa lalu, bukan live).</p>'}
    ${best.length ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Transaksi</th><th>Benar</th><th>Hasil 60 hari</th></tr></thead><tbody>${best.map((x) => `<tr class="click" data-s="${esc(x.s)}"><td><b>${esc(sy(x.s))}</b><div class="muted small">${esc(x.n || '')}</div></td><td>${x.d.trades}</td><td>${fmt(x.d.winRate, 1)}%</td><td class="up">${sgn(x.d.totalPnlPct)}</td></tr>`).join('')}</tbody></table></div><p class="small muted">Ketuk saham untuk melihat analisa lengkapnya. Hasil masa lalu tidak menjamin hasil berikutnya.</p>` : '<p class="small muted">Belum ada saham dengan hasil uji positif.</p>'}`)}
  ${sec('🧭 Cara pakai harian', `<ol class="small">
    <li>Buka <b>Dashboard</b>. Lihat kartu <b>📋 Layak trading hari ini</b>: ✅ Layak, 👀 Pantau, ⛔ Hindari, lengkap dengan alasan.</li>
    <li>Atur <b>modal & risiko</b> di panel 💼 Modal, terpisah per pasar (IDX rupiah, saham AS dan kripto dolar). JTRADING menghitung jumlah lot, lembar, atau koin.</li>
    <li>Ikuti <b>Aturan order</b> di kartu BELI: pasang limit di area beli, langsung pasang stop-loss, dan tutup paling lambat 5 hari bursa (saham AS: 1 hari bursa). Bila tidak ada kartu BELI, tunggu.</li>
    <li>Saham di daftar <b>Pantau / tidak dieksekusi</b> punya sinyal beli tetapi ditahan. Alasannya tertulis di sebelahnya; jangan dibeli dulu.</li></ol>`)}
  ${sec('🪙 Trading Kripto (Bitcoin dll) 24 jam', `<p class="small">Pasar kripto buka 24 jam, 7 hari. JTRADING memantau BTC, ETH, SOL, BNB, XRP (Dashboard) dan 20 koin besar di Pemindai. Harga hampir real-time, dicek ulang ±tiap 4 menit, ditampilkan dalam US$ dan ≈ Rupiah.</p>
    <ol class="small">
      <li>Buka <b>Dashboard → tab 🪙 Kripto</b>. Lihat kartu <b>Layak trading</b> dan daftar koin beserta sinyal BELI / TUNGGU / JUAL.</li>
      <li>Ketuk koin untuk melihat <b>harga masuk (entry), stop-loss, dan target ambil untung</b>, peluang benar dari uji data, grafik candle, dan berita kripto & global.</li>
      <li>Isi <b>modal (dolar)</b> di panel 💼 Modal kripto: JTRADING menghitung jumlah koin yang dibeli agar rugi maksimal 1–2% modal bila kena stop-loss.</li>
      <li>Beli di aplikasi kripto Anda (mis. pasangan BTC/IDR) di dekat harga entry, langsung pasang stop-loss dan target.</li>
      <li>Untuk mencari koin lain: <b>Pemindai → tab Kripto</b>.</li></ol>
    <p class="small">Yang dihitung: pola candlestick 15 menit & harian, tren EMA, RSI, volume, arah Bitcoin (pemimpin pasar), selera risiko S&P 500 & VIX, berita kripto (ETF, regulasi SEC) & isu global. Mesin belajar melatih ulang terus-menerus (±6–15 menit sekali), setiap hari termasuk Sabtu–Minggu, dan angka peluang berubah mengikuti data terbaru.</p>
    <p class="small warn">Jujur: kripto sangat naik-turun. Bila uji terbaru menunjukkan strategi rugi di pasar kripto, Mode Ketat menahan semua BELI kripto (TUNGGU) sampai hasilnya membaik. Tidak ada jaminan untung.</p>`)}
  ${sec('🧩 Semua fitur', `<ul class="reasons small">
    <li><b>📋 Layak trading hari ini</b>: kesimpulan semua parameter per saham (sinyal, candlestick, tren, RSI, aliran dana, asing, kondisi pasar 20 tahun, isu berita lokal & global, uji 60 hari, rekam jejak live, hasil di jam & hari yang sama).</li>
    <li><b>🛒 Rencana beli</b> sesi ini/berikutnya (IDX dan kripto swing 1–5 hari, saham AS intraday maks. 1 hari bursa) dengan stop-loss dari ATR dan swing low, target minimal 2× risiko bersih setelah biaya, dan kalkulator posisi. <b>⚡ Peluang 1–2 jam</b> adalah pilihan kedua dengan saringan yang sama.</li>
    <li><b>⏸️ Mode WAIT / CASH</b>: aktif otomatis bila IHSG, S&P 500, atau Bitcoin turun berat (di bawah EMA20, dan EMA20 di bawah EMA50) atau VIX 30 ke atas. Semua BELI ditahan.</li>
    <li><b>🛑 JUAL/HINDARI</b> di saham Indonesia dan kripto spot berarti jangan beli dulu, bukan posisi short. Hasilnya dicatat terpisah sebagai Keberhasilan Filter Hindari.</li>
    <li><b>🔒 Peringatan ARB</b>: muncul bila stop-loss dekat batas auto reject bawah harian BEI.</li>
    <li><b>🛡️ Mode Ketat</b>: BELI hanya bila semua syarat lolos; ukuran posisi 1–2% risiko, stop-loss wajib, batas rugi harian, tahan saran bila data terlambat >20 menit.</li>
    <li><b>⏱️ Aturan tunda data</b>: data gratis tertunda ±10–15 menit, jadi saran ditujukan 20–30 menit ke depan, order limit berlaku 30 menit dan batal bila harga sudah lari.</li>
    <li><b>📈 Detail saham</b>: grafik, sinyal & skor, faktor ✅/⚠️, pola candlestick, proyeksi 1/2/5 jam, skenario untung/rugi per jam, perkiraan besok, uji 60 hari, berita saham.</li>
    <li><b>🔎 Pemindai</b>: ±70 saham sekaligus dan 7 strategi siap pakai, masing-masing dengan hasil uji 5 hari yang jujur.</li>
    <li><b>📊 Akurasi</b>: persentase benar/salah per saham, jam, hari, minggu, bulan, tahun, kondisi pasar, isu berita, dan pola candle.</li>
    <li><b>🧠 Mesin belajar</b>: terus-menerus (±6–15 menit sekali), setiap hari (termasuk akhir pekan) belajar ulang bobot 17 faktor per saham, aturan Mode Ketat, jarak stop/target, dan cara keluar; tiap sinyal live yang benar/salah langsung menggeser bobot ±4%. Hanya dipakai bila lebih baik di data uji.</li>
    <li><b>📜 Riwayat 10–20 tahun</b>: belajar dari krisis, pemilu Indonesia & AS, perang, dan keputusan suku bunga.</li>
    <li><b>📰 Berita & isu</b>: berita per saham, ekonomi dalam negeri, global, dan politik; risiko peristiwa dideteksi otomatis.</li>
    <li><b>⭐ Watchlist</b>, <b>📱 aplikasi Android</b>, dan <b>Headadmin</b> untuk lisensi fitur pengguna.</li></ul>`)}
  ${sec('⚠️ Batasan', '<p class="small">Data gratis tertunda ±10–15 menit dan tanpa orderbook/broker summary (butuh langganan data BEI). Trading saham berisiko; gunakan uang yang siap hilang.</p>')}`;
  $app.querySelectorAll('tr[data-s]').forEach((tr) => (tr.onclick = () => (location.hash = '#/stock/' + encodeURIComponent(tr.dataset.s))));
}

/** Selagi belum ada sinyal live yang selesai: tampilkan hasil uji mesin (data lalu, tunda data, setelah biaya). */
function testTable(rows, th) {
  if (!rows || !rows.length) return '<p class="muted">Belum ada data: belum ada sinyal live yang selesai di pasar ini.</p>';
  return `<p class="small muted" style="margin-top:0">Belum ada sinyal live yang selesai, jadi ditampilkan <b>hasil uji mesin</b> (riwayat ±60 hari, tunda data, setelah biaya). Diganti hasil live begitu ada.</p>
    <div class="table-wrap"><table><thead><tr>${th}<th>Transaksi uji</th><th>Menang</th><th>Kena target</th><th>Total</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.key)}</td><td>${x.n}</td><td class="${x.winRate >= 50 ? 'up' : 'down'}">${fmt(x.winRate, 1)}%</td><td>${x.target}</td><td class="${x.totalPnl >= 0 ? 'up' : 'down'}">${sgn(x.totalPnl)}</td></tr>`).join('')}</tbody></table></div>`;
}
let accMarket = localStorage.getItem('jt_m_acc') || 'IDX';
let wlTimer = 0;
async function viewAccuracy() {
  $app.innerHTML = '<p class="muted">Memuat…</p>';
  const r = await api('/learning?market=' + accMarket);
  const L = r.live;
  const runsBy = new Map();
  for (const x of r.runs) {
    const day = String(x.trained_at).slice(0, 10);
    if (!runsBy.has(day)) runsBy.set(day, []);
    runsBy.get(day).push(x);
  }
  const trend = [...runsBy.entries()].slice(0, 14).map(([day, list]) => {
    const avg = (f) => list.reduce((a, x) => a + (x[f] ?? 0), 0) / list.length;
    return { day, n: list.length, base: avg('base_pnl'), learned: avg('new_pnl'), baseWin: avg('base_win'), newWin: avg('new_win'), acc: list.filter((x) => x.accepted).length };
  });
  const mt = r.marketTest && r.marketTest.standard;
  const isC = accMarket === 'CRYPTO';
  $app.innerHTML = `<h1>📈 Akurasi & mesin belajar</h1>
    <div class="tabs">${['IDX', 'US', 'CRYPTO'].map((m) => `<button class="${m === accMarket ? '' : 'ghost'}" data-am="${m}">${MARKET_TAB[m]}</button>`).join('')}</div>
    ${isC ? `<div class="card"><h2>🪙 Mesin belajar kripto</h2><p class="small" style="margin-top:0">Kripto buka 24 jam, 7 hari, jadi mesinnya belajar <b>terus-menerus tanpa henti (±6–15 menit sekali)</b> (termasuk Sabtu–Minggu), dan setiap sinyal kripto yang selesai langsung menggeser bobot faktornya. Angka di halaman ini hanya untuk kripto, terpisah dari saham.</p></div>` : ''}
    ${mt ? `<div class="card"><h2>🧪 Uji pasar ${accMarket === 'IDX' ? 'saham Indonesia' : accMarket === 'US' ? 'saham AS' : 'kripto'} (setelah biaya)</h2>
      <div class="grid g4"><div class="stat"><span class="muted small">Transaksi uji</span><b>${mt.trades}</b></div>
      <div class="stat"><span class="muted small">Menang</span><b class="${mt.winRate >= 50 ? 'up' : 'down'}">${fmt(mt.winRate, 1)}%</b></div>
      <div class="stat"><span class="muted small">Rata-rata/transaksi</span><b class="${mt.exp > 0 ? 'up' : 'down'}">${sgn(mt.exp)}</b></div>
      <div class="stat"><span class="muted small">Total</span><b class="${mt.exp > 0 ? 'up' : 'down'}">${sgn(mt.pnl ?? mt.exp * mt.trades)}</b></div></div>
      <p class="small muted">Diuji mesin pada 40% data terakhir yang tidak dipakai saat latihan, dengan tunda data dan biaya. Dilatih ulang terus-menerus (±6–15 menit sekali); terakhir ${esc(timeStr(r.marketTest.at))}. ${mt.rule === 'aturan intraday lama' ? 'Uji ini masih memakai <b>aturan intraday lama</b>; uji aturan yang baru muncul setelah mesin latihan berjalan lagi.' : ''}</p></div>` : ''}
    <div class="card ${strictStatus(accMarket, mt, r.regime).hold ? 'waitbox' : ''}"><p class="small" style="margin:0">${strictStatus(accMarket, mt, r.regime).html}</p></div>
    <p class="warn small">Halaman ini menampilkan hasil apa adanya, termasuk saat rugi. Tidak ada sistem yang menang 100%. "Menang" = sinyal ditutup untung setelah biaya (kena target, atau kedaluwarsa dalam posisi untung).</p>
    <div class="grid g4">
      <div class="stat"><span class="muted small">Sinyal live selesai</span><b>${L.all.n}</b></div>
      <div class="stat"><span class="muted small">Tingkat menang live</span><b class="${L.all.winRate >= 50 ? 'up' : 'down'}">${L.all.winRate == null ? '–' : fmt(L.all.winRate, 2) + '%'}</b></div>
      <div class="stat"><span class="muted small">Total hasil (setelah biaya)</span><b class="${L.all.totalPnl >= 0 ? 'up' : 'down'}">${sgn(L.all.totalPnl)}</b></div>
      <div class="stat"><span class="muted small">Masih berjalan</span><b>${L.open}</b></div>
    </div>
    <div id="winloss">${renderWinLoss(r)}</div>
    ${avoidCard(L.avoid, accMarket)}
    <div id="shadowbox"></div>
    <div class="card">${renderOnline(r.online || {}, null, accMarket)}</div>
    ${L.all.n < 30 ? `<p class="small muted">Baru ${L.all.n} sinyal selesai. Butuh minimal ±30–50 sinyal sebelum angka menang bisa dipercaya; sampai saat itu, anggap angka ini masih sangat kasar.</p>` : ''}
    <div class="grid g2">
      <div class="card"><h2>Per minggu (tren)</h2>${L.byWeek.length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Minggu mulai</th>')}<tbody>${L.byWeek.slice(-12).reverse().map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
      <div class="card"><h2>Per bulan</h2>${L.byMonth.length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Bulan</th>')}<tbody>${L.byMonth.slice(-12).reverse().map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
    </div>
    <div class="card"><h2>🕒 Belajar dari waktu & kondisi</h2><p class="small muted" style="margin:0">Hasil saran JTRADING sendiri dikelompokkan per jam bursa, hari, tahun, kondisi pasar, isu berita, kekompakan faktor, dan pola candle saat sinyal dibuat. Jam/hari yang sering gagal otomatis menurunkan nilai saham di kartu "Layak trading hari ini". Parameter lengkap dicatat untuk tiap sinyal baru sejak 7 Des 2026, jadi tabel kondisi baru terisi setelah ada sinyal baru yang selesai.</p></div>
    <div class="grid g2">
      <div class="card"><h2>Per jam bursa</h2>${(L.byHour || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Jam</th>')}<tbody>${L.byHour.map(liveRow).join('')}</tbody></table></div>` : testTable(r.testBreakdown && r.testBreakdown.byHour, '<th>Jam</th>')}</div>
      <div class="card"><h2>Per hari</h2>${(L.byWeekday || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Hari</th>')}<tbody>${L.byWeekday.map(liveRow).join('')}</tbody></table></div>` : testTable(r.testBreakdown && r.testBreakdown.byWeekday, '<th>Hari</th>')}</div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Per tahun</h2>${(L.byYear || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Tahun</th>')}<tbody>${L.byYear.map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
      <div class="card"><h2>Per kondisi pasar</h2>${(L.byRegime || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Kondisi</th>')}<tbody>${L.byRegime.map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Per isu berita lokal & global</h2>${(L.byEvent || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Isu</th>')}<tbody>${L.byEvent.map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
      <div class="card"><h2>Per kekompakan faktor</h2>${(L.byAgreement || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Faktor searah</th>')}<tbody>${L.byAgreement.map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Per pola candle harian</h2>${(L.byPattern || []).length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Pola</th>')}<tbody>${L.byPattern.map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
    </div>
    <div class="grid g2">
      <div class="card"><h2>Per saham</h2>${L.bySymbol.length ? `<div class="table-wrap"><table>${LIVE_HEAD.replace('<th></th>', '<th>Saham</th>')}<tbody>${L.bySymbol.map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data: kolom ini terisi dari sinyal live yang sudah selesai (kena target, stop, atau kedaluwarsa).</p>'}</div>
      <div class="card"><h2>Per tingkat keyakinan & bobot</h2>${L.byConfidence.length || L.byLearned.length ? `<div class="table-wrap"><table>${LIVE_HEAD}<tbody>${L.byConfidence.concat(L.byLearned).map(liveRow).join('')}</tbody></table></div>` : '<p class="muted">Belum ada data.</p>'}
      <p class="muted small">Jika sinyal "tinggi" tidak lebih sering menang daripada "rendah", berarti tingkat keyakinan belum berguna dan jangan diandalkan.</p></div>
    </div>
    <div class="card"><h2>🧠 Mesin belajar: apakah makin pintar?</h2>
      <p class="small muted">Setiap hari bobot 17 kelompok faktor (tren, RSI, MACD, volume, candlestick, akumulasi/distribusi, berita, konteks pasar, asing, dll.) dihitung ulang per saham dari data 60 hari terbaru. Lalu diuji pada data yang tidak dilihat saat belajar. Bobot baru hanya dipakai bila hasil ujinya lebih baik.</p>
      ${trend.length ? `<div class="table-wrap"><table><thead><tr><th>Tanggal latih</th><th>Saham</th><th>Rata-rata standar</th><th>Rata-rata belajar</th><th>Lolos uji</th></tr></thead><tbody>${trend
        .map((t) => `<tr><td>${esc(t.day)}</td><td>${t.n}</td><td>${fmt(t.baseWin, 1)}% · <span class="${t.base >= 0 ? 'up' : 'down'}">${sgn(t.base)}</span></td><td>${fmt(t.newWin, 1)}% · <span class="${t.learned >= 0 ? 'up' : 'down'}">${sgn(t.learned)}</span></td><td>${t.acc}/${t.n}</td></tr>`)
        .join('')}</tbody></table></div>` : '<p class="muted">Belum ada pelatihan. Mesin belajar berjalan otomatis terus-menerus di server.</p>'}
      ${r.learning.length ? `<details><summary class="small">Bobot per saham (${r.learning.length})</summary><div class="table-wrap"><table><thead><tr><th>Saham</th><th>Dilatih</th><th>Uji: standar → belajar</th><th>Dipakai</th></tr></thead><tbody>${r.learning
        .map((l) => `<tr class="click" onclick="location.hash='#/stock/${encodeURIComponent(l.symbol)}'"><td><b>${esc(sy(l.symbol))}</b></td><td class="small">${esc(ago(l.trained_at))}</td>
          <td class="small">${l.stats.test && l.stats.test.base ? `${fmt(l.stats.test.base.winRate, 2)}% · ${sgn(l.stats.test.base.totalPnlPct)} → ${fmt(l.stats.test.learned.winRate, 2)}% · ${sgn(l.stats.test.learned.totalPnlPct)}` : '–'}</td><td>${l.accepted ? '✅' : '–'}</td></tr>`)
        .join('')}</tbody></table></div></details>` : ''}
      <p class="muted small">"Rata-rata" = rata-rata hasil uji semua saham yang dilatih hari itu (bukan hasil live). Hasil live ada di tabel atas.</p></div>
    <div class="card"><h2>Sinyal live terakhir yang selesai</h2>${L.recent.length ? `<div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Saham</th><th>Sinyal</th><th>Entry</th><th>Keluar</th><th>Hasil</th></tr></thead><tbody>${L.recent
      .map((x) => `<tr><td class="small">${timeStr(x.generated_at)}</td><td>${esc(sy(x.symbol))}</td><td><span class="badge ${x.action}">${labelAction(x.action, x.market)}</span></td><td>${fmt(x.entry)}</td><td>${fmt(x.exit_price)} <span class="small muted">${esc(outcomeLabel(x.outcome))}</span></td><td class="${x.pnl > 0 ? 'up' : 'down'}">${x.pnl === null ? '–' : sgn(x.pnl)}</td></tr>`)
      .join('')}</tbody></table></div>` : '<p class="muted">Belum ada.</p>'}</div>`;
  $app.querySelectorAll('[data-am]').forEach((b) => (b.onclick = () => ((accMarket = b.dataset.am), localStorage.setItem('jt_m_acc', accMarket), viewAccuracy())));
  renderShadow(accMarket);
  // Tabel "Saham berhasil vs gagal" + penilaian hari ini: diperbarui live tiap menit (30 detik kripto).
  clearInterval(wlTimer);
  const wlMarket = accMarket;
  const wlDraw = async () => {
    const box = document.getElementById('winloss');
    if (!box || accMarket !== wlMarket) return clearInterval(wlTimer);
    if (document.hidden) return;
    const [nr, td] = await Promise.all([api('/learning?market=' + wlMarket).catch(() => null), api('/today?market=' + wlMarket).catch(() => null)]);
    if (!document.getElementById('winloss')) return;
    box.innerHTML = renderWinLoss(nr || r, td);
    applyFlash(box);
    if (wlMarket === 'CRYPTO') cryptoWords(box, true);
  };
  wlDraw();
  wlTimer = setInterval(wlDraw, wlMarket === 'CRYPTO' ? 30000 : 60000);
  if (isC) { cryptoWords($app, true); $app.querySelectorAll('[data-am]').forEach((b) => (b.textContent = MARKET_TAB[b.dataset.am])); }
}

// ===== Rencana beli (dashboard): sesi berikutnya + peluang 1–2 jam saat bursa buka =====
/** "09:00–09:30" waktu bursa -> jam HP pengguna */
function bucketToDevice(market, label) {
  const [a, b] = label.split('–');
  const exOff = JT.exchangeOffset(market, Math.floor(Date.now() / 1000));
  const devOff = -new Date().getTimezoneOffset() / 60;
  const shift = (hm) => {
    const [h, m] = hm.split(':').map(Number);
    const t = (h * 60 + m + (devOff - exOff) * 60 + 1440) % 1440;
    return String(Math.floor(t / 60)).padStart(2, '0') + '.' + String(t % 60).padStart(2, '0');
  };
  const tz = new Date().toLocaleTimeString('id-ID', { timeZoneName: 'short' }).split(' ').pop();
  return `${shift(a)}–${shift(b)} ${tz}`;
}

function timingLine(market, prof) {
  if (!prof || !prof.usualLow || !prof.usualHigh) return '';
  const lo = bucketToDevice(market, prof.usualLow.label), hi = bucketToDevice(market, prof.usualHigh.label);
  if (prof.usualLow.label === prof.usualHigh.label)
    return `<li>🕐 Harga tertinggi (${prof.usualHigh.highPct}% hari) <i>dan</i> terendah (${prof.usualLow.lowPct}% hari) paling sering terjadi di <b>${esc(lo)}</b>, jam paling liar. Pasang antrian beli di area beli sebelum jam itu; jangan kejar harga.</li>`;
  return `<li>🕐 Waktu beli yang historis paling murah: <b>${esc(lo)}</b> (terendah harian ${prof.usualLow.lowPct}% hari). Paling mahal: <b>${esc(hi)}</b> (${prof.usualHigh.highPct}% hari), cocok untuk jual.</li>`;
}

// ---------- Mode Ketat & manajemen risiko (disimpan di HP ini) ----------
let lastCtx = null;
const todayKey = () => new Date().toLocaleDateString('sv');
// Modal & risiko disimpan per pasar dengan mata uangnya sendiri: IDX rupiah, saham AS & kripto dolar.
const CUR = { IDX: 'IDR', US: 'USD', CRYPTO: 'USD' };
const CAPITAL_DEFAULT = { IDX: 10000000, US: 1000, CRYPTO: 1000 };
function riskStore() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem('jt_risk') || '{}') || {}; } catch { /* data rusak: mulai baru */ }
  if (!c.markets) {
    // Format lama: satu angka modal (rupiah) untuk semua pasar. Hanya berlaku untuk IDX.
    c = { strict: c.strict !== false, markets: c.capital ? { IDX: { capital: c.capital, riskPct: c.riskPct, limitPct: c.limitPct, lossToday: c.lossToday, lossDate: c.lossDate } } : {} };
  }
  return c;
}
function riskCfg(market) {
  const c = riskStore(), m = c.markets[market] || {};
  const today = m.lossDate === todayKey();
  return { strict: c.strict !== false, isDefault: !m.capital, capital: m.capital || CAPITAL_DEFAULT[market], riskPct: m.riskPct || 1, limitPct: m.limitPct || 3, lossToday: (today && m.lossToday) || 0 };
}
function saveRisk(market, v) {
  const c = riskStore();
  c.strict = v.strict;
  c.markets[market] = { capital: v.capital, riskPct: v.riskPct, limitPct: v.limitPct, lossToday: v.lossToday, lossDate: todayKey() };
  localStorage.setItem('jt_risk', JSON.stringify(c));
}
const lossLimitHit = (market) => { const c = riskCfg(market); return c.lossToday > 0 && c.lossToday >= (c.capital * c.limitPct) / 100; };
/** Uang dalam mata uang pasar: IDX "Rp10.000.000", AS & kripto "$1.000,00". */
const money = (v, market) => (CUR[market] === 'USD' ? '$' + Number(v).toLocaleString('id-ID', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }) : 'Rp' + Math.round(v).toLocaleString('id-ID'));

function riskPanel(market, status) {
  const c = riskCfg(market);
  const usd = CUR[market] === 'USD';
  return `<details class="card" id="riskpanel" style="padding:10px 12px"><summary><b>💼 Modal ${esc({ IDX: 'saham Indonesia', US: 'saham AS', CRYPTO: 'kripto' }[market])}: ${money(c.capital, market)}</b>${c.isDefault ? ' <span class="muted small">(contoh bawaan, ketuk untuk mengubah)</span>' : ''} · risiko ${fmt(c.riskPct, 2)}%/transaksi</summary>
    <p class="small">Modal, risiko, dan batas rugi disimpan terpisah untuk tiap pasar, dalam mata uang pasar itu. Jumlah ${market === 'IDX' ? 'lot' : market === 'US' ? 'lembar' : 'koin'} di kartu order dihitung dari angka ini.</p>
    <p class="small">${status.hold || c.strict ? '' : '<b>Pemeriksaan tambahan di perangkat ini dimatikan.</b> '}Mode Ketat dari server selalu berlaku. Pemeriksaan tambahan memeriksa lagi kekompakan faktor, tren harian, likuiditas, isu besar, dan hasil uji 60 hari di saham itu.</p>
    <div class="grid g2">
      <label class="small">Pemeriksaan tambahan<br><select id="rk_strict"><option value="1" ${c.strict ? 'selected' : ''}>Aktif (disarankan)</option><option value="0" ${c.strict ? '' : 'selected'}>Mati</option></select></label>
      <label class="small">Modal trading (${usd ? 'dolar AS, $' : 'rupiah, Rp'})<br><input id="rk_cap" type="number" inputmode="decimal" step="any" min="0" value="${c.capital}" placeholder="mis. ${CAPITAL_DEFAULT[market]}"></label>
      <label class="small">Risiko per transaksi (% modal)<br><select id="rk_risk">${[0.5, 1, 1.5, 2].map((v) => `<option ${v === c.riskPct ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="small">Batas rugi harian (% modal)<br><select id="rk_limit">${[1, 2, 3, 5].map((v) => `<option ${v === c.limitPct ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label class="small">Rugi yang sudah terjadi hari ini (${usd ? '$' : 'Rp'})<br><input id="rk_loss" type="number" inputmode="decimal" step="any" min="0" value="${c.lossToday || ''}" placeholder="0"></label>
    </div>
    <button id="rk_save" style="margin-top:8px">Simpan</button>
    ${lossLimitHit(market) ? `<p class="down"><b>⛔ Batas rugi harian tercapai (${money(c.lossToday, market)}). Berhenti trading hari ini.</b> Semua saran beli disembunyikan sampai besok.</p>` : ''}
  </details>`;
}
function bindRiskPanel(market, onChange) {
  const b = document.getElementById('rk_save');
  if (!b) return;
  b.onclick = () => {
    const v = (id) => document.getElementById(id).value;
    saveRisk(market, { strict: v('rk_strict') === '1', capital: Number(v('rk_cap')) || 0, riskPct: Number(v('rk_risk')), limitPct: Number(v('rk_limit')), lossToday: Number(v('rk_loss')) || 0 });
    onChange();
  };
}

/** Kalkulator posisi: jumlah lot/lembar/koin, uang yang dibutuhkan, dan rugi maksimal (termasuk biaya) dalam mata uang pasar. */
function sizeBox(entry, stop, target, market) {
  const c = riskCfg(market);
  const p = JT.positionSize(c.capital, entry, stop, market, c.riskPct);
  if (!p || !p.shares)
    return `<p class="small down" style="margin:8px 0 0">Modal ${money(c.capital, market)} dengan risiko ${fmt(c.riskPct, 2)}% belum cukup untuk ${market === 'IDX' ? '1 lot (100 lembar)' : market === 'US' ? '1 lembar' : 'jumlah minimal koin ini'}. Lewati transaksi ini.</p>`;
  const qty = market === 'IDX' ? `${fmt(p.lots, 0)} lot` : market === 'US' ? `${fmt(p.shares, 0)} lembar` : `${fmt(p.shares, 6)} koin`;
  const fee = JT.ROUND_TRIP_FEE_PCT[market];
  const win = p.shares * (target - entry) - (p.cost * fee) / 100;
  const cell = (l, v, cls = '', sub = '') => `<div><span class="muted small">${l}</span><b class="${cls}">${v}</b>${sub ? `<span class="small muted">${sub}</span>` : ''}</div>`;
  return `<div class="plan size">${cell('Jumlah beli', qty, '', market === 'IDX' ? fmt(p.shares, 0) + ' lembar' : '')}${cell('Uang dipakai', money(p.cost, market), '', fmt((p.cost / c.capital) * 100, 2) + '% modal')}${cell('Rugi maks. bila kena stop', money(p.maxLoss, market), 'down', fmt((p.maxLoss / c.capital) * 100, 2) + '% modal')}${cell('Untung bila kena target', money(win, market), 'up', 'setelah biaya')}</div>
    <p class="small muted" style="margin:4px 0 0">Dihitung dari modal ${money(c.capital, market)}${c.isDefault ? ' (contoh bawaan)' : ''}, risiko ${fmt(c.riskPct, 2)}%, dan biaya beli-jual ${fmt(fee, 2)}%.${market === 'CRYPTO' ? ' Uang dipakai ' + idrOf(p.cost) + '.' : ''}</p>`;
}
/** Peringatan ARB untuk saham IDX: stop di dekat batas auto reject bawah bisa tidak terisi. */
function arbLine(prevClose, stop, market) {
  if (market !== 'IDX' || !prevClose) return '';
  const a = JT.arbRisk(prevClose, stop, JT.idxTick, JT.exchangeLocal('IDX', Math.floor(Date.now() / 1000)).ymd);
  return a.level === 'aman' ? `<p class="small muted" style="margin:6px 0 0">${esc(a.text)}</p>` : `<p class="warn small" style="margin:8px 0 0">🔒 <b>Risiko terkunci ARB.</b> ${esc(a.text)}</p>`;
}
/** Nama & lama pegang rencana utama pasar ini (IDX/kripto swing, saham AS intraday). */
const isIntraday = (market) => JT.MAIN_PLAN[market] === 'day';
const planName = (market) => (isIntraday(market) ? 'intraday, maks. 1 hari bursa' : 'swing 1–5 ' + (market === 'CRYPTO' ? 'hari' : 'hari bursa'));

/** Batas waktu pegang: 5 hari bursa (kripto 5 hari kalender) setelah order terisi. */
function holdUntil(market, fromYmd, days = 5) {
  let d = fromYmd;
  for (let k = 1; k < days; k++) d = JT.nextTradingDay(market, d);
  return JT.dateLabel(d);
}

const evalCache = {};
/** Periksa satu saham terhadap Mode Ketat (dihitung di HP dari data 60 hari). profile: 'day' (rencana utama: swing, atau intraday untuk saham AS) atau 'hour' (±1 jam, sekunder). */
async function strictEval(symbol, market, profile = 'day') {
  const k = symbol + profile;
  if (evalCache[k] && Date.now() - evalCache[k].at < (profile === 'hour' ? 90000 : 4 * 60000)) return evalCache[k].v;
  const b = await getBars(symbol, profile === 'day' ? '15m' : '5m');
  const P = profile === 'day' && b.profile ? b.profile : JT.PROFILES[profile]; // jarak stop/target hasil setelan mesin
  const sig = JT.analyze(b.bars, b.daily, market, b.newsSentiment || 0, P, b.extra || undefined, b.weights || undefined);
  const w = b.weights || undefined;
  // Uji dengan data tertunda 15 menit + antrian beli 30 menit (seperti kondisi nyata data gratis).
  const dly = profile === 'day' ? { delayBars: 1, fillBars: 2, exitMode: P.exitMode || 'fixed' } : { delayBars: 3, fillBars: 6 };
  const bt = JT.backtest(b.bars, b.daily, market, P, undefined, { weights: w, ...dly });
  // Aturan Mode Ketat hasil setelan otomatis mesin (bila lolos uji di data baru), selain itu aturan standar.
  const rules = b.strict && b.strict.accepted && b.strict.rules ? b.strict.rules : JT.STRICT;
  const bs = JT.backtest(b.bars, b.daily, market, P, undefined, { weights: w, strict: rules, ...dly });
  const ivMin = profile === 'day' ? 15 : 5;
  const delayMin = dataDelay(market, b.bars.length ? b.bars[b.bars.length - 1].ts : null, ivMin);
  const perDay = (market === 'IDX' ? 24 : market === 'CRYPTO' ? 96 : 26) * (profile === 'day' ? 1 : 3);
  const risk = lastCtx && lastCtx.eventRisk ? lastCtx.eventRisk.level : null;
  const checks = sig ? JT.strictChecks(sig, market, JT.avgDailyValue(b.bars, perDay), { eventRisk: lastCtx && lastCtx.vix && lastCtx.vix.price > 30 ? 'tinggi' : risk, backtestPnlPct: bs.totalPnlPct, backtestTrades: bs.trades, liveRecord: b.liveRecord || null, regime: b.regime || null, marketTest: b.marketTest || null, dataDelayMin: delayMin, maxDelayMin: profile === 'day' ? 20 : 15 }, rules) : [];
  if (b.regimeSwitch && b.regimeSwitch.mode === 'WAIT') checks.push({ label: 'Pasar tidak dalam mode WAIT / CASH', ok: false, detail: b.regimeSwitch.why.join('; ') });
  const lastTs = b.bars.length ? b.bars[b.bars.length - 1].ts : null;
  const v = { sig, checks, pass: !!sig && JT.strictPass(checks), bt, bs, lastTs, market, profile: P, interval: profile === 'day' ? 15 : 5, tuned: rules !== JT.STRICT, tune: b.strict };
  evalCache[k] = { at: Date.now(), v };
  return v;
}

function strictBox(ev, short) {
  const bad = ev.checks.filter((c) => !c.ok);
  const head = ev.pass
    ? '<p class="up" style="margin:6px 0 0"><b>✅ Lolos Mode Ketat</b> (semua syarat terpenuhi)</p>'
    : `<p class="muted" style="margin:6px 0 0"><b>⏸️ TUNGGU</b>: ${bad.slice(0, short ? 2 : 9).map((c) => esc(c.label.toLowerCase()) + ' (' + esc(c.detail) + ')').join('; ')}${short && bad.length > 2 ? ` +${bad.length - 2} lagi` : ''}</p>`;
  const cmp = `<p class="small muted" style="margin:4px 0 0">Uji 60 hari dengan data tertunda 15 menit & antrian beli: biasa ${ev.bt.trades} transaksi, menang ${fmt(ev.bt.winRate, 2)}%, ${sgn(ev.bt.totalPnlPct)} · Mode Ketat ${ev.bs.trades} transaksi, menang ${fmt(ev.bs.winRate, 2)}%, ${sgn(ev.bs.totalPnlPct)}</p>`;
  const t = ev.tune && ev.tune.test;
  const tuneLine = t ? `<p class="small muted" style="margin:2px 0 0">⚙️ ${ev.tuned ? '<b>Aturan disetel otomatis oleh mesin</b>' : 'Aturan standar (setelan otomatis belum lebih baik)'}: uji di data baru, standar ${t.standard.trades} transaksi rata² ${t.standard.exp ?? '–'}% → setelan ${t.chosen.trades} transaksi rata² ${t.chosen.exp ?? '–'}% per transaksi.</p>` : '';
  return head + freshLine(ev) + cmp + tuneLine;
}

/** Kesegaran data: kapan bar terakhir & berapa menit terlambat dibanding jam HP (sesi live hari ini). */
function freshLine(ev) {
  if (!ev.lastTs) return '';
  const st = mStatus(ev.market);
  const lagMin = Math.max(0, Math.round((Date.now() / 1000 - ev.lastTs) / 60));
  const live = st.open
    ? lagMin <= 20
      ? `<span class="up">● data sesi live hari ini</span>, bar ${ev.interval} menit terakhir ${esc(devTime(ev.lastTs))} (terlambat ±${lagMin} menit${ev.market === 'IDX' ? '; data gratis BEI memang tertunda ±10–15 menit' : ''})`
      : `<span class="down">● data terlambat ${lagMin} menit</span> (bar terakhir ${esc(devTime(ev.lastTs))}); jangan masuk sebelum data segar`
    : `bursa ${esc(PHASE_TEXT[st.phase] || st.phase)}; memakai sesi terakhir (bar terakhir ${esc(devTime(ev.lastTs))}), diperbarui otomatis saat bursa buka`;
  return `<p class="small muted" style="margin:4px 0 0">${live}</p>`;
}

/** Cara masuk yang aman dengan data tertunda: antrian beli (limit) berbatas waktu + harga batal. */
/** Cara keluar hasil setelan mesin (ambil untung sebagian / trailing stop). */
function exitLine(profile, entry, stop, market) {
  const mode = profile && profile.exitMode;
  if (!mode || mode === 'fixed') return '';
  const r = entry - stop;
  return mode === 'partial'
    ? `<li>💰 <b>Ambil untung 50% di ${fmt(JT.roundPrice(entry + r, market, 'down'))}</b>, lalu pindahkan stop-loss sisa posisi ke harga beli ${fmt(entry)} (hasil setelan mesin: terbukti lebih baik di data uji).</li>`
    : `<li>📈 <b>Trailing stop</b>: setelah harga naik ke ${fmt(JT.roundPrice(entry + r, market, 'down'))}, naikkan stop-loss mengikuti harga tertinggi dikurangi ${fmt(r)} (hasil setelan mesin).</li>`;
}

function orderLine(market, entry, target, windowMin = 30) {
  const st = mStatus(market);
  const cancel = JT.roundPrice(JT.cancelAbove({ action: 'BUY', entry, target }), market, 'up');
  const from = st.open ? Math.floor(Date.now() / 1000) : st.nextOpenTs;
  const until = tsAfter(market, windowMin / 60, from);
  return `<li>📝 <b>Pasang antrian beli (limit) di ${fmt(entry)} atau lebih rendah</b>, berlaku ${st.open ? 'sekarang' : 'mulai bursa buka ' + esc(devTime(from))} sampai <b>${esc(devTime(until))}</b>. <b>Batal jika harga sudah di atas ${fmt(cancel)}</b> atau antrian belum terisi sampai jam itu. Jangan beli di harga pasar (jangan kejar harga).</li>`;
}

/** Penutupan sesi sebelum sesi yang sedang/akan berjalan, dasar batas ARB. */
function prevCloseOf(d) {
  const st = mStatus(d.market), list = d.daily.filter((b) => !st.open || JT.exchangeLocal(d.market, b.ts).ymd < st.today);
  return list.length ? list[list.length - 1].close : null;
}
async function renderStrictCard(d) {
  const el = document.getElementById('strict');
  if (!el) return;
  try {
    if (!lastCtx) lastCtx = (await api('/context').catch(() => null))?.context || null;
    const parts = [];
    for (const [p, label] of [['day', `Rencana ${planName(d.market)} (utama)`], ['hour', 'Peluang ±1 jam (sekunder)']]) {
      const ev = await strictEval(d.symbol, d.market, p);
      const s = ev.sig;
      parts.push(`<h3 style="margin:12px 0 4px">${label}</h3>${strictBox(ev)}
        ${ev.pass && s ? `<ul class="reasons small" style="margin:6px 0 0"><li>Beli ${fmt(s.entry)} · target <span class="up">${fmt(s.target)}</span> · stop <span class="down">${fmt(s.stopLoss)}</span></li>${orderLine(d.market, s.entry, s.target)}${exitLine(p === 'day' ? ev.profile : null, s.entry, s.stopLoss, d.market)}</ul>${sizeBox(s.entry, s.stopLoss, s.target, d.market)}${arbLine(prevCloseOf(d), s.stopLoss, d.market)}` : ''}
        <details><summary class="small">Semua syarat (${ev.checks.filter((c) => c.ok).length}/${ev.checks.length} terpenuhi)</summary><ul class="reasons small">${ev.checks.map((c) => `<li>${c.ok ? '✅' : '❌'} ${esc(c.label)}: ${esc(c.detail)}</li>`).join('')}</ul></details>`);
    }
    el.innerHTML = `<h2>🛡️ Mode Ketat</h2>${lossLimitHit(d.market) ? '<p class="down"><b>⛔ Batas rugi harian tercapai. Berhenti trading hari ini.</b></p>' : ''}${parts.join('')}
      <p class="warn small">Mode Ketat mengurangi jumlah transaksi dan kerugian, tetapi tetap bisa kalah. Tidak ada cara menang 100%. Risiko per transaksi maks. 1–2% modal.</p>`;
  } catch (e) {
    el.innerHTML = `<h2>🛡️ Mode Ketat</h2><p class="muted">${esc(e.message)}</p>`;
  }
}

let planSeq = 0;
let planTimer = null;
// ===== Kesimpulan "Layak trading hari ini" =====
const VERDICT = { LAYAK: ['✅', 'up', 'Layak'], PANTAU: ['👀', '', 'Pantau'], HINDARI: ['⛔', 'down', 'Hindari'] };
let todayTimer = 0, todaySel = null;
const todayCache = {};
/** Penilaian "Layak" dipakai bersama oleh tabel, kartu Layak, dan Rencana beli (satu permintaan ke server). */
function loadToday(market, maxAgeMs = 20000) {
  const c = todayCache[market];
  if (c && Date.now() - c.at < maxAgeMs) return c.p;
  const p = api('/today?market=' + market).then((t) => { t.items.forEach((x) => (todayVerdict[x.symbol] = x.verdict)); return t; });
  todayCache[market] = { at: Date.now(), p };
  p.catch(() => delete todayCache[market]);
  return p;
}
async function renderToday(market) {
  const el = document.getElementById('today');
  if (!el) return;
  const openSyms = new Set([...el.querySelectorAll('details[open][data-ts]')].map((d) => d.dataset.ts));
  const openPantau = !!el.querySelector('details[data-pantau][open]');
  let t;
  try { t = await loadToday(market); } catch { el.innerHTML = ''; return; }
  const st = mStatus(market);
  const c = t.context || {};
  const er = c.eventRisk;
  const idx = market === 'IDX' ? (c.ihsg ? `IHSG ${sgn(c.ihsg.changePct)}` : '') : market === 'CRYPTO' ? (c.btc ? `Bitcoin 24 jam ${sgn(c.btc.changePct)}${c.btc.up === false ? ' (tren turun)' : c.btc.up ? ' (tren naik)' : ''}` : '') : (c.spx ? `S&P 500 ${sgn(c.spx.lastDayPct)}` : '');
  const cnt = { LAYAK: 0, PANTAU: 0, HINDARI: 0 };
  t.items.forEach((x) => cnt[x.verdict]++);
  const card = (x) => {
    const v = VERDICT[x.verdict];
    return `<details class="card" style="margin:0" data-ts="${esc(x.symbol)}"><summary><b>${v[0]} ${esc(sy(x.symbol))}</b> <span class="badge ${x.verdict === 'LAYAK' ? 'BUY' : x.verdict === 'HINDARI' ? 'SELL' : 'HOLD'}">${v[2]}</span> <span class="muted small">nilai <b data-k="td|${esc(x.symbol)}" data-v="${x.points}">${x.points}</b> · <span data-k="tdp|${esc(x.symbol)}" data-v="${x.price}">${fmt(x.price)}</span>${x.symbol.endsWith('-USD') ? ' (' + idrOf(x.price) + ')' : ''}</span>${todayReason(x) ? `<div class="small ${x.verdict === 'LAYAK' ? 'up' : 'muted'}">${x.verdict === 'LAYAK' ? '✔' : 'Alasan:'} ${esc(todayReason(x))}</div>` : ''}${x.patterns.length ? `<div class="small muted">🕯️ ${esc(x.patterns.join(', '))}</div>` : ''}</summary>
      ${x.blockers.length ? `<p class="small down" style="margin:6px 0">${x.blockers.map((b) => '⛔ ' + esc(b)).join('<br>')}</p>` : ''}
      <ul class="reasons small">${x.pros.map((p) => `<li class="up">✔ ${esc(p)}</li>`).join('')}${x.cons.map((p) => `<li class="down">✘ ${esc(p)}</li>`).join('')}</ul>
      ${x.verdict === 'LAYAK' && x.action === 'BUY' && x.entry ? `<p class="small" style="margin:4px 0">Entry ${fmt(x.entry)} · target <span class="up">${fmt(x.target)}</span> · stop <span class="down">${fmt(x.stop_loss)}</span></p>` : ''}
      <a class="small" href="#/stock/${encodeURIComponent(x.symbol)}">Analisa lengkap →</a></details>`;
  };
  const top = t.items.filter((x) => x.verdict === 'LAYAK');
  const watch = t.items.filter((x) => x.verdict === 'PANTAU').slice(0, 6);
  el.innerHTML = `<div class="card" style="border:1px solid var(--accent, #3b82f6)">
    <h2 style="margin-top:0">📋 Layak trading ${st.open ? 'hari ini (live)' : esc(JT.dateLabel(st.open ? st.today : st.nextSession))}</h2>
    <p class="small muted" style="margin-top:0">Kesimpulan dari semua parameter mesin per saham: sinyal & kekompakan faktor, candlestick harian, tren, RSI, aliran dana, asing, kondisi pasar 20 tahun, isu berita lokal & global, uji 60 hari (dengan tunda data), rekam jejak live, dan hasil sinyal JTRADING di jam & hari yang sama.</p>
    <p class="small" style="margin:4px 0">${idx ? esc(idx) + ' · ' : ''}${c.vix ? 'VIX ' + fmt(c.vix.price) + ' · ' : ''}Isu berita: <b class="${er && er.level === 'tinggi' ? 'down' : ''}">${esc(er ? er.level : '–')}</b>${er && er.topics && er.topics.length ? ' (' + esc(er.topics.join(', ')) + ')' : ''}
      · ${esc(t.slot.label)}: ${t.slot.n ? `menang ${t.slot.winRate}% dari ${t.slot.n}` : 'belum ada riwayat'} · ${esc(t.weekday.label)}: ${t.weekday.n ? `menang ${t.weekday.winRate}% dari ${t.weekday.n}` : 'belum ada riwayat'}</p>
    <div class="grid g4" style="margin:8px 0"><div class="stat click" data-tv="LAYAK"><span class="muted small">✅ Layak ›</span><b class="up" data-k="tdc|${market}|L" data-v="${cnt.LAYAK}">${cnt.LAYAK}</b></div><div class="stat click" data-tv="PANTAU"><span class="muted small">👀 Pantau ›</span><b data-k="tdc|${market}|P" data-v="${cnt.PANTAU}">${cnt.PANTAU}</b></div><div class="stat click" data-tv="HINDARI"><span class="muted small">⛔ Hindari ›</span><b class="down" data-k="tdc|${market}|H" data-v="${cnt.HINDARI}">${cnt.HINDARI}</b></div><div class="stat click" data-tv="ALL"><span class="muted small">Dinilai ›</span><b>${t.items.length}</b></div></div>
    <div id="todaylist"></div>
    ${top.length ? `<div class="grid g2">${top.map(card).join('')}</div>` : '<p class="muted">⏸️ <b>Belum ada saham yang layak</b> menurut semua parameter. Tidak membeli juga keputusan yang baik.</p>'}
    ${watch.length ? `<details style="margin-top:8px" data-pantau><summary class="small">👀 Pantau (${cnt.PANTAU})</summary><div class="grid g2" style="margin-top:8px">${watch.map(card).join('')}</div></details>` : ''}
    <p class="warn small" style="margin-bottom:0">"Layak" bukan jaminan untung. Sejauh ini sinyal live belum terbukti menang (lihat Akurasi). Tetap pakai stop-loss dan risiko maks. 1–2% modal per transaksi.</p>
  </div>`;
  // Ketuk kartu ringkasan: tampilkan daftar sesuai pilihan langsung di bawahnya.
  const VLBL = { LAYAK: '✅ Layak', PANTAU: '👀 Pantau', HINDARI: '⛔ Hindari', ALL: 'Semua yang dinilai' };
  const showList = (b, scroll) => {
    const v = b.dataset.tv, box = el.querySelector('#todaylist');
    todaySel = v;
    const list = t.items.filter((x) => v === 'ALL' || x.verdict === v);
    el.querySelectorAll('[data-tv]').forEach((o) => o.classList.toggle('sel', o === b));
    box.innerHTML = `<div class="card" style="margin:0 0 8px"><h3 style="margin-top:0">${VLBL[v]} (${list.length})</h3>${list.length ? `<div class="grid g2">${list.map(card).join('')}</div>` : '<p class="muted small">Tidak ada untuk pilihan ini saat ini.</p>'}</div>`;
    if (scroll) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  el.querySelectorAll('[data-tv]').forEach((b) => (b.onclick = () => showList(b, true)));
  if (todaySel) { const b = el.querySelector(`[data-tv="${todaySel}"]`); if (b) showList(b, false); }
  if (openPantau) { const d = el.querySelector('details[data-pantau]'); if (d) d.open = true; }
  el.querySelectorAll('details[data-ts]').forEach((d) => { if (openSyms.has(d.dataset.ts)) d.open = true; });
  applyFlash(el);
  if (market === 'CRYPTO') cryptoWords(el, true);
  // Live: penilaian diperbarui otomatis tanpa muat ulang (60 detik saham, 30 detik kripto).
  clearTimeout(todayTimer);
  todayTimer = setTimeout(() => { if (document.getElementById('today') && currentMarket === market) { if (document.hidden) todayTimer = setTimeout(() => renderToday(market), 5000); else renderToday(market); } }, market === 'CRYPTO' ? 30000 : 60000);
}

/** Alasan sebuah sinyal beli tidak dijadikan kartu BELI. */
function holdReasons(r, t) {
  const out = (r.gate && r.gate.wanted ? r.gate.blocks : []).map((b) => b.text);
  if (r.action === 'BUY' && t) {
    if (t.verdict !== 'LAYAK') out.push(...(t.blockers.length ? t.blockers : t.cons.slice(0, 2)), 'belum berstatus Layak');
  } else if (r.action === 'BUY') out.push('penilaian Layak belum tersedia');
  return [...new Set(out)];
}
const planKey = (d) => d.items.filter((r) => shownAction(r) === 'BUY').map((r) => r.symbol + r.entry + r.target + r.stop_loss).join('|');
let planShown = '';
async function renderBuyPlan(d) {
  const el = document.getElementById('plan');
  if (!el) return;
  const seq = ++planSeq;
  planShown = planKey(d);
  const M = d.market;
  const st = mStatus(M);
  const target = st.open ? st.today : st.nextSession;
  const today = await loadToday(M).catch(() => null);
  if (seq !== planSeq || !document.getElementById('plan')) return;
  const tm = new Map(((today && today.items) || []).map((x) => [x.symbol, x]));
  const status = strictStatus(M, d.marketTest, d.regime);
  const rc = riskCfg(M);
  const wait = !!(d.regime && d.regime.mode === 'WAIT');
  const strictOn = (rc.strict || wait) && has('backtest');
  const stopDay = lossLimitHit(M);
  const complete = (r) => r.action === 'BUY' && r.entry && r.target && r.stop_loss;
  // Kartu BELI hanya untuk sinyal yang lolos gerbang server, skor minimal, dan berstatus Layak.
  const pass = (r) => complete(r) && r.score >= JT.MIN_BUY_SCORE && !wait && !status.hold && !(r.gate && r.gate.blocks.length) && tm.get(r.symbol)?.verdict === 'LAYAK';
  const cands = stopDay ? [] : d.items.filter(pass).sort((a, b) => b.score - a.score).slice(0, strictOn ? 8 : 4);
  const watch = d.items.filter((r) => (r.action === 'BUY' || (r.gate && r.gate.wanted)) && !cands.includes(r)).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const watchLi = (r, why) => `<li><a href="#/stock/${encodeURIComponent(r.symbol)}"><b>${esc(sy(r.symbol))}</b></a> <span class="badge HOLD">PANTAU</span> ${why.some((w) => /^skor /i.test(w)) ? "" : `skor ${fmt(r.score, 0)}: `}${esc(why.join('; ') || 'belum lolos semua syarat')}</li>`;
  const pctOf = (v, base) => sgn(((v - base) / base) * 100);
  const fee = JT.ROUND_TRIP_FEE_PCT[M];
  const day = M === 'CRYPTO' ? 'hari' : 'hari bursa';
  const liveBox = status.hold
    ? ''
    : st.open
      ? '<div id="liveplan"><p class="muted small">Mencari peluang 1–2 jam…</p></div>'
      : `<p class="small muted">⚡ Peluang 1–2 jam (sekunder) muncul di sini setelah bursa buka, ${esc(devTime(st.nextOpenTs, true))}.</p>`;
  const empty = `<p class="muted" id="planempty" ${cands.length ? 'style="display:none"' : ''}>⏸️ <b>TUNGGU.</b> Tidak ada saham yang lolos semua syarat untuk ${st.open ? 'sesi ini' : 'sesi berikutnya'}. Tidak membeli juga keputusan yang baik.</p>`;
  el.innerHTML = `<div class="card" style="border:1px solid var(--accent, #3b82f6)">
    <h2 style="margin-top:0">🛒 Rencana beli ${st.open ? 'hari ini' : 'untuk ' + esc(JT.dateLabel(target))}</h2>
    <p class="small ${status.hold ? 'warn' : ''}" style="margin:0 0 10px">${status.html}</p>
    ${stopDay ? '<p class="down"><b>⛔ Batas rugi harian tercapai. Berhenti trading hari ini.</b> Saran beli disembunyikan sampai besok.</p>' : `${cands.length ? '<p class="muted small" id="planload">Memeriksa syarat…</p>' : ''}<div class="grid gplan" id="plancards"></div>${empty}`}
    <details id="planwatch" ${watch.length ? '' : 'style="display:none"'}><summary class="small">👀 Pantau / tidak dieksekusi (<span id="planwatchn">${watch.length}</span>)</summary><ul class="reasons small" id="planwatchlist">${watch.map((r) => watchLi(r, holdReasons(r, tm.get(r.symbol)))).join('')}</ul></details>
    ${stopDay ? '' : liveBox}
    <p class="warn small" style="margin:10px 0 0">Tidak ada analisa yang menang 100%. Pasang stop-loss dan batasi risiko per transaksi maks. 1–2% modal.</p>
  </div>${riskPanel(M, status)}`;
  bindRiskPanel(M, () => viewDashboard());
  const box = document.getElementById('plancards');
  let shown = 0;
  const reject = (r, why) => {
    document.getElementById('planwatchlist').insertAdjacentHTML('beforeend', watchLi(r, why));
    const n = document.getElementById('planwatchn');
    n.textContent = Number(n.textContent) + 1;
    document.getElementById('planwatch').style.display = '';
  };
  for (const r of cands) {
    if (seq !== planSeq || !document.getElementById('plancards')) return;
    let ev = null;
    if (strictOn) {
      // Pemeriksaan tambahan di perangkat; yang tidak lolos pindah ke Pantau, bukan kartu BELI.
      try { ev = await strictEval(r.symbol, M, 'day'); } catch { ev = null; }
      if (seq !== planSeq || !document.getElementById('plancards')) return;
      if (!ev || !ev.pass) { reject(r, ev ? ev.checks.filter((c) => !c.ok).map((c) => `${c.label.toLowerCase()} (${c.detail})`) : ['data tidak lengkap']); continue; }
      if (shown >= 4) { reject(r, ['lolos, tetapi sudah ada 4 rencana dengan skor lebih tinggi']); continue; }
    }
    shown++;
    const card = document.createElement('div');
    card.className = 'card order';
    const netGain = ((r.target - r.entry) / r.entry) * 100 - fee, netLoss = ((r.stop_loss - r.entry) / r.entry) * 100 - fee;
    const half = JT.roundPrice(r.entry + (r.entry - r.stop_loss), M, 'up');
    let extra = '', zone = fmt(r.entry);
    try {
      const b5 = await getBars(r.symbol, '5m');
      const nd = JT.projectNextDay(b5.daily, M);
      const lo = nd ? JT.roundPrice(Math.max(r.entry - (r.entry - r.stop_loss) / 2, Math.min(nd.expLow, r.entry)), M, 'up') : r.entry;
      if (lo < r.entry) zone = `${fmt(lo)} – ${fmt(r.entry)}`;
      const bt = ev && ev.bs;
      extra = `${timingLine(M, JT.intradayProfile(b5.bars, M))}
        ${nd ? `<li>Peluang ditutup naik ${esc(JT.dateLabel(target).split(',')[0])}: ${nd.probUp ?? '–'}% <span class="muted">(uji arah: benar ${nd.test.hitRate ?? '–'}% vs dasar ${nd.test.baseUpRate}%)</span></li>` : ''}
        ${bt ? `<li>Uji 60 hari di ${esc(sy(r.symbol))} (data tertunda, setelah biaya): menang ${fmt(bt.winRate, 2)}% dari ${bt.trades} transaksi, total ${sgn(bt.totalPnlPct)}</li>` : ''}
        ${ev ? `<li>${freshLine(ev).replace(/<\/?p[^>]*>/g, '')}</li>` : ''}`;
    } catch (e) { extra = `<li class="muted">Detail tambahan gagal dihitung: ${esc(e.message)}</li>`; }
    if (seq !== planSeq || !document.getElementById('plancards')) return;
    card.innerHTML = `<div class="ohead"><b>${esc(sy(r.symbol))}</b><span class="badge BUY">BELI · skor ${fmt(r.score, 0)}</span></div>
      <div class="muted small">${[r.name, planName(M), r.confidence ? 'keyakinan ' + r.confidence : ''].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="plan" style="margin-top:8px"><div><span class="muted small">Area beli</span><b>${zone}</b></div>
        <div><span class="muted small">Target</span><b class="up">${fmt(r.target)}</b><span class="small up">${pctOf(r.target, r.entry)}</span></div>
        <div><span class="muted small">Stop-loss</span><b class="down">${fmt(r.stop_loss)}</b><span class="small down">${pctOf(r.stop_loss, r.entry)}</span></div></div>
      <p class="small" style="margin:6px 0 0">Bersih setelah biaya: <span class="up">${sgn(netGain)}</span> bila kena target, <span class="down">${sgn(netLoss)}</span> bila kena stop (rasio ${fmt(JT.netRewardRisk(r.entry, r.stop_loss, r.target, fee), 2)} : 1).</p>
      ${sizeBox(r.entry, r.stop_loss, r.target, M)}
      ${arbLine(r.arb_base, r.stop_loss, M)}
      <h3>Aturan order</h3><ul class="reasons small">
        ${orderLine(M, r.entry, r.target)}
        <li>🛑 Pasang <b>stop-loss ${fmt(r.stop_loss)}</b> segera setelah order terisi. Jangan digeser turun dan jangan menambah posisi saat rugi.</li>
        <li>🎯 Pasang jual di <b>${fmt(r.target)}</b>. Bila harga sudah menyentuh ${fmt(half)} (untung sebesar 1× risiko), stop boleh dinaikkan ke harga beli. Ini pengaman pilihan, belum terbukti menambah hasil.</li>
        <li>⏳ Bila target dan stop belum kena, tutup posisi paling lambat ${isIntraday(M) ? '<b>1 hari bursa setelah order terisi</b> (jam yang sama di sesi berikutnya)' : `<b>${esc(holdUntil(M, target))}</b> (5 ${day})`}.</li></ul>
      <details><summary class="small">Rincian tambahan</summary><ul class="reasons small">${extra}</ul></details>
      <p class="small" style="margin:8px 0 0"><a href="#/stock/${encodeURIComponent(r.symbol)}">Lihat analisa lengkap →</a></p>`;
    box.appendChild(card);
  }
  const load = document.getElementById('planload');
  if (load) load.remove();
  if (!shown && document.getElementById('planempty')) document.getElementById('planempty').style.display = '';
  if (M === 'CRYPTO') cryptoWords(el, true);
  clearTimeout(planTimer);
  if (stopDay) return;
  if (st.open) {
    if (status.hold) return;
    renderLivePlan(M);
    planTimer = setInterval(() => (document.getElementById('liveplan') ? renderLivePlan(M) : clearInterval(planTimer)), 120000);
  } else {
    // Muat ulang otomatis 5 menit setelah bursa buka, bila dashboard masih terbuka.
    const wait = (st.nextOpenTs + 300) * 1000 - Date.now();
    if (wait > 0 && wait < 4 * 86400000) planTimer = setTimeout(() => document.getElementById('plan') && viewDashboard(), wait);
  }
}

async function renderLivePlan(market) {
  const el = document.getElementById('liveplan');
  if (!el) return;
  try {
    const r = await api('/scanner?market=' + market);
    const rc = riskCfg(market);
    if (rc.strict && has('backtest')) {
      // Mode Ketat: momentum saja tidak cukup. Periksa saham yang dipantau dengan profil ±1 jam (bar 5 menit).
      const cand = r.up.filter((x) => x.mom30 > 0 && x.tracked).slice(0, 5);
      const ok = [], no = [];
      for (const x of cand) {
        try {
          const ev = await strictEval(x.symbol, market, 'hour');
          (ev.pass ? ok : no).push({ x, ev });
        } catch { /* lewati */ }
        if (!document.getElementById('liveplan')) return;
      }
      el.innerHTML = `<h2>⚡ Peluang 1–2 jam (sekunder, live ${esc(devTime(r.generatedAt))}) <span class="pill">🛡️ Mode Ketat</span></h2>${
        ok.length
          ? ok.map(({ x, ev }) => `<div class="card click" style="margin:6px 0" onclick="location.hash='#/stock/${encodeURIComponent(x.symbol)}'"><b>${esc(sy(x.symbol))}</b> beli ${fmt(ev.sig.entry)} · target <span class="up">${fmt(ev.sig.target)}</span> · stop <span class="down">${fmt(ev.sig.stopLoss)}</span>${strictBox(ev, true)}<ul class="reasons small">${orderLine(market, ev.sig.entry, ev.sig.target)}</ul>${sizeBox(ev.sig.entry, ev.sig.stopLoss, ev.sig.target, market)}</div>`).join('')
          : `<p class="muted">⏸️ <b>TUNGGU.</b> ${cand.length ? `${cand.length} saham sedang naik, tetapi belum ada yang lolos semua syarat Mode Ketat untuk ±1 jam.` : 'Belum ada saham yang naik kuat saat ini.'} Diperiksa ulang tiap 2 menit.</p>`
      }${no.length ? `<details><summary class="small">Naik tapi tidak lolos (${no.length})</summary><ul class="reasons small">${no.map(({ x, ev }) => `<li><b>${esc(sy(x.symbol))}</b> ${sgn(x.mom30)}: ${esc(ev.checks.filter((c) => !c.ok).map((c) => c.label.toLowerCase()).join(', '))}</li>`).join('')}</ul></details>` : ''}`;
      return;
    }
    const rows = r.up.filter((x) => x.mom30 > 0).slice(0, 5);
    el.innerHTML = `<h2>⚡ Peluang 1–2 jam (sekunder, live ${esc(devTime(r.generatedAt))})</h2>${
      rows.length
        ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Harga</th><th>30 mnt</th><th>Target ±1 jam</th><th>Stop</th></tr></thead><tbody>${rows
            .map(
              (x) => `<tr ${x.tracked ? `class="click" onclick="location.hash='#/stock/${encodeURIComponent(x.symbol)}'"` : ''}><td><b>${esc(sy(x.symbol))}</b>${x.tracked ? ' →' : ''}</td><td>${fmt(x.price)}</td><td class="up">${sgn(x.mom30)}</td>
              <td class="up">${fmt(x.upTo)}</td><td class="down">${fmt(x.downTo)}</td></tr>`,
            )
            .join('')}</tbody></table></div>
          <p class="small muted">Saham yang sedang naik kuat. Target & stop = gerak wajar 1 jam (±1 deviasi standar), jadi untung:rugi ±1:1 sebelum biaya. Momentum sering berbalik; masuk hanya jika harga masih di atas harga beli Anda 5–10 menit kemudian.</p>`
        : '<p class="muted">Belum ada saham yang naik kuat saat ini.</p>'
    }`;
  } catch (e) {
    el.innerHTML = `<p class="muted small">Peluang live gagal dimuat: ${esc(e.message)}</p>`;
  }
}

function contextStrip(cx) {
  const c = cx && cx.context;
  if (!c) return '';
  const chg = (v) => (v === null || v === undefined ? '' : `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${fmt(v, 2)}%</span>`);
  const item = (label, val, ch) => `<span class="pill">${label}: <b>${fmt(val)}</b> ${chg(ch)}</span>`;
  return `<div class="card" style="padding:10px 12px"><div class="pill-row">
    ${c.ihsg ? item('IHSG', c.ihsg.price, c.ihsg.changePct) : ''}
    ${c.spx ? item('S&P 500', c.spx.price, c.spx.lastDayPct) : ''}
    ${c.usdidr ? item('USD/IDR', c.usdidr.price, c.usdidr.changePct) : ''}
    ${c.vix ? item('VIX', c.vix.price) : ''}
    <span class="pill">Sentimen makro ID: ${fmt(c.macroId)}</span><span class="pill">Global: ${fmt(c.macroGlobal)}</span>
  </div>${eventRiskBox(c)}<p class="muted small" style="margin:6px 0 0">Konteks pasar ini ikut dihitung dalam skor setiap saham. Update ${timeStr(c.updatedAt)}.</p></div>`;
}

const RISK_ICON = { rendah: '🟢', sedang: '🟠', tinggi: '🔴' };
function eventRiskBox(c) {
  const er = c.eventRisk;
  const vixPanic = c.vix && c.vix.price > 30;
  if (!er && !vixPanic) return '';
  const lvl = vixPanic && (!er || er.level !== 'tinggi') ? 'tinggi' : er.level;
  const why = [er && er.topics.length ? 'berita: ' + er.topics.slice(0, 4).join(', ') : '', vixPanic ? `VIX ${fmt(c.vix.price)} (panik global)` : ''].filter(Boolean).join(' · ');
  const advice = lvl === 'tinggi'
    ? 'JTRADING memakai pola "masa krisis" dari riwayat 20 tahun: sinyal lebih hati-hati. Perkecil modal per transaksi, stop-loss wajib.'
    : lvl === 'sedang' ? 'Ada isu yang bisa menggoyang pasar. Sinyal beli dikurangi sedikit skornya.' : 'Tidak ada isu besar (krisis, demo, perang, pemilu) di berita 24 jam terakhir.';
  return `<p class="small" style="margin:8px 0 0">${RISK_ICON[lvl]} <b>Risiko peristiwa: ${lvl}</b>${why ? ' (' + esc(why) + ')' : ''}. ${advice}</p>${
    er && er.headlines.length && lvl !== 'rendah' ? `<details><summary class="small">Judul berita pemicu</summary><ul class="small">${er.headlines.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></details>` : ''}`;
}

function flowClass(f) {
  return f && f.startsWith('Akumulasi') ? 'up' : f && f.startsWith('Distribusi') ? 'down' : 'muted';
}

function labelAction(a, market) {
  if (a === 'BUY') return 'BELI';
  if (a === 'SELL') return market === 'US' ? 'JUAL' : 'JUAL/HINDARI';
  return 'TUNGGU';
}

async function viewNoLicense() {
  return viewSubscription(true);
  const plans = await api('/plans');
  const status = me.user.status === 'pending' ? 'Akun Anda menunggu aktivasi headadmin.' : 'Lisensi Anda belum aktif atau sudah habis.';
  $app.innerHTML = `<div class="card"><h1>Halo, ${esc(me.user.name)}</h1><p>${status} Pilih paket di bawah, lalu hubungi headadmin untuk pembayaran dan aktivasi.</p></div>
    <div class="grid g3">${plans
      .map(
        (p) => `<div class="card"><h2>${esc(p.name)}</h2><p><b style="font-size:22px">${rupiah(p.price_idr)}</b> <span class="muted">/ ${p.duration_days} hari</span></p>
        <ul>${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>`,
      )
      .join('')}</div>`;
}

// ===== Kontak WA headadmin, langganan & pembelian lisensi =====
let contactInfo = null;
async function getContact() {
  if (!contactInfo) contactInfo = await api('/public/contact').catch(() => ({ wa: '', payInfo: '', qris: false }));
  return contactInfo;
}
function waLink(text) {
  return contactInfo && contactInfo.wa ? `https://wa.me/${contactInfo.wa}?text=${encodeURIComponent(text)}` : null;
}
async function renderContactFab() {
  const c = await getContact();
  let fab = document.getElementById('wafab');
  if (!c.wa || isAdmin()) { if (fab) fab.remove(); return; }
  if (!fab) { fab = document.createElement('a'); fab.id = 'wafab'; fab.className = 'wafab'; fab.target = '_blank'; fab.rel = 'noopener'; document.body.appendChild(fab); }
  fab.href = waLink(me ? `Halo admin JTRADING, saya ${me.user.name || ''} (${me.user.email}). Saya ingin bertanya.` : 'Halo admin JTRADING, saya ingin tahu cara daftar dan berlangganan.');
  fab.innerHTML = '💬 <span>Chat WA admin</span>';
  // Pengingat perpanjangan lisensi (≤5 hari lagi).
  const old = document.getElementById('renewbar');
  if (old) old.remove();
  if (me && !isAdmin() && me.license && me.license.expires_at) {
    const d = Math.ceil((Date.parse((me.license.until || me.license.expires_at).replace(' ', 'T') + 'Z') - Date.now()) / 86400000);
    if (d <= 5) {
      const bar = document.createElement('div');
      bar.id = 'renewbar'; bar.className = 'warn small'; bar.style.margin = '8px 16px 0';
      bar.innerHTML = `⏳ Lisensi ${esc(me.license.plan || '')} habis ${d <= 0 ? 'hari ini' : 'dalam ' + d + ' hari'}. <a href="#/langganan"><b>Perpanjang sekarang</b></a> agar akses tidak terputus.`;
      $app.parentNode.insertBefore(bar, $app);
    }
  }
}

const ORDER_LABEL = { menunggu_bayar: ['⏳ Menunggu pembayaran', ''], menunggu_cek: ['🔎 Sedang dicek admin', ''], disetujui: ['✅ Disetujui, lisensi aktif', 'up'], ditolak: ['❌ Ditolak', 'down'], batal: ['Dibatalkan', 'muted'] };
async function viewSubscription(noLicense) {
  const [plans, mine, c] = await Promise.all([api('/plans'), api('/orders'), getContact()]);
  const L = me.license;
  const until = L ? L.until || L.expires_at : null;
  const left = until ? Math.ceil((Date.parse(until.replace(' ', 'T') + 'Z') - Date.now()) / 86400000) : null;
  const status = noLicense === true ? (me.user.status === 'pending' ? 'Akun Anda belum aktif.' : 'Lisensi Anda belum aktif atau sudah habis.') : '';
  const pending = mine.orders.filter((o) => ['menunggu_bayar', 'menunggu_cek', 'ditolak'].includes(o.status));
  $app.innerHTML = `<h1>💳 Langganan JTRADING</h1>
    <div class="card"><p style="margin:0">${status ? '<b>' + esc(status) + '</b> ' : ''}${L ? `Paket aktif: <b>${esc(L.plan || '')}</b>, berlaku sampai <b>${esc(new Date(until.replace(' ', 'T') + 'Z').toLocaleDateString('id-ID', { dateStyle: 'long' }))}</b> (${left} hari lagi).` : 'Belum ada paket aktif.'}</p>
    <p class="small muted" style="margin-bottom:0">Cara beli: 1) pilih paket, 2) transfer sesuai nominal (termasuk 3 digit kode unik), 3) kirim foto bukti, 4) admin mengecek lalu lisensi aktif otomatis. Perpanjangan ditambahkan setelah masa aktif sekarang, jadi tidak ada hari yang hangus.</p></div>
    ${pending.map((o) => orderCard(o, c)).join('')}
    <div class="grid g3">${plans.map((p) => `<div class="card plan-card"><h2>${esc(p.name)}</h2><p><b style="font-size:24px">${rupiah(p.price_idr)}</b> <span class="muted">/ ${p.duration_days} hari</span></p>
      <ul class="small">${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      <button style="width:100%" data-buy="${p.id}">${L ? 'Perpanjang / beli' : 'Pilih paket ini'}</button></div>`).join('')}</div>
    ${mine.orders.length || mine.licenses.length ? `<div class="card"><h2>🧾 Riwayat pembayaran & lisensi</h2><div class="table-wrap"><table><thead><tr><th>#</th><th>Paket</th><th>Nominal</th><th>Status</th><th>Tanggal</th></tr></thead><tbody>${mine.orders.map((o) => `<tr><td>${o.id}</td><td>${esc(o.plan)}</td><td>${rupiah(o.amount_idr)}</td><td class="${ORDER_LABEL[o.status][1]}">${ORDER_LABEL[o.status][0]}${o.admin_note ? `<div class="small muted">${esc(o.admin_note)}</div>` : ''}</td><td class="small">${esc(o.created_at)}</td></tr>`).join('')}</tbody></table></div>
      ${mine.licenses.length ? `<p class="small muted">Lisensi: ${mine.licenses.map((l) => `${esc(l.plan)} s.d. ${esc(String(l.expires_at).slice(0, 10))}${l.status !== 'active' ? ' (dicabut)' : ''}`).join(' · ')}</p>` : ''}</div>` : ''}
    <div class="card"><h2>✉️ Tanya admin</h2><p class="small muted" style="margin-top:0">Ada kendala daftar atau pembayaran? Kirim pesan, admin akan membalas lewat WA/email.</p>${contactForm()}</div>`;
  $app.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { await api('/orders', { method: 'POST', body: { plan_id: Number(b.dataset.buy) } }); viewSubscription(noLicense); } catch (e) { alertBox(e.message); b.disabled = false; }
  }));
  bindOrderCards(() => viewSubscription(noLicense));
  bindContactForm();
}
function alertBox(msg) {
  const d = document.createElement('p'); d.className = 'down small'; d.textContent = msg; $app.prepend(d); window.scrollTo({ top: 0, behavior: 'smooth' });
}
function orderCard(o, c) {
  const wa = waLink(`Halo admin JTRADING, saya ${me.user.email}. Saya sudah transfer untuk pesanan #${o.id} paket ${o.plan} sebesar ${rupiah(o.amount_idr)}. Mohon dicek.`);
  return `<div class="card" style="border:1px solid var(--accent)"><h2 style="margin-top:0">🧾 Pesanan #${o.id}: ${esc(o.plan)}</h2>
    <p class="${ORDER_LABEL[o.status][1]}"><b>${ORDER_LABEL[o.status][0]}</b>${o.admin_note ? ' · ' + esc(o.admin_note) : ''}</p>
    <p style="margin:6px 0">Transfer tepat: <b style="font-size:22px">${rupiah(o.amount_idr)}</b> <button class="ghost small" data-copy="${o.amount_idr}">Salin</button></p>
    <p class="small muted" style="margin:0">3 digit terakhir adalah kode unik agar pembayaran Anda mudah dicocokkan.</p>
    ${c.payInfo ? `<div class="pay-info">${esc(c.payInfo).replace(/\n/g, '<br>')}</div>` : '<p class="small warn">Info rekening belum diisi admin. Hubungi admin lewat WA.</p>'}
    ${c.qris ? `<p><img src="/api/public/qris" alt="QRIS" style="max-width:240px;width:100%;border-radius:12px;background:#fff;padding:8px"></p>` : ''}
    ${o.status !== 'menunggu_cek' ? `<label>Foto bukti transfer</label><input type="file" accept="image/*" data-proof="${o.id}"><label>Keterangan (opsional, mis. nama pengirim/bank)</label><input data-note="${o.id}" maxlength="300">
    <p class="row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button data-confirm="${o.id}">Kirim konfirmasi pembayaran</button>${o.status === 'menunggu_bayar' ? `<button class="ghost" data-cancel="${o.id}">Batalkan</button>` : ''}</p>` : '<p class="small muted">Bukti sudah dikirim. Admin akan segera mengecek; lisensi aktif otomatis setelah disetujui.</p>'}
    ${wa ? `<p style="margin-bottom:0"><a class="btn wa-btn" href="${wa}" target="_blank" rel="noopener">💬 Konfirmasi via WA admin</a></p>` : ''}</div>`;
}
function bindOrderCards(reload) {
  $app.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Tersalin'; }));
  $app.querySelectorAll('[data-cancel]').forEach((b) => (b.onclick = async () => { await api(`/orders/${b.dataset.cancel}/cancel`, { method: 'POST' }); reload(); }));
  $app.querySelectorAll('[data-confirm]').forEach((b) => (b.onclick = async () => {
    const id = b.dataset.confirm;
    const file = $app.querySelector(`[data-proof="${id}"]`).files[0];
    const note = $app.querySelector(`[data-note="${id}"]`).value;
    b.disabled = true; b.textContent = 'Mengirim…';
    try {
      const proof = file ? await shrinkImage(file, 1200, 0.7) : '';
      await api(`/orders/${id}/confirm`, { method: 'POST', body: { proof, note } });
      reload();
    } catch (e) { alertBox(e.message); b.disabled = false; b.textContent = 'Kirim konfirmasi pembayaran'; }
  }));
}
/** Perkecil foto di HP sebelum dikirim (hemat kuota & database). */
function shrinkImage(file, max, q) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      res(cv.toDataURL('image/jpeg', q)); URL.revokeObjectURL(img.src);
    };
    img.onerror = () => rej(new Error('Foto tidak bisa dibaca'));
    img.src = URL.createObjectURL(file);
  });
}
function contactForm() {
  return `<form id="cform"><div class="row" style="display:flex;gap:8px;flex-wrap:wrap">
    ${me ? '' : '<div style="flex:1 1 160px"><label>Nama</label><input name="name" maxlength="60"></div><div style="flex:1 1 160px"><label>No. WA / email untuk dibalas</label><input name="contact" maxlength="60" required></div>'}
    <div style="flex:1 1 160px"><label>Perihal</label><select name="topic"><option value="registrasi">Registrasi / akun</option><option value="pembayaran">Pembayaran / lisensi</option><option value="bantuan">Bantuan pemakaian</option><option value="umum">Lainnya</option></select></div></div>
    <label>Pesan</label><textarea name="body" rows="3" maxlength="1500" required style="width:100%;padding:9px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text);font:inherit"></textarea>
    <p id="cmsg" class="small"></p><button>Kirim pesan</button></form>`;
}
function bindContactForm() {
  const f = document.getElementById('cform');
  if (!f) return;
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const m = document.getElementById('cmsg');
    try { await api('/public/message', { method: 'POST', body: Object.fromEntries(new FormData(f)) }); f.reset(); m.className = 'small up'; m.textContent = 'Terkirim. Admin akan menghubungi Anda.'; }
    catch (e) { m.className = 'small down'; m.textContent = e.message; }
  };
}
async function viewContact() {
  const c = await getContact();
  const wa = waLink('Halo admin JTRADING, saya ingin bertanya.');
  $app.innerHTML = `<div class="card" style="max-width:640px;margin:20px auto"><h1>✉️ Hubungi admin JTRADING</h1>
    ${wa ? `<p><a class="btn wa-btn" href="${wa}" target="_blank" rel="noopener">💬 Chat WA admin</a></p><p class="small muted">Atau kirim pesan di bawah:</p>` : ''}${contactForm()}</div>`;
  bindContactForm();
}

// ===== Detail saham =====
let chart = null;

/** Penjelasan saat sinyal beli muncul tetapi ditahan gerbang. */
function heldBox(dt) {
  const g = dt && dt.gate;
  if (!g || !g.wanted || !g.blocks.length) return '';
  return `<p class="warn small"><b>Pantau, tidak dieksekusi.</b> Ada sinyal beli, tetapi ditahan:<br>${g.blocks.map((b) => '• ' + esc(b.text)).join('<br>')}</p>`;
}
async function viewStock(symbol) {
  $app.innerHTML = '<p class="muted">Memuat…</p>';
  const d = await api('/stock/' + encodeURIComponent(symbol));
  const s = d.signal;
  const inWatch = has('watchlist') ? (await api('/watchlist')).some((w) => w.symbol === d.symbol) : false;
  const last = d.intraday.length ? d.intraday[d.intraday.length - 1] : null;
  const prevClose = d.daily.length > 1 ? d.daily[d.daily.length - 2].close : null;
  const ch = last ? pct(last.close, prevClose) : null;
  const rr = s && s.entry && s.target && s.stop_loss ? JT.netRewardRisk(s.entry, s.stop_loss, s.target, JT.ROUND_TRIP_FEE_PCT[d.market]) : null;
  $app.innerHTML = `
    <p><a href="#/">← Dashboard</a></p>
    ${marketBanner(d.market)}
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><h1 style="margin-bottom:0">${esc(sy(d.symbol))} <span class="muted" style="font-size:15px">${esc(d.name)} · ${d.market}</span></h1>
      <div style="font-size:22px">${fmt(last && last.close)}${d.market === 'CRYPTO' ? ` <span class="muted small">${idrOf(last && last.close)}</span>` : ''} <span class="${ch > 0 ? 'up' : 'down'}" style="font-size:15px">${ch === null ? '' : (ch > 0 ? '+' : '') + fmt(ch, 2) + '%'}</span> <span class="muted small">${esc(dayCol(d.market).toLowerCase())}</span></div></div>
      ${has('watchlist') ? `<button class="ghost" id="watch">${inWatch ? '★ Di watchlist' : '☆ Tambah ke watchlist'}</button>` : ''}
    </div>
    <div class="grid g2" style="margin-top:12px">
      <div class="card">
        <div class="tabs"><button data-iv="15m">15 menit</button><button class="ghost" data-iv="1d">Harian</button></div>
        <div id="chart"></div>
        <p class="muted small">Garis: EMA9 (biru), EMA21 (oranye). Garis putus-putus: entry, target, stop-loss.</p>
      </div>
      <div class="card">
        ${
          s
            ? `<h2>Sinyal: <span class="badge ${s.action}">${labelAction(s.action, d.market)}</span></h2>
          <p class="muted small" style="margin-top:0">Skor ${s.score} (−100 s/d 100) · keyakinan ${esc(s.confidence)} · ${timeStr(s.generated_at)}</p>
          ${
            s.entry && s.action !== 'HOLD' && !JT.isAvoid(d.market, s.action)
              ? `<div class="plan"><div><span class="muted small">Entry</span><b>${fmt(s.entry)}</b></div>
                 <div><span class="muted small">Target</span><b class="up">${fmt(s.target)}</b></div>
                 <div><span class="muted small">Stop-loss</span><b class="down">${fmt(s.stop_loss)}</b></div></div>
                 <p class="small muted">Rasio untung:rugi bersih ${fmt(rr, 2)} : 1 setelah biaya · ${s.details && s.details.hz ? planName(d.market) : 'aturan lama, 5 jam – 1 hari bursa'}.</p>${arbLine(prevCloseOf(d), s.stop_loss, d.market)}`
              : JT.isAvoid(d.market, s.action) ? '<p>Hindari beli dulu. Uang tetap tunai, tidak ada posisi yang dibuka.</p>' : heldBox(s.details) || '<p class="muted">Belum ada setup yang cukup kuat. Sebaiknya tunggu.</p>'
          }
          ${s.action === 'SELL' && d.market === 'CRYPTO' ? '<p class="warn">Untuk kripto spot, sinyal ini berarti jual jika Anda memegang koin ini, atau hindari beli dulu.</p>' : ''}${s.action === 'SELL' && d.market === 'IDX' ? '<p class="warn">Untuk IDX, sinyal ini berarti jual jika Anda memegang saham ini, atau hindari beli. Short selling tidak tersedia untuk investor ritel.</p>' : ''}
          ${!d.marketOpen ? `<p class="warn small">Bursa ${esc(PHASE_TEXT[mStatus(d.market).phase])}: sinyal ini dari sesi ${esc(JT.dateLabel(mStatus(d.market).lastSession))}. Cek ulang saat bursa buka ${esc(JT.dateLabel(mStatus(d.market).nextSession))} sebelum order.</p>` : ''}
          ${agreementBox(s.details)}
          <h2 style="margin-top:14px">Faktor analisa</h2><p class="muted small" style="margin:0">✅ mendukung sinyal · ⚠️ bertentangan · ℹ️ info</p><ul class="reasons">${s.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
          <div class="pill-row" style="margin-top:10px">${Object.entries(s.indicators)
            .map(([k, v]) => `<span class="pill">${esc(k)}: ${fmt(v)}</span>`)
            .join('')}</div>`
            : '<p class="muted">Belum ada analisa untuk saham ini. Data akan terisi pada jadwal update berikutnya.</p>'
        }
        <p class="warn" style="margin-top:14px">Bukan jaminan profit. Pasang stop-loss dan batasi risiko per transaksi (misalnya maks. 1–2% modal).</p>
      </div>
    </div>
    <div class="card" id="live"><h2>⚡ Mode per jam (sekunder)</h2><p class="muted">Memuat harga terbaru…</p></div>
    <div class="card" id="proj"><h2>🔮 Prediksi detail: untung vs rugi per jam</h2><p class="muted">Menghitung dari data 60 hari…</p></div>
    <div class="grid g2">
      <div class="card" id="nextday"><h2>📅 Perkiraan sesi berikutnya</h2><p class="muted">Menghitung dari riwayat harian…</p></div>
      <div class="card" id="hours"><h2>🕐 Jam cenderung naik / turun</h2><p class="muted">Menghitung…</p></div>
    </div>
    ${d.market === 'IDX' ? '<div class="card" id="foreign"></div>' : ''}
    <div class="card" id="strict"><h2>🛡️ Mode Ketat</h2><p class="muted">Memeriksa syarat…</p></div>
    <div class="card" id="learn"><h2>🧠 Yang dipelajari JTRADING untuk saham ini</h2><p class="muted">Memuat…</p></div>
    ${s && s.details ? detailPanels(s.details) : ''}
    <div class="grid g2">
      <div class="card news"><h2>Berita &amp; isu terbaru</h2>${
        d.news === null
          ? '<p class="muted">Fitur berita belum termasuk lisensi Anda.</p>'
          : d.news.length
            ? `<ul>${d.news
                .map(
                  (n) => `<li><a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>
                  <div class="meta">${esc(n.source)} · ${timeStr(n.published_at)} · sentimen <span class="${n.sentiment > 0 ? 'up' : n.sentiment < 0 ? 'down' : ''}">${fmt(n.sentiment)}</span></div></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted">Belum ada berita dalam 3 hari terakhir.</p>'
      }</div>
      <div class="card"><h2>Riwayat sinyal</h2>${
        d.history.length
          ? `<div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Sinyal</th><th>Entry</th><th>Hasil</th></tr></thead><tbody>${d.history
              .map(
                (h) => `<tr><td class="small">${timeStr(h.generated_at)}</td><td><span class="badge ${h.action}">${labelAction(h.action, d.market)}</span></td>
                <td>${fmt(h.entry)}</td><td class="${h.outcome === 'target' ? 'up' : h.outcome === 'stop' ? 'down' : 'muted'}">${esc(outcomeLabel(h.outcome))}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : '<p class="muted">Belum ada riwayat.</p>'
      }
      ${has('backtest') ? '<p><button id="bt" class="ghost" data-mode="day">Uji aturan ' + (isIntraday(d.market) ? 'intraday' : 'swing') + ' (60 hari)</button> <button id="bth" class="ghost" data-mode="hour">Uji akurasi per jam (60 hari)</button></p><div id="btres"></div>' : ''}</div>
    </div>`;

  drawChart(d, '15m');
  $app.querySelectorAll('[data-iv]').forEach(
    (b) =>
      (b.onclick = () => {
        $app.querySelectorAll('[data-iv]').forEach((x) => (x.className = x === b ? '' : 'ghost'));
        drawChart(d, b.dataset.iv);
      }),
  );
  {
    const g = $app.querySelector('.grid.g2'), box = document.createElement('div');
    if (g) { g.after(box); renderDrops(box, 'symbol=' + encodeURIComponent(d.symbol), false, true); }
  }
  const w = document.getElementById('watch');
  if (w)
    w.onclick = async () => {
      if (w.textContent.startsWith('★')) await api('/watchlist/' + encodeURIComponent(d.symbol), { method: 'DELETE' });
      else await api('/watchlist', { method: 'POST', body: { symbol: d.symbol } });
      w.textContent = w.textContent.startsWith('★') ? '☆ Tambah ke watchlist' : '★ Di watchlist';
    };
  startLive(d);
  startProjection(d);
  renderForeign(d);
  renderLearnCard(d);
  renderStrictCard(d);
  ['bt', 'bth'].forEach((id) => {
  const bt = document.getElementById(id);
  if (bt)
    bt.onclick = async () => {
      const label = bt.textContent;
      bt.disabled = true;
      bt.textContent = 'Menghitung…';
      try {
        const hour = bt.dataset.mode === 'hour';
        const raw = await getBars(d.symbol, hour ? '5m' : '15m');
        const r = { mode: bt.dataset.mode, bars: raw.bars.length, ...JT.backtest(raw.bars, raw.daily, raw.market, hour ? JT.PROFILES.hour : raw.profile || JT.PROFILES.swing, undefined, { weights: hour ? undefined : raw.weights || undefined }) };
        document.getElementById('btres').innerHTML = `
          <div class="grid g4"><div class="stat"><span class="muted small">Transaksi</span><b>${r.trades}</b></div>
          <div class="stat"><span class="muted small">Win rate</span><b class="${r.winRate >= 50 ? 'up' : 'down'}">${fmt(r.winRate, 2)}%</b></div>
          <div class="stat"><span class="muted small">Total hasil</span><b class="${r.totalPnlPct >= 0 ? 'up' : 'down'}">${fmt(r.totalPnlPct, 2)}%</b></div>
          <div class="stat"><span class="muted small">Drawdown maks</span><b class="down">${fmt(r.maxDrawdownPct, 2)}%</b></div></div>
          <p class="muted small">Mode ${r.mode === 'hour' ? 'per jam (bar 5 menit, maks. tahan 1 jam)' : isIntraday(d.market) ? 'intraday (bar 15 menit, maks. tahan 1 hari bursa)' : 'swing (bar 15 menit, maks. tahan 5 hari)'}: simulasi pada ${r.bars} bar (±60 hari), sudah dipotong biaya transaksi perkiraan. Hasil masa lalu tidak menjamin hasil ke depan.
          ${r.totalPnlPct < 0 ? '<b>Strategi ini merugi pada saham ini dalam periode uji. Pertimbangkan untuk tidak mengikuti sinyalnya.</b>' : ''}</p>`;
      } catch (e) {
        toast(e.message, true);
      }
      bt.disabled = false;
      bt.textContent = label;
    };
  });
}


// ===== Pemindai: saham yang sedang bergerak kuat =====
let scanTimer = null;
let scanMarket = localStorage.getItem('jt_m_scan') || 'IDX';
/** Strategi pemindai siap pakai + uji jujur 1–2 tahun (dihitung di HP dari harga penutupan harian). */
async function renderStrategies(market) {
  const el = document.getElementById('strats');
  if (!el) return;
  try {
    const d = await api('/strategies/data?market=' + market);
    const res = JT.runStrategies(d.series, market);
    const tracked = new Set((await api('/public/symbols').catch(() => [])).map((x) => x.symbol));
    const card = (x) => {
      const t = x.test;
      const verdict = t.n < 30 ? '<span class="muted">sampel uji masih sedikit</span>' : t.better ? '<span class="up">✅ lebih baik dari rata-rata pasar</span>' : '<span class="down">⚠️ tidak lebih baik dari rata-rata pasar</span>';
      return `<details class="card" style="margin:8px 0"><summary><b>${x.icon} ${esc(x.name)}</b> · ${x.matches.length} saham cocok hari ini · ${verdict}</summary>
        <p class="small">${esc(x.desc)}</p>
        <p class="small">Uji ${d.series.length} saham, ±2 tahun: ${t.n} kali muncul. Naik ${JT.HOLD_DAYS} hari bursa kemudian (setelah biaya): <b>${t.winRate === null ? '–' : fmt(t.winRate, 2) + '%'}</b>, rata² <b class="${t.avgRetPct > 0 ? 'up' : 'down'}">${t.avgRetPct === null ? '–' : sgn(t.avgRetPct)}</b>. Dasar (semua hari): ${t.baseWinRate === null ? '–' : fmt(t.baseWinRate, 2) + '%'}, rata² ${t.baseAvgPct === null ? '–' : sgn(t.baseAvgPct)}.</p>
        ${x.matches.length ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Harga</th><th>20 hari</th><th>RSI</th></tr></thead><tbody>${x.matches
          .map((m) => `<tr ${tracked.has(m.symbol) ? `class="click" onclick="location.hash='#/stock/${encodeURIComponent(m.symbol)}'"` : ''}><td><b>${esc(sy(m.symbol))}</b>${tracked.has(m.symbol) ? ' →' : ''}</td><td>${fmt(m.price)}</td><td class="${m.chg20 >= 0 ? 'up' : 'down'}">${sgn(m.chg20)}</td><td>${m.rsi}</td></tr>`)
          .join('')}</tbody></table></div>` : '<p class="muted small">Tidak ada saham yang cocok di penutupan terakhir.</p>'}
      </details>`;
    };
    const sorted = res.slice().sort((a, b) => (b.test.better - a.test.better) || ((b.test.avgRetPct ?? -99) - (a.test.avgRetPct ?? -99)));
    el.innerHTML = `<h2>🧭 Strategi siap pakai</h2>
      <p class="small muted" style="margin-top:0">Berdasarkan harga penutupan harian (data per ${esc(devTime(d.generatedAt))}). Setiap strategi diuji jujur: diurutkan dari yang hasil ujinya paling baik. Ini untuk menyaring kandidat, bukan perintah beli; cek halaman saham & Mode Ketat sebelum masuk.</p>
      ${sorted.map(card).join('')}
      <p class="small muted">Belum tersedia karena butuh data berbayar: orderbook (antrian beli/jual), ringkasan broker, dan done detail. Valuasi (PE, dividen) belum ada sumber gratis yang stabil.</p>`;
  } catch (e) {
    el.innerHTML = `<h2>🧭 Strategi siap pakai</h2><p class="muted">Gagal memuat: ${esc(e.message)}</p>`;
  }
}

async function viewScanner() {
  clearInterval(scanTimer);
  if (!has('signals_idx')) scanMarket = has('signals_global') ? 'US' : 'CRYPTO';
  $app.innerHTML = `<h1>📡 Pemindai ${scanMarket === 'CRYPTO' ? 'kripto' : 'saham'}</h1>
    <div class="tabs">${has('signals_idx') ? `<button data-m="IDX" class="${scanMarket === 'IDX' ? '' : 'ghost'}">IDX</button>` : ''}${has('signals_global') ? `<button data-m="US" class="${scanMarket === 'US' ? '' : 'ghost'}">AS</button>` : ''}${has('signals_crypto') ? `<button data-m="CRYPTO" class="${scanMarket === 'CRYPTO' ? '' : 'ghost'}">🪙 Kripto</button>` : ''}</div>
    <div id="scan"><p class="muted">Memindai…</p></div>
    <div id="strats" class="card"><h2>🧭 Strategi siap pakai</h2><p class="muted">Menghitung dari riwayat harian semua saham…</p></div>`;
  renderStrategies(scanMarket);
  if (scanMarket === 'CRYPTO') { cryptoWords(document.getElementById('scan')); cryptoWords(document.getElementById('strats')); }
  $app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => { scanMarket = b.dataset.m; localStorage.setItem('jt_m_scan', scanMarket); viewScanner(); }));
  let colDay = 'Hari ini', col30 = '30 mnt';
  const table = (rows, kind) =>
    rows.length
      ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Harga</th><th>${colDay}</th><th>${col30}</th><th>Gerak wajar 1 jam</th><th>Alasan</th></tr></thead><tbody>${rows
          .map(
            (r) => `<tr><td><b>${r.tracked ? `<a href="#/stock/${encodeURIComponent(r.symbol)}">${esc(sy(r.symbol))}</a>` : esc(sy(r.symbol))}</b>${r.name ? `<div class="small muted">${esc(r.name)}</div>` : ''}</td>
            <td>${fmt(r.price)}</td><td class="${r.changePct > 0 ? 'up' : r.changePct < 0 ? 'down' : ''}">${sgn(r.changePct)}</td><td class="${r.mom30 > 0 ? 'up' : r.mom30 < 0 ? 'down' : ''}">${sgn(r.mom30)}</td>
            <td class="small">${kind === 'down' ? `<span class="down">${fmt(r.downTo)}</span> ← ` : ''}±${fmt(r.move1h, 2)}%${kind !== 'down' ? ` → <span class="up">${fmt(r.upTo)}</span>` : ''}</td>
            <td class="small">${r.reasons.map(esc).join('<br>') || '–'}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="muted">Tidak ada yang bergerak kuat ke arah ini dengan alasan yang jelas.</p>';
  const ft = (rows, buy) =>
    `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Harga</th><th>Net asing</th></tr></thead><tbody>${rows
      .map((r) => `<tr><td><b>${esc(r.code)}</b></td><td>${fmt(r.close)} <span class="small ${r.close > r.prev ? 'up' : r.close < r.prev ? 'down' : ''}">${r.prev ? sgn(((r.close - r.prev) / r.prev) * 100) : ''}</span></td><td class="${buy ? 'up' : 'down'}">${esc(rupiahShort(r.netValue))}</td></tr>`)
      .join('')}</tbody></table></div>`;
  const run = async () => {
    const el = document.getElementById('scan');
    if (!el || location.hash !== '#/scanner') return clearInterval(scanTimer);
    try {
      const r = await api('/scanner?market=' + scanMarket);
      const ses = r.session || { isToday: true };
      colDay = ses.isToday ? 'Hari ini' : 'Sesi ' + ses.label.replace(/ \d{4}$/, '');
      col30 = ses.isToday ? '30 mnt terakhir' : '30 mnt akhir sesi';
      el.innerHTML = `${marketBanner(scanMarket)}<p class="small muted">Memindai ${r.scanned} saham · dihitung ${esc(devTime(r.generatedAt))} · diperbarui otomatis tiap 1 menit. Harga gratis tertunda ±10–15 menit.</p>
        ${ses.isToday ? '' : `<p class="small"><b>Ini hasil pindaian sesi ${esc(ses.label)}.</b> Daftar "berpotensi naik/turun" adalah kandidat untuk dipantau saat bursa buka ${esc(ses.next)}, bukan pergerakan hari ini.</p>`}
        <div class="grid g2">
          <div class="card"><h2 class="up">🚀 Berpotensi naik tinggi${ses.isToday ? '' : ' (sesi berikutnya)'}</h2>${table(r.up, 'up')}</div>
          <div class="card"><h2 class="down">📉 Berpotensi turun tinggi${ses.isToday ? '' : ' (sesi berikutnya)'}</h2>${table(r.down, 'down')}</div>
        </div>
        ${r.foreignTop ? `<div class="grid g2"><div class="card"><h2>🌏 Asing paling banyak beli (${esc(r.foreignTop.date)})</h2>${ft(r.foreignTop.buy, true)}</div><div class="card"><h2>🌏 Asing paling banyak jual (${esc(r.foreignTop.date)})</h2>${ft(r.foreignTop.sell, false)}</div></div>` : scanMarket === 'IDX' ? '<p class="muted small">Daftar beli/jual asing belum tersedia: situs BEI menolak pengambilan data otomatis dari server JTRADING.</p>' : ''}
        <div class="card"><h2>🎢 Paling liar (gerak terbesar)</h2><p class="small muted">Saham dengan perkiraan gerak 1 jam paling lebar: peluang untung besar, risiko rugi juga besar.</p>${table(r.volatile, 'vol')}</div>
        <p class="warn small">Pemindai mencari saham yang sedang bergerak kuat (momentum, dekat harga tertinggi/terendah, aliran asing, sinyal JTRADING). Momentum sering berbalik; ini daftar untuk dipantau, bukan perintah beli/jual. "Gerak wajar 1 jam" = 1 deviasi standar (±2 dari 3 kali harga tetap dalam rentang ini). Saham tanpa tautan belum dianalisa penuh; headadmin bisa menambahkannya.</p>`;
    } catch (e) {
      el.innerHTML = `<p class="muted">Pemindai gagal: ${esc(e.message)}</p>`;
    }
  };
  run();
  scanTimer = setInterval(run, 60000);
}

// ===== Mode per jam: polling harga & sinyal 5 menit tiap 60 detik selama halaman dibuka =====
let liveTimer = null;
function startLive(d) {
  clearInterval(liveTimer);
  const tick = async () => {
    const el = document.getElementById('live');
    if (!el || !location.hash.startsWith('#/stock/')) return clearInterval(liveTimer);
    try {
      const r = await api('/stock/' + encodeURIComponent(d.symbol) + '/live');
      const s = r.signal;
      const ageMin = r.priceTime ? Math.max(0, Math.round((r.fetchedAt - r.priceTime) / 60)) : null;
      el.innerHTML = `<h2>⚡ Mode per jam (sekunder)</h2>
        <div style="display:flex;gap:16px;align-items:baseline;flex-wrap:wrap">
          <div style="font-size:24px"><b>${fmt(r.price)}</b>${r.symbol && r.symbol.endsWith('-USD') ? ` <span class="muted small">${idrOf(r.price)}</span>` : ''}</div>
          <div class="muted small">${
            r.marketOpen
              ? `harga per ${timeStr(r.priceTime)}${ageMin !== null ? ` (±${ageMin} menit lalu)` : ''} · diperbarui otomatis tiap 1 menit`
              : `<b>bursa tutup</b> · harga penutupan ${timeStr(r.priceTime)}`
          }</div>
        </div>
        ${
          s
            ? `<p>Sinyal 1 jam: <span class="badge ${s.action}">${labelAction(s.action, d.market)}</span> <span class="muted small">skor ${s.score} · keyakinan ${esc(s.confidence)}</span></p>
          ${r.marketOpen ? '' : '<p class="warn small">Bursa tutup: sinyal 1 jam ini belum bisa dipakai sekarang. Tunggu bursa buka dan biarkan halaman ini memperbarui otomatis.</p>'}
          ${agreementBox(s)}
          ${
            s.entry && s.action !== 'HOLD' && !JT.isAvoid(d.market, s.action)
              ? `<div class="plan"><div><span class="muted small">Entry</span><b>${fmt(s.entry)}</b></div>
                 <div><span class="muted small">Target</span><b class="up">${fmt(s.target)}</b></div>
                 <div><span class="muted small">Stop-loss</span><b class="down">${fmt(s.stopLoss)}</b></div></div>
                 <p class="muted small">Tahan maksimal ±1 jam. Jika target/stop belum kena, evaluasi ulang.</p>`
              : heldBox({ gate: r.gate }) || '<p class="muted">Belum ada setup 1 jam yang kuat. Tunggu.</p>'
          }
          <ul class="reasons small">${s.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`
            : '<p class="muted">Data 5 menit belum cukup untuk analisa.</p>'
        }
        <p class="warn small">Data gratis bisa tertunda beberapa menit dari harga bursa sebenarnya. Cek harga di aplikasi sekuritas Anda sebelum order.</p>`;
    } catch (e) {
      el.innerHTML = `<h2>⚡ Mode per jam</h2><p class="muted">Harga terbaru belum bisa diambil: ${esc(e.message)}</p>`;
    }
  };
  tick();
  liveTimer = setInterval(tick, 60000);
}

function agreementBox(dt) {
  if (!dt || dt.agreement === undefined) return '';
  const c = dt.conflicts || [];
  return `<p class="small">Kesepakatan faktor: <b class="${dt.agreement >= 75 ? 'up' : dt.agreement >= 65 ? '' : 'down'}">${dt.agreement}%</b> searah dengan sinyal.
    ${c.length ? `<br><span class="down">Bertentangan: ${c.map(esc).join('; ')}</span>` : ''}</p>`;
}

function detailPanels(dt) {
  const f = dt.flow;
  const p = dt.patterns || { daily: [], intraday: [] };
  const list = (arr) => (arr && arr.length ? `<ul class="reasons">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted small">Tidak ada pola yang jelas.</p>');
  return `<div class="grid g2">
    <div class="card"><h2>🏦 Akumulasi / distribusi (proksi bandar)</h2>${
      f
        ? `<p style="font-size:20px" class="${flowClass(f.status)}"><b>${esc(f.status)}</b></p>
      <div class="pill-row"><span class="pill">CMF 20: ${fmt(f.cmf)}</span><span class="pill">MFI 14: ${fmt(f.mfi)}</span>
      <span class="pill">Tren OBV 10 hr: ${fmt(f.obvTrend)}</span><span class="pill">Tren harga 10 hr: ${fmt(f.priceTrend)}</span></div>
      ${list(f.notes)}`
        : '<p class="muted">Riwayat harian belum cukup.</p>'
    }
      <p class="muted small">Diperkirakan dari harga dan volume harian (OBV, A/D, CMF, MFI). Data broker summary (siapa yang membeli/menjual) dari BEI tidak tersedia gratis, jadi ini bukan data bandar sebenarnya.</p></div>
    <div class="card"><h2>🕯️ Pola candlestick</h2>
      <p class="small muted" style="margin-bottom:0">Harian (hari bursa terakhir yang selesai):</p>${list(p.daily)}
      <p class="small muted" style="margin-bottom:0">Intraday (bar 15 menit terakhir):</p>${list(p.intraday)}</div>
  </div>`;
}

const barsCache = {};
async function getBars(symbol, interval) {
  const k = symbol + interval;
  const c = barsCache[k];
  if (c && Date.now() - c.at < (interval === '5m' ? 90000 : 5 * 60000)) return c.data;
  const data = await api('/stock/' + encodeURIComponent(symbol) + '/bars?interval=' + interval);
  barsCache[k] = { at: Date.now(), data };
  return data;
}

let projTimer = null;
/** Persen bertanda, selalu maksimal 2 desimal (tanpa "-0"). */
const sgn = (v) => {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '–';
  const r = Math.round(Number(v) * 100) / 100 || 0;
  return (r > 0 ? '+' : '') + r.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
};

/** Waktu (jam HP pengguna) setelah `hours` jam perdagangan dari sekarang: melewati istirahat, malam, akhir pekan & libur bursa. */
/** Waktu bursa yang dihitung maju dari `fromTs` (default: sekarang). Mengembalikan detik unix. */
function tsAfter(market, hours, fromTs) {
  let ts = Math.floor((fromTs || Date.now() / 1000) / 60) * 60;
  let left = Math.round(hours * 60);
  const inSes = (t) => {
    const l = JT.exchangeLocal(market, t);
    return JT.isTradingDay(market, l.ymd) && JT.sessions(market, l.dow).some(([a, b]) => l.min >= a && l.min < b);
  };
  for (let guard = 0; guard < 60 * 24 * 12 && left > 0; guard++) {
    if (inSes(ts)) left--;
    ts += 60;
  }
  return ts;
}

/** Keterlambatan data (menit) saat bursa buka: jam HP dikurangi akhir bar terakhir. null bila bursa tutup. */
function dataDelay(market, lastTs, intervalMin) {
  if (!lastTs || !mStatus(market).open) return null;
  // Titik terakhir dari sumber gratis = waktu transaksi terakhir yang diketahui (bar berjalan), jadi selisihnya = keterlambatan nyata.
  return Math.max(0, (Date.now() / 1000 - lastTs) / 60);
}

function clockAfter(market, hours) {
  let ts = Math.floor(Date.now() / 60000) * 60;
  let left = Math.round(hours * 60);
  const inSes = (t) => {
    const l = JT.exchangeLocal(market, t);
    return JT.isTradingDay(market, l.ymd) && JT.sessions(market, l.dow).some(([a, b]) => l.min >= a && l.min < b);
  };
  for (let guard = 0; guard < 60 * 24 * 12 && left > 0; guard++) {
    if (inSes(ts)) left--;
    ts += 60;
  }
  const sameDay = new Date(ts * 1000).toDateString() === new Date().toDateString();
  return devTime(ts, !sameDay);
}

function startProjection(d) {
  clearInterval(projTimer);
  const run = async () => {
    const el = document.getElementById('proj');
    if (!el || !location.hash.startsWith('#/stock/')) return clearInterval(projTimer);
    let raw;
    try {
      raw = await getBars(d.symbol, '5m');
    } catch (e) {
      el.innerHTML = `<h2>🔮 Prediksi detail</h2><p class="muted">Data belum bisa diambil: ${esc(e.message)}</p>`;
      return;
    }
    try {
      const p = JT.project(raw.bars, raw.daily, raw.market, raw.newsSentiment, raw.extra, [0.5, 1, 2, 3, 5]);
      if (!p) {
        el.innerHTML = '<h2>🔮 Prediksi detail</h2><p class="muted">Data 5 menit belum cukup.</p>';
      } else {
        const dirCls = (x) => (x === 'naik' ? 'up' : x === 'turun' ? 'down' : 'muted');
        const pc = (v) => sgn(((v - p.price) / p.price) * 100);
        const hl = (h) => (h < 1 ? h * 60 + ' menit' : h + ' jam');
        // Data tertunda: hitungan jam dimulai dari data terakhir, bukan dari jam HP.
        const lastTs = raw.bars.length ? raw.bars[raw.bars.length - 1].ts : null;
        const delay = dataDelay(d.market, lastTs, 5);
        const endOf = (h) => (delay !== null ? tsAfter(d.market, h.hours, lastTs) : null);
        const timeCell = (h) => {
          if (delay === null) return clockAfter(d.market, h.hours);
          const end = endOf(h), leftMin = (end - Date.now() / 1000) / 60;
          return leftMin < 20 ? `<span class="muted">${esc(devTime(end))}<br><span class="small">terlalu dekat (sisa ${Math.max(0, Math.round(leftMin))} mnt), jangan dipakai untuk beli</span></span>` : esc(devTime(end));
        };
        el.innerHTML = `<h2>🔮 Prediksi detail: untung vs rugi per jam</h2>
        ${delay !== null ? `<p class="small" style="margin-top:0">⏱️ Data terakhir ${esc(devTime(lastTs))} (terlambat ±${Math.round(delay)} menit). Waktu di tabel dihitung dari data terakhir itu, jadi sebagian sudah berjalan. Untuk keputusan beli, pakai hanya perkiraan yang masih ≥20 menit ke depan.</p>` : ''}
        <p class="small muted" style="margin-top:0">Harga acuan ${fmt(p.price)} · kondisi analisa: <b>${esc(p.bucket)}</b> (skor ${p.score}) · volatilitas ${fmt(p.sigmaPerBarPct, 2)}% per 5 menit${d.marketOpen ? '' : ` · <b>bursa ${esc(PHASE_TEXT[mStatus(d.market).phase])}</b>: hitungan jam dimulai saat bursa buka ${esc(JT.dateLabel(mStatus(d.market).nextSession))}`}</p>
        <div class="table-wrap"><table><thead><tr><th>Dalam (jam bursa)</th><th>Sekitar (jam HP Anda)</th><th>Arah</th><th>Peluang naik</th><th>Skenario untung</th><th>Perkiraan tengah</th><th>Skenario rugi</th></tr></thead><tbody>${p.horizons
          .map(
            (h) => `<tr><td><b>${hl(h.hours)}</b></td><td>${timeCell(h)}</td><td class="${dirCls(h.direction)}"><b>${h.direction.toUpperCase()}</b></td>
            <td>${h.probUp === null ? '–' : h.probUp + '%'}</td>
            <td class="up">${fmt(h.high68)} <span class="small">(${pc(h.high68)})</span></td>
            <td>${fmt(h.medianPrice)}</td>
            <td class="down">${fmt(h.low68)} <span class="small">(${pc(h.low68)})</span><div class="small muted">terburuk ±${fmt(h.low90)}</div></td></tr>`,
          )
          .join('')}</tbody></table></div>
        <p class="small muted">Skenario untung/rugi = batas atas/bawah rentang 68% (sekitar 2 dari 3 kali harga berakhir di antara keduanya). "Terburuk" = batas bawah rentang 90%.</p>
        <p class="small"><b>Seberapa bisa dipercaya?</b> Diuji pada data 60 hari saham ini: rentang memuat harga sebenarnya
        ${p.horizons.map((h) => `${hl(h.hours)}: ${h.bandHitRate68 ?? '–'}%`).join(', ')}; tebakan arah benar
        ${p.horizons.map((h) => `${hl(h.hours)}: ${h.directionHitRate ?? '–'}%`).join(', ')}.
        ${p.horizons.some((h) => h.directionHitRate !== null && h.directionHitRate < 52) ? '<b class="down">Tebakan arah saham ini tidak lebih baik dari lempar koin. Pakai rentangnya untuk pasang target & stop-loss, bukan untuk menebak arah.</b>' : ''}</p>`;
      }
    } catch (e) {
      el.innerHTML = `<h2>🔮 Prediksi detail</h2><p class="muted">Gagal menghitung: ${esc(e.message)}</p>`;
    }
    renderHours(raw, d);
    renderNextDay(raw, d);
  };
  run();
  projTimer = setInterval(run, 5 * 60000);
}

function renderHours(raw, d) {
  const el = document.getElementById('hours');
  if (!el) return;
  const p = JT.intradayProfile(raw.bars, d.market);
  if (!p) return (el.innerHTML = '<h2>🕐 Jam cenderung naik / turun</h2><p class="muted">Data belum cukup.</p>');
  const sure = (b) => (Math.abs(b.t) >= 2 ? '<span class="up">konsisten</span>' : '<span class="muted">lemah</span>');
  el.innerHTML = `<h2>🕐 Jam cenderung naik / turun</h2>
    <ul class="reasons">
      ${p.bestUp ? `<li>Paling sering naik: <b>${p.bestUp.label} ${p.tz}</b> (rata-rata ${sgn(p.bestUp.avgRetPct)}, naik ${p.bestUp.upPct}% hari · ${sure(p.bestUp)})</li>` : ''}
      ${p.bestDown ? `<li>Paling sering turun: <b>${p.bestDown.label} ${p.tz}</b> (rata-rata ${sgn(p.bestDown.avgRetPct)}, turun ${p.bestDown.downPct}% hari · ${sure(p.bestDown)})</li>` : ''}
      ${p.usualHigh ? `<li>Harga <b>tertinggi</b> harian paling sering terjadi pukul <b>${p.usualHigh.label}</b> (${p.usualHigh.highPct}% hari)</li>` : ''}
      ${p.usualLow ? `<li>Harga <b>terendah</b> harian paling sering terjadi pukul <b>${p.usualLow.label}</b> (${p.usualLow.lowPct}% hari)</li>` : ''}
    </ul>
    <details><summary class="small">Lihat semua jam</summary>
    <div class="table-wrap"><table><thead><tr><th>Jam (${p.tz})</th><th>Rata-rata</th><th>Naik</th><th>Turun</th><th>Jadi tertinggi hari</th><th>Jadi terendah hari</th><th>Pola</th></tr></thead><tbody>${p.buckets
      .map((b) => `<tr><td>${b.label}</td><td class="${b.avgRetPct > 0 ? 'up' : b.avgRetPct < 0 ? 'down' : ''}">${sgn(b.avgRetPct)}</td><td>${b.upPct}%</td><td>${b.downPct}%</td><td>${b.highPct}%</td><td>${b.lowPct}%</td><td class="small">${sure(b)}</td></tr>`)
      .join('')}</tbody></table></div></details>
    <p class="muted small">Dari ${p.days} hari bursa terakhir (data 5 menit). "Lemah" berarti perbedaannya kecil dan bisa saja kebetulan; jangan dijadikan patokan tunggal.</p>`;
}

function renderNextDay(raw, d) {
  const el = document.getElementById('nextday');
  if (!el) return;
  const f = JT.projectNextDay(raw.daily, d.market);
  if (!f) return (el.innerHTML = '<h2>📅 Perkiraan sesi berikutnya</h2><p class="muted">Riwayat harian belum cukup (butuh ±1 tahun).</p>');
  const pc = (v) => sgn(((v - f.price) / f.price) * 100);
  const t = f.test;
  const st = mStatus(d.market);
  const lastDay = JT.exchangeLocal(d.market, raw.daily[raw.daily.length - 1].ts).ymd;
  const target = JT.nextTradingDay(d.market, lastDay);
  const partial = st.open && lastDay === st.today;
  const weak = t.hitRate === null || t.hitRate < t.baseUpRate + 3 || t.hitRate < 53;
  el.innerHTML = `<h2>📅 Perkiraan ${esc(JT.dateLabel(target))}</h2>
    <p class="small muted" style="margin-top:0">${partial ? `Dari harga sementara hari ini ${fmt(f.price)} (bursa masih buka; angka final setelah penutupan)` : `Dari penutupan ${esc(JT.dateLabel(lastDay))}: ${fmt(f.price)}`} · kondisi harian: <b>${esc(f.state)}</b> (skor ${f.score})</p>
    <div class="grid g4">
      <div class="stat"><span class="muted small">Peluang ditutup naik</span><b class="${f.probUp >= 55 ? 'up' : f.probUp <= 45 ? 'down' : ''}">${f.probUp ?? '–'}%</b></div>
      <div class="stat"><span class="muted small">Penutupan (68%)</span><b>${fmt(f.low68)} – ${fmt(f.high68)}</b></div>
      <div class="stat"><span class="muted small">Tertinggi (biasanya)</span><b class="up">${fmt(f.expHigh)}</b><span class="small up">${pc(f.expHigh)} · hari bagus ${fmt(f.expHighStrong)}</span></div>
      <div class="stat"><span class="muted small">Terendah (biasanya)</span><b class="down">${fmt(f.expLow)}</b><span class="small down">${pc(f.expLow)} · hari buruk ${fmt(f.expLowWeak)}</span></div>
    </div>
    <p class="small"><b>Skenario untung:</b> beli dekat ${fmt(f.expLow)}, jual dekat ${fmt(f.expHigh)}. <b>Skenario rugi:</b> jika turun di bawah ${fmt(f.expLowWeak)}, keluar (stop-loss). Pembukaan biasanya ${sgn(f.gapPct)} dari penutupan.</p>
    <ul class="reasons small">${f.factors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    ${d.foreign && d.foreign.factors.length ? `<p class="small">Data asing terbaru (${esc(d.foreign.latestDate)}): ${d.foreign.factors.map((x) => esc(x.text)).join('; ')}. <span class="muted">Belum ikut dihitung dalam peluang di atas karena riwayatnya baru ±25 hari.</span></p>` : ''}
    <p class="small"><b>Uji jujur</b> pada 30% data terakhir (tidak dipakai untuk kalibrasi): tebakan arah benar <b>${t.hitRate ?? '–'}%</b> dari ${t.n} tebakan, padahal hari naik saja ${t.baseUpRate}%. Rentang 68% memuat harga penutupan ${t.bandHit68 ?? '–'}%.
    ${weak ? '<b class="down">Arah sesi berikutnya untuk saham ini praktis tidak bisa ditebak. Yang lebih berguna adalah kisaran tertinggi/terendah untuk memasang antrian beli, target dan stop-loss.</b>' : ''}</p>`;
}

function renderForeign(d) {
  const el = document.getElementById('foreign');
  if (!el) return;
  const f = d.foreign;
  if (!f) {
    el.innerHTML = `<h2>🌏 Aliran dana asing & pemain besar</h2><p class="muted">Data beli/jual asing per saham belum tersedia. Situs BEI saat ini menolak pengambilan data otomatis dari server JTRADING; data resmi per saham perlu berlangganan data BEI. Bagian ini akan terisi otomatis begitu sumber datanya tersedia. Sementara itu, gunakan panel akumulasi/distribusi (dari harga & volume).</p>`;
    return;
  }
  el.innerHTML = `<h2>🌏 Aliran dana asing & pemain besar</h2>
    <p style="font-size:20px" class="${flowClass(f.status.replace('Asing ', '').replace(/^./, (c) => c.toUpperCase()))}"><b>${esc(f.status)}</b></p>
    <div class="pill-row"><span class="pill">Net asing hari terakhir: ${esc(rupiahShort(f.net1Value))}</span><span class="pill">5 hari: ${esc(rupiahShort(f.net5Value))} (${fmt(f.pct5, 2)}% volume)</span>
    <span class="pill">20 hari: ${esc(rupiahShort(f.net20Value))}</span><span class="pill">${f.streak > 0 ? 'Net beli ' + f.streak + ' hari beruntun' : f.streak < 0 ? 'Net jual ' + -f.streak + ' hari beruntun' : 'Tanpa beruntun'}</span>
    ${f.bigRatio ? `<span class="pill">Nilai per transaksi: ${fmt(f.bigRatio)}× normal</span>` : ''}</div>
    ${f.factors.length ? `<ul class="reasons">${f.factors.map((x) => `<li>${x.pts > 0 ? '▲' : '▼'} ${esc(x.text)}</li>`).join('')}</ul>` : ''}
    <details><summary class="small">Rincian per hari</summary><div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Harga</th><th>Net asing</th><th>% volume</th><th>Nilai/transaksi</th></tr></thead><tbody>${f.days
      .slice(0, 15)
      .map((x) => `<tr><td>${esc(x.date)}</td><td>${fmt(x.close)} <span class="small ${x.changePct > 0 ? 'up' : x.changePct < 0 ? 'down' : ''}">${sgn(x.changePct)}</span></td><td class="${x.netValue > 0 ? 'up' : x.netValue < 0 ? 'down' : ''}">${esc(rupiahShort(x.netValue))}</td><td>${fmt(x.pctVol, 2)}%</td><td>${x.bigRatio ? fmt(x.bigRatio) + '×' : '–'}</td></tr>`)
      .join('')}</tbody></table></div></details>
    <p class="muted small">Sumber: ringkasan saham harian BEI (total beli/jual investor asing, diperbarui setelah bursa tutup). BEI tidak membagikan data per broker atau real-time secara gratis, jadi "pemain besar" hanya diperkirakan dari nilai rata-rata per transaksi.</p>`;
}
function rupiahShort(v) {
  const a = Math.abs(v);
  const s = a >= 1e12 ? fmt(a / 1e12, 2) + ' T' : a >= 1e9 ? fmt(a / 1e9, 1) + ' M' : a >= 1e6 ? fmt(a / 1e6, 0) + ' jt' : fmt(a, 0);
  return (v < 0 ? '-' : v > 0 ? '+' : '') + 'Rp ' + s;
}

function ago(iso) {
  if (!iso) return '–';
  const m = Math.round((Date.now() - Date.parse(iso.replace(' ', 'T') + 'Z')) / 60000);
  if (m < 60) return m + ' menit lalu';
  if (m < 1440) return Math.round(m / 60) + ' jam lalu';
  return Math.round(m / 1440) + ' hari lalu';
}

function deviceName(ua) {
  if (!ua) return '–';
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Lainnya';
  const app = /; wv\)|JTRADING/i.test(ua) ? 'Aplikasi' : /Chrome/i.test(ua) ? 'Chrome' : /Safari/i.test(ua) ? 'Safari' : /Firefox/i.test(ua) ? 'Firefox' : 'Browser';
  return `${os} · ${app}`;
}

function outcomeLabel(o) {
  return o === 'target' ? 'Kena target' : o === 'stop' ? 'Kena stop' : o === 'expired' ? 'Lewat waktu' : 'Berjalan';
}

function emaJs(vals, p) {
  const k = 2 / (p + 1);
  const out = [];
  let prev = null;
  vals.forEach((v, i) => {
    if (i < p - 1) return out.push(null);
    if (prev === null) prev = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
    else prev = v * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

function drawChart(d, iv) {
  const el = document.getElementById('chart');
  if (!el || !window.LightweightCharts) return;
  if (chart) chart.remove();
  const bars = iv === '15m' ? d.intraday : d.daily;
  const off = d.market === 'IDX' || d.market === 'CRYPTO' ? 7 * 3600 : -5 * 3600; // tampilkan jam bursa lokal (kripto: WIB)
  chart = LightweightCharts.createChart(el, {
    layout: { background: { color: 'transparent' }, textColor: '#8b98a5' },
    grid: { vertLines: { color: '#1e2731' }, horzLines: { color: '#1e2731' } },
    timeScale: { timeVisible: iv === '15m', secondsVisible: false },
    autoSize: true,
  });
  const cs = chart.addCandlestickSeries({ upColor: '#22c55e', downColor: '#ef4444', borderVisible: false, wickUpColor: '#22c55e', wickDownColor: '#ef4444' });
  cs.setData(bars.map((b) => ({ time: b.ts + off, open: b.open, high: b.high, low: b.low, close: b.close })));
  const closes = bars.map((b) => b.close);
  [
    [9, '#3b82f6'],
    [21, '#f59e0b'],
  ].forEach(([p, color]) => {
    const e = emaJs(closes, p);
    const ls = chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
    ls.setData(bars.map((b, i) => (e[i] === null ? null : { time: b.ts + off, value: e[i] })).filter(Boolean));
  });
  const s = d.signal;
  if (s && s.entry) {
    cs.createPriceLine({ price: s.entry, color: '#8b98a5', lineStyle: 2, title: 'Entry' });
    cs.createPriceLine({ price: s.target, color: '#22c55e', lineStyle: 2, title: 'Target' });
    cs.createPriceLine({ price: s.stop_loss, color: '#ef4444', lineStyle: 2, title: 'Stop' });
  }
  chart.timeScale().fitContent();
}

// ===== Watchlist =====
async function viewWatchlist() {
  const list = await api('/watchlist');
  $app.innerHTML = `<h1>Watchlist</h1><div class="card">${
    list.length
      ? `<div class="table-wrap"><table><thead><tr><th>Saham</th><th>Harga</th><th>Sinyal</th><th>Skor</th></tr></thead><tbody>${list
          .map(
            (r) => `<tr class="click" data-s="${esc(r.symbol)}"><td><b>${esc(r.symbol)}</b><div class="muted small">${esc(r.name)}</div></td>
            <td>${fmt(r.price)}</td><td>${r.action ? `<span class="badge ${r.action}">${labelAction(r.action, r.market)}</span>` : '–'}</td><td>${fmt(r.score, 0)}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="muted">Watchlist kosong. Buka detail saham lalu tekan "Tambah ke watchlist".</p>'
  }</div>`;
  document.querySelectorAll('tr[data-s]').forEach((tr) => (tr.onclick = () => (location.hash = '#/stock/' + encodeURIComponent(tr.dataset.s))));
}

// ===== Headadmin =====
// ===== Inbox headadmin: pesan & konfirmasi pembayaran =====
async function renderInbox() {
  const el = document.getElementById('inbox');
  if (!el) return;
  let d;
  try { d = await api('/admin/inbox'); } catch (e) { el.innerHTML = ''; return; }
  contactInfo = null;
  await getContact();
  const waTo = (contact, text) => {
    if (!/^[+\d\s().-]{8,20}$/.test(String(contact || '').trim())) return null;
    let n = String(contact || '').replace(/[^0-9]/g, '');
    if (n.startsWith('0')) n = '62' + n.slice(1);
    return n.length >= 9 && n.length <= 15 ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
  };
  const check = d.orders.filter((o) => o.status === 'menunggu_cek');
  const waiting = d.orders.filter((o) => o.status === 'menunggu_bayar');
  const newMsg = d.messages.filter((m) => m.status === 'baru');
  const orderRow = (o) => `<div class="card" style="margin:0 0 8px;padding:10px;${o.status === 'menunggu_cek' ? 'border-color:#22c55e' : ''}">
    <div class="small"><b>#${o.id} · ${esc(o.plan)} · ${rupiah(o.amount_idr)}</b> · <span class="muted">${esc(o.created_at)}</span></div>
    <div class="small">${esc(o.name || '')} · ${esc(o.email)}</div>
    <div class="small ${ORDER_LABEL[o.status][1]}" style="margin:4px 0">${ORDER_LABEL[o.status][0]}${o.note ? ` · <span class="muted">"${esc(o.note)}"</span>` : ''}${o.admin_note ? ` · <span class="muted">${esc(o.admin_note)}</span>` : ''}</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${o.has_proof ? `<a class="btn ghost-link" href="/api/admin/orders/${o.id}/proof" target="_blank">📎 Lihat bukti</a>` : ''}${o.status === 'menunggu_cek' || o.status === 'menunggu_bayar' ? `<button data-ok="${o.id}">✅ Setujui & aktifkan</button><button class="ghost" data-no="${o.id}">Tolak</button>` : ''}</div></div>`;
  el.innerHTML = `<div class="card" style="border:1px solid ${check.length || newMsg.length ? '#22c55e' : 'var(--line)'}">
    <h2 style="margin-top:0">📥 Inbox & pembayaran ${check.length + newMsg.length ? `<span class="badge SELL">${check.length + newMsg.length} baru</span>` : ''}</h2>
    ${!contactInfo.wa ? '<p class="warn small">Nomor WA admin belum diisi. Isi di kartu "Kontak WA & info pembayaran" di bawah agar calon user bisa menghubungi Anda.</p>' : ''}
    <div class="grid g4" style="margin-bottom:10px"><div class="stat"><span class="muted small">Perlu dicek</span><b class="${check.length ? 'up' : ''}">${check.length}</b></div><div class="stat"><span class="muted small">Belum bayar</span><b>${waiting.length}</b></div><div class="stat"><span class="muted small">Pesan baru</span><b>${newMsg.length}</b></div><div class="stat"><span class="muted small">Total pesanan</span><b>${d.orders.length}</b></div></div>
    <h2>🧾 Pesanan lisensi</h2>${d.orders.length ? d.orders.filter((o) => o.status !== 'batal').slice(0, 25).map(orderRow).join('') : '<p class="muted small">Belum ada pesanan.</p>'}
    <h2 style="margin-top:14px">✉️ Pesan</h2>
    ${d.messages.length ? d.messages.slice(0, 30).map((m) => { const w = waTo(m.contact, `Halo ${m.name || ''}, ini admin JTRADING menanggapi pesan Anda: "${String(m.body).slice(0, 80)}"`); return `<div class="card" style="margin:0 0 8px;padding:10px">
      <div class="small"><b>${esc(m.name || m.email || 'Tamu')}</b> · ${esc(m.contact || m.email || '')} · <span class="pill">${esc(m.topic)}</span> · <span class="muted">${esc(m.created_at)}</span></div>
      <p style="margin:6px 0">${esc(m.body)}</p>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><select data-ms="${m.id}" style="width:auto">${['baru', 'diproses', 'selesai'].map((x) => `<option ${x === m.status ? 'selected' : ''}>${x}</option>`).join('')}</select>
      <input data-mn="${m.id}" value="${esc(m.admin_note)}" placeholder="catatan follow-up" style="flex:1 1 160px">${w ? `<a class="btn wa-btn" href="${w}" target="_blank" rel="noopener">💬 Balas WA</a>` : m.contact && m.contact.includes('@') ? `<a class="btn ghost-link" href="mailto:${esc(m.contact)}">✉️ Email</a>` : ''}</div></div>`; }).join('') : '<p class="muted small">Belum ada pesan.</p>'}
  </div>`;
  el.querySelectorAll('[data-ok]').forEach((b) => (b.onclick = async () => { b.disabled = true; try { await api(`/admin/orders/${b.dataset.ok}/approve`, { method: 'POST', body: {} }); toast('Disetujui, lisensi aktif'); renderInbox(); } catch (e) { toast(e.message, true); b.disabled = false; } }));
  el.querySelectorAll('[data-no]').forEach((b) => (b.onclick = async () => { const note = prompt('Alasan ditolak (dilihat pembeli):') || ''; await api(`/admin/orders/${b.dataset.no}/reject`, { method: 'POST', body: { admin_note: note } }); renderInbox(); }));
  el.querySelectorAll('[data-ms]').forEach((sel) => (sel.onchange = () => api(`/admin/messages/${sel.dataset.ms}`, { method: 'PATCH', body: { status: sel.value } }).then(() => toast('Status disimpan'))));
  el.querySelectorAll('[data-mn]').forEach((inp) => (inp.onchange = () => api(`/admin/messages/${inp.dataset.mn}`, { method: 'PATCH', body: { admin_note: inp.value } }).then(() => toast('Catatan disimpan'))));
}

// ===== Monitoring pengunjung & penggunaan (khusus headadmin) =====
const PATH_LABEL = { '#/ (beranda)': 'Beranda publik', '#/register': 'Halaman daftar', '#/login': 'Halaman masuk', '#/ (dashboard)': 'Dashboard', '#/stock': 'Detail saham', '#/scanner': 'Pemindai', '#/akurasi': 'Akurasi', '#/cuan': 'Cuan 2–5%', '#/evolusi': 'Perkembangan algoritma', '#/panduan': 'Panduan', '#/watchlist': 'Watchlist', '#/admin': 'Headadmin' };
async function renderVisitors(days) {
  const el = document.getElementById('visitors');
  if (!el) return;
  let v;
  try { v = await api('/admin/visitors?days=' + days); } catch (e) { el.innerHTML = `<p class="muted small">Data pengunjung gagal dimuat: ${esc(e.message)}</p>`; return; }
  const t = v.total || { views: 0, visitors: 0, users: 0 };
  const tbl = (title, rows, label = (k) => k) => `<div class="card" style="margin:0"><h2>${title}</h2>${rows.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>Pengunjung</th><th>Dibuka</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(label(r.k ?? '–'))}</td><td>${r.visitors}</td><td>${r.views}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">Belum ada data.</p>'}</div>`;
  const conv = v.funnel.registerPage ? Math.round((v.funnel.newUsers / v.funnel.registerPage) * 100) : null;
  el.innerHTML = `<div class="card">
    <h2 style="margin-top:0">👥 Pengunjung & penggunaan <span class="pill">khusus headadmin</span></h2>
    <div class="tabs">${[1, 7, 30, 90].map((d) => `<button class="${d === days ? '' : 'ghost'}" data-vd="${d}">${d === 1 ? 'Hari ini' : d + ' hari'}</button>`).join('')}</div>
    <div class="grid g4" style="margin-bottom:12px">
      <div class="stat"><span class="muted small">Pengunjung unik</span><b>${t.visitors}</b></div>
      <div class="stat"><span class="muted small">Halaman dibuka</span><b>${t.views}</b></div>
      <div class="stat"><span class="muted small">Buka halaman daftar → akun baru</span><b>${v.funnel.registerPage} → ${v.funnel.newUsers}</b><span class="small muted">${conv === null ? '' : 'konversi ±' + conv + '%'}</span></div>
      <div class="stat"><span class="muted small">User login yang aktif</span><b>${t.users}</b></div>
    </div>
    <div class="grid g3" style="margin-bottom:12px">
      ${tbl('📅 Per hari', v.byDay)}
      ${tbl('🧭 Halaman & fitur dipakai', v.byPath, (k) => PATH_LABEL[k] || k)}
      ${tbl('🔗 Sumber link', v.byRef)}
    </div>
    <div class="grid g3" style="margin-bottom:12px">
      ${tbl('📱 Perangkat', v.byDevice)}
      ${tbl('💻 Sistem & browser', v.byOs.map((r) => ({ ...r })).concat(v.byBrowser))}
      ${tbl('📍 Kota', v.byCity)}
    </div>
    <div class="grid g3" style="margin-bottom:12px">
      ${tbl('🌍 Negara', v.byCountry)}
      ${tbl('📈 Saham paling sering dibuka', v.byStock, (k) => sy(k))}
    </div>
    <details><summary class="small">Kunjungan terbaru (${v.recent.length})</summary><div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Pengunjung</th><th>Halaman</th><th>Perangkat</th><th>Lokasi</th><th>Sumber</th></tr></thead><tbody>${v.recent.map((r) => `<tr><td class="small">${esc(new Date(r.at * 1000).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }))}</td><td class="small">${r.email ? esc(r.email) : 'Tamu #' + esc(r.vid.slice(-5))}</td><td class="small">${esc(PATH_LABEL[r.path] || r.path)}${r.detail ? ' · ' + esc(sy(r.detail)) : ''}</td><td class="small">${esc(r.device || '')}<div class="muted">${esc(r.os || '')} · ${esc(r.browser || '')}</div></td><td class="small">${esc([r.city, r.region, r.country].filter(Boolean).join(', ') || '–')}</td><td class="small">${esc(r.ref || '–')}</td></tr>`).join('')}</tbody></table></div></details>
    <p class="small muted" style="margin-bottom:0">Lokasi adalah perkiraan kota dari jaringan (bukan alamat rumah/GPS); alamat IP tidak disimpan. Bot dan pratinjau link (WhatsApp, Telegram) tidak dihitung. Tip: pakai link dengan sumber, mis. <b>…/daftar?ref=lynkid</b> atau <b>…/daftar?ref=hometech</b>, agar terlihat asal pengunjung.</p>
  </div>`;
  el.querySelectorAll('[data-vd]').forEach((b) => (b.onclick = () => renderVisitors(Number(b.dataset.vd))));
}

// ===== Skor kecerdasan JTRADING (khusus headadmin) =====
let iqTimer = 0;
async function renderIntelligence() {
  const el = document.getElementById('iq');
  if (!el) return;
  let q;
  try { q = await api('/admin/intelligence'); } catch (e) { el.innerHTML = `<p class="muted small">Skor kecerdasan gagal dimuat: ${esc(e.message)}</p>`; return; }
  const L = q.live, R = q.last20;
  const score = L.direction ?? null;
  const grade = score === null ? ['–', ''] : score >= 60 ? ['Pintar', 'up'] : score >= 52 ? ['Sedikit di atas lempar koin', 'up'] : score >= 48 ? ['Setara lempar koin', ''] : ['Di bawah lempar koin', 'down'];
  const bar = (v) => `<div style="height:10px;background:#1f2937;border-radius:6px;overflow:hidden;margin:6px 0"><div style="width:${Math.max(0, Math.min(100, v ?? 0))}%;height:100%;background:${(v ?? 0) >= 52 ? '#22c55e' : (v ?? 0) >= 48 ? '#eab308' : '#ef4444'}"></div></div>`;
  const bt = q.backtest && q.backtest.chosen;
  const mk = (m) => { const x = q.byMarket[m]; return x.n ? `${m}: arah benar <b>${x.direction}%</b>, untung ${x.profit}% dari ${x.n}, total <span class="${x.pnl >= 0 ? 'up' : 'down'}">${sgn(x.pnl)}</span>` : `${m}: belum ada hasil`; };
  const T = q.tested || {};
  const tt = (k, x) => {
    const a = (T[k] || {}).jam || {}, d = (T[k] || {}).hari || {}, w = (T[k] || {}).minggu || {};
    return `<div class="stat"><span class="muted small">${x}</span><b data-k="tq|${k}" data-v="${a.now ?? d.now ?? ''}">${a.now != null ? fmt(a.now, 1) + '%' : d.now != null ? fmt(d.now, 1) + '%' : '–'}</b>
      <div class="small">vs jam lalu ${dChip('tqj|' + k, a.delta ?? null)}</div><div class="small">vs kemarin ${dChip('tqd|' + k, d.delta ?? null)}</div><div class="small">vs minggu lalu ${dChip('tqw|' + k, w.delta ?? null)}</div></div>`;
  };
  el.innerHTML = `<div class="card" style="border:1px solid var(--accent, #3b82f6)">
    <h2 style="margin-top:0">🧠 Skor kecerdasan JTRADING <span class="pill">khusus headadmin</span></h2>
    <p class="small" style="margin-top:0">Algoritma aktif: <b style="color:#a855f7">🧬 JT-NEXUS</b> (gabungan 17 lapisan, berjalan di server 24 jam walau HP tidak dibuka). <a href="#/evolusi">Lihat perkembangannya ›</a></p>
    <h3 style="margin:4px 0">🧪 Kecerdasan algoritma yang sudah diuji</h3>
    <p class="small muted" style="margin-top:0">% transaksi menang di data uji baru (belum pernah dilihat mesin saat latihan), memakai algoritma yang sedang aktif di tiap saham/koin. Diuji ulang terus-menerus (±6–15 menit sekali). <span class="up">+ ▲</span> = makin pintar, <span class="down">− ▼</span> = menurun dibanding jam/hari/minggu sebelumnya (dihaluskan, tidak dipaksa naik).</p>
    <div class="grid g4">${tt('ALL', 'Semua pasar')}${tt('IDX', '🇮🇩 Saham Indonesia')}${tt('US', '🇺🇸 Saham AS')}${tt('CRYPTO', '🪙 Kripto')}</div>
    <h3 style="margin:12px 0 4px">📡 Kecerdasan live (sinyal nyata)</h3>
    <p class="small muted" style="margin-top:0">Diukur dari ketepatan analisa dibanding pergerakan harga nyata: setiap sinyal live yang selesai dicek, apakah harga benar bergerak ke arah analisa. 50% = setara lempar koin. Angka besar sudah <b>dihaluskan</b> (rata-rata Bayes: hasil nyata digabung anggapan awal 50% seberat 20 sinyal), jadi 1–2 sinyal tidak membuatnya melonjak atau anjlok tajam. Makin banyak sinyal, makin dekat ke angka nyata. Angka nyata tetap ditulis kecil di bawahnya.</p>
    <div class="grid g4">
      <div class="stat"><span class="muted small">Kecerdasan (arah benar)</span><b class="${grade[1]}" data-k="iq|all" data-v="${score ?? ''}">${score ?? '–'}%</b><span class="small ${grade[1]}">${grade[0]}</span><span class="small muted">nyata ${L.directionRaw ?? '–'}%</span></div>
      <div class="stat"><span class="muted small">Untung setelah biaya</span><b class="${(L.profit ?? 0) >= 50 ? 'up' : 'down'}" data-k="iq|profit" data-v="${L.profit ?? ''}">${L.profit ?? '–'}%</b><span class="small muted">nyata ${L.profitRaw ?? '–'}% · ${L.n} sinyal selesai, ${q.periodDays ?? 365} hari</span></div>
      <div class="stat"><span class="muted small">Perubahan kecerdasan</span><b>${dChip('iqtrend', q.trend?.delta ?? null)}</b><span class="small muted">${q.trend?.prev != null ? `sebelum ${q.trend.window} sinyal terakhir: ${q.trend.prev}%` : 'butuh lebih banyak sinyal'}</span></div>
      <div class="stat"><span class="muted small">Uji data baru (mesin)</span><b>${bt ? bt.winRate + '%' : '–'}</b><span class="small muted">${bt ? bt.trades + ' transaksi, ' + sgn(bt.pnl) : ''}</span></div>
    </div>
    ${bar(score)}
    ${q.open && q.open.n ? `<div class="grid g4" style="margin-top:8px">
      <div class="stat"><span class="muted small">⚡ Live sekarang: sinyal berjalan searah analisa</span><b class="${q.open.rightSoFar * 2 >= q.open.n ? 'up' : 'down'}" data-k="iq|openRight" data-v="${Math.round((q.open.rightSoFar / q.open.n) * 1000) / 10}">${fmt((q.open.rightSoFar / q.open.n) * 100, 1)}%</b><span class="small muted">${q.open.rightSoFar} dari ${q.open.n} sinyal</span></div>
      <div class="stat"><span class="muted small">⚡ Rata-rata gerak sinyal berjalan</span><b class="${(q.open.avgMove ?? 0) >= 0 ? 'up' : 'down'}" data-k="iq|openMove" data-v="${q.open.avgMove ?? ''}">${q.open.avgMove === null ? '–' : sgn(q.open.avgMove)}</b><span class="small muted">berubah tiap harga baru</span></div>
      <div class="stat"><span class="muted small">Diperbarui</span><b style="font-size:1.1em">${esc(new Date().toLocaleTimeString('id-ID'))}</b><span class="small muted">otomatis tiap 30 detik</span></div></div>` : ''}
    <div class="grid g4" style="margin-top:8px">${['IDX', 'US', 'CRYPTO'].map((m) => {
      const x = q.byMarket[m] || { n: 0 };
      const t = q.filters && q.filters[m] && q.filters[m].test && q.filters[m].test.standard;
      const tl = t && t.trades ? `Uji mesin: menang <span style="font-weight:700" class="${t.winRate >= 50 ? 'up' : 'down'}" data-k="iqt|${m}" data-v="${t.winRate}">${fmt(t.winRate, 1)}%</span> dari ${t.trades} · ${sgn(t.exp)}/transaksi` : 'Uji mesin: belum ada';
      return `<div class="stat"><span class="muted small">${MARKET_TAB[m]}</span>${x.n
        ? `<b class="${x.direction >= 50 ? 'up' : 'down'}" data-k="iq|${m}" data-v="${x.direction}">${x.direction}%</b><span class="small muted">live: ${x.n} sinyal · nyata ${x.directionRaw}% · untung ${x.profitRaw}%</span>`
        : `<b class="${t && t.trades ? (t.winRate >= 50 ? 'up' : 'down') : 'muted'}" data-k="iq|${m}" data-v="${t && t.trades ? t.winRate : ''}">${t && t.trades ? fmt(t.winRate, 1) + '%' : '–'}</b><span class="small muted">belum ada hasil live, angka dari uji</span>`}
        <div class="small muted" style="margin-top:4px">${tl}</div></div>`;
    }).join('')}</div>
    <p class="small" style="margin:6px 0">${mk('IDX')}<br>${mk('US')}<br>${mk('CRYPTO')}<br>Sinyal masih berjalan: ${q.open.n ? `${q.open.rightSoFar} dari ${q.open.n} sudah bergerak ke arah analisa` : 'tidak ada'} · Rata-rata gerak per sinyal: ${L.avgMove === null ? '–' : sgn(L.avgMove)} · Kena target penuh: ${L.target}</p>
    ${q.byDay.length ? `<details><summary class="small">Tren harian (14 hari)</summary><div class="table-wrap"><table><thead><tr><th>Tanggal</th><th>Sinyal</th><th>Arah benar</th><th>Untung</th><th>Total</th></tr></thead><tbody>${q.byDay.map((d) => `<tr><td>${esc(d.day)}</td><td>${d.n}</td><td class="${d.directionRaw >= 50 ? 'up' : 'down'}">${d.directionRaw}%</td><td>${d.profitRaw}%</td><td class="${d.pnl >= 0 ? 'up' : 'down'}">${sgn(d.pnl)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
    <p class="small muted" style="margin-bottom:0">Cara mesin memaksa dirinya membaik: terus-menerus (±6–15 menit sekali), setiap hari, belajar ulang bobot ${q.learning.stocks} saham (${q.learning.improved} lebih baik dari standar), menyetel aturan Mode Ketat, jarak stop/target, cara keluar, dan filter masuk, lalu hanya memakai yang lolos uji. Tiap sinyal live yang benar/salah langsung menggeser bobot faktor; saham yang terus gagal diblokir.${q.trainedAt ? ' Terakhir belajar: ' + esc(new Date(q.trainedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })) + '.' : ''}</p>
  </div>`;
  applyFlash(el);
  applyDelta(el);
  // Diperbarui tiap 30 detik selama dashboard terbuka: angka berkedip hijau bila naik, merah bila turun.
  if (!iqTimer) iqTimer = setInterval(() => {
    if (!document.getElementById('iq')) { clearInterval(iqTimer); iqTimer = 0; return; }
    if (!document.hidden) renderIntelligence();
  }, 30000);
}

async function renderTelegram() {
  const el = document.getElementById('tgcard');
  if (!el) return;
  const st = await api('/admin/telegram').catch(() => null);
  if (!st) return (el.innerHTML = '<h2>🔔 Notifikasi Telegram (kripto)</h2><p class="muted small">Gagal memuat.</p>');
  const steps = `<details ${st.hasToken ? '' : 'open'}><summary class="small"><b>Cara membuat bot (dari HP, ±2 menit)</b></summary><ol class="small">
    <li>Buka Telegram, cari <b>@BotFather</b> (centang biru), ketuk <b>Mulai</b>.</li>
    <li>Ketik <code>/newbot</code>. Isi nama bot, mis. <i>JTRADING Kripto</i>.</li>
    <li>Isi username yang berakhiran <b>bot</b>, mis. <i>jtrading_kripto_bot</i>.</li>
    <li>BotFather membalas dengan <b>token</b> (angka:huruf panjang). Tekan lama pesan itu → <b>Salin</b>.</li>
    <li>Tempel token di kolom di bawah, ketuk <b>Simpan token</b>. Jangan kirim token ke siapa pun, termasuk di chat.</li>
    <li>Ketuk <b>Buka bot & hubungkan</b> → di Telegram ketuk <b>Mulai/Start</b> → kembali ke sini, ketuk <b>Cek koneksi</b>.</li></ol></details>`;
  el.innerHTML = `<h2>🔔 Notifikasi Telegram (kripto)</h2>
    <p class="small">Status: ${st.linked ? `<b class="up">✅ Terhubung</b> ke @${esc(st.bot)}` : st.hasToken ? `<b class="warn">Token tersimpan (@${esc(st.bot)}), chat belum terhubung</b>` : '<b>Belum diatur</b>'}</p>
    <p class="muted small">Pesan dikirim saat muncul sinyal <b>BELI kripto</b> baru yang lolos filter inti Mode Ketat (skor ≥${JT.MIN_BUY_SCORE}, faktor searah ≥75%, tren harian naik, RSI ≤70). Isi: harga masuk, stop-loss, target, alasan, hasil uji 30 hari, contoh ukuran posisi, dan disclaimer. Maks. 1 sinyal terbuka per koin.</p>
    ${steps}
    <form id="tgform" class="row"><div style="flex:3"><label>Token bot dari BotFather ${st.hasToken ? '(tersimpan; isi lagi hanya untuk mengganti)' : ''}</label><input name="token" autocomplete="off" placeholder="123456789:AA..." /></div><div><button>Simpan token</button></div></form>
    <p style="display:flex;gap:8px;flex-wrap:wrap">
      ${st.linkUrl ? `<a class="btn" href="${esc(st.linkUrl)}" target="_blank" rel="noopener"><button type="button">📲 Buka bot & hubungkan</button></a><button type="button" class="ghost" id="tglink">Cek koneksi</button>` : ''}
      ${st.linked ? '<button type="button" id="tgtest">Kirim pesan contoh</button>' : ''}
      ${st.hasToken ? '<button type="button" class="ghost" id="tgdel">Putuskan</button>' : ''}</p>`;
  document.getElementById('tgform').onsubmit = async (ev) => {
    ev.preventDefault();
    const token = new FormData(ev.target).get('token');
    if (!token) return toast('Tempel token dulu', true);
    await api('/admin/telegram', { method: 'PUT', body: { token } }).then(() => { toast('Token benar, bot ditemukan'); renderTelegram(); }).catch((e) => toast(e.message, true));
  };
  const on = (id, fn) => document.getElementById(id) && (document.getElementById(id).onclick = fn);
  on('tglink', async () => {
    const r = await api('/admin/telegram/link', { method: 'POST' }).catch((e) => (toast(e.message, true), null));
    if (r) { toast(r.found ? 'Terhubung! Cek pesan di Telegram' : 'Belum ketemu. Ketuk Mulai/Start di bot dulu, lalu coba lagi', !r.found); renderTelegram(); }
  });
  on('tgtest', () => api('/admin/telegram/test', { method: 'POST' }).then(() => toast('Pesan contoh terkirim')).catch((e) => toast(e.message, true)));
  on('tgdel', () => api('/admin/telegram', { method: 'DELETE' }).then(() => { toast('Telegram diputus'); renderTelegram(); }).catch((e) => toast(e.message, true)));
}

/** Retensi data: bawaan hanya menghitung (dry-run). Penghapusan baru aktif setelah headadmin mengetik persetujuan. */
async function renderRetention() {
  const el = document.getElementById('retcard');
  if (!el) return;
  let r;
  try { r = await api('/admin/retention'); } catch (e) { el.innerHTML = `<h2>🧹 Pemeliharaan data lama</h2><p class="muted small">Gagal memuat: ${esc(e.message)}</p>`; return; }
  const on = r.mode === 'aktif', rep = r.report;
  const by = new Map(((rep && rep.rows) || []).map((x) => [x.id, x]));
  el.innerHTML = `<h2>🧹 Pemeliharaan data lama</h2>
    <p class="small">Status: ${on ? '<b class="down">PENGHAPUSAN AKTIF</b> (maks. 2.000 baris per tabel per hari)' : '<b class="up">DRY-RUN</b>, hanya menghitung, tidak ada data yang dihapus'}.</p>
    <div class="table-wrap"><table><thead><tr><th>Data</th><th>Disimpan</th><th>Baris terdampak</th>${on ? '<th>Dihapus terakhir</th>' : ''}</tr></thead><tbody>${r.policies.map((p) => { const x = by.get(p.id); return `<tr><td>${esc(p.label)}<div class="muted small">${esc(p.table)}</div></td><td>${p.days ? fmt(p.days, 0) + ' hari' : 'sampai kedaluwarsa'}</td><td>${x && x.affected !== null ? fmt(x.affected, 0) : '–'}</td>${on ? `<td>${x ? fmt(x.deleted, 0) : '–'}</td>` : ''}</tr>`; }).join('')}</tbody></table></div>
    <p class="small muted">${rep ? `Dihitung ${esc(timeStr(rep.at))}, total ${fmt(rep.total, 0)} baris terdampak.` : 'Belum pernah dihitung.'} Riwayat sinyal, akurasi, akun, lisensi, dan watchlist tidak pernah masuk daftar ini.</p>
    <p style="display:flex;gap:8px;flex-wrap:wrap"><button id="retdry" class="ghost">Hitung sekarang (dry-run)</button>${on ? '<button id="retoff">Matikan penghapusan</button>' : ''}</p>
    ${on ? '' : `<details><summary class="small">Setujui penghapusan otomatis</summary><p class="small">Baris di atas akan dihapus bertahap dan tidak bisa dikembalikan. Jalankan dry-run dulu, lalu ketik <b>HAPUS DATA LAMA</b>.</p>
    <form id="retform" class="row"><div><input name="confirm" autocomplete="off" placeholder="HAPUS DATA LAMA" /></div><div><button class="danger">Aktifkan</button></div></form></details>`}`;
  const put = (body) => api('/admin/retention', { method: 'PUT', body }).then(() => renderRetention()).catch((e) => toast(e.message, true));
  document.getElementById('retdry').onclick = async (ev) => {
    ev.target.disabled = true;
    await api('/admin/retention/preview', { method: 'POST' }).then(() => toast('Selesai dihitung, tidak ada data yang dihapus')).catch((e) => toast(e.message, true));
    renderRetention();
  };
  const off = document.getElementById('retoff'), form = document.getElementById('retform');
  if (off) off.onclick = () => put({ mode: 'dry-run' });
  if (form) form.onsubmit = (ev) => { ev.preventDefault(); put({ mode: 'aktif', confirm: new FormData(form).get('confirm') }); };
}

async function viewAdmin() {
  if (!isAdmin()) throw new Error('Hanya headadmin');
  const [stats, users, pl, symbols, settings] = await Promise.all([
    api('/admin/stats'),
    api('/admin/users'),
    api('/admin/plans'),
    api('/admin/symbols'),
    api('/admin/settings'),
  ]);
  const act = stats.activity || {};
  const cnt = (st) => (stats.users.find((u) => u.status === st) || { n: 0 }).n;
  const planOpts = pl.plans.filter((p) => p.active).map((p) => `<option value="${p.id}">${esc(p.name)} (${rupiah(p.price_idr)}/${p.duration_days} hr)</option>`).join('');
  setTimeout(renderIntelligence, 0);
  setTimeout(() => renderVisitors(7), 0);
  setTimeout(renderInbox, 0);
  setTimeout(renderRetention, 0);
  $app.innerHTML = `<h1>Dashboard Headadmin</h1><div id="inbox"></div><div id="iq"><p class="muted small">Menghitung skor kecerdasan JTRADING…</p></div><div id="visitors"></div>
    <div class="grid g4" style="margin-bottom:16px">
      <div class="stat"><span class="muted small">User aktif</span><b>${cnt('active')}</b></div>
      <div class="stat"><span class="muted small">Menunggu aktivasi</span><b class="${cnt('pending') ? 'down' : ''}">${cnt('pending')}</b></div>
      <div class="stat"><span class="muted small">Lisensi aktif</span><b>${stats.activeLicenses}</b></div>
      <div class="stat"><span class="muted small">Pendapatan 30 hari</span><b>${rupiah(stats.revenue30d)}</b></div>
    </div>
    <div class="grid g4" style="margin-bottom:16px">
      <div class="stat"><span class="muted small"><span class="dot on"></span>Online sekarang</span><b class="up">${act.online ?? 0}</b></div>
      <div class="stat"><span class="muted small">Aktif 24 jam</span><b>${act.active24h ?? 0}</b></div>
      <div class="stat"><span class="muted small">Login 24 jam</span><b>${act.logins24h ?? 0}</b></div>
      <div class="stat"><span class="muted small">User baru 7 hari</span><b>${act.new7d ?? 0}</b></div>
    </div>

    <div class="card"><h2>Pengguna</h2><div class="table-wrap"><table>
      <thead><tr><th>Nama / email</th><th>Role</th><th>Status</th><th>Terakhir aktif</th><th>Login terakhir</th><th>Perangkat / lokasi</th><th>Login</th><th>Lisensi</th><th>Aksi</th></tr></thead>
      <tbody>${users
        .map(
          (u) => `<tr><td><span class="dot ${u.online ? 'on' : ''}" title="${u.online ? 'online' : 'offline'}"></span><b>${esc(u.name)}</b><div class="muted small">${esc(u.email)}</div></td><td>${esc(u.role)}</td><td>${esc(u.status)}</td>
          <td class="small">${u.online ? '<b class="up">online</b>' : esc(ago(u.last_seen_at))}</td>
          <td class="small muted">${esc(u.last_login_at || '–')}</td>
          <td class="small">${esc(deviceName(u.device))}<div class="muted">${esc(u.location || '–')}</div></td>
          <td class="small">${u.login_count ?? 0}×<div class="muted">${u.sessions ?? 0} sesi · ${u.watchlist_count ?? 0} watchlist</div></td>
          <td>${u.plan ? esc(u.plan) + '<div class="muted small">s/d ' + esc(u.license_expires) + '</div>' : '<span class="muted">–</span>'}</td>
          <td>${u.id === me.user.id ? '<span class="muted small">Anda</span>' : `<button class="ghost" data-grant="${u.id}" data-name="${esc(u.name)}">Beri lisensi</button>
            ${u.status === 'suspended' ? `<button class="ghost" data-st="${u.id}" data-v="active">Aktifkan</button>` : `<button class="danger" data-st="${u.id}" data-v="suspended">Nonaktifkan</button>`}
            <button class="ghost" data-lic="${u.id}">Riwayat</button>
            ${u.sessions ? `<button class="ghost" data-kick="${u.id}">Paksa keluar</button>` : ''}`}</td></tr>`,
        )
        .join('')}</tbody></table></div>
      <form id="grant" class="hidden card" style="margin-top:12px;background:var(--panel2)"><h2 id="grantTitle"></h2>
        <input type="hidden" name="user_id" />
        <div class="row"><div><label>Paket</label><select name="plan_id">${planOpts}</select></div>
        <div><label>Durasi (hari, kosong = default paket)</label><input name="days" type="number" min="1" /></div>
        <div><label>Dibayar (Rp)</label><input name="paid_idr" type="number" min="0" value="0" /></div>
        <div><label>Ref. pembayaran</label><input name="payment_ref" placeholder="mis. transfer BCA 06/12" /></div></div>
        <p><button>Aktifkan lisensi</button> <button type="button" class="ghost" id="grantCancel">Batal</button></p></form>
      <div id="licList"></div></div>

    <div class="card"><h2>💬 Kontak WA & info pembayaran</h2>
      <form id="payset"><label>Nomor WA headadmin (mis. 0812xxxx)</label><input name="admin_wa" inputmode="tel" value="${esc(settings.admin_wa ?? '')}" placeholder="08xxxxxxxxxx" />
      <label>Info pembayaran yang dilihat pembeli (rekening, e-wallet, atas nama)</label><textarea name="pay_info" rows="4" maxlength="1000" style="width:100%;padding:9px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text);font:inherit" placeholder="BCA 1234567890 a.n. ...&#10;DANA/OVO/GoPay 08xx a.n. ...">${esc(settings.pay_info ?? '')}</textarea>
      <label>Gambar QRIS (opsional) ${settings.qris ? '· <span class="up">sudah ada</span> <a href="/api/public/qris" target="_blank">lihat</a>' : ''}</label><input type="file" accept="image/*" id="qrisfile" />
      ${settings.qris ? '<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="qrisdel" style="width:auto"> Hapus QRIS</label>' : ''}
      <p><button>Simpan</button></p></form>
      <p class="muted small">Nomor WA dipakai untuk tombol "Chat WA admin" di semua halaman dan tombol konfirmasi pembayaran. Info pembayaran tampil di halaman Langganan setelah user memilih paket.</p></div>

    <div class="card" id="tgcard"><h2>🔔 Notifikasi Telegram (kripto)</h2><p class="muted small">Memuat…</p></div>

    <div class="card"><h2>Trial untuk pendaftar baru</h2>
      <form id="trial" class="row"><div><label>Lama trial (hari, 0 = tanpa trial)</label><input name="trial_days" type="number" min="0" max="30" value="${esc(settings.trial_days ?? 0)}" /></div>
      <div><label>Paket trial</label><select name="trial_plan">${pl.plans.map((p) => `<option value="${esc(p.code)}" ${p.code === settings.trial_plan ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div><button>Simpan</button></div></form>
      <p class="muted small">Dengan trial, pendaftar baru langsung bisa mencoba fitur tanpa menunggu aktivasi Anda.</p></div>

    <div class="card"><h2>Paket lisensi &amp; fitur</h2><div class="table-wrap"><table>
      <thead><tr><th>Paket</th><th>Harga (Rp)</th><th>Hari</th>${pl.features.map((f) => `<th title="${esc(f.description)}">${esc(f.name)}</th>`).join('')}<th>Aktif</th><th></th></tr></thead>
      <tbody>${pl.plans
        .map(
          (p) => `<tr data-plan="${p.id}"><td><input name="name" value="${esc(p.name)}" /></td><td><input name="price_idr" type="number" value="${p.price_idr}" style="width:110px" /></td>
          <td><input name="duration_days" type="number" value="${p.duration_days}" style="width:70px" /></td>
          ${pl.features.map((f) => `<td class="center"><input type="checkbox" data-f="${esc(f.code)}" ${p.features.includes(f.code) ? 'checked' : ''} style="width:auto" /></td>`).join('')}
          <td class="center"><input type="checkbox" name="active" ${p.active ? 'checked' : ''} style="width:auto" /></td><td><button class="ghost" data-saveplan="${p.id}">Simpan</button></td></tr>`,
        )
        .join('')}</tbody></table></div>
      <form id="newplan" class="row" style="margin-top:12px"><div><label>Kode paket baru</label><input name="code" required placeholder="mis. vip" /></div>
        <div><label>Nama</label><input name="name" required /></div><div><label>Harga (Rp)</label><input name="price_idr" type="number" value="0" /></div>
        <div><label>Hari</label><input name="duration_days" type="number" value="30" /></div><div><button>Tambah paket</button></div></form></div>

    <div class="card"><h2>Saham yang dipantau</h2>
      <p class="muted small">Batas gratis: sekitar 20–40 saham. Semakin banyak saham, semakin jarang tiap saham diperbarui.</p>
      <form id="addsym" class="row"><div><label>Kode (mis. BBCA atau AAPL)</label><input name="symbol" required /></div>
        <div><label>Nama</label><input name="name" /></div><div><label>Bursa</label><select name="market"><option>IDX</option><option>US</option></select></div>
        <div><button>Tambah</button></div></form>
      <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Kode</th><th>Nama</th><th>Bursa</th><th>Update harga</th><th>Update berita</th><th></th></tr></thead>
      <tbody>${symbols
        .map(
          (s) => `<tr><td><a href="#/stock/${encodeURIComponent(s.symbol)}">${esc(s.symbol)}</a></td><td>${esc(s.name)}</td><td>${esc(s.market)}</td>
          <td class="small muted">${esc(s.last_intraday_at || '–')}</td><td class="small muted">${esc(s.last_news_at || '–')}</td>
          <td><button class="ghost" data-sym="${esc(s.symbol)}" data-act="${s.active ? 0 : 1}">${s.active ? 'Matikan' : 'Hidupkan'}</button></td></tr>`,
        )
        .join('')}</tbody></table></div>
      <p><button id="refresh" class="ghost">Ambil data sekarang</button> <span class="muted small">Otomatis tiap 1–2 menit: kripto 24 jam, saham saat bursa buka (tiap saham/koin diperbarui ±tiap 4–5 menit karena batas kuota gratis).</span></p>
      <p><button id="learnall" class="ghost">🧠 Latih ulang mesin belajar (semua saham)</button> <span class="muted small">Server sudah melatih otomatis <b>terus-menerus (±6–15 menit sekali), setiap hari</b> (tanpa HP), dan tiap sinyal yang selesai langsung menggeser bobot. Tombol ini hanya latihan tambahan, dihitung di HP Anda.</span></p></div>

    <div class="card"><h2>Akurasi sinyal (live)</h2>${
      stats.accuracy.length
        ? stats.accuracy.map((a) => `<p>${esc(MARKET_TAB[a.market] || a.market)}: ${a.n ? `${fmt((a.wins / a.n) * 100, 2)}% untung setelah biaya dari ${a.n} sinyal selesai, total ${sgn(a.pnl)}` : 'belum ada sinyal beli yang selesai'}.${a.avoid.n ? ` Filter hindari tepat ${fmt(a.avoid.rate, 2)}% dari ${a.avoid.n}.` : ''}</p>`).join('')
        : '<p class="muted">Belum ada sinyal yang selesai.</p>'
    }</div>

    <div class="card" id="retcard"><h2>🧹 Pemeliharaan data lama</h2><p class="muted small">Memuat…</p></div>

    <div class="card"><h2>Log aktivitas</h2><div class="table-wrap"><table><tbody>${stats.audit
      .map((a) => `<tr><td class="small muted">${esc(a.created_at)}</td><td>${esc(a.email || '-')}</td><td>${esc(a.action)}</td><td class="small muted">${esc(String(a.detail).slice(0, 80))}</td></tr>`)
      .join('')}</tbody></table></div></div>`;

  const grant = document.getElementById('grant');
  $app.querySelectorAll('[data-grant]').forEach(
    (b) =>
      (b.onclick = () => {
        grant.classList.remove('hidden');
        grant.user_id.value = b.dataset.grant;
        document.getElementById('grantTitle').textContent = 'Beri lisensi untuk ' + b.dataset.name;
        grant.scrollIntoView({ behavior: 'smooth' });
      }),
  );
  document.getElementById('grantCancel').onclick = () => grant.classList.add('hidden');
  $app.querySelectorAll('[data-kick]').forEach(
    (b) =>
      (b.onclick = async () => {
        await api('/admin/users/' + b.dataset.kick + '/logout', { method: 'POST' }).catch((e) => toast(e.message, true));
        toast('User dikeluarkan dari semua perangkat');
        viewAdmin();
      }),
  );
  renderTelegram();
  document.getElementById('payset').onsubmit = async (ev) => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(ev.target));
    const f = document.getElementById('qrisfile').files[0];
    if (f) fd.qris = await shrinkImage(f, 900, 0.85);
    else if (document.getElementById('qrisdel') && document.getElementById('qrisdel').checked) fd.qris = '';
    await api('/admin/settings', { method: 'PUT', body: fd })
      .then(() => { contactInfo = null; toast('Kontak & info pembayaran disimpan'); })
      .catch((e) => toast(e.message, true));
  };
  document.getElementById('trial').onsubmit = async (ev) => {
    ev.preventDefault();
    await api('/admin/settings', { method: 'PUT', body: Object.fromEntries(new FormData(ev.target)) })
      .then(() => toast('Pengaturan trial disimpan'))
      .catch((e) => toast(e.message, true));
  };
  grant.onsubmit = async (ev) => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(grant));
    if (!fd.days) delete fd.days;
    try {
      await api('/admin/licenses', { method: 'POST', body: fd });
      toast('Lisensi diaktifkan');
      viewAdmin();
    } catch (e) {
      toast(e.message, true);
    }
  };
  $app.querySelectorAll('[data-st]').forEach(
    (b) =>
      (b.onclick = async () => {
        await api('/admin/users/' + b.dataset.st, { method: 'PATCH', body: { status: b.dataset.v } }).catch((e) => toast(e.message, true));
        viewAdmin();
      }),
  );
  $app.querySelectorAll('[data-lic]').forEach(
    (b) =>
      (b.onclick = async () => {
        const list = await api('/admin/users/' + b.dataset.lic + '/licenses');
        document.getElementById('licList').innerHTML = `<h2 style="margin-top:14px">Riwayat lisensi</h2>${
          list.length
            ? `<div class="table-wrap"><table><thead><tr><th>Paket</th><th>Mulai</th><th>Habis</th><th>Dibayar</th><th>Status</th><th></th></tr></thead><tbody>${list
                .map(
                  (l) => `<tr><td>${esc(l.plan)}</td><td class="small">${esc(l.starts_at)}</td><td class="small">${esc(l.expires_at)}</td><td>${rupiah(l.paid_idr)}</td>
                <td>${esc(l.status)}</td><td>${l.status === 'active' ? `<button class="danger" data-revoke="${l.id}">Cabut</button>` : ''}</td></tr>`,
                )
                .join('')}</tbody></table></div>`
            : '<p class="muted">Belum ada lisensi.</p>'
        }`;
        document.querySelectorAll('[data-revoke]').forEach(
          (r) =>
            (r.onclick = async () => {
              await api('/admin/licenses/' + r.dataset.revoke + '/revoke', { method: 'POST' });
              toast('Lisensi dicabut');
              viewAdmin();
            }),
        );
      }),
  );
  $app.querySelectorAll('[data-saveplan]').forEach(
    (b) =>
      (b.onclick = async () => {
        const tr = $app.querySelector(`tr[data-plan="${b.dataset.saveplan}"]`);
        const v = (n) => tr.querySelector(`[name="${n}"]`);
        await api('/admin/plans/' + b.dataset.saveplan, {
          method: 'PUT',
          body: {
            name: v('name').value,
            price_idr: v('price_idr').value,
            duration_days: v('duration_days').value,
            active: v('active').checked,
            features: [...tr.querySelectorAll('[data-f]')].filter((c) => c.checked).map((c) => c.dataset.f),
          },
        })
          .then(() => toast('Paket disimpan'))
          .catch((e) => toast(e.message, true));
      }),
  );
  document.getElementById('newplan').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await api('/admin/plans', { method: 'POST', body: { ...Object.fromEntries(new FormData(ev.target)), features: [] } });
      toast('Paket ditambahkan. Centang fiturnya lalu simpan.');
      viewAdmin();
    } catch (e) {
      toast(e.message, true);
    }
  };
  document.getElementById('addsym').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await api('/admin/symbols', { method: 'POST', body: Object.fromEntries(new FormData(ev.target)) });
      toast(r.symbol + ' ditambahkan');
      viewAdmin();
    } catch (e) {
      toast(e.message, true);
    }
  };
  $app.querySelectorAll('[data-sym]').forEach(
    (b) =>
      (b.onclick = async () => {
        await api('/admin/symbols/' + encodeURIComponent(b.dataset.sym), { method: 'PATCH', body: { active: b.dataset.act === '1' } });
        viewAdmin();
      }),
  );
  document.getElementById('learnall').onclick = () => autoLearn(true);
  document.getElementById('refresh').onclick = async (ev) => {
    ev.target.disabled = true;
    ev.target.textContent = 'Mengambil…';
    try {
      const r = await api('/admin/refresh', { method: 'POST' });
      toast(`Diproses ${r.processed.length} saham${r.errors.length ? ', ' + r.errors.length + ' error' : ''}`, r.errors.length > 0);
      viewAdmin();
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
    }
  };
}
