// StayUnder page: asks our server for data (/api/...) and draws it. No database access here.
const $ = id => document.getElementById(id);
const money = n => (n == null ? '—' : '$' + Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let trips = [];
let activeTripId = localStorage.getItem('stayunder.trip') || '';
let undoAction = null;
let undoTimer = null;
let cityOptions = [];
let activeCityIndex = -1;

function setFiltersOpen(open) {
  const menu = $('filter-menu');
  const popover = $('filter-popover');
  menu.classList.toggle('is-open', open);
  $('filter-toggle').setAttribute('aria-expanded', String(open));
  popover.setAttribute('aria-hidden', String(!open));
  popover.inert = !open;
}

async function api(url, opts = {}) {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}

function hideUndo() {
  clearTimeout(undoTimer);
  undoTimer = null;
  undoAction = null;
  $('undo-notice').hidden = true;
}

function showUndo(message, action) {
  clearTimeout(undoTimer);
  undoAction = action;
  $('undo-message').textContent = message;
  $('undo-action').disabled = false;
  $('undo-notice').hidden = false;
  undoTimer = setTimeout(hideUndo, 8000);
}

$('undo-action').addEventListener('click', async () => {
  if (!undoAction) return;
  clearTimeout(undoTimer);
  $('undo-action').disabled = true;
  try {
    await undoAction();
    hideUndo();
    const focusTarget = $('trip-stays-panel').hidden ? $('tripsel') : $('trip-stays-tab');
    focusTarget.focus({ preventScroll: true });
  } catch (err) {
    $('undo-message').textContent = `Undo failed: ${err.message}`;
    $('undo-action').disabled = false;
  }
});

// ---------- search ----------
function hideCitySuggestions() {
  $('city-suggestions').hidden = true;
  $('city').setAttribute('aria-expanded', 'false');
  $('city').removeAttribute('aria-activedescendant');
  activeCityIndex = -1;
}

function highlightCity(city, query) {
  const start = city.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (start < 0) return esc(city);
  const end = start + query.length;
  return `${esc(city.slice(0, start))}<mark>${esc(city.slice(start, end))}</mark>${esc(city.slice(end))}`;
}

function renderCitySuggestions(query) {
  const term = query.trim();
  const list = $('city-suggestions');
  if (!term) {
    hideCitySuggestions();
    return;
  }

  const normalized = term.toLocaleLowerCase();
  const matches = cityOptions
    .filter(city => city.toLocaleLowerCase().includes(normalized))
    .sort((a, b) => Number(b.toLocaleLowerCase().startsWith(normalized)) - Number(a.toLocaleLowerCase().startsWith(normalized)) || a.localeCompare(b))
    .slice(0, 8);

  activeCityIndex = -1;
  $('city').removeAttribute('aria-activedescendant');
  if (!matches.length) {
    list.innerHTML = '<li class="city-suggestion-empty" role="option" aria-disabled="true">No matching destinations in these listings</li>';
  } else {
    list.innerHTML = matches.map((city, index) => `
      <li id="city-option-${index}" class="city-suggestion" role="option" aria-selected="false" data-city="${esc(city)}" data-index="${index}">
        <span>${highlightCity(city, term)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
      </li>`).join('');
  }
  list.hidden = false;
  $('city').setAttribute('aria-expanded', 'true');
}

function selectCitySuggestion(city) {
  $('city').value = city;
  hideCitySuggestions();
  $('city').focus({ preventScroll: true });
}

function moveCitySelection(direction) {
  const options = [...$('city-suggestions').querySelectorAll('[data-city]')];
  if (!options.length) return false;
  activeCityIndex = (activeCityIndex + direction + options.length) % options.length;
  options.forEach((option, index) => option.setAttribute('aria-selected', String(index === activeCityIndex)));
  const active = options[activeCityIndex];
  $('city').setAttribute('aria-activedescendant', active.id);
  active.scrollIntoView({ block: 'nearest' });
  return true;
}

$('city').addEventListener('input', e => renderCitySuggestions(e.target.value));
$('city').addEventListener('focus', e => renderCitySuggestions(e.target.value));
$('city').addEventListener('blur', () => window.setTimeout(hideCitySuggestions, 120));
$('city').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' && !$('city-suggestions').hidden) {
    e.preventDefault();
    moveCitySelection(1);
  } else if (e.key === 'ArrowUp' && !$('city-suggestions').hidden) {
    e.preventDefault();
    moveCitySelection(-1);
  } else if (e.key === 'Enter' && !$('city-suggestions').hidden && activeCityIndex >= 0) {
    e.preventDefault();
    const option = $('city-suggestions').querySelector(`[data-index="${activeCityIndex}"]`);
    if (option) selectCitySuggestion(option.dataset.city);
  } else if (e.key === 'Escape' && !$('city-suggestions').hidden) {
    e.preventDefault();
    hideCitySuggestions();
  }
});
$('city-suggestions').addEventListener('pointerdown', e => {
  const option = e.target.closest('[data-city]');
  if (!option) return;
  e.preventDefault();
  selectCitySuggestion(option.dataset.city);
});

// Several searches can be in flight at once (typing, switching trips, clicking Search).
// Only the newest one may draw results, so a slow older reply never overwrites a newer one.
let searchSeq = 0;

async function search(e) {
  if (e) e.preventDefault();
  const mySeq = ++searchSeq;
  hideCitySuggestions();
  setFiltersOpen(false);
  $('search').classList.add('is-searching');
  const q = new URLSearchParams({
    city: $('city').value,
    roomType: $('roomtype').value,
    nights: $('nights').value,
    guests: $('guests').value,
    budget: $('budget').value,
    sort: $('sort').value,
    reliable: $('reliable').checked ? '1' : '0'
  });
  $('status').textContent = 'Searching…';
  try {
    const { results } = await api('/api/search?' + q);
    if (mySeq !== searchSeq) return;   // a newer search has started; drop this stale reply
    const n = Number($('nights').value) || 1;
    const order = $('sort').selectedOptions[0].text.toLowerCase();
    $('results-count').textContent = results.length
      ? `${results.length} ${results.length === 1 ? 'stay' : 'stays'} found`
      : 'No matches yet';
    $('status').textContent = results.length
      ? `${results.length} stays${$('budget').value ? ' under ' + money($('budget').value) : ''} for ${n} night${n > 1 ? 's' : ''}, sorted by ${order}.`
      : 'No stays match. Try a higher budget, fewer guests, or turn off Reliable stays.';
    $('results').innerHTML = results.map(card).join('');
  } catch (err) {
    if (mySeq !== searchSeq) return;
    $('results-count').textContent = 'Search unavailable';
    $('status').textContent = 'Error: ' + err.message;
  } finally {
    if (mySeq === searchSeq) $('search').classList.remove('is-searching');
  }
}

function updateFilterCount() {
  const count = Number($('roomtype').value !== '')
    + Number($('budget').value !== '')
    + Number($('sort').value !== 'total')
    + Number(!$('reliable').checked);
  const badge = $('filter-count');
  badge.textContent = count;
  badge.hidden = count === 0;
  $('filter-menu').classList.toggle('has-filters', count > 0);
  $('filter-toggle').setAttribute('aria-label', count ? `${count} custom filters applied` : 'Filters');
}

function clearFilters() {
  $('roomtype').value = '';
  $('budget').value = '';
  $('sort').value = 'total';
  $('reliable').checked = true;
  setFiltersOpen(false);
  updateFilterCount();
  search();
}

function setTripTab(tab) {
  const showStays = tab === 'stays';
  $('trip-plan-tab').setAttribute('aria-selected', String(!showStays));
  $('trip-plan-tab').tabIndex = showStays ? -1 : 0;
  $('trip-stays-tab').setAttribute('aria-selected', String(showStays));
  $('trip-stays-tab').tabIndex = showStays ? 0 : -1;
  $('trip-plan-panel').hidden = showStays;
  $('trip-stays-panel').hidden = !showStays;
}

function moveTripTab(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const showStays = event.key === 'ArrowRight' || event.key === 'End';
  setTripTab(showStays ? 'stays' : 'plan');
  (showStays ? $('trip-stays-tab') : $('trip-plan-tab')).focus();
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
      <p class="roomtype-chip">${esc(l.roomType || 'Room type not listed')}</p>
      <p class="total"><strong>${money(l.totalCost)}</strong> total stay <span>${money(l.perPersonStay)} per person · equal split of ${$('guests').value} guests</span></p>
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
  if (!activeTripId) {
    setTripTab('plan');
    alertTrip('Create a group trip in the Plan tab before saving stays.');
    return;
  }
  const tripId = activeTripId;
  const listingId = b.dataset.id;
  const listingName = b.closest('.card').querySelector('h3').textContent;
  b.disabled = true;
  try {
    const trip = await api(`/api/trips/${tripId}/items`, { method: 'POST', body: JSON.stringify({ listing_id: listingId }) });
    replaceTrip(trip);
    b.textContent = '✓ Added';
    b.classList.add('is-success');
    announceTrip(`${listingName} added to ${trip.name} · ${trip.items.length} saved`, true);
    showUndo(`Stay added to ${trip.name}.`, async () => {
      const updated = await api(`/api/trips/${tripId}/items/${encodeURIComponent(listingId)}`, { method: 'DELETE' });
      replaceTrip(updated);
      announceTrip(`Removed ${listingName} from ${trip.name}.`);
      await search();
    });
  } catch (err) {
    alertTrip(err.message);
    b.disabled = false;
  }
});

// ---------- trips (saved in MongoDB) ----------
function alertTrip(msg) {
  announceTrip(msg);
}

function announceTrip(message, offerView = false) {
  $('trip-action-status').textContent = message;
  $('trip-action-feedback').hidden = !message;
  $('view-shortlist').hidden = !offerView;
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
    activeTripId = '';
    announceTrip(`Could not load trips: ${err.message}`);
  }
  if (!trips.some(t => t._id === activeTripId)) activeTripId = trips[0]?._id || '';
  renderTrips();
}

function renderTrips() {
  $('view-shortlist').hidden = true;
  $('tripsel').innerHTML = trips.length
    ? trips.map(t => `<option value="${t._id}" ${t._id === activeTripId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')
    : '<option value="">(no trips yet)</option>';
  localStorage.setItem('stayunder.trip', activeTripId);
  const t = trips.find(x => x._id === activeTripId);
  const stayCount = t?.items.length || 0;
  $('trip-stay-count').textContent = stayCount;
  $('trip-tab-count').textContent = stayCount;
  if (!t) {
    $('tripview').innerHTML = '<p class="empty">Name your trip and set a budget to give the group a clear plan.</p>';
    $('trip-items').innerHTML = '<p class="trip-empty">Saved stays will appear here. Create a trip, then add options from Search.</p>';
    return;
  }
  const averageTotal = t.items.length
    ? t.items.reduce((s, i) => s + i.totalCost, 0) / t.items.length
    : null;
  const averagePerPerson = averageTotal == null ? null : averageTotal / (t.guests || 1);
  $('tripview').innerHTML = `
    <div class="trip-overview">
      <p><strong>${t.items.length} saved ${t.items.length === 1 ? 'stay' : 'stays'}</strong> · ${t.nights} nights · ${t.guests} travelers</p>
      <p>${t.budget ? `${money(t.budget)} group budget` : 'No group budget set'}${averageTotal == null ? '' : ` · average option ${money(averageTotal)} total (${money(averagePerPerson)} / person)`}</p>
    </div>
    <button class="deltrip">Delete this trip</button>`;
  $('trip-items').innerHTML = `<ul class="items">
    ${t.items.map(i => `
      <li>
        <img src="${esc(i.image)}" alt="" onerror="this.style.visibility='hidden'">
        <div><b>${esc(i.name)}</b><small>${esc(i.roomType || 'Room type not recorded')} · ${esc(i.area || '')}${i.area ? ', ' : ''}${esc(i.city || '')}<br>${money(i.totalCost)} total · ${money(i.totalCost / (t.guests || 1))} / person</small></div>
        <button class="remove" data-id="${esc(i.listing_id)}" aria-label="Remove ${esc(i.name)} from trip" title="Remove">×</button>
      </li>`).join('') || '<li class="trip-empty">No stays saved yet. Add one from the search results.</li>'}
  </ul>`;
}

$('tripsel').addEventListener('change', e => {
  hideUndo();
  announceTrip('');
  activeTripId = e.target.value;
  renderTrips();
  search();
});

$('trip-plan-tab').addEventListener('click', () => setTripTab('plan'));
$('trip-stays-tab').addEventListener('click', () => setTripTab('stays'));
$('trip-tabs').addEventListener('keydown', moveTripTab);
$('view-shortlist').addEventListener('click', () => {
  setTripTab('stays');
  $('trip-stays-tab').focus();
});

$('filter-toggle').addEventListener('click', () => {
  setFiltersOpen(!$('filter-menu').classList.contains('is-open'));
});

document.addEventListener('click', e => {
  if (!e.target.closest('#filter-menu')) setFiltersOpen(false);
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('filter-menu').classList.contains('is-open')) {
    setFiltersOpen(false);
    $('filter-toggle').focus();
  }
});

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
    announceTrip(`Created ${t.name}. Add stays from the search results.`);
    showUndo('Trip created.', async () => {
      await api(`/api/trips/${t._id}`, { method: 'DELETE' });
      trips = trips.filter(trip => trip._id !== t._id);
      activeTripId = trips[0]?._id || '';
      renderTrips();
      announceTrip(`Undid creation of ${t.name}.`);
      await search();
    });
  } catch (err) {
    alertTrip(err.message);
  }
});

$('trip-items').addEventListener('click', async e => {
  const rm = e.target.closest('button.remove');
  if (!rm) return;
  const tripId = activeTripId;
  const listingId = rm.dataset.id;
  const listingName = rm.closest('li').querySelector('b').textContent;
  try {
    replaceTrip(await api(`/api/trips/${tripId}/items/${encodeURIComponent(listingId)}`, { method: 'DELETE' }));
    announceTrip(`${listingName} removed from the shortlist.`);
    await search();
    showUndo('Stay removed from trip.', async () => {
      const restored = await api(`/api/trips/${tripId}/items`, {
        method: 'POST',
        body: JSON.stringify({ listing_id: listingId })
      });
      replaceTrip(restored);
      announceTrip(`${listingName} restored to the shortlist.`);
      await search();
    });
  } catch (err) {
    alertTrip(err.message);
  }
});

$('tripview').addEventListener('click', async e => {
  if (e.target.closest('button.deltrip')) {
    const trip = trips.find(t => t._id === activeTripId);
    if (!trip) return;
    try {
      await api(`/api/trips/${trip._id}`, { method: 'DELETE' });
      trips = trips.filter(t => t._id !== trip._id);
      activeTripId = trips[0]?._id || '';
      setTripTab('plan');
      renderTrips();
      announceTrip(`Deleted ${trip.name}.`);
      await search();
      showUndo('Trip deleted.', async () => {
        const restored = await api('/api/trips', {
          method: 'POST',
          body: JSON.stringify({
            name: trip.name,
            budget: trip.budget,
            nights: trip.nights,
            guests: trip.guests
          })
        });
        try {
          for (const item of trip.items) {
            await api(`/api/trips/${restored._id}/items`, {
              method: 'POST',
              body: JSON.stringify({ listing_id: item.listing_id })
            });
          }
        } catch (err) {
          try {
            await api(`/api/trips/${restored._id}`, { method: 'DELETE' });
          } catch (cleanupErr) {
            throw new Error(`Could not restore all stays (${err.message}); partial trip cleanup failed (${cleanupErr.message}).`);
          }
          throw new Error(`Could not restore all stays: ${err.message}`);
        }
        trips = await api('/api/trips');
        activeTripId = restored._id;
        renderTrips();
        await search();
      });
    } catch (err) {
      alertTrip(err.message);
    }
  }
});

// ---------- start ----------
(async () => {
  try {
    const rules = await api('/api/rules');
    $('rulehint').textContent = `Rating ${rules.minRating}+ · ${rules.minReviews}+ reviews`;
    const [cities, roomTypes] = await Promise.all([api('/api/cities'), api('/api/room-types')]);
    cityOptions = cities;
    $('roomtype').innerHTML += roomTypes.map(type => `<option value="${esc(type)}">${esc(type)}</option>`).join('');
  } catch (_) { /* the search still works without the city list */ }
  ['roomtype', 'budget', 'sort', 'reliable'].forEach(id => {
    $(id).addEventListener(id === 'budget' ? 'input' : 'change', updateFilterCount);
  });
  $('clear-filters').addEventListener('click', clearFilters);
  updateFilterCount();
  $('search').addEventListener('submit', search);
  await loadTrips();   // trips first, so cards already in the trip show "In trip"
  await search();
})();
