// Hue Deck: rooms, zones, scenes and lights of a Hue Bridge, plus desktop shortcuts for any of them.
import { loadHome, refreshState, lightHex, sceneColors, hexToXy, mirekToHex } from './hue.js';
import { makeIcon, iconPng } from './icon.js';

const VERSION = '1.5.1';
const skipGc = () => { try { return localStorage.getItem('skipgc') === 't'; } catch (_){ return false; } };
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k){ try { return localStorage.getItem('huedeck.' + k); } catch (_){ return null; } },
  set(k, v){ try { localStorage.setItem('huedeck.' + k, v); } catch (_){} },
};
const T = window.__TAURI__;
// in a plain browser there's no bridge: tests hand in a pretend one
const invoke = T ? T.core.invoke : window.__hueFake;
const isWin = /Windows/.test(navigator.userAgent);

const api = {
  async get(kind){ return JSON.parse(await invoke('hue', { method: 'GET', path: '/clip/v2/resource/' + kind })).data; },
  put(kind, id, body){ return invoke('hue', { method: 'PUT', path: `/clip/v2/resource/${kind}/${id}`, body: JSON.stringify(body) }); },
};

/* ---------------- Little helpers: toast, dialog, menu ---------------- */
let toastTimer;
function toast(msg, ms = 2600){
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
let dlgDone = null;
// buttons: [{ label, value, primary }] → the clicked value (null for Esc / outside)
function dialog(title, html, buttons = [{ label: 'Close', value: null, primary: true }]){
  if (dlgDone) dlgDone(null);
  $('#dlgTitle').textContent = title; $('#dlgBody').innerHTML = html;
  const box = $('#dlgBtns'); box.innerHTML = '';
  return new Promise(res => {
    dlgDone = v => { dlgDone = null; $('#dlg').hidden = true; res(v); };
    for (const b of buttons){
      const el = document.createElement('button');
      el.className = 'btn' + (b.primary ? ' primary' : ''); el.textContent = b.label;
      el.onclick = () => dlgDone(b.value);
      box.append(el);
    }
    $('#dlg').hidden = false;
  });
}
$('#dlg').addEventListener('click', e => { if (e.target.id === 'dlg' && dlgDone) dlgDone(null); });

let menuEl = null;
function closeMenu(){ menuEl?.remove(); menuEl = null; }
// items: [label, fn] or '-' or { ver: text }
function showMenu(x, y, items){
  closeMenu();
  menuEl = document.createElement('div'); menuEl.className = 'menu';
  for (const it of items){
    if (it === '-'){ menuEl.append(Object.assign(document.createElement('div'), { className: 'sep' })); continue; }
    if (it.ver){ menuEl.append(Object.assign(document.createElement('div'), { className: 'ver', textContent: it.ver })); continue; }
    const b = document.createElement('button'); b.textContent = it[0];
    b.onclick = () => { closeMenu(); it[1](); };
    menuEl.append(b);
  }
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  menuEl.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
}
document.addEventListener('pointerdown', e => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (menuEl) closeMenu(); else if (dlgDone) dlgDone(null);
});
window.addEventListener('blur', closeMenu);

/* ---------------- The home on screen ---------------- */
let home = null;
const shown = new Set(JSON.parse(store.get('lightsShown') || '[]'));   // cards with their lights listed
const opened = new Set(JSON.parse(store.get('cardsOpen') || '[]'));   // cards opened to show their scenes
// the user's own order (dragged): tiles by group id; scenes and lights per room
let order = JSON.parse(store.get('order') || '[]'), sections = JSON.parse(store.get('sections') || '["room","zone"]');
const sceneOrder = JSON.parse(store.get('sceneOrder') || '{}'), lightOrder = JSON.parse(store.get('lightOrder') || '{}');
const sorted = (list, ids = [], id = x => x.id) => list.map((x, i) => [x, ids.includes(id(x)) ? ids.indexOf(id(x)) : 1e4 + i]).sort((a, b) => a[1] - b[1]).map(x => x[0]);
const byOrder = gs => sorted(gs, order);
// each section once (1.3.0 could save one twice)
sections = [...new Set([...sections, 'room', 'zone'].filter(k => k === 'room' || k === 'zone'))];
const avg = hexes => {
  if (!hexes.length) return null;
  const s = [0, 0, 0];
  for (const h of hexes){ const n = parseInt(h.slice(1), 16); s[0] += n >> 16; s[1] += n >> 8 & 255; s[2] += n & 255; }
  return '#' + s.map(v => Math.round(v / hexes.length).toString(16).padStart(2, '0')).join('');
};
const lightsOf = g => g.lights.map(id => home.lights.get(id)).filter(Boolean);
const groupColors = g => [...new Set(lightsOf(g).map(lightHex).filter(Boolean))];
const sceneGrad = cols => cols.length > 1 ? `linear-gradient(110deg,${cols.join(',')})` : cols[0];
// Pale scenes (Energize, Winter beauty…) get dark writing; white was unreadable on them.
const paleScene = cols => {
  if (!cols.length) return false;
  const lum = h => { const n = parseInt(h.slice(1), 16), c = [n >> 16, n >> 8 & 255, n & 255].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; };
  return cols.reduce((t, h) => t + lum(h), 0) / cols.length > .42;
};
const briOf = r => Math.round(r?.dimming?.brightness ?? 0);

function cardHtml(g){
  const gl = home.gls.get(g.gl), on = !!gl?.on?.on, ls = sorted(lightsOf(g), lightOrder[g.id]);
  const nOn = ls.filter(l => l.on?.on).length, cols = groupColors(g), b = on ? briOf(gl) : 0;
  const glow = cols.length ? `linear-gradient(90deg,${cols.length > 1 ? cols.join(',') : cols[0] + ',' + cols[0]})` : 'transparent';
  const scenes = sorted(g.scenes.map(id => home.scenes.get(id)).filter(Boolean), sceneOrder[g.id]);
  const open = shown.has(g.id), big = opened.has(g.id);
  return `<section class="card${on ? '' : ' off'}${big ? ' open' : ''}" data-group="${g.id}" style="--glow:${glow}">
    <div class="top">
      <div class="name" data-menu="group"><span class="chev">${big ? '▾' : '▸'}</span>${esc(g.name)}<span class="sub">${ls.length ? `${nOn} of ${ls.length} light${ls.length > 1 ? 's' : ''} on` : 'no lights'}</span></div>
      <input type="checkbox" class="sw" data-gl="${g.gl}" ${on ? 'checked' : ''} aria-label="${esc(g.name)} on or off">
      <button class="dots" data-menu="group" aria-label="More for ${esc(g.name)}">⋯</button>
    </div>
    <input type="range" class="bri" min="1" max="100" value="${b || 1}" data-gl="${g.gl}" ${on ? '' : 'disabled'} style="--p:${b}%;--fill:${avg(cols) || 'var(--accent)'}" aria-label="${esc(g.name)} brightness">
    ${big && scenes.length ? `<div class="scenes">${scenes.map(s => `<button class="scene${s.status?.active && s.status.active !== 'inactive' ? ' on' : ''}${paleScene(sceneColors(s)) ? ' pale' : ''}" data-scene="${s.id}" style="--g:${sceneGrad(sceneColors(s))}" title="${esc(s.metadata.name)} (right-click for a shortcut)">${esc(s.metadata.name)}</button>`).join('')}</div>` : ''}
    ${big && ls.length ? `<button class="more" data-more>${open ? '▾ Hide lights' : `▸ Lights (${ls.length})`}</button>` : ''}
    ${big && open ? `<div class="lights">${ls.map(lightRow).join('')}</div>` : ''}
  </section>`;
}
function lightRow(l){
  const on = !!l.on?.on, c = lightHex(l), b = on ? briOf(l) : 0, colorable = !!(l.color || l.color_temperature);
  return `<div class="light" data-light="${l.id}">
    <button class="cdot${colorable ? '' : ' none'}" data-color style="--c:${c || 'var(--track)'}" title="${colorable ? 'Color' : ''}" aria-label="${esc(l.metadata.name)} color"></button>
    <span class="ln" data-menu="light">${esc(l.metadata.name)}</span>
    ${l.dimming ? `<input type="range" class="bri small" min="1" max="100" value="${b || 1}" data-light="${l.id}" ${on ? '' : 'disabled'} style="--p:${b}%;--fill:${c || 'var(--accent)'}" aria-label="${esc(l.metadata.name)} brightness">` : '<span></span>'}
    <input type="checkbox" class="sw" data-light="${l.id}" ${on ? 'checked' : ''} aria-label="${esc(l.metadata.name)} on or off">
    <button class="dots" data-menu="light" aria-label="More for ${esc(l.metadata.name)}">⋯</button>
  </div>`;
}
function render(){
  if (!home) return;
  const main = $('#main'), y = main.scrollTop;
  const rooms = byOrder(home.groups.filter(g => g.kind === 'room')), zones = byOrder(home.groups.filter(g => g.kind === 'zone'));
  main.innerHTML = !home.groups.length ? '<div class="empty">This bridge has no rooms yet. Make some in the Hue app on your phone, then come back.</div>'
    : sections.map(k => { const gs = k === 'room' ? rooms : zones;
        return gs.length ? `<div class="section" data-sec="${k}"><h2 title="Drag to move ${k === 'room' ? 'Rooms' : 'Zones'} up or down">${k === 'room' ? 'Rooms' : 'Zones'}</h2><div class="grid">${gs.map(cardHtml).join('')}</div></div>` : ''; }).join('');
  main.scrollTop = y;
  const hg = home.home && home.gls.get(home.home);
  $('#homeBox').hidden = !hg;
  if (hg) $('#homeSw').checked = !!hg.on?.on;
}

/* ---------------- Changing things (shown at once, then sent; the next refresh shows the truth) ---------------- */
let busyUntil = 0;   // no refresh while a slider is being dragged or right after a change
const hold = ms => { busyUntil = Math.max(busyUntil, Date.now() + ms); };
async function send(kind, id, body){
  hold(1500);
  try { await api.put(kind, id, body); }
  catch (e){ toast(String(e.message || e)); }
  setTimeout(refresh, 900);
}
function setOn(kind, id, on){
  const r = (kind === 'light' ? home.lights : home.gls).get(id);
  if (r) r.on = { on };
  if (kind === 'grouped_light'){   // the room's lights follow
    const g = home.groups.find(g => g.gl === id) || (id === home.home ? { lights: [...home.lights.keys()] } : null);
    for (const l of g ? g.lights : []) { const x = home.lights.get(l); if (x) x.on = { on }; }
  }
  render();
  send(kind, id, { on: { on } });
}
// sliders send while dragging, a few times a second
const lastSent = new Map();
function setBri(kind, id, v, final){
  const r = (kind === 'light' ? home.lights : home.gls).get(id);
  if (r) r.dimming = { ...r.dimming, brightness: v };
  hold(1500);
  const now = Date.now();
  if (!final && now - (lastSent.get(id) || 0) < 180) return;
  lastSent.set(id, now);
  api.put(kind, id, { on: { on: true }, dimming: { brightness: v } }).catch(e => toast(String(e.message || e)));
  if (final) setTimeout(refresh, 900);
}
async function recall(id){
  for (const s of home.scenes.values()) if (s.group?.rid === home.scenes.get(id)?.group?.rid) s.status = { ...s.status, active: s.id === id ? 'static' : 'inactive' };
  render();
  await send('scene', id, { recall: { action: 'active' } });
}

const main = $('#main');
main.addEventListener('change', e => {
  const t = e.target;
  if (t.classList.contains('sw')) t.dataset.gl ? setOn('grouped_light', t.dataset.gl, t.checked) : setOn('light', t.dataset.light, t.checked);
  else if (t.classList.contains('bri')) t.dataset.gl ? setBri('grouped_light', t.dataset.gl, +t.value, true) : setBri('light', t.dataset.light, +t.value, true);
});
main.addEventListener('input', e => {
  const t = e.target;
  if (!t.classList.contains('bri')) return;
  t.style.setProperty('--p', t.value + '%');
  t.dataset.gl ? setBri('grouped_light', t.dataset.gl, +t.value) : setBri('light', t.dataset.light, +t.value);
});
main.addEventListener('pointerdown', () => hold(4000));
main.addEventListener('click', e => {
  if (dragged){ dragged = false; return; }   // the click that ends a drag
  const t = e.target.closest('button');
  if (!t){   // a click on a closed card, or on an open card's name, opens or closes it
    const card = e.target.closest('.card');
    if (!card || e.target.closest('input') || (card.classList.contains('open') && !e.target.closest('.top'))) return;
    const id = card.dataset.group;
    opened.has(id) ? opened.delete(id) : opened.add(id);
    store.set('cardsOpen', JSON.stringify([...opened])); render();
    return;
  }
  const card = t.closest('[data-group]'), g = card && home.groups.find(g => g.id === card.dataset.group);
  if (t.dataset.scene) recall(t.dataset.scene);
  else if (t.hasAttribute('data-more')){ shown.has(g.id) ? shown.delete(g.id) : shown.add(g.id); store.set('lightsShown', JSON.stringify([...shown])); render(); }
  else if (t.hasAttribute('data-color') && !t.classList.contains('none')) colorDialog({ kind: 'light', id: t.closest('[data-light]').dataset.light });
  else if (t.dataset.menu){ const r = t.getBoundingClientRect(); itemMenu(t, r.right - 210, r.bottom + 4); }
});

/* ---------------- Drag anything to move it: tiles among their kind, scenes and lights within their room ---------------- */
let drag = null, dragged = false;
function grabbed(e){
  const sc = e.target.closest('.scene'); if (sc) return sc;
  if (e.target.closest('input,button')) return null;
  if (e.target.closest('h2')) return e.target.closest('.section');
  return e.target.closest('.light') || e.target.closest('.card');
}
main.addEventListener('pointerdown', e => {
  const item = e.button === 0 && grabbed(e);
  if (!item) return;
  const r = item.getBoundingClientRect();
  drag = { item, box: item.parentElement, kind: item.classList[0], x0: e.clientX, y0: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, on: false };
});
addEventListener('pointermove', e => {
  if (!drag) return;
  const { item, box, kind } = drag;
  if (!item.isConnected){ drag = null; document.body.classList.remove('dragging'); return; }
  if (!drag.on){
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
    drag.on = true; item.classList.add('dragging'); document.body.classList.add('dragging');
  }
  hold(4000);
  // hit-test where things sit, not where they're gliding (or they'd swap straight back)
  const over = [...box.children].find(el => {
    if (el === item || !el.classList.contains(kind)) return false;
    const r = el.getBoundingClientRect(), m = new DOMMatrix(getComputedStyle(el).transform);
    const x = e.clientX + m.m41, y = e.clientY + m.m42;
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  if (over){
    const items = [...box.children], before = new Map(items.map(c => [c, c.getBoundingClientRect()]));
    box.insertBefore(item, items.indexOf(over) > items.indexOf(item) ? over.nextSibling : over);
    for (const c of items){   // the others glide to their new places
      if (c === item) continue;
      const a = before.get(c), b = c.getBoundingClientRect();
      if (a.left === b.left && a.top === b.top) continue;
      c.style.transition = 'none'; c.style.transform = `translate(${a.left - b.left}px,${a.top - b.top}px)`;
      requestAnimationFrame(() => { c.style.transition = 'transform .18s'; c.style.transform = ''; });
    }
  }
  item.style.transform = '';
  const r = item.getBoundingClientRect();
  item.style.transform = `translate(${e.clientX - drag.dx - r.left}px,${e.clientY - drag.dy - r.top}px) scale(1.03)`;
});
function endDrag(){
  if (!drag) return;
  const { item, box, kind, on } = drag; drag = null;
  if (!on) return;
  dragged = true; setTimeout(() => { dragged = false; }, 0);
  item.classList.remove('dragging'); document.body.classList.remove('dragging'); item.style.transform = '';
  const gid = item.closest('[data-group]')?.dataset.group;
  if (kind === 'section'){ sections = [...box.children].map(c => c.dataset.sec); store.set('sections', JSON.stringify(sections)); }
  else if (kind === 'card'){ order = [...main.querySelectorAll('.card')].map(c => c.dataset.group); store.set('order', JSON.stringify(order)); }
  else if (kind === 'scene'){ sceneOrder[gid] = [...box.children].map(c => c.dataset.scene); store.set('sceneOrder', JSON.stringify(sceneOrder)); }
  else { lightOrder[gid] = [...box.children].map(c => c.dataset.light); store.set('lightOrder', JSON.stringify(lightOrder)); }
  render();
}
addEventListener('pointerup', endDrag);
addEventListener('pointercancel', endDrag);
addEventListener('blur', endDrag);

main.addEventListener('contextmenu', e => {
  const t = e.target.closest('[data-menu],[data-scene],[data-light] .ln,.card');
  if (!t) return;
  e.preventDefault();
  itemMenu(t.matches('.card') ? t.querySelector('.name') : t, e.clientX, e.clientY);
});
$('#homeSw').addEventListener('change', e => setOn('grouped_light', home.home, e.target.checked));
$('#homeDots').addEventListener('click', e => { const r = e.currentTarget.getBoundingClientRect(); itemMenu(e.currentTarget, r.right - 210, r.bottom + 4); });
$('#homeBox').addEventListener('contextmenu', e => { e.preventDefault(); itemMenu($('#homeDots'), e.clientX, e.clientY); });

// what was clicked → { kind, id, name, colors, gl }
function targetOf(el){
  if (el.closest('#homeBox')) return { kind: 'home', id: home.home, gl: home.home, name: 'All lights', colors: [...new Set([...home.lights.values()].map(lightHex).filter(Boolean))].slice(0, 5) };
  const card = el.closest('[data-group]'), g = card && home.groups.find(g => g.id === card.dataset.group);
  if (el.dataset.scene){
    const s = home.scenes.get(el.dataset.scene);
    return { kind: 'scene', id: s.id, gl: g.gl, name: s.metadata.name, room: g.name, colors: sceneColors(s) };
  }
  const row = el.closest('[data-light]');
  if (row){ const l = home.lights.get(row.dataset.light); return { kind: 'light', id: l.id, name: l.metadata.name, colors: [lightHex(l) || '#ffe2a8'], light: l }; }
  return { kind: 'room', id: g.gl, gl: g.gl, name: g.name, colors: groupColors(g).slice(0, 5), group: g };
}
function itemMenu(el, x, y){
  const t = targetOf(el);
  const items = [['Make a shortcut…', () => shortcutDialog(t)]];
  if (t.kind === 'scene') items.unshift(['Turn on this scene', () => recall(t.id)]);
  if (t.kind === 'room' || t.kind === 'home') items.unshift(['Turn on', () => setOn('grouped_light', t.id, true)], ['Turn off', () => setOn('grouped_light', t.id, false)], '-');
  if (t.kind === 'room') items.push(['Color for the whole room…', () => colorDialog({ kind: 'grouped_light', id: t.id, name: t.name })]);
  if (t.kind === 'light'){
    items.unshift([t.light.on?.on ? 'Turn off' : 'Turn on', () => setOn('light', t.id, !t.light.on?.on)], '-');
    if (t.light.color || t.light.color_temperature) items.push(['Color…', () => colorDialog({ kind: 'light', id: t.id })]);
  }
  showMenu(x, y, items);
}

/* ---------------- Color ---------------- */
async function colorDialog({ kind, id, name }){
  const r = kind === 'light' ? home.lights.get(id) : null;
  const canColor = kind !== 'light' || !!r.color, ct = r?.color_temperature?.mirek_schema || { mirek_minimum: 153, mirek_maximum: 500 };
  const canWhite = kind !== 'light' || !!r.color_temperature;
  const now = (r && lightHex(r)) || '#ffd9a0';
  dialog(`Color: ${name || r.metadata.name}`, `<div class="colorbox">
    ${canColor ? `<div class="sub">Any color</div><input type="color" id="cPick" value="${now}">` : ''}
    ${canWhite ? `<div class="sub">White (cool … warm)</div><input type="range" class="ct" id="cCt" min="${ct.mirek_minimum}" max="${ct.mirek_maximum}" value="${r?.color_temperature?.mirek || 366}">` : ''}
  </div>`);
  let last = 0;
  const go = (body, final) => {
    const t = Date.now();
    if (!final && t - last < 150) return;
    last = t; hold(1500);
    api.put(kind, id, { on: { on: true }, ...body }).catch(e => toast(String(e.message || e)));
  };
  $('#cPick')?.addEventListener('input', e => go({ color: { xy: hexToXy(e.target.value) } }));
  $('#cPick')?.addEventListener('change', e => { go({ color: { xy: hexToXy(e.target.value) } }, true); setTimeout(refresh, 700); });
  $('#cCt')?.addEventListener('input', e => go({ color_temperature: { mirek: +e.target.value } }));
  $('#cCt')?.addEventListener('change', e => { go({ color_temperature: { mirek: +e.target.value } }, true); setTimeout(refresh, 700); });
}

/* ---------------- Shortcuts ---------------- */
const MODES = {
  room: [['toggle', 'Switch on and off', 'Each click flips it'], ['on', 'Always turn on', ''], ['off', 'Always turn off', '']],
  scene: [['on', 'Turn the scene on', ''], ['toggle', 'Scene on, click again for off', 'The second click switches the whole room off']],
};
MODES.home = MODES.light = MODES.room;
async function shortcutDialog(t){
  const modes = MODES[t.kind];
  let mode = modes[0][0];
  const base = t.kind === 'scene' ? `${t.room} - ${t.name}` : t.name;
  const nameFor = m => t.kind === 'scene' || m === 'toggle' ? base : `${base} ${m}`;
  let typed = false;
  const startMenu = isWin ? 'Start menu' : 'Applications menu';
  const p = dialog('Make a shortcut', `
    <div class="shot"><canvas id="shotIcon" width="256" height="256"></canvas><input class="field" id="shotName" value="${esc(nameFor(mode))}" aria-label="Shortcut name"></div>
    <div class="sub">When it's clicked</div>
    <div class="opts">${modes.map(([v, l, s]) => `<button class="opt${v === mode ? ' on' : ''}" data-mode="${v}"><span>${l}${s ? `<small>${s}</small>` : ''}</span></button>`).join('')}</div>
    <div class="hint">It works straight away, without opening Hue Deck.${isWin ? ' To put it on the taskbar: right-click the shortcut, Show more options, Pin to taskbar.' : ''}</div>`,
    [{ label: 'Cancel', value: null }, { label: 'Choose a folder…', value: 'folder' }, { label: startMenu, value: 'start' }, { label: 'Desktop', value: 'desktop', primary: true }]);
  const draw = () => {
    const c = makeIcon(t.kind, t.colors, mode), out = $('#shotIcon');
    out.getContext('2d').clearRect(0, 0, 256, 256); out.getContext('2d').drawImage(c, 0, 0);
  };
  draw();
  $('#shotName').addEventListener('input', () => { typed = true; });
  $('#dlgBody').querySelector('.opts').addEventListener('click', e => {
    const b = e.target.closest('.opt'); if (!b) return;
    mode = b.dataset.mode;
    $('#dlgBody').querySelectorAll('.opt').forEach(x => x.classList.toggle('on', x === b));
    if (!typed) $('#shotName').value = nameFor(mode);
    draw();
  });
  const place = await p;
  if (!place) return;
  const name = ($('#shotName').value || base).trim();
  let folder = null;
  if (place === 'folder'){
    folder = await T?.dialog.open({ directory: true, title: 'Where should the shortcut go?' });
    if (!folder) return;
  }
  const args = t.kind === 'scene' ? (mode === 'toggle' ? ['--scene', t.id, '--off-group', t.gl] : ['--scene', t.id])
    : [t.kind === 'light' ? '--light' : '--room', t.id, mode];
  try {
    const path = await invoke('make_shortcut', { name, args, iconPng: iconPng(makeIcon(t.kind, t.colors, mode)), place, folder });
    toast(place === 'desktop' ? `“${name}” is on your Desktop` : place === 'start' ? `“${name}” is in the ${startMenu} (Hue Deck folder)` : `Made ${path}`, 4000);
  } catch (e){ toast("Couldn't make the shortcut: " + (e.message || e), 5000); }
}

/* ---------------- Theme (like Markpad): tap the moon for light/dark, hold it for the colors ---------------- */
const SUN = 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z';
const MOON = 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z';
const PALETTES = [['Plain', '', '#8a8d93'], ['Red', 'red', '#a4463f'], ['Blue', 'blue', '#3d6a9e'], ['Green', 'green', '#4a7a51'], ['Yellow', 'yellow', '#93700f']];
const CUSTOM_BASE = [   // [base color, how much of the main color] for light, then dark
  { bg: ['#fbfbfa', .05], panel: ['#f3f2ef', .10], card: ['#ffffff', .04], text: ['#1f2328', .10], muted: ['#6b6f76', .22], border: ['#e2e0db', .20], hover: ['#e7e5df', .15], track: ['#dedcd6', .20] },
  { bg: ['#17181b', .10], panel: ['#1f2024', .13], card: ['#232428', .15], text: ['#e6e6e3', .06], muted: ['#9a9ca3', .22], border: ['#34363b', .24], hover: ['#2e3035', .18], track: ['#3a3c42', .26] }];
/* Custom main color: the whole theme made from one color. Worked out here (OKLab, so tints stay clean) into plain #hex
   values, so every edition shows it the same (Linux's WebKit doesn't know the newer CSS color functions). */
const okLab = hex => {
  const n = parseInt(hex.slice(1), 16), lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const r = lin(n >> 16 & 255), g = lin(n >> 8 & 255), b = lin(n & 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
};
const labHex = ([L, A, B]) => {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  const g = v => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
  return '#' + [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s].map(v => g(v).toString(16).padStart(2, '0')).join('');
};
const okTint = (main, base, t) => { const a = okLab(main), b = okLab(base); return labHex(b.map((v, i) => v + (a[i] - v) * t)); };
const okLight = (main, lo, hi) => { const [L, A, B] = okLab(main); return labHex([Math.min(hi, Math.max(lo, L)), A, B]); };
function customVars(main, dark){
  const out = {};
  for (const [k, [base, t]] of Object.entries(CUSTOM_BASE[dark ? 1 : 0])) out['--' + k] = okTint(main, base, t);
  out['--accent'] = dark ? okLight(main, 0.70, 0.85) : okLight(main, 0.40, 0.55);
  return out;
}
let customSet = [];
function paintCustom(main, dark, keepAccent){
  const st = document.documentElement.style;
  for (const k of customSet) if (!(keepAccent && k === '--accent')) st.removeProperty(k);
  customSet = [];
  if (!main) return;
  for (const [k, v] of Object.entries(customVars(main, dark))) { if (keepAccent && k === '--accent') continue; st.setProperty(k, v); customSet.push(k); }
}
function applyTheme(){
  const t = store.get('theme') || '', p = store.get('palette') || '', d = document.documentElement;
  t ? d.dataset.theme = t : delete d.dataset.theme;
  p ? d.dataset.palette = p : delete d.dataset.palette;
  paintCustom(p === 'custom' && store.get('main'), t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches), false);
  // The button shows what a tap switches to: a sun while dark, a moon while light.
  const dark = getComputedStyle(d).colorScheme.includes('dark'), ic = document.querySelector('#bTheme path');
  if (ic) ic.setAttribute('d', dark ? SUN : MOON);
  const bt = document.querySelector('#bTheme');
  if (bt) bt.title = (dark ? 'Switch to light' : 'Switch to dark') + ' (hold or right-click for theme colors)';
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
function themeDialog(){
  const pal = store.get('palette') || '', mode = store.get('theme') || '', main = store.get('main') || '';
  const sw = (k, v, n, c, on) => `<button class="${on ? 'on' : ''}" data-${k}="${v}" style="--c:${c}"><span></span>${n}</button>`;
  dialog('Theme', `<div class="sub">Color</div><div class="swatches">${PALETTES.map(([n, v, c]) => sw('palette', v, n, c, v === pal)).join('')}
    <label class="custom${pal === 'custom' ? ' on' : ''}" title="Make the whole theme from one color"><input type="color" id="mainPick" value="${main || '#3b6fd8'}">Custom…</label></div>
    <div class="sub">Light or dark</div><div class="swatches">${[['Light', 'light', '#f3f2ef'], ['Dark', 'dark', '#25262a'], ['Like the system', '', 'linear-gradient(90deg,#f3f2ef 50%,#25262a 50%)']].map(([n, v, c]) => sw('mode', v, n, c, v === mode)).join('')}</div>`);
  $('#dlgBody').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.palette != null) store.set('palette', b.dataset.palette); else store.set('theme', b.dataset.mode);
    applyTheme();
    b.parentElement.querySelectorAll('button, label').forEach(x => x.classList.toggle('on', x === b));
  };
  // A tap on Custom… switches back to the saved color right away (the picker only reports a change when the color changes).
  const useMain = v => {
    store.set('main', v); store.set('palette', 'custom'); applyTheme();
    $('#mainPick').closest('.swatches').querySelectorAll('button, label').forEach(x => x.classList.toggle('on', x === $('#mainPick').parentElement));
  };
  $('#mainPick').onclick = () => { if (store.get('main') && store.get('palette') !== 'custom') useMain(store.get('main')); };
  $('#mainPick').oninput = e => useMain(e.target.value);
}
{ let timer = 0, held = false;
  const bt = $('#bTheme');
  bt.addEventListener('pointerdown', () => { held = false; timer = setTimeout(() => { held = true; themeDialog(); }, 500); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) bt.addEventListener(ev, () => clearTimeout(timer));
  bt.addEventListener('contextmenu', e => { e.preventDefault(); if (!held) themeDialog(); held = true; });
  bt.addEventListener('click', () => {
    if (held){ held = false; return; }
    const dark = getComputedStyle(document.documentElement).colorScheme.includes('dark');
    store.set('theme', dark ? 'light' : 'dark'); applyTheme();
  });
}
$('#bMenu').addEventListener('click', e => {
  const r = e.currentTarget.getBoundingClientRect();
  showMenu(r.right - 220, r.bottom + 4, [
    ['Refresh', () => start()],
    ['Theme…', themeDialog],
    ['Bridge…', bridgeDialog],
    // GoatCounter skips counting while localStorage skipgc = 't' (its own flag)
    [skipGc() ? 'Count me' : 'Don’t count me', () => { try { if (skipGc()) localStorage.removeItem('skipgc'); else localStorage.setItem('skipgc', 't'); } catch (_){} }],
    '-', { ver: `Hue Deck ${VERSION}` },
  ]);
});

/* ---------------- Bridge: connect once (the address and key stay on this computer) ---------------- */
async function bridgeDialog(){
  const s = await invoke('get_setup');
  const go = await dialog('Bridge', s.paired ? `<p>Connected to the bridge at <b>${esc(s.ip)}</b>.</p><p>The key the bridge gave Hue Deck stays on this computer.</p>` : '<p>Not connected yet.</p>',
    [{ label: 'Close', value: null }, { label: 'Connect a different bridge…', value: 'setup', primary: !s.paired }]);
  if (go) setupScreen();
}
function setupScreen(){
  home = null; $('#homeBox').hidden = true;
  $('#main').innerHTML = `<div class="setup">
    <h1>Connect to your Hue Bridge</h1>
    <p>Hue Deck talks to the bridge on your home network. Find it, then press the round button on top of the bridge when asked.</p>
    <div class="row"><input class="field" id="ip" placeholder="Bridge address, like 192.168.1.20" spellcheck="false"><button class="btn" id="find">Find it</button></div>
    <div class="found" id="found"></div>
    <p id="msg"></p>
    <div class="btns"><button class="btn primary" id="connect">Connect</button></div></div>`;
  $('#find').onclick = async () => {
    $('#msg').textContent = 'Looking…';
    try {
      const list = JSON.parse(await invoke('discover'));
      $('#found').innerHTML = list.map(b => `<button class="opt" data-ip="${esc(b.internalipaddress)}">Bridge at ${esc(b.internalipaddress)}</button>`).join('');
      $('#msg').textContent = list.length ? 'Pick your bridge, then Connect.' : 'No bridge found. Type its address (the Hue app shows it under Settings, Bridges).';
      if (list.length === 1) $('#ip').value = list[0].internalipaddress;
    } catch (e){ $('#msg').textContent = "Couldn't look it up: " + (e.message || e) + '. Type the address instead.'; }
  };
  $('#found').onclick = e => { const b = e.target.closest('[data-ip]'); if (b) $('#ip').value = b.dataset.ip; };
  $('#connect').onclick = async () => {
    const ip = $('#ip').value.trim();
    if (!ip){ $('#msg').textContent = 'Type the bridge address or press Find it.'; return; }
    $('#connect').disabled = true;
    for (let i = 30; i > 0; i--){
      $('#msg').textContent = `Now press the round button on top of the bridge (${i})…`;
      try { if (await invoke('pair', { ip })){ toast('Connected'); start(); return; } }
      catch (e){ $('#msg').textContent = String(e.message || e); $('#connect').disabled = false; return; }
      await new Promise(r => setTimeout(r, 2000));
    }
    $('#msg').textContent = "The button wasn't pressed in time. Try again.";
    $('#connect').disabled = false;
  };
}

/* ---------------- Start and keep up to date ---------------- */
async function refresh(){
  if (!home || drag || document.hidden || Date.now() < busyUntil || dlgDone || menuEl) return;
  try { await refreshState(api, home); render(); } catch (_){ /* the next one will try again */ }
}
async function start(){
  if (!invoke){ $('#main').innerHTML = '<div class="empty">Hue Deck runs as the Windows or Linux app.</div>'; return; }
  const s = await invoke('get_setup');
  if (!s.paired) return setupScreen();
  try { home = await loadHome(api); render(); }
  catch (e){
    $('#main').innerHTML = `<div class="empty">Can't reach the bridge.<br><small>${esc(e.message || e)}</small><br><br><button class="btn primary" id="again">Try again</button> <button class="btn" id="other">Connect a different bridge…</button></div>`;
    $('#again').onclick = start; $('#other').onclick = setupScreen;
  }
}
setInterval(refresh, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
start();
window.__huedeck = { get home(){ return home; }, render, refresh, shortcutDialog, targetOf, makeIcon };
