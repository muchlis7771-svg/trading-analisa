'use strict';

// ===== Utilitas =====
const $app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n, d) => (n === null || n === undefined || Number.isNaN(n) ? '–' : Number(n).toLocaleString('id-ID', { maximumFractionDigits: d ?? 2 }));
const rupiah = (n) => 'Rp ' + fmt(n, 0);
const timeStr = (ts) => (ts ? new Date(ts * 1000).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
const pct = (a, b) => (a && b ? ((a - b) / b) * 100 : null);

let me = null;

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
    nav.innerHTML = link('#/login', 'Masuk') + link('#/register', 'Daftar');
    return;
  }
  nav.innerHTML =
    link('#/', 'Dashboard') +
    (has('watchlist') ? link('#/watchlist', 'Watchlist') : '') +
    (isAdmin() ? link('#/admin', 'Headadmin') : '') +
    `<button id="logout">Keluar</button>`;
  document.getElementById('logout').onclick = async () => {
    await api('/auth/logout', { method: 'POST' });
    me = null;
    location.hash = '#/login';
  };
}

// ===== Router =====
const routes = [
  [/^#\/login$/, viewLogin],
  [/^#\/register$/, viewRegister],
  [/^#\/stock\/(.+)$/, viewStock],
  [/^#\/watchlist$/, viewWatchlist],
  [/^#\/admin$/, viewAdmin],
  [/^#?\/?$/, viewDashboard],
];

async function router() {
  const h = location.hash || '#/';
  if (!me && !/^#\/(login|register)$/.test(h)) {
    try {
      me = await api('/me');
    } catch {
      location.hash = '#/login';
      return;
    }
  }
  renderNav();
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
window.addEventListener('hashchange', router);
window.addEventListener('DOMContentLoaded', router);

// ===== Login / Daftar =====
function viewLogin() {
  $app.innerHTML = `<div class="card auth"><h1>Masuk</h1>
    <form id="f"><label>Email</label><input name="email" type="email" required autocomplete="email" />
    <label>Password</label><input name="password" type="password" required autocomplete="current-password" />
    <p><button style="width:100%">Masuk</button></p></form>
    <p class="muted small center">Belum punya akun? <a href="#/register">Daftar</a></p></div>`;
  document.getElementById('f').onsubmit = async (ev) => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(ev.target));
    try {
      await api('/auth/login', { method: 'POST', body: fd });
      me = await api('/me');
      location.hash = '#/';
    } catch (e) {
      toast(e.message, true);
    }
  };
}

function viewRegister() {
  $app.innerHTML = `<div class="card auth"><h1>Daftar</h1>
    <form id="f"><label>Nama</label><input name="name" required />
    <label>Email</label><input name="email" type="email" required autocomplete="email" />
    <label>Password (min. 8 karakter)</label><input name="password" type="password" minlength="8" required autocomplete="new-password" />
    <p><button style="width:100%">Buat akun</button></p></form>
    <p class="muted small">Setelah mendaftar, akun perlu diaktifkan headadmin dengan lisensi sebelum fitur analisa bisa dipakai.</p></div>`;
  document.getElementById('f').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await api('/auth/register', { method: 'POST', body: Object.fromEntries(new FormData(ev.target)) });
      me = await api('/me');
      location.hash = '#/';
    } catch (e) {
      toast(e.message, true);
    }
  };
}

// ===== Dashboard =====
let currentMarket = 'IDX';

async function viewDashboard() {
  const markets = [has('signals_idx') && 'IDX', has('signals_global') && 'US'].filter(Boolean);
  if (!markets.length) return viewNoLicense();
  if (!markets.includes(currentMarket)) currentMarket = markets[0];
  $app.innerHTML = `<h1>Sinyal hari ini</h1>
    <div class="tabs">${markets.map((m) => `<button class="${m === currentMarket ? '' : 'ghost'}" data-m="${m}">${m === 'IDX' ? '🇮🇩 Saham Indonesia' : '🇺🇸 Saham AS'}</button>`).join('')}</div>
    <div id="sig"><p class="muted">Memuat sinyal…</p></div>`;
  $app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => ((currentMarket = b.dataset.m), viewDashboard())));
  const [d, cx] = await Promise.all([api('/signals?market=' + currentMarket), api('/context').catch(() => null)]);
  const acc = d.accuracy
    ? `Akurasi sinyal yang sudah selesai: <b>${d.accuracy.winRate}%</b> kena target (${d.accuracy.wins} dari ${d.accuracy.closed}).`
    : 'Akurasi sinyal akan tampil setelah ada sinyal yang selesai (kena target atau stop).';
  const counts = { BUY: 0, SELL: 0, HOLD: 0 };
  d.items.forEach((r) => r.action && counts[r.action]++);
  document.getElementById('sig').innerHTML = `
    ${contextStrip(cx)}
    <div class="grid g4" style="margin-bottom:16px">
      <div class="stat"><span class="muted small">Beli</span><b class="up">${counts.BUY}</b></div>
      <div class="stat"><span class="muted small">Jual / hindari</span><b class="down">${counts.SELL}</b></div>
      <div class="stat"><span class="muted small">Tunggu</span><b>${counts.HOLD}</b></div>
      <div class="stat"><span class="muted small">Saham dipantau</span><b>${d.items.length}</b></div>
    </div>
    <div class="card"><p class="muted small" style="margin-top:0">${acc} Data harga tertunda ±10–15 menit.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Saham</th><th>Harga</th><th>Hari ini</th><th>Sinyal</th><th>Skor</th><th>Aliran dana</th><th>Entry</th><th>Target</th><th>Stop-loss</th><th>Update</th></tr></thead>
      <tbody>${d.items
        .map((r) => {
          const ch = pct(r.price, r.prev_close);
          return `<tr class="click" data-s="${esc(r.symbol)}">
            <td><b>${esc(r.symbol.replace('.JK', ''))}</b><div class="muted small">${esc(r.name)}</div></td>
            <td>${fmt(r.price)}</td>
            <td class="${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}">${ch === null ? '–' : (ch > 0 ? '+' : '') + fmt(ch) + '%'}</td>
            <td>${r.action ? `<span class="badge ${r.action}">${labelAction(r.action, r.market)}</span>` : '<span class="muted small">belum ada data</span>'}</td>
            <td>${fmt(r.score, 0)}</td><td class="small ${flowClass(r.flow)}">${esc(r.flow || '–')}</td><td>${fmt(r.entry)}</td><td class="up">${fmt(r.target)}</td><td class="down">${fmt(r.stop_loss)}</td>
            <td class="muted small">${timeStr(r.generated_at)}</td></tr>`;
        })
        .join('')}</tbody></table></div></div>`;
  document.querySelectorAll('tr[data-s]').forEach((tr) => (tr.onclick = () => (location.hash = '#/stock/' + encodeURIComponent(tr.dataset.s))));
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

function contextStrip(cx) {
  const c = cx && cx.context;
  if (!c) return '';
  const chg = (v) => (v === null || v === undefined ? '' : `<span class="${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v > 0 ? '+' : ''}${fmt(v)}%</span>`);
  const item = (label, val, ch) => `<span class="pill">${label}: <b>${fmt(val)}</b> ${chg(ch)}</span>`;
  return `<div class="card" style="padding:10px 12px"><div class="pill-row">
    ${c.ihsg ? item('IHSG', c.ihsg.price, c.ihsg.changePct) : ''}
    ${c.spx ? item('S&P 500', c.spx.price, c.spx.lastDayPct) : ''}
    ${c.usdidr ? item('USD/IDR', c.usdidr.price, c.usdidr.changePct) : ''}
    ${c.vix ? item('VIX', c.vix.price) : ''}
    <span class="pill">Sentimen makro ID: ${fmt(c.macroId)}</span><span class="pill">Global: ${fmt(c.macroGlobal)}</span>
  </div><p class="muted small" style="margin:6px 0 0">Konteks pasar ini ikut dihitung dalam skor setiap saham. Update ${timeStr(c.updatedAt)}.</p></div>`;
}

function flowClass(f) {
  return f && f.startsWith('Akumulasi') ? 'up' : f && f.startsWith('Distribusi') ? 'down' : 'muted';
}

function labelAction(a, market) {
  if (a === 'BUY') return 'BELI';
  if (a === 'SELL') return market === 'IDX' ? 'JUAL/HINDARI' : 'JUAL';
  return 'TUNGGU';
}

async function viewNoLicense() {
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

// ===== Detail saham =====
let chart = null;

async function viewStock(symbol) {
  $app.innerHTML = '<p class="muted">Memuat…</p>';
  const d = await api('/stock/' + encodeURIComponent(symbol));
  const s = d.signal;
  const inWatch = has('watchlist') ? (await api('/watchlist')).some((w) => w.symbol === d.symbol) : false;
  const last = d.intraday.length ? d.intraday[d.intraday.length - 1] : null;
  const prevClose = d.daily.length > 1 ? d.daily[d.daily.length - 2].close : null;
  const ch = last ? pct(last.close, prevClose) : null;
  const rr = s && s.entry && s.target && s.stop_loss ? Math.abs(s.target - s.entry) / Math.abs(s.entry - s.stop_loss) : null;
  $app.innerHTML = `
    <p><a href="#/">← Dashboard</a></p>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div><h1 style="margin-bottom:0">${esc(d.symbol.replace('.JK', ''))} <span class="muted" style="font-size:15px">${esc(d.name)} · ${d.market}</span></h1>
      <div style="font-size:22px">${fmt(last && last.close)} <span class="${ch > 0 ? 'up' : 'down'}" style="font-size:15px">${ch === null ? '' : (ch > 0 ? '+' : '') + fmt(ch) + '%'}</span></div></div>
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
            s.entry
              ? `<div class="plan"><div><span class="muted small">Entry</span><b>${fmt(s.entry)}</b></div>
                 <div><span class="muted small">Target</span><b class="up">${fmt(s.target)}</b></div>
                 <div><span class="muted small">Stop-loss</span><b class="down">${fmt(s.stop_loss)}</b></div></div>
                 <p class="small muted">Rasio untung:rugi ${fmt(rr, 1)} : 1 · horizon 5 jam – 1 hari bursa.</p>`
              : '<p class="muted">Belum ada setup yang cukup kuat. Sebaiknya tunggu.</p>'
          }
          ${s.action === 'SELL' && d.market === 'IDX' ? '<p class="warn">Untuk IDX, sinyal ini berarti jual jika Anda memegang saham ini, atau hindari beli. Short selling tidak tersedia untuk investor ritel.</p>' : ''}
          <h2 style="margin-top:14px">Alasan</h2><ul class="reasons">${s.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
          <div class="pill-row" style="margin-top:10px">${Object.entries(s.indicators)
            .map(([k, v]) => `<span class="pill">${esc(k)}: ${fmt(v)}</span>`)
            .join('')}</div>`
            : '<p class="muted">Belum ada analisa untuk saham ini. Data akan terisi pada jadwal update berikutnya.</p>'
        }
        <p class="warn" style="margin-top:14px">Bukan jaminan profit. Pasang stop-loss dan batasi risiko per transaksi (misalnya maks. 1–2% modal).</p>
      </div>
    </div>
    <div class="card" id="live"><h2>⚡ Mode per jam (hampir live)</h2><p class="muted">Memuat harga terbaru…</p></div>
    <div class="card" id="proj"><h2>🔮 Proyeksi 1 · 2 · 5 jam</h2><p class="muted">Menghitung dari data 60 hari…</p></div>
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
      ${has('backtest') ? '<p><button id="bt" class="ghost" data-mode="day">Uji akurasi harian (60 hari)</button> <button id="bth" class="ghost" data-mode="hour">Uji akurasi per jam (60 hari)</button></p><div id="btres"></div>' : ''}</div>
    </div>`;

  drawChart(d, '15m');
  $app.querySelectorAll('[data-iv]').forEach(
    (b) =>
      (b.onclick = () => {
        $app.querySelectorAll('[data-iv]').forEach((x) => (x.className = x === b ? '' : 'ghost'));
        drawChart(d, b.dataset.iv);
      }),
  );
  const w = document.getElementById('watch');
  if (w)
    w.onclick = async () => {
      if (w.textContent.startsWith('★')) await api('/watchlist/' + encodeURIComponent(d.symbol), { method: 'DELETE' });
      else await api('/watchlist', { method: 'POST', body: { symbol: d.symbol } });
      w.textContent = w.textContent.startsWith('★') ? '☆ Tambah ke watchlist' : '★ Di watchlist';
    };
  startLive(d);
  startProjection(d);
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
        const r = { mode: bt.dataset.mode, bars: raw.bars.length, ...JT.backtest(raw.bars, raw.daily, raw.market, hour ? JT.PROFILES.hour : JT.PROFILES.day) };
        document.getElementById('btres').innerHTML = `
          <div class="grid g4"><div class="stat"><span class="muted small">Transaksi</span><b>${r.trades}</b></div>
          <div class="stat"><span class="muted small">Win rate</span><b class="${r.winRate >= 50 ? 'up' : 'down'}">${fmt(r.winRate)}%</b></div>
          <div class="stat"><span class="muted small">Total hasil</span><b class="${r.totalPnlPct >= 0 ? 'up' : 'down'}">${fmt(r.totalPnlPct)}%</b></div>
          <div class="stat"><span class="muted small">Drawdown maks</span><b class="down">${fmt(r.maxDrawdownPct)}%</b></div></div>
          <p class="muted small">Mode ${r.mode === 'hour' ? 'per jam (bar 5 menit, maks. tahan 1 jam)' : 'harian (bar 15 menit, maks. tahan 1 hari)'}: simulasi pada ${r.bars} bar (±60 hari), sudah dipotong biaya transaksi perkiraan. Hasil masa lalu tidak menjamin hasil ke depan.
          ${r.totalPnlPct < 0 ? '<b>Strategi ini merugi pada saham ini dalam periode uji. Pertimbangkan untuk tidak mengikuti sinyalnya.</b>' : ''}</p>`;
      } catch (e) {
        toast(e.message, true);
      }
      bt.disabled = false;
      bt.textContent = label;
    };
  });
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
      el.innerHTML = `<h2>⚡ Mode per jam (hampir live)</h2>
        <div style="display:flex;gap:16px;align-items:baseline;flex-wrap:wrap">
          <div style="font-size:24px"><b>${fmt(r.price)}</b></div>
          <div class="muted small">harga per ${timeStr(r.priceTime)}${ageMin !== null ? ` (±${ageMin} menit lalu)` : ''} · diperbarui otomatis tiap 1 menit</div>
        </div>
        ${
          s
            ? `<p>Sinyal 1 jam: <span class="badge ${s.action}">${labelAction(s.action, d.market)}</span> <span class="muted small">skor ${s.score} · keyakinan ${esc(s.confidence)}</span></p>
          ${
            s.entry
              ? `<div class="plan"><div><span class="muted small">Entry</span><b>${fmt(s.entry)}</b></div>
                 <div><span class="muted small">Target</span><b class="up">${fmt(s.target)}</b></div>
                 <div><span class="muted small">Stop-loss</span><b class="down">${fmt(s.stopLoss)}</b></div></div>
                 <p class="muted small">Tahan maksimal ±1 jam. Jika target/stop belum kena, evaluasi ulang.</p>`
              : '<p class="muted">Belum ada setup 1 jam yang kuat. Tunggu.</p>'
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
  if (c && Date.now() - c.at < 5 * 60000) return c.data;
  const data = await api('/stock/' + encodeURIComponent(symbol) + '/bars?interval=' + interval);
  barsCache[k] = { at: Date.now(), data };
  return data;
}

let projTimer = null;
function startProjection(d) {
  clearInterval(projTimer);
  const run = async () => {
    const el = document.getElementById('proj');
    if (!el || !location.hash.startsWith('#/stock/')) return clearInterval(projTimer);
    try {
      const raw = await getBars(d.symbol, '5m');
      const p = JT.project(raw.bars, raw.daily, raw.market, raw.newsSentiment, raw.extra);
      if (!p) {
        el.innerHTML = '<h2>🔮 Proyeksi 1 · 2 · 5 jam</h2><p class="muted">Data 5 menit belum cukup.</p>';
        return;
      }
      const dirCls = (x) => (x === 'naik' ? 'up' : x === 'turun' ? 'down' : 'muted');
      el.innerHTML = `<h2>🔮 Proyeksi 1 · 2 · 5 jam</h2>
        <p class="small muted" style="margin-top:0">Harga acuan ${fmt(p.price)} · kondisi analisa saat ini: <b>${esc(p.bucket)}</b> (skor ${p.score}) · volatilitas ${fmt(p.sigmaPerBarPct)}% per 5 menit</p>
        <div class="table-wrap"><table><thead><tr><th>Horizon</th><th>Arah</th><th>Peluang naik</th><th>Perkiraan tengah</th><th>Rentang 68%</th><th>Rentang 90%</th></tr></thead><tbody>${p.horizons
          .map(
            (h) => `<tr><td><b>${h.hours} jam</b></td><td class="${dirCls(h.direction)}"><b>${h.direction.toUpperCase()}</b></td>
            <td>${h.probUp === null ? '–' : h.probUp + '%'}</td><td>${fmt(h.medianPrice)}</td>
            <td>${fmt(h.low68)} – ${fmt(h.high68)}</td><td class="muted">${fmt(h.low90)} – ${fmt(h.high90)}</td></tr>`,
          )
          .join('')}</tbody></table></div>
        <p class="small"><b>Seberapa bisa dipercaya?</b> Diuji pada data 60 hari saham ini: rentang 68% memuat harga sebenarnya
        ${p.horizons.map((h) => `${h.hours} jam: ${h.bandHitRate68 ?? '–'}%`).join(', ')}; tebakan arah benar
        ${p.horizons.map((h) => `${h.hours} jam: ${h.directionHitRate ?? '–'}%`).join(', ')}.
        ${p.horizons.some((h) => h.directionHitRate !== null && h.directionHitRate < 52) ? '<b class="down">Tebakan arah saham ini tidak lebih baik dari lempar koin. Jangan dijadikan dasar utama.</b>' : ''}</p>
        <p class="muted small">"Peluang naik" dihitung dari kejadian nyata di 60 hari terakhir saat kondisi analisa sama dengan sekarang (${p.horizons[0].samples} kejadian). ${esc(p.note)}</p>`;
    } catch (e) {
      el.innerHTML = `<h2>🔮 Proyeksi</h2><p class="muted">Gagal menghitung: ${esc(e.message)}</p>`;
    }
  };
  run();
  projTimer = setInterval(run, 5 * 60000);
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
  const off = d.market === 'IDX' ? 7 * 3600 : -5 * 3600; // tampilkan jam bursa lokal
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
async function viewAdmin() {
  if (!isAdmin()) throw new Error('Hanya headadmin');
  const [stats, users, pl, symbols] = await Promise.all([api('/admin/stats'), api('/admin/users'), api('/admin/plans'), api('/admin/symbols')]);
  const cnt = (st) => (stats.users.find((u) => u.status === st) || { n: 0 }).n;
  const planOpts = pl.plans.filter((p) => p.active).map((p) => `<option value="${p.id}">${esc(p.name)} (${rupiah(p.price_idr)}/${p.duration_days} hr)</option>`).join('');
  $app.innerHTML = `<h1>Dashboard Headadmin</h1>
    <div class="grid g4" style="margin-bottom:16px">
      <div class="stat"><span class="muted small">User aktif</span><b>${cnt('active')}</b></div>
      <div class="stat"><span class="muted small">Menunggu aktivasi</span><b class="${cnt('pending') ? 'down' : ''}">${cnt('pending')}</b></div>
      <div class="stat"><span class="muted small">Lisensi aktif</span><b>${stats.activeLicenses}</b></div>
      <div class="stat"><span class="muted small">Pendapatan 30 hari</span><b>${rupiah(stats.revenue30d)}</b></div>
    </div>

    <div class="card"><h2>Pengguna</h2><div class="table-wrap"><table>
      <thead><tr><th>Nama / email</th><th>Role</th><th>Status</th><th>Lisensi</th><th>Aksi</th></tr></thead>
      <tbody>${users
        .map(
          (u) => `<tr><td><b>${esc(u.name)}</b><div class="muted small">${esc(u.email)}</div></td><td>${esc(u.role)}</td><td>${esc(u.status)}</td>
          <td>${u.plan ? esc(u.plan) + '<div class="muted small">s/d ' + esc(u.license_expires) + '</div>' : '<span class="muted">–</span>'}</td>
          <td>${u.id === me.user.id ? '<span class="muted small">Anda</span>' : `<button class="ghost" data-grant="${u.id}" data-name="${esc(u.name)}">Beri lisensi</button>
            ${u.status === 'suspended' ? `<button class="ghost" data-st="${u.id}" data-v="active">Aktifkan</button>` : `<button class="danger" data-st="${u.id}" data-v="suspended">Nonaktifkan</button>`}
            <button class="ghost" data-lic="${u.id}">Riwayat</button>`}</td></tr>`,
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
      <p><button id="refresh" class="ghost">Ambil data sekarang</button> <span class="muted small">Biasanya otomatis tiap 10 menit saat bursa buka.</span></p></div>

    <div class="card"><h2>Akurasi sinyal (live)</h2>${
      stats.accuracy.length
        ? stats.accuracy.map((a) => `<p>${esc(a.market)}: ${fmt((a.wins / a.n) * 100, 1)}% kena target dari ${a.n} sinyal selesai</p>`).join('')
        : '<p class="muted">Belum ada sinyal yang selesai.</p>'
    }</div>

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
