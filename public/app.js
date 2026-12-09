// StayUnder page: asks our server for data (/api/...) and draws it. No database access here.
const $ = id => document.getElementById(id);
const money = n => (n == null ? '—' : '$' + Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 }));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let trips = [];
let activeTripId = localStorage.getItem('stayunder.trip') || '';

async function api(url, opts = {}) {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}

// ---------- search ----------
async function search(e) {
  if (e) e.preventDefault();
  const q = new URLSearchParams({
    city: $('city').value,
    nights: $('nights').value,
    guests: $('guests').value,
    budget: $('budget').value,
    sort: $('sort').value,
    reliable: $('reliable').checked ? '1' : '0'
  });
  $('status').textContent = 'Searching…';
  try {
    const { results } = await api('/api/search?' + q);
    const n = Number($('nights').value) || 1;
    const order = $('sort').selectedOptions[0].text.toLowerCase();
    $('status').textContent = results.length
      ? `${results.length} stays${$('budget').value ? ' under ' + money($('budget').value) : ''} for ${n} night${n > 1 ? 's' : ''}, sorted by ${order}.`
      : 'No stays match. Try a bigger budget, fewer guests, or untick "Reliable only".';
    $('results').innerHTML = results.map(card).join('');
  } catch (err) {
    $('status').textContent = 'Error: ' + err.message;
  }
}

function inActiveTrip(id) {
  const t = trips.find(x => x._id === activeTripId);
  return !!t && t.items.some(i => i.listing_id === id);
}

function card(l) {
  return `
  <article class="card">
    <img src="${esc(l.image)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
    <div class="body">
      <h3>${esc(l.name)}</h3>
      <p class="where">${esc(l.suburbName || '')}${l.suburbName ? ', ' : ''}${esc(l.marketName || '')} · ${esc(l.property_type || '')} · sleeps ${esc(l.accommodates)}</p>
      <p class="total"><strong>${money(l.totalCost)}</strong> total <span>${money(l.perPersonNight)} per person per night</span></p>
      <p class="breakdown">${money(l.price)}/night${l.cleaningFee ? ' + ' + money(l.cleaningFee) + ' cleaning' : ''}${l.currency && l.currency !== 'USD' ? ` <span class="local">(listed as ${Math.round(l.priceLocal).toLocaleString()} ${esc(l.currency)}/night)</span>` : ''}</p>
      <p class="rating">${l.rating ? '★ ' + l.rating + '/100' : 'No rating'} · ${l.number_of_reviews} reviews · min ${l.minNights} night${l.minNights > 1 ? 's' : ''}</p>
      ${inActiveTrip(l._id)
        ? `<button class="add" data-id="${esc(l._id)}" disabled>✓ In trip</button>`
        : `<button class="add" data-id="${esc(l._id)}">+ Add to trip</button>`}
    </div>
  </article>`;
}

$('results').addEventListener('click', async e => {
  const b = e.target.closest('button.add');
  if (!b) return;
  if (!activeTripId) { alertTrip('Create a trip first (right side).'); return; }
  b.disabled = true;
  try {
    const trip = await api(`/api/trips/${activeTripId}/items`, { method: 'POST', body: JSON.stringify({ listing_id: b.dataset.id }) });
    replaceTrip(trip);
    b.textContent = '✓ Added';
  } catch (err) {
    alertTrip(err.message);
    b.disabled = false;
  }
});

// ---------- trips (saved in MongoDB) ----------
function alertTrip(msg) {
  const el = $('tripview').querySelector('.msg') || Object.assign(document.createElement('p'), { className: 'msg' });
  el.textContent = msg;
  $('tripview').prepend(el);
}

function replaceTrip(t) {
  const i = trips.findIndex(x => x._id === t._id);
  if (i >= 0) trips[i] = t; else trips.unshift(t);
  renderTrips();
}

async function loadTrips() {
  try {
    trips = await api('/api/trips');
  } catch (err) {
    trips = [];
    $('tripview').innerHTML = `<p class="msg">Could not load trips: ${esc(err.message)}</p>`;
  }
  if (!trips.some(t => t._id === activeTripId)) activeTripId = trips[0]?._id || '';
  renderTrips();
}

function renderTrips() {
  $('tripsel').innerHTML = trips.length
    ? trips.map(t => `<option value="${t._id}" ${t._id === activeTripId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')
    : '<option value="">(no trips yet)</option>';
  localStorage.setItem('stayunder.trip', activeTripId);
  const t = trips.find(x => x._id === activeTripId);
  if (!t) { $('tripview').innerHTML = '<p class="empty">Make a trip, then add places from the search.</p>'; return; }
  const spent = t.items.reduce((s, i) => s + i.totalCost, 0);
  const left = t.budget ? t.budget - spent : null;
  $('tripview').innerHTML = `
    <div class="summary">
      <div><span>Planned</span><strong>${money(spent)}</strong></div>
      <div><span>Budget</span><strong>${t.budget ? money(t.budget) : '—'}</strong></div>
      <div class="${left != null && left < 0 ? 'over' : ''}"><span>${left != null && left < 0 ? 'Over by' : 'Left'}</span><strong>${left == null ? '—' : money(Math.abs(left))}</strong></div>
      <div><span>Per person</span><strong>${money(spent / (t.guests || 1))}</strong></div>
    </div>
    <p class="tripmeta">${t.nights} night${t.nights > 1 ? 's' : ''} · ${t.guests} guest${t.guests > 1 ? 's' : ''} · saved in the database</p>
    <ul class="items">
      ${t.items.map(i => `
        <li>
          <img src="${esc(i.image)}" alt="" onerror="this.style.visibility='hidden'">
          <div><b>${esc(i.name)}</b><small>${esc(i.area || '')}${i.area ? ', ' : ''}${esc(i.city || '')} · ${money(i.totalCost)}</small></div>
          <button class="remove" data-id="${esc(i.listing_id)}" title="Remove">×</button>
        </li>`).join('') || '<li class="empty">Nothing added yet.</li>'}
    </ul>
    <button class="deltrip">Delete this trip</button>`;
}

$('tripsel').addEventListener('change', e => { activeTripId = e.target.value; renderTrips(); search(); });

$('newtrip').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const t = await api('/api/trips', {
      method: 'POST',
      body: JSON.stringify({ name: $('tripname').value, budget: $('tripbudget').value || $('budget').value, nights: $('nights').value, guests: $('guests').value })
    });
    activeTripId = t._id;
    replaceTrip(t);
    $('tripname').value = '';
    $('tripbudget').value = '';
  } catch (err) {
    alertTrip(err.message);
  }
});

$('tripview').addEventListener('click', async e => {
  const rm = e.target.closest('button.remove');
  if (rm) {
    replaceTrip(await api(`/api/trips/${activeTripId}/items/${encodeURIComponent(rm.dataset.id)}`, { method: 'DELETE' }));
    return;
  }
  if (e.target.closest('button.deltrip')) {
    if (!confirm('Delete this trip?')) return;
    await api(`/api/trips/${activeTripId}`, { method: 'DELETE' });
    trips = trips.filter(t => t._id !== activeTripId);
    activeTripId = trips[0]?._id || '';
    renderTrips();
  }
});

// ---------- start ----------
(async () => {
  try {
    const rules = await api('/api/rules');
    $('rulehint').textContent = ` (★ ≥ ${rules.minRating}, ≥ ${rules.minReviews} reviews)`;
    const cities = await api('/api/cities');
    $('cities').innerHTML = cities.map(c => `<option value="${esc(c)}">`).join('');
  } catch (_) { /* the search still works without the city list */ }
  $('search').addEventListener('submit', search);
  await loadTrips();   // trips first, so cards already in the trip show "In trip"
  await search();
})();
