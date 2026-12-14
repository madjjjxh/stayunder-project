const $ = id => document.getElementById(id);
const money = value => '$' + Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
let focusCleanupTimer = null;

function renderBars(rows, labelKey) {
  if (!rows.length) return '<p class="dashboard-empty">Save a stay to see group preferences here.</p>';
  const max = Math.max(...rows.map(row => Number(row.count) || 0), 1);
  return `<div class="bar-list mask-reveal">${rows.map((row, index) => {
    const width = Math.max(4, (Number(row.count) / max) * 100);
    return `<article class="bar-row" style="--bar-delay:${index * 70}ms">
      <div class="bar-label"><span>${esc(row[labelKey])}</span><strong>${Number(row.count).toLocaleString()}</strong></div>
      <div class="bar-track" aria-hidden="true"><span class="bar-fill" style="--bar-width:${width}%"></span></div>
      <p class="bar-detail">${money(row.averageTotal)} average stay</p>
    </article>`;
  }).join('')}</div>`;
}

function renderRecentTrips(trips) {
  if (!trips.length) {
    return '<div class="empty-plan"><strong>No group plans yet</strong><p>Search for a stay and save it to a trip. Your group dashboard will grow as you compare options.</p><a class="action-link" href="search.html">Find a stay</a></div>';
  }
  return `<div class="recent-list">${trips.map(trip => {
    const stays = Number(trip.stayCount) || 0;
    const budget = Number(trip.budget) || 0;
    const average = Number(trip.averageTotal) || 0;
    const share = Number(trip.averagePerPerson) || 0;
    const withinBudget = stays > 0 && budget > 0 && average <= budget;
    const width = budget > 0 ? Math.min(100, (average / budget) * 100) : 0;
    let budgetMessage = 'No group budget set';
    if (stays && budget) {
      budgetMessage = withinBudget
        ? `${money(budget - average)} under the ${money(budget)} budget`
        : `${money(average - budget)} over the ${money(budget)} budget`;
    } else if (stays) {
      budgetMessage = `${money(average)} average total · ${money(share)} per traveler`;
    } else if (budget) {
      budgetMessage = `${money(budget)} budget · no stays to compare yet`;
    } else {
      budgetMessage = 'No stays saved and no budget set';
    }
    return `<article class="recent-trip">
      <div class="recent-name">
        <h4>${esc(trip.name)}</h4>
        <p>${Number(trip.guests)} travelers · ${Number(trip.nights)} nights · ${stays} saved ${stays === 1 ? 'option' : 'options'}</p>
      </div>
      <div class="recent-details">
        ${stays ? `<div class="recent-cost"><strong>${money(share)} / person</strong><span>average option share</span></div>` : ''}
        <div class="budget-check ${withinBudget ? 'is-within' : ''} ${budget && stays && !withinBudget ? 'is-over' : ''}">
          ${budget && stays ? `<div class="budget-track" aria-hidden="true"><span style="--budget-width:${width}%"></span></div>` : ''}
          <p>${budgetMessage}</p>
        </div>
      </div>
    </article>`;
  }).join('')}</div>`;
}

function render(data) {
  $('metric-groups').textContent = Number(data.overview.groups || 0).toLocaleString();
  $('metric-stays').textContent = Number(data.savedStays.count || 0).toLocaleString();
  $('metric-total').textContent = money(data.savedStays.averageTotal);
  $('metric-share').textContent = money(data.savedStays.averagePerPerson);
  const count = Number(data.savedStays.count) || 0;
  const groups = Number(data.overview.groups) || 0;
  const top = data.destinations[0];
  $('dashboard-summary').textContent = count
    ? `${count} saved ${count === 1 ? 'option' : 'options'} across ${groups} ${groups === 1 ? 'group plan' : 'group plans'}${top ? ` · ${top.city} leads with ${top.count} saved ${Number(top.count) === 1 ? 'option' : 'options'}` : ''}.`
    : 'No stays have been shortlisted yet. Search for a place and save options to start comparing the group’s real choices.';
  $('destination-chart').innerHTML = renderBars(data.destinations, 'city');
  $('roomtype-chart').innerHTML = renderBars(data.roomTypes, 'roomType');
  $('recent-trips').innerHTML = renderRecentTrips(data.recentTrips);
  if (data.pipeline) $('pipeline-json').textContent = JSON.stringify([{ $facet: data.pipeline[0].$facet }], null, 2);
}

function syncFocusedGrid() {
  const grid = $('dashboard-grid');
  if (!grid.classList.contains('has-focus')) {
    grid.style.removeProperty('grid-template-columns');
    grid.style.removeProperty('column-gap');
    delete grid.dataset.baseColumnGap;
    return;
  }
  if (window.matchMedia('(max-width: 700px)').matches) {
    grid.style.removeProperty('grid-template-columns');
    grid.style.removeProperty('column-gap');
    return;
  }
  const gap = Number.parseFloat(grid.dataset.baseColumnGap) || Number.parseFloat(getComputedStyle(grid).columnGap);
  grid.dataset.baseColumnGap = String(gap);
  const width = grid.clientWidth;
  grid.style.gridTemplateColumns = grid.dataset.focusSide === 'left' ? `${width}px 0px` : `0px ${width}px`;
  grid.style.columnGap = '0px';
}

async function refreshDashboard() {
  const button = $('refresh-dashboard');
  button.disabled = true;
  button.classList.remove('is-success');
  $('dashboard').setAttribute('aria-busy', 'true');
  $('dashboard-status').textContent = 'Refreshing group totals…';
  try {
    const response = await fetch('/api/dashboard');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    render(data);
    const groups = Number(data.overview.groups || 0);
    const travelers = Number(data.overview.travelers || 0);
    $('dashboard-status').textContent = data.overview.groups
      ? `Updated just now · ${travelers.toLocaleString()} ${travelers === 1 ? 'traveler' : 'travelers'} across ${groups.toLocaleString()} ${groups === 1 ? 'group' : 'groups'}`
      : 'No saved group trips yet · create one from Search to start your dashboard';
    button.classList.add('is-success');
    window.setTimeout(() => button.classList.remove('is-success'), 1800);
  } catch (error) {
    $('dashboard-status').textContent = `Could not refresh dashboard: ${error.message}`;
  } finally {
    $('dashboard').setAttribute('aria-busy', 'false');
    button.disabled = false;
  }
}

function toggleFocus(panel) {
  const grid = $('dashboard-grid');
  const focused = !panel.classList.contains('is-focused');
  const panels = [...grid.querySelectorAll('.dashboard-panel')];
  const isMobile = window.matchMedia('(max-width: 700px)').matches;
  clearTimeout(focusCleanupTimer);
  if (focused) {
    if (!isMobile) {
      const gap = Number.parseFloat(getComputedStyle(grid).columnGap);
      const panelWidth = panels[0].getBoundingClientRect().width;
      grid.dataset.baseColumnGap = String(gap);
      grid.style.gridTemplateColumns = `${panelWidth}px ${panelWidth}px`;
      grid.style.columnGap = `${gap}px`;
      grid.getBoundingClientRect();
    }
    grid.dataset.focusSide = panels.indexOf(panel) === 0 ? 'left' : 'right';
    grid.classList.add('has-focus');
    if (!isMobile) {
      const width = grid.clientWidth;
      grid.style.gridTemplateColumns = grid.dataset.focusSide === 'left' ? `${width}px 0px` : `0px ${width}px`;
      grid.style.columnGap = '0px';
    }
  } else {
    const gap = Number.parseFloat(grid.dataset.baseColumnGap) || 0;
    grid.classList.remove('has-focus');
    delete grid.dataset.focusSide;
    if (!isMobile) {
      const width = (grid.clientWidth - gap) / 2;
      grid.style.gridTemplateColumns = `${width}px ${width}px`;
      grid.style.columnGap = `${gap}px`;
      focusCleanupTimer = window.setTimeout(() => {
        if (grid.classList.contains('has-focus')) return;
        grid.style.removeProperty('grid-template-columns');
        grid.style.removeProperty('column-gap');
        delete grid.dataset.baseColumnGap;
      }, 260);
    }
  }
  panels.forEach(item => {
    const isFocused = focused && item === panel;
    item.classList.toggle('is-focused', isFocused);
    const button = item.querySelector('.focus-toggle');
    button.setAttribute('aria-pressed', String(isFocused));
    button.setAttribute('aria-label', `${isFocused ? 'Close focus on' : 'Expand'} ${item.dataset.title}`);
  });
}

$('dashboard-grid').addEventListener('click', event => {
  const button = event.target.closest('.focus-toggle');
  if (button) toggleFocus(button.closest('.dashboard-panel'));
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const focused = document.querySelector('.dashboard-panel.is-focused');
  if (focused) toggleFocus(focused);
});

window.addEventListener('resize', syncFocusedGrid);
if ('ResizeObserver' in window) {
  const dashboardGridObserver = new ResizeObserver(syncFocusedGrid);
  dashboardGridObserver.observe($('dashboard-grid'));
}
$('refresh-dashboard').addEventListener('click', refreshDashboard);
refreshDashboard();
