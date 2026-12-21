import { $, g } from './core.js';
import TRANSIT from '../../config/transit.json';

/* Bangkok rail: a map of the BTS, MRT, Airport Rail Link and Red Lines that
   grows as lines open during the term. Tucked behind a small button on the
   Provinces panel; it changes nothing in the game. Data: config/transit.json,
   built by scripts/build_transit.py (ODbL, see the credit line). */

const T = TRANSIT;
const [, , VW, VH] = T.viewBox.split(' ').map(Number);
const LINE_ORDER = ['BTS_SUKHUMVIT', 'BTS_SILOM', 'BTS_GOLD', 'MRT_BLUE', 'MRT_PURPLE', 'MRT_PINK', 'MRT_YELLOW',
  'MRT_ORANGE', 'MRT_BROWN', 'ARL_AIRPORT', 'SRT_DARKRED', 'SRT_LIGHTRED'];

const nowQ = () => Math.max(0, Math.min(15, g.quarter));
const qLabel = q => (q < 0 ? 'before 2026' : g.labelAt(q));

/* When a piece of news was answered, from the game log (Infinity if not yet). */
function answered(news) {
  const hit = news && g.log.find(l => l.kind === 'event' && l.text.startsWith(news + ' →'));
  return hit ? hit.quarter : Infinity;
}
/* When an item opens, as a game quarter. Items tied to a news event open in the
   quarter that news was answered, and only if it set their flag. */
function openAt(it) {
  if (it.flag) {
    if (!g.flags.has(it.flag)) return Infinity;
    const at = answered(it.news);
    return at !== Infinity ? at : it.q ?? Infinity;
  }
  return it.open ?? it.q ?? Infinity;
}
/* When building starts: a fixed quarter, or the news that broke ground. */
function buildAt(it) {
  if (it.buildFlag) return g.flags.has(it.buildFlag) ? answered(it.buildNews) : Infinity;
  return it.from_q ?? Infinity;
}
/* 'open', 'building' or null (not yet started, or not part of this game). */
function stateAt(it, q) {
  if (openAt(it) <= q) return 'open';
  if (buildAt(it) <= q) return 'building';
  return null;
}

const seen = new WeakMap();   // per game: the last quarter the player looked at
function newSince(q0, q1) {
  return T.segments.some(s => { const o = openAt(s); return o > q0 && o <= q1; });
}

/* The small entry point on the Provinces panel, with a dot when something has
   opened since the map was last looked at. Called on every redraw. */
export function renderRailButton() {
  const btn = $('#rail-btn'); if (!btn || !g) return;
  if (!seen.has(g)) seen.set(g, nowQ());
  const fresh = newSince(seen.get(g), nowQ());
  btn.classList.toggle('fresh', fresh);
  btn.title = fresh ? 'Something new has opened on the Bangkok rail network' : 'Bangkok rail network';
  btn.onclick = () => openRail();
}

let box = null, view = null, q = 0, timer = null, focusLine = null, drawnQ = null;

export function openRail() {
  if (!box) build();
  q = nowQ(); drawnQ = null;
  seen.set(g, q);
  renderRailButton();
  const slider = box.querySelector('.rail-q');
  slider.max = nowQ(); slider.value = q; slider.disabled = nowQ() === 0;
  box.hidden = false;
  document.body.classList.add('rail-on');
  fit();
  draw();
  box.querySelector('.rail-x').focus();
}
function closeRail() {
  if (!box) return;
  stop(); box.hidden = true; document.body.classList.remove('rail-on');
  $('#rail-btn')?.focus();
}

function build() {
  box = document.createElement('div');
  box.id = 'rail'; box.className = 'rail-overlay'; box.hidden = true;
  box.innerHTML = `<div class="rail-card" role="dialog" aria-modal="true" aria-labelledby="rail-h">
    <div class="rail-head">
      <div><div id="rail-h" class="rail-title">Bangkok rail</div><div class="rail-stats"></div></div>
      <button class="rail-x" aria-label="Close the rail map">✕</button>
    </div>
    <div class="rail-body">
      <div class="rail-map">
        <svg class="rail-svg" viewBox="${T.viewBox}" role="img" aria-label="Map of Bangkok's rail lines">
          <rect x="-4000" y="-4000" width="${VW + 8000}" height="${VH + 8000}" class="rb-land"/>
          <path class="rb-water" d="${T.basemap.water}"/>
          <path class="rb-road" d="${T.basemap.motorways}"/>
          <path class="rb-border" d="${T.basemap.borders}"/>
          <g class="rl-lines"></g><g class="rl-stations"></g><g class="rl-labels"></g>
        </svg>
        <div class="map-tip rail-tip" hidden></div>
        <div class="rail-zoom"><button data-z="in" aria-label="Zoom in">+</button><button data-z="out" aria-label="Zoom out">−</button><button data-z="reset" aria-label="Fit the network">⤢</button></div>
      </div>
      <div class="rail-side">
        <div class="rail-time">
          <button class="rail-play" aria-label="Play the term">▶</button>
          <input class="rail-q" type="range" min="0" step="1" aria-label="Quarter">
          <span class="rail-qlabel"></span>
        </div>
        <div class="rail-legend"></div>
        <div class="rail-notes"></div>
        <div class="rail-help muted">Drag to move, scroll or double-click to zoom. Names appear when you zoom in. Click a line in the list to pick it out.</div>
        <div class="rail-credit">${T._meta.attribution}</div>
      </div>
    </div>
  </div>`;
  document.body.appendChild(box);
  box.querySelector('.rail-x').onclick = closeRail;
  box.addEventListener('click', e => { if (e.target === box) closeRail(); });
  document.addEventListener('keydown', e => { if (!box.hidden && e.key === 'Escape') closeRail(); });
  const slider = box.querySelector('.rail-q');
  slider.oninput = () => { stop(); q = +slider.value; draw(); };
  box.querySelector('.rail-play').onclick = () => (timer ? stop() : play());
  box.querySelectorAll('.rail-zoom button').forEach(b => { b.onclick = () => zoomBtn(b.dataset.z); });
  panZoom(box.querySelector('.rail-svg'));
}

function play() {
  if (nowQ() === 0) return;
  const btn = box.querySelector('.rail-play');
  btn.textContent = '❚❚'; btn.setAttribute('aria-label', 'Pause');
  q = 0; draw();
  timer = setInterval(() => {
    if (q >= nowQ()) { stop(); return; }
    q++; draw();
  }, 650);
}
function stop() {
  if (!timer) return;
  clearInterval(timer); timer = null;
  const btn = box.querySelector('.rail-play');
  btn.textContent = '▶'; btn.setAttribute('aria-label', 'Play the term');
}

const owner = (id, at) => {
  const L = T.lines[id];
  return L.toMRTA && at >= T.handover.q ? 'MRTA (from December 2026)' : L.owner;
};

function draw() {
  const svg = box.querySelector('.rail-svg');
  const z = VW / view.w;
  svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  svg.style.setProperty('--z', z);
  box.querySelector('.rail-q').value = q;
  box.querySelector('.rail-qlabel').textContent = q === nowQ() ? `${qLabel(q)} · now` : qLabel(q);

  // lines: open ones solid, those being built dashed; the newest pulse once,
  // when their quarter comes up, not on every zoom
  const pulse = q !== drawnQ; drawnQ = q;
  const segs = T.segments.map(s => ({ s, st: stateAt(s, q) })).filter(x => x.st);
  segs.sort((a, b) => (a.st === 'building') - (b.st === 'building'));
  box.querySelector('.rl-lines').innerHTML = segs.map(({ s, st }) => {
    const fresh = pulse && st === 'open' && openAt(s) === q && q > 0;
    const dim = focusLine && focusLine !== s.line ? ' dim' : '';
    return `<path class="rl ${st}${fresh ? ' fresh' : ''}${dim}" data-line="${s.line}" d="${s.d}" style="stroke:${T.lines[s.line].color}"/>`;
  }).join('');

  // stations: open ones white, being built hollow, interchanges ringed
  const sts = T.stations.map(s => ({ s, st: stateAt(s, q) })).filter(x => x.st);
  const live = new Set(sts.filter(x => x.st === 'open').map(x => x.s.id));
  const r = 3.2 / Math.sqrt(z);
  box.querySelector('.rl-stations').innerHTML = sts.map(({ s, st }) => {
    const ix = s.near.some(n => live.has(n)) && st === 'open';
    const dim = focusLine && !s.lines.includes(focusLine) ? ' dim' : '';
    const col = T.lines[s.lines[0]].color;
    return `<circle class="rs ${st}${ix ? ' ix' : ''}${dim}" data-id="${s.id}" cx="${s.x}" cy="${s.y}" r="${(ix ? 1.35 : 1) * r}"${st === 'building' ? ` style="stroke:${col}"` : ''}/>`;
  }).join('');
  // names once zoomed in far enough to read them
  const named = [];
  box.querySelector('.rl-labels').innerHTML = z < 2.6 ? '' : sts.filter(x => !focusLine || x.s.lines.includes(focusLine))
    .filter(({ s }) => {   // one name per interchange
      if (named.some(t => t.en === s.en && Math.hypot(t.x - s.x, t.y - s.y) < 6)) return false;
      named.push(s); return true;
    })
    .map(({ s }) => `<text x="${s.x + r * 1.6}" y="${s.y + r * 0.8}" style="font-size:${(11 / z).toFixed(2)}px">${s.en}</text>`).join('');

  // the numbers
  const km = st => segs.filter(x => x.st === st).reduce((a, x) => a + x.s.km, 0);
  const openLines = new Set(segs.filter(x => x.st === 'open').map(x => x.s.line));
  const nSt = new Set([...live].map(id => { const s = T.stations.find(t => t.id === id); return s.near.filter(n => live.has(n)).concat(id).sort()[0]; })).size;
  const bk = km('building');
  box.querySelector('.rail-stats').innerHTML = `${qLabel(q)} · ${openLines.size} lines · ${nSt} stations · ${Math.round(km('open'))} km open` +
    (bk ? ` · <span class="rail-dash"></span>${Math.round(bk)} km being built` : '');

  // the legend doubles as a line filter
  box.querySelector('.rail-legend').innerHTML = LINE_ORDER.filter(id => segs.some(x => x.s.line === id)).map(id => {
    const L = T.lines[id];
    const building = !openLines.has(id);
    return `<button class="rail-chip${focusLine === id ? ' on' : ''}${building ? ' building' : ''}" data-line="${id}"><i style="background:${L.color};color:${L.color}"></i>${L.system} ${L.short}${building ? ' (being built)' : ''}</button>`;
  }).join('');
  box.querySelectorAll('.rail-chip').forEach(b => {
    b.onclick = () => { focusLine = focusLine === b.dataset.line ? null : b.dataset.line; draw(); };
  });

  // notes: what opened this quarter, the handover, the lines in the pipeline,
  // and what opens after the count
  const opened = LINE_ORDER.filter(id => T.segments.some(s => s.line === id && openAt(s) === q && q > 0)).map(id => T.lines[id].name);
  const pipe = T.pipeline.map(p => {
    const at = answered(p.news);
    if (at > q) return `<b>${p.name}</b>: ${p.decide}.`;
    if (!g.flags.has(p.flag)) return `<b>${p.name}</b>: sent back in ${qLabel(at)}.`;
    const b = p.build && g.flags.has(p.build) ? T.segments.find(s => s.buildFlag === p.build) : null;
    const works = b && buildAt(b) <= q ? `, being built since ${qLabel(buildAt(b))}` : '';
    return `<b>${p.name}</b>: approved in ${qLabel(at)}${works}. ${p.due}`;
  });
  box.querySelector('.rail-notes').innerHTML = [
    opened.length ? `<div class="rail-new"><b>Opened in ${qLabel(q)}:</b> ${opened.join(', ')}.</div>` : '',
    q >= T.handover.q ? `<div><b>Green and Gold lines</b> now belong to the MRTA, handed over by the BMA in December 2026. BTSC still runs the trains.</div>`
      : `<div><b>Green and Gold lines</b> belong to the BMA. The handover to the MRTA goes to the cabinet on 22 December 2026.</div>`,
    ...pipe.map(t => `<div>${t}</div>`),
    `<div class="muted">After the count: ${T.later.map(l => `${l.text} (${l.due})`).join(' · ')}.</div>`,
  ].join('');
  hookTips();
}

function hookTips() {
  const tip = box.querySelector('.rail-tip');
  const show = html => { tip.innerHTML = html; tip.hidden = false; };
  const hide = () => { tip.hidden = true; };
  box.querySelectorAll('.rs').forEach(c => {
    const s = T.stations.find(t => t.id === c.dataset.id);
    const st = stateAt(s, q), o = openAt(s);
    const lines = [...new Set([s, ...s.near.map(n => T.stations.find(t => t.id === n))]
      .filter(x => stateAt(x, q)).flatMap(x => x.lines))];
    const when = st === 'building' ? `Being built · due ${s.due}${s.approx ? ' · site approximate' : ''}`
      : o >= 0 && o <= 15 ? `Opened ${qLabel(o)}, in your term${s.approx ? ' · site approximate' : ''}` : '';
    const html = `<b>${s.en} <span class="rail-th">${s.th}</span></b>
      <span>${lines.map(id => `<i class="rail-dot" style="background:${T.lines[id].color}"></i>${T.lines[id].system} ${T.lines[id].short}`).join(' &nbsp;')}</span>
      ${when ? `<span class="map-st">${when}</span>` : ''}`;
    c.onmouseenter = () => show(html); c.onclick = () => show(html); c.onmouseleave = hide;
  });
  box.querySelectorAll('.rl').forEach(p => {
    const id = p.dataset.line, L = T.lines[id];
    const km = T.segments.filter(s => s.line === id && stateAt(s, q) === 'open').reduce((a, s) => a + s.km, 0);
    const html = `<b>${L.system} ${L.name}</b>
      <span>Owner ${owner(id, q)} · operator ${L.operator}</span>
      <span class="map-st">${km ? `${Math.round(km)} km open` : `Being built${T.segments.some(s => s.line === id && s.approx) ? ' · route approximate, no stations mapped yet' : ''}`}</span>`;
    p.onmouseenter = () => show(html); p.onclick = () => show(html); p.onmouseleave = hide;
  });
}

/* ---------- pan and zoom, by moving the viewBox ---------- */
// The viewBox always has the box's own shape, so nothing is letterboxed.
const aspect = () => { const r = box.querySelector('.rail-svg').getBoundingClientRect(); return r.width ? r.height / r.width : 1; };
function fit() {
  // frame what exists by now (open or being built), with a margin
  const live = T.stations.filter(s => stateAt(s, nowQ()));
  const xs = live.map(s => s.x), ys = live.map(s => s.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const a = aspect(), pad = 0.06;
  let w = (x1 - x0) * (1 + 2 * pad), h = (y1 - y0) * (1 + 2 * pad);
  if (h / w > a) w = h / a; else h = w * a;
  view = { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
}
function clampView() {
  view.w = Math.min(VW * 1.3, Math.max(VW / 10, view.w)); view.h = view.w * aspect();
  const cx = Math.min(VW, Math.max(0, view.x + view.w / 2)), cy = Math.min(VH, Math.max(0, view.y + view.h / 2));
  view.x = cx - view.w / 2; view.y = cy - view.h / 2;
}
function zoomAt(f, cx, cy) {
  const nw = Math.min(VW * 1.3, Math.max(VW / 10, view.w / f));
  const k = nw / view.w;
  view.x = cx - (cx - view.x) * k; view.y = cy - (cy - view.y) * k; view.w = nw; view.h = nw * aspect();
  clampView(); draw();
}
function zoomBtn(z) {
  if (z === 'reset') { fit(); draw(); return; }
  zoomAt(z === 'in' ? 1.6 : 1 / 1.6, view.x + view.w / 2, view.y + view.h / 2);
}
function panZoom(svg) {
  const pt = e => {
    const r = svg.getBoundingClientRect();
    // the svg keeps its aspect ratio inside the box: work out the drawn area
    const s = Math.min(r.width / view.w, r.height / view.h);
    const ox = (r.width - view.w * s) / 2, oy = (r.height - view.h * s) / 2;
    return [view.x + (e.clientX - r.left - ox) / s, view.y + (e.clientY - r.top - oy) / s, s];
  };
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const [x, y] = pt(e);
    zoomAt(Math.exp(-e.deltaY * 0.0018), x, y);
  }, { passive: false });
  let drag = null;
  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, s: pt(e)[2], moved: false };
  });
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true; svg.classList.add('grabbing');
    view.x = drag.vx - dx / drag.s; view.y = drag.vy - dy / drag.s;
    clampView();
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  });
  window.addEventListener('pointerup', () => {
    if (drag && drag.moved) draw();
    drag = null; svg.classList.remove('grabbing');
  });
  svg.addEventListener('dblclick', e => { const [x, y] = pt(e); zoomAt(1.8, x, y); });
}
