import { $, esc, api, ApiError, storage, liveUpdates, startSnow, sparkle, sleep, toast, ask, askText, copyText, reducedMotion } from './common.js';
import { giftSvg, treeSvg, hillsSvg, pencilSvg, checkSvg, mountGarland, mountStars } from './art.js';
import { elfSvg } from './elf.js';
import { startSky } from './sky.js';
import { sound } from './sound.js';
import { qrSvg } from './qr.js';

const STAGE_W = 1600;
const STAGE_H = 900;
const GROUND_H = 460;

const code = decodeURIComponent(location.pathname.split('/').pop() || '').toUpperCase();
const stage = $('#stage');
const slotsEl = $('#slots');

let token = null;
let state = null;
let layoutKey = '';
const slots = new Map(); // childId -> { el, x, y, s, row, giftEl, status }
const knownStatus = new Map(); // childId -> zuletzt gesehener Status
let parading = false;
let drawerOpen = false;
let scale = 1;

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function readToken() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const fromHash = hash.get('t');
  const key = `wichtel:admin:${code}`;
  if (fromHash) {
    storage.set(key, fromHash);
    // Token nicht in der Adresszeile stehen lassen (Beamer!)
    history.replaceState(null, '', location.pathname);
  }
  return fromHash || storage.get(key);
}

function rememberRound() {
  const list = storage.get('wichtel:rounds', []);
  const entry = { code, title: state.round.title, created_at: state.round.created_at, count: state.children.length };
  const idx = list.findIndex((r) => r.code === code);
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.unshift(entry);
  storage.set('wichtel:rounds', list.slice(0, 30));
}

function showError(title, text) {
  stage.hidden = true;
  $('#toolbar').hidden = true;
  $('#errorView').hidden = false;
  $('#errorTitle').textContent = title;
  $('#errorText').textContent = text;
}

function fitStage() {
  scale = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
  stage.style.setProperty('--scale', scale.toFixed(4));
  $('#ground').style.height = `${Math.round(GROUND_H * scale)}px`;
}

function toStageViewport(x, y) {
  const r = stage.getBoundingClientRect();
  return { x: r.left + x * scale, y: r.top + y * scale };
}

async function init() {
  mountStars($('#stars'));
  mountGarland($('#garland'));
  startSnow($('#snow'));
  startSky();
  $('#ground').innerHTML = hillsSvg({ width: STAGE_W, height: GROUND_H });
  fitStage();
  window.addEventListener('resize', fitStage);

  token = readToken();
  if (!code || !token) {
    showError(
      'Lehrer-Link fehlt',
      'Diese Seite braucht den geheimen Lehrer-Link, den du beim Erstellen der Wichtelrunde bekommen hast. Öffne die Runde über die Startseite (auf dem Gerät, auf dem du sie erstellt hast) oder verwende den Lehrer-Link.',
    );
    return;
  }

  $('#tree').innerHTML = treeSvg();
  updateSoundButton();
  setupToolbar();

  try {
    state = await api('GET', `/api/rounds/${code}/admin`, { headers: { 'X-Admin-Token': token } });
  } catch (err) {
    if (err.status === 403) {
      showError('Kein Zugriff', 'Der Lehrer-Link stimmt nicht. Bitte öffne die Runde mit dem richtigen Lehrer-Link.');
    } else if (err.status === 404) {
      showError('Runde nicht gefunden', 'Diese Wichtelrunde gibt es nicht (mehr).');
    } else {
      showError('Verbindungsproblem', err.message);
    }
    return;
  }

  stage.hidden = false;
  $('#toolbar').hidden = false;
  rememberRound();
  setupQr();
  render({ initial: true });

  liveUpdates(code, async (type) => {
    if (type === 'deleted') {
      showError('Runde gelöscht', 'Diese Wichtelrunde wurde gelöscht.');
      return;
    }
    await refresh();
  }, { intervalMs: 2000 });

  $('#goButton').addEventListener('click', onGo);
  $('#stageMessage').addEventListener('click', (e) => {
    if (!e.target.closest('[data-open-absent]')) return;
    openDrawer();
    drawerEl?.querySelector('#absentSection')?.scrollIntoView({ block: 'center' });
  });
}

async function refresh() {
  try {
    const next = await api('GET', `/api/rounds/${code}/admin`, { headers: { 'X-Admin-Token': token } });
    const justDrawn = !state.round.drawn_at && next.round.drawn_at;
    state = next;
    if (justDrawn && next.server_now - next.round.drawn_at < 5000 && !parading) {
      render();
      runParade();
      return;
    }
    render();
  } catch (err) {
    if (err.status === 404) showError('Runde nicht gefunden', 'Diese Wichtelrunde gibt es nicht (mehr).');
  }
}

// ---------------------------------------------------------------------------
// QR-Code
// ---------------------------------------------------------------------------

function setupQr() {
  $('#qrImg').src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(state.kid_url))}`;
  $('#qrUrl').textContent = state.kid_url.replace(/^https?:\/\//, '');
  $('#qrCode').textContent = code;
}

// ---------------------------------------------------------------------------
// Darstellung
// ---------------------------------------------------------------------------

/** Bereit für die Auslosung: Zettel eingepackt oder als abwesend markiert */
const isReady = (child) => child.done || child.absent;

function statusOf(child) {
  if (state.round.drawn_at) return child.revealed ? 'revealed' : 'drawn';
  if (isReady(child)) return 'done';
  if (child.claimed) return 'writing';
  return 'open';
}

/** Verteilt die Namensschilder in Reihen auf der Schneewiese. */
function computeLayout(n) {
  const xMin = 80;
  const xMax = 1520;
  const width = xMax - xMin;
  const yBack = 622;
  const yFront = 872;
  let rows = 1;
  let g = 1;
  let caps = [];
  let scales = [];
  const scalesFor = (r) => Array.from({ length: r }, (_, i) => g * (r === 1 ? 1 : 0.8 + (0.2 * i) / (r - 1)));
  for (;;) {
    scales = scalesFor(rows);
    caps = scales.map((s) => Math.floor(width / (156 * s)));
    if (caps.reduce((a, b) => a + b, 0) >= n) break;
    if (rows < 4) rows++;
    else g -= 0.05;
    if (g < 0.4) break;
  }
  const counts = Array(rows).fill(Math.floor(n / rows));
  for (let i = 0; i < n % rows; i++) counts[rows - 1 - i]++;
  // Überläufe nach vorne schieben
  for (let i = 0; i < rows; i++) {
    while (counts[i] > caps[i] && i < rows - 1) {
      counts[i]--;
      counts[i + 1]++;
    }
  }
  const out = [];
  for (let r = 0; r < rows; r++) {
    const y = rows === 1 ? 800 : yBack + ((yFront - yBack) * r) / (rows - 1);
    const step = width / counts[r];
    for (let j = 0; j < counts[r]; j++) {
      const k = out.length;
      const jitterX = ((k * 37) % 17) - 8;
      const jitterY = ((k * 53) % 11) - 5;
      out.push({ x: xMin + step * (j + 0.5) + jitterX, y: y + jitterY, s: scales[r], row: r });
    }
  }
  return out;
}

function buildSlots() {
  slotsEl.innerHTML = '';
  slots.clear();
  const layout = computeLayout(state.children.length);
  state.children.forEach((child, i) => {
    const pos = layout[i];
    const el = document.createElement('div');
    el.className = 'slot';
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
    el.style.zIndex = String(10 + pos.row * 10);
    el.innerHTML = `
      <div class="slot-inner" style="--s:${pos.s}">
        <div class="ground-shadow"></div>
        <div class="stick"></div>
        <div class="sign"><span class="sign-name"></span><span class="sign-status"></span><span class="sign-absent" title="abwesend">🤒</span></div>
        <div class="slot-gift" hidden>${giftSvg(child.id)}</div>
      </div>`;
    slotsEl.appendChild(el);
    slots.set(child.id, { el, ...pos, giftEl: el.querySelector('.slot-gift'), status: null, child });
  });
}

function setSlotStatus(slot, status, { animate }) {
  const prev = slot.status;
  slot.status = status;
  slot.el.classList.remove('open', 'writing', 'done', 'drawn', 'revealed');
  slot.el.classList.add(status);
  const icon = slot.el.querySelector('.sign-status');
  icon.innerHTML = status === 'writing' ? pencilSvg() : status === 'revealed' ? checkSvg() : '';

  const gift = slot.giftEl;
  if (status === 'done') {
    if (prev !== 'done') {
      gift.hidden = false;
      gift.classList.remove('idle');
      if (animate && !reducedMotion) {
        gift.classList.add('drop');
        setTimeout(() => {
          gift.classList.remove('drop');
          gift.classList.add('idle');
          const p = toStageViewport(slot.x + 28 * slot.s, slot.y - 30 * slot.s);
          sparkle(p.x, p.y, { count: 12, spread: 70 * scale + 20 });
          sound.pling();
        }, 620);
        setTimeout(() => gift.classList.remove('drop'), 950);
      } else {
        gift.classList.add('idle');
      }
    }
  } else if (!(parading && prev === 'done')) {
    gift.hidden = true;
  }
}

/** Name der Klasse, ab der zweiten Runde mit Rundennummer (für Beamer, Bilder und PDF) */
const roundLabel = () => (state.round.number > 1 ? `${state.round.title} · ${state.round.number}. Runde` : state.round.title);

function render({ initial = false } = {}) {
  const { round, children } = state;
  $('#classTitle').textContent = roundLabel();
  document.title = `Wichteln – ${round.title}`;

  const key = children.map((c) => `${c.id}:${c.name}`).join('|');
  if (key !== layoutKey) {
    layoutKey = key;
    buildSlots();
  }
  for (const child of children) {
    const slot = slots.get(child.id);
    slot.el.querySelector('.sign-name').textContent = child.name;
    slot.el.classList.toggle('is-absent', !!child.absent);
    const status = statusOf(child);
    // Nur echte Änderungen animieren (z. B. ein Geschenk, das gerade eingepackt wurde)
    const before = knownStatus.get(child.id);
    knownStatus.set(child.id, status);
    if (parading && slot.status === 'done') continue;
    if (status !== slot.status) setSlotStatus(slot, status, { animate: !initial && before !== undefined && before !== status });
  }

  const total = children.length;
  const done = children.filter(isReady).length;
  const absent = children.filter((c) => c.absent).length;
  const absentNote = absent ? ` · ${absent} abwesend` : '';
  const allDone = total >= state.min_children && done === total;

  $('#roundBtn').hidden = !round.drawn_at || parading;
  if (round.drawn_at) {
    $('#status').hidden = true;
    $('#qrCard').classList.add('small');
    if (!parading) showFinalMessage();
  } else {
    $('#status').hidden = false;
    $('#stageMessage').hidden = true;
    $('#qrCard').classList.toggle('small', false);
    $('#statusText').textContent =
      total === 0
        ? 'Noch keine Kinder – über ⚙️ hinzufügen'
        : allDone
          ? round.number > 1 && children.every((c) => c.from_before || c.absent)
            ? `Alle ${total} Wunschzettel sind noch da. Wer möchte, passt seinen Zettel an ✏️${absentNote}`
            : `Alle ${total} Wunschzettel sind bereit! 🎉${absentNote}`
          : `${done} von ${total} Wunschzetteln sind eingepackt${absentNote}`;
    $('#progressBar').style.width = total ? `${(done / total) * 100}%` : '0';
    const btn = $('#goButton');
    btn.classList.toggle('ready', allDone);
    btn.classList.toggle('waiting', !allDone);
    btn.textContent = allDone ? '🎅 Wichtel losschicken!' : '🎅 Wichtel losschicken';
  }

  if (drawerOpen) renderDrawer();
}

function showFinalMessage() {
  const present = state.children.filter((c) => !c.absent);
  const absent = state.children.length - present.length;
  const opened = present.filter((c) => c.revealed).length;
  let html =
    opened === present.length
      ? `Alle haben ihren Wichtelzettel! 🎉<small>Psst … nicht verraten, für wen ihr wichtelt! 🤫</small>`
      : `Die Wichtel sind bei euren Tablets! 📲<small>${opened} von ${present.length} Zetteln sind schon geöffnet</small>`;
  if (absent) {
    html += `<button type="button" class="btn btn-gold stage-absent-btn" data-open-absent>🤒 ${absent === 1 ? 'Zettel für 1 abwesendes Kind' : `Zettel für ${absent} abwesende Kinder`} herunterladen</button>`;
  }
  setStageMessage(html);
}

/** Text in der Mitte der Bühne; schreibt nur neu, wenn sich etwas geändert hat (schont Animationen und Knöpfe). */
let stageMessageHtml = null;
function setStageMessage(html) {
  const msg = $('#stageMessage');
  if (stageMessageHtml !== html) {
    stageMessageHtml = html;
    msg.innerHTML = html;
  }
  msg.hidden = false;
  return msg;
}

// ---------------------------------------------------------------------------
// Auslosung + Wichtel-Parade
// ---------------------------------------------------------------------------

/** Fragt, welche der noch fehlenden Kinder heute abwesend sind. @returns {Promise<number[]|null>} null = abbrechen */
async function askAbsent(missing) {
  const id = `absent-${Math.random().toString(36).slice(2)}`;
  const promise = ask({
    title: 'Noch nicht alle sind fertig',
    html: `<p class="modal-text">Diese Kinder haben ihren Zettel noch nicht eingepackt. <b>Wer fehlt heute</b> (krank oder nicht da)? Hake die Kinder an.</p>
      <div class="absent-list" id="${id}">${missing
        .map((c) => `<label class="absent-item"><input type="checkbox" value="${c.id}"><span>${esc(c.name)}</span><em>🤒 fehlt heute</em></label>`)
        .join('')}</div>
      <p class="modal-text" style="font-size:.92rem;opacity:.8">Für abwesende Kinder kannst du die Wünsche gleich selbst eintragen. Nach der Auslosung bekommst du ihren Wichtelzettel als Bild zum Weitergeben.</p>`,
    ok: 'Weiter',
    cancel: 'Noch warten',
  });
  const box = document.getElementById(id);
  const ok = await promise;
  if (!ok) return null;
  return [...box.querySelectorAll('input:checked')].map((el) => Number(el.value));
}

/** Wunschzettel eines abwesenden Kindes bearbeiten. @returns {Promise<boolean>} gespeichert? */
async function editNote(child, { skippable = false } = {}) {
  let note;
  try {
    note = await api('GET', `/api/rounds/${code}/admin/children/${child.id}/note`, { headers: { 'X-Admin-Token': token } });
  } catch (err) {
    toast(err.message, { type: 'error', ms: 5000 });
    return false;
  }
  const id = `note-${Math.random().toString(36).slice(2)}`;
  const name = esc(child.name);
  const promise = ask({
    title: `Wunschzettel für ${child.name}`,
    wide: true,
    html: `<p class="modal-text">${name} ist abwesend. Trage hier ein, was du über die Wünsche weisst (ein Wunsch pro Zeile). Du kannst das später noch ändern.</p>
      <label class="field"><span>🎁 Das wünscht sich ${name}</span>
        <textarea class="textarea" id="${id}w" maxlength="800" style="min-height:6.5em" placeholder="z. B. Schokolade&#10;Stifte">${esc(note.wishes)}</textarea></label>
      <label class="field"><span>🙈 Darüber würde sich ${name} gar nicht freuen</span>
        <textarea class="textarea" id="${id}n" maxlength="800" style="min-height:4.5em" placeholder="z. B. Nüsse (Allergie!)">${esc(note.nogos)}</textarea></label>`,
    ok: 'Speichern',
    cancel: skippable ? 'Überspringen' : 'Abbrechen',
  });
  const w = document.getElementById(`${id}w`);
  const n = document.getElementById(`${id}n`);
  setTimeout(() => w?.focus(), 90);
  if (!(await promise)) return false;
  const saved = await adminCall('PUT', `/children/${child.id}/note`, { wishes: w.value, nogos: n.value });
  if (saved) toast(`Wunschzettel für ${child.name} gespeichert ✓`);
  return saved;
}

async function onGo() {
  sound.unlock();
  if (state.children.length < state.min_children) {
    toast(`Für die Auslosung braucht es mindestens ${state.min_children} Kinder.`, { type: 'error' });
    return;
  }
  let force = false;
  let missing = state.children.filter((c) => !isReady(c));
  if (missing.length) {
    // 1. Wer fehlt heute? Diese Kinder blockieren die Auslosung nicht.
    const absentIds = await askAbsent(missing);
    if (absentIds === null) return;
    for (const id of absentIds) {
      if (!(await adminCall('POST', `/children/${id}/absent`, { absent: true }))) return;
    }
    // 2. Wünsche für die Abwesenden gleich eintragen (freiwillig)
    for (const id of absentIds) {
      const child = state.children.find((c) => c.id === id);
      if (child && !child.has_note) await editNote(child, { skippable: true });
    }
    // 3. Ist sonst noch jemand nicht fertig?
    missing = state.children.filter((c) => !isReady(c));
    if (missing.length) {
      const names = missing.map((c) => c.name).join(', ');
      const ok = await ask({
        title: 'Trotzdem losschicken?',
        text: `Noch nicht fertig: ${names}. Wenn du jetzt auslost, können sie ihren Wunschzettel danach noch fertig schreiben und bekommen dann ihren Wichtel.`,
        ok: 'Trotzdem losschicken',
        cancel: 'Noch warten',
      });
      if (!ok) return;
      force = true;
    }
  }
  const btn = $('#goButton');
  btn.disabled = true;
  try {
    state = await api('POST', `/api/rounds/${code}/admin/draw`, { headers: { 'X-Admin-Token': token }, body: { force } });
    render();
    runParade();
  } catch (err) {
    toast(err.message, { type: 'error' });
    await refresh();
  } finally {
    btn.disabled = false;
  }
}

// Grösse der Wichtel am Beamer und ihre Laufspur: Sie laufen etwas vor den Schildern,
// damit die Namen lesbar bleiben (nur die Mützenspitze streift kurz das Schild).
const ELF_W = 99;
const ELF_H = 140;
const ELF_LANE = 22;

function walk(el, from, to, y, s, duration, delay = 0) {
  const t = (x) => `translate(${x - ELF_W / 2}px, ${y - ELF_H}px) scale(${s})`;
  return el.animate([{ transform: t(from) }, { transform: t(to) }], { duration, delay, easing: 'linear', fill: 'forwards' }).finished;
}

async function elfRun(slot, giftVariant, startDelay, timing, elfIndex) {
  const dir = slot.row % 2 === 0 ? 1 : -1;
  const x0 = dir > 0 ? -90 : STAGE_W + 90;
  const x1 = dir > 0 ? STAGE_W + 90 : -90;
  const xg = slot.x + 28 * slot.s;
  const y = slot.y + ELF_LANE * slot.s;
  const pickMs = 760;
  const speed = Math.abs(x1 - x0) / Math.max(1500, timing.cycle - pickMs);
  const d1 = Math.abs(xg - x0) / speed;
  const d2 = Math.abs(x1 - xg) / speed;

  const elf = document.createElement('div');
  elf.className = `elf walking${dir < 0 ? ' facing-left' : ''}`;
  elf.innerHTML = elfSvg(elfIndex, { giftVariant });
  Object.assign(elf.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${ELF_W}px`,
    height: `${ELF_H}px`,
    transformOrigin: '50% 100%',
    zIndex: String(15 + slot.row * 10),
    transform: `translate(${x0 - ELF_W / 2}px, ${y - ELF_H}px) scale(${slot.s})`,
  });
  await sleep(startDelay);
  slotsEl.appendChild(elf);

  await walk(elf, x0, xg, y, slot.s, d1);
  elf.classList.remove('walking');
  // Bücken, Geschenk aufheben, Hüpfer
  const at = (dy, sx, sy) => `translate(${xg - ELF_W / 2}px, ${y - ELF_H + dy}px) scale(${slot.s * sx}, ${slot.s * sy})`;
  // Das Geschenk wandert in die Hände und schrumpft dabei auf Trage-Grösse – so gibt es keinen Sprung
  const g = slot.giftEl;
  g.classList.remove('idle', 'drop');
  g.animate([{ transform: 'none' }, { transform: `translateY(${8.5 + ELF_LANE}px) scale(.5)` }], { duration: 240, easing: 'ease-in', fill: 'forwards' });
  elf.classList.add('happy');
  await elf.animate([{ transform: at(0, 1, 1) }, { transform: at(0, 1.08, 0.88) }], { duration: 240, easing: 'ease-out', fill: 'forwards' }).finished;
  g.hidden = true;
  g.getAnimations().forEach((a) => a.cancel());
  elf.classList.add('carrying');
  const p = toStageViewport(xg, y - 40 * slot.s);
  sparkle(p.x, p.y, { count: 8, spread: 50 * scale + 15 });
  sound.pling();
  await elf.animate(
    [{ transform: at(0, 1.08, 0.88) }, { transform: at(-24, 0.96, 1.06), offset: 0.45 }, { transform: at(0, 1.04, 0.96), offset: 0.85 }, { transform: at(0, 1, 1) }],
    { duration: pickMs - 240, easing: 'ease-in-out', fill: 'forwards' },
  ).finished;
  elf.classList.remove('happy');
  elf.classList.add('walking');
  await walk(elf, xg, x1, y, slot.s, d2);
  elf.remove();
}

async function runParade() {
  if (parading) return;
  parading = true;
  const round = state.round;
  const timing = round.parade || { lead: 900, stagger: 400, cycle: 6500, total: 9000, gift_ids: [] };
  $('#status').hidden = true;
  const msg = $('#stageMessage');
  setStageMessage('Die Wichtel kommen! 🎅');
  msg.hidden = false;
  msg.classList.remove('pop');
  void msg.offsetWidth;
  msg.classList.add('pop');
  sound.jingleBells();

  // Alle Geschenke, die bei der Auslosung da waren, werden abgeholt
  const ids = (timing.gift_ids || []).filter((id) => slots.has(id));
  for (const id of ids) {
    const slot = slots.get(id);
    slot.giftEl.hidden = false;
    slot.status = 'done';
  }
  const order = [...ids].sort(() => Math.random() - 0.5);
  const runs = order.map((id, i) =>
    elfRun(slots.get(id), id, timing.lead + i * timing.stagger, timing, Math.floor(Math.random() * 8)),
  );

  setTimeout(() => {
    setStageMessage('Die Wichtel holen eure Wunschzettel ab … 🎁');
  }, timing.lead + 2500);

  await Promise.all(runs);
  setStageMessage('Die Wichtel laufen zu euren Tablets! 🏃💨<small>Gleich kommt bei jedem ein Zettel an …</small>');
  msg.classList.remove('pop');
  void msg.offsetWidth;
  msg.classList.add('pop');
  await sleep(Math.max(1500, timing.total - (timing.lead + Math.max(0, order.length - 1) * timing.stagger + timing.cycle)) + 2500);
  parading = false;
  for (const slot of slots.values()) slot.status = null;
  sound.magic();
  render();
}

// ---------------------------------------------------------------------------
// Werkzeugleiste
// ---------------------------------------------------------------------------

function updateSoundButton() {
  $('#soundBtn').textContent = sound.enabled ? '🔊' : '🔇';
}

function setupToolbar() {
  $('#soundBtn').addEventListener('click', () => {
    sound.enabled = !sound.enabled;
    updateSoundButton();
    if (sound.enabled) {
      sound.unlock();
      sound.pling();
    }
  });
  $('#fullBtn').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  });
  $('#adminBtn').addEventListener('click', openDrawer);
  $('#roundBtn').addEventListener('click', startNewRound);
  document.addEventListener('click', () => sound.unlock(), { once: true });
}

// ---------------------------------------------------------------------------
// Verwaltung (Seitenleiste)
// ---------------------------------------------------------------------------

let drawerEl = null;
let overlayEl = null;

function openDrawer() {
  if (drawerOpen) return;
  drawerOpen = true;
  overlayEl = document.createElement('div');
  overlayEl.className = 'drawer-overlay';
  overlayEl.addEventListener('click', closeDrawer);
  drawerEl = document.createElement('aside');
  drawerEl.className = 'drawer';
  drawerEl.addEventListener('click', onDrawerClick);
  document.body.append(overlayEl, drawerEl);
  renderDrawer(true);
}

function closeDrawer() {
  drawerOpen = false;
  drawerEl?.remove();
  overlayEl?.remove();
  drawerEl = overlayEl = null;
}

function chip(child) {
  if (child.absent) {
    return `<span class="chip chip-absent">🤒 abwesend${child.has_note ? ' · Zettel ✓' : ' · ohne Wünsche'}</span>`;
  }
  if (state.round.drawn_at) {
    return child.revealed ? '<span class="chip chip-revealed">📬 geöffnet</span>' : child.done ? '<span class="chip chip-done">🎁 eingepackt</span>' : '<span class="chip chip-open">noch kein Zettel</span>';
  }
  if (child.done) return '<span class="chip chip-done">🎁 eingepackt</span>';
  if (child.claimed) return '<span class="chip chip-writing">✏️ schreibt</span>';
  return '<span class="chip chip-open">wartet</span>';
}

/** Neue Wichtelrunde: Kinder und Zettel bleiben, die bisherige Zuteilung merkt sich der Server. */
async function startNewRound() {
  if (!state.round.drawn_at || parading) return;
  const id = `release-${Math.random().toString(36).slice(2)}`;
  const answer = ask({
    title: `${state.round.number + 1}. Wichtelrunde starten?`,
    html: `<p class="modal-text">Alle Kinder und ihre Wunschzettel bleiben erhalten. Die Kinder können ihren Zettel auf dem Tablet anpassen, wenn sie möchten. Bei der nächsten Auslosung bekommt kein Kind ein Kind, das es schon einmal hatte.</p>
      <p class="modal-text">Die jetzige Zuteilung ist danach auf den Tablets nicht mehr zu sehen. Speichere vorher bei Bedarf die Wichtelkarten als PDF (⚙️ Verwaltung).</p>
      <label class="absent-item"><input type="checkbox" id="${id}"><span>Die Kinder benutzen andere Tablets als beim letzten Mal</span></label>
      <p class="modal-text" style="font-size:.9rem;opacity:.8;margin:.5rem 0 0">Mit Haken wählen alle Kinder ihren Namen neu aus. Ohne Haken geht es auf denselben Tablets direkt weiter.</p>`,
    ok: 'Neue Runde starten',
  });
  const box = document.getElementById(id);
  if (!(await answer)) return;
  if (await adminCall('POST', '/new-round', { release: !!box?.checked })) {
    for (const slot of slots.values()) slot.status = null;
    render();
    toast(`${state.round.number}. Runde gestartet ✓ Die Kinder können ihren Wunschzettel jetzt anpassen.`, { ms: 6000 });
  }
}

/** Hinweis in der Verwaltung, sobald es frühere Runden gibt */
function roundInfoHtml() {
  const n = state.round.number;
  if (n <= 1) return '';
  return `<p class="warn" style="margin:.9rem 0 0">🔄 <b>${n}. Runde.</b> Das Tool merkt sich die ${n - 1 === 1 ? 'bisherige Runde' : `${n - 1} bisherigen Runden`}: Kein Kind bekommt ein Kind, das es schon einmal hatte.
    <button class="btn-link" data-act="forget-history" style="padding:0">Merkliste löschen …</button></p>`;
}

/** Download-Knöpfe für die Wichtelzettel der abwesenden Kinder (erst nach der Auslosung) */
function absentDownloadsHtml() {
  const absent = state.children.filter((c) => c.absent);
  if (!absent.length) {
    return '<p style="font-size:.92rem;opacity:.8;margin:.3rem 0 0">Im Moment ist niemand als abwesend markiert. Fehlt ein Kind, markiere es oben in der Liste mit 🤒. Dann kannst du hier seinen Wichtelzettel herunterladen.</p>';
  }
  return `<div class="absent-downloads">${absent
    .map((c) => `<button class="btn btn-green btn-small" data-act="absent-image" data-id="${c.id}">⬇️ Zettel für ${esc(c.name)}</button>`)
    .join('')}</div>`;
}

function renderDrawer(full = false) {
  if (!drawerEl) return;
  const { round, children } = state;
  const drawn = !!round.drawn_at;
  const teacherLink = teacherUrl();
  const listHtml = children
    .map(
      (c) => `
      <div class="kid-row" data-id="${c.id}">
        <span class="k-name" data-act="rename" title="Umbenennen">${esc(c.name)}</span>
        ${chip(c)}
        ${c.absent ? `<button class="icon-btn" data-act="note" title="Wünsche für ${esc(c.name)} eintragen oder ändern">📝</button>` : ''}
        <button class="icon-btn${c.absent ? ' on' : ''}" data-act="absent" title="${c.absent ? 'Ist wieder da (nicht mehr abwesend)' : 'Als abwesend markieren (krank oder nicht da)'}">🤒</button>
        ${c.claimed ? `<button class="icon-btn" data-act="release" title="Tablet freigeben (z. B. wenn das Kind das Gerät wechselt)">🔓</button>` : ''}
        ${!drawn && c.done ? `<button class="icon-btn" data-act="reopen" title="Zettel wieder öffnen">✏️</button>` : ''}
        ${!drawn ? `<button class="icon-btn" data-act="delete" title="Entfernen">🗑️</button>` : ''}
      </div>`,
    )
    .join('');

  if (!full && drawerEl.querySelector('#kidList')) {
    drawerEl.querySelector('#kidList').innerHTML = listHtml || '<p>Noch keine Kinder.</p>';
    drawerEl.querySelector('#kidCount').textContent = String(children.length);
    drawerEl.querySelector('#afterDraw').hidden = !drawn;
    drawerEl.querySelector('#roundInfo').innerHTML = roundInfoHtml();
    drawerEl.querySelector('#absentDownloads').innerHTML = absentDownloadsHtml();
    drawerEl.querySelector('#addSection').hidden = drawn;
    return;
  }

  drawerEl.innerHTML = `
    <div class="drawer-head">
      <h2>⚙️ Verwaltung</h2>
      <button class="btn btn-ghost btn-small" data-act="close">Schliessen ✕</button>
    </div>

    <h3>🎄 Wichtelrunde</h3>
    <div class="section">
      <label class="field"><span>Name der Klasse</span><input class="input" id="dTitle" maxlength="60" value="${esc(round.title)}"></label>
      <label class="field"><span>Hinweis für alle <small>Steht auf jedem Wichtelzettel, z. B. Datum und Budget</small></span>
        <textarea class="textarea" id="dHint" maxlength="240" style="min-height:4.5em">${esc(round.hint)}</textarea></label>
      <button class="btn btn-green btn-small" data-act="save-round">Speichern</button>
      <div id="roundInfo">${roundInfoHtml()}</div>
    </div>

    <h3>👧👦 Kinder (<span id="kidCount">${children.length}</span>)</h3>
    <div class="section">
      <div id="kidList">${listHtml || '<p>Noch keine Kinder.</p>'}</div>
      <div id="addSection" ${drawn ? 'hidden' : ''}>
        <label class="field" style="margin-top:12px"><span>Kinder hinzufügen <small>Ein Name pro Zeile</small></span>
          <textarea class="textarea" id="dAdd" style="min-height:5em" placeholder="Lena&#10;Max"></textarea></label>
        <button class="btn btn-green btn-small" data-act="add">Hinzufügen</button>
      </div>
      <p style="font-size:.88rem;opacity:.75;margin:.8rem 0 0">🤒 = abwesend (krank oder nicht da): Das Kind hält die Auslosung nicht auf. Mit 📝 trägst du seine Wünsche ein, nach der Auslosung gibt es seinen Wichtelzettel als Bild.<br>🔓 = Tablet freigeben: Hat ein Kind aus Versehen den falschen Namen gewählt oder das Gerät gewechselt, kann es den Namen danach neu antippen.</p>
    </div>

    <h3>🔗 Links</h3>
    <div class="section">
      <div class="field"><span>Für die Kinder</span>
        <div class="link-row"><code>${esc(state.kid_url)}</code><button class="icon-btn" data-act="copy-kid">📋</button></div></div>
      <div class="field"><span>Lehrer-Link (geheim!)</span>
        <div class="link-row"><code>${esc(teacherLink)}</code><button class="icon-btn" data-act="copy-teacher">📋</button></div>
        <div class="warn">Mit diesem Link kannst du die Runde auf einem anderen Gerät öffnen (z. B. am Beamer-Computer). Nicht an die Kinder weitergeben!</div></div>
    </div>

    <div id="afterDraw" ${drawn ? '' : 'hidden'}>
      <h3>🤫 Nach der Auslosung</h3>
      <div class="section">
        <p style="margin-top:0"><b>🔄 Nochmal wichteln</b><br>
          <span style="font-size:.92rem">Startet eine neue Runde mit derselben Klasse. Alle Kinder und ihre Wunschzettel bleiben erhalten, die Kinder können ihren Zettel anpassen. Bei der nächsten Auslosung bekommt kein Kind ein Kind, das es schon einmal hatte.</span></p>
        <button class="btn btn-primary btn-small" data-act="new-round">🔄 Neue Wichtelrunde starten</button>
        <hr class="drawer-rule">
        <p style="margin-top:0"><b>📄 Wichtelkarten zum Ausdrucken</b><br>
          <span style="font-size:.92rem">Pro Kind ein Blatt: vorne der Name des Kindes, hinten geheim, für wen es wichtelt (mit Wünschen). So kannst du einem Kind, das es vergessen hat, sein Blatt geben, ohne selbst hinzuschauen. <b>Beidseitig drucken</b> (an der langen Kante wenden).</span></p>
        <button class="btn btn-green btn-small" data-act="cards-pdf">📄 Wichtelkarten als PDF speichern</button>
        <div id="absentSection" style="margin-top:1.1rem">
          <p style="margin:0"><b>🤒 Wichtelzettel für abwesende Kinder</b><br>
            <span style="font-size:.92rem">Als Bild herunterladen und dem Kind oder den Eltern schicken. Das Bild verrät, für wen das Kind wichtelt: bitte nicht am Beamer öffnen.</span></p>
          <div id="absentDownloads">${absentDownloadsHtml()}</div>
        </div>
        <p style="margin-bottom:0">Falls ein Kind vergisst, für wen es wichtelt, kannst du hier nachschauen:</p>
        <button class="btn btn-gold btn-small" data-act="pairs" style="margin-top:8px">🔒 Zuteilung anzeigen</button>
        <p style="margin-bottom:0"><button class="btn-link" data-act="undraw">Auslosung rückgängig machen …</button></p>
      </div>
    </div>

    <h3>🗑️ Aufräumen</h3>
    <div class="section">
      <p style="margin-top:0;font-size:.95rem">Runden werden nach 120 Tagen ohne Änderung automatisch gelöscht.</p>
      <button class="btn btn-danger btn-small" data-act="delete-round">Wichtelrunde löschen</button>
      <a class="btn btn-ghost btn-small" href="/" style="margin-left:6px">🏠 Startseite</a>
    </div>`;
}

function teacherUrl() {
  const base = state.kid_url.replace(/\/k\/[^/]*$/, '');
  return `${base}/lehrer/${code}#t=${token}`;
}

async function adminCall(method, path, body) {
  try {
    state = await api(method, `/api/rounds/${code}/admin${path}`, { headers: { 'X-Admin-Token': token }, body });
    render();
    return true;
  } catch (err) {
    toast(err.message, { type: 'error', ms: 5000 });
    return false;
  }
}

async function onDrawerClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id || btn.closest('[data-id]')?.dataset.id;
  const child = id ? state.children.find((c) => String(c.id) === id) : null;

  switch (act) {
    case 'close':
      closeDrawer();
      break;
    case 'save-round':
      if (await adminCall('PATCH', '', { title: $('#dTitle').value, hint: $('#dHint').value })) toast('Gespeichert ✓');
      break;
    case 'add': {
      const names = $('#dAdd').value;
      if (!names.trim()) return;
      if (await adminCall('POST', '/children', { names })) {
        $('#dAdd').value = '';
        toast('Hinzugefügt ✓');
      }
      break;
    }
    case 'rename': {
      const name = await askText({ title: 'Name ändern', value: child.name, maxLength: 30 });
      if (name && name.trim() && name !== child.name) await adminCall('PATCH', `/children/${child.id}`, { name });
      break;
    }
    case 'release':
      if (
        await ask({
          title: `Tablet von ${child.name} freigeben?`,
          text: 'Danach kann der Name auf einem anderen Gerät neu angetippt werden. Der Wunschzettel bleibt erhalten.',
          ok: 'Freigeben',
        })
      ) {
        await adminCall('POST', `/children/${child.id}/release`, {});
      }
      break;
    case 'reopen':
      await adminCall('POST', `/children/${child.id}/reopen`, {});
      break;
    case 'absent':
      if (child.absent) {
        await adminCall('POST', `/children/${child.id}/absent`, { absent: false });
      } else if (await adminCall('POST', `/children/${child.id}/absent`, { absent: true })) {
        const now = state.children.find((c) => c.id === child.id);
        if (now && !now.has_note) await editNote(now, { skippable: true });
      }
      break;
    case 'note':
      await editNote(child);
      break;
    case 'absent-image':
      await downloadAbsentImage(child, btn);
      break;
    case 'delete':
      if (await ask({ title: `${child.name} entfernen?`, text: 'Der Wunschzettel wird ebenfalls gelöscht.', ok: 'Entfernen', danger: true })) {
        await adminCall('DELETE', `/children/${child.id}`);
      }
      break;
    case 'copy-kid':
      toast((await copyText(state.kid_url)) ? 'Link kopiert ✓' : 'Kopieren ging nicht');
      break;
    case 'copy-teacher':
      toast((await copyText(teacherUrl())) ? 'Lehrer-Link kopiert ✓' : 'Kopieren ging nicht');
      break;
    case 'pairs':
      await showPairs();
      break;
    case 'cards-pdf':
      await downloadCards(btn);
      break;
    case 'new-round':
      await startNewRound();
      break;
    case 'forget-history':
      if (
        await ask({
          title: 'Merkliste löschen?',
          text: 'Das Tool vergisst, wer in den bisherigen Runden für wen gewichtelt hat. Danach kann ein Kind wieder ein Kind bekommen, das es schon einmal hatte. Kinder und Wunschzettel bleiben erhalten.',
          ok: 'Merkliste löschen',
          danger: true,
        })
      ) {
        if (await adminCall('POST', '/forget-history', {})) toast('Merkliste gelöscht ✓');
      }
      break;
    case 'undraw':
      if (
        await ask({
          title: 'Auslosung rückgängig machen?',
          text: 'Alle Zuteilungen werden gelöscht und die Wichtel können neu losgeschickt werden. Kinder, die ihren Zettel schon gesehen haben, bekommen dann eine neue Person.',
          ok: 'Rückgängig machen',
          danger: true,
        })
      ) {
        if (await adminCall('POST', '/undraw', {})) {
          for (const slot of slots.values()) slot.status = null;
          render();
        }
      }
      break;
    case 'delete-round':
      if (
        await ask({
          title: 'Wichtelrunde wirklich löschen?',
          text: 'Alle Namen und Wunschzettel werden endgültig gelöscht.',
          ok: 'Endgültig löschen',
          danger: true,
        })
      ) {
        try {
          await api('DELETE', `/api/rounds/${code}/admin`, { headers: { 'X-Admin-Token': token } });
          storage.remove(`wichtel:admin:${code}`);
          storage.set('wichtel:rounds', storage.get('wichtel:rounds', []).filter((r) => r.code !== code));
          location.href = '/';
        } catch (err) {
          toast(err.message, { type: 'error' });
        }
      }
      break;
    default:
      break;
  }
}

function fileSlug(text) {
  return (
    String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'Klasse'
  );
}

/** Wichtelzettel eines abwesenden Kindes als Bild herunterladen (zum Weitergeben) */
async function downloadAbsentImage(child, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Wird erstellt …';
  try {
    const pairs = await api('GET', `/api/rounds/${code}/admin/pairs`, { headers: { 'X-Admin-Token': token } });
    const pair = pairs.find((p) => p.giver.id === child.id);
    if (!pair?.giftee) throw new Error('Für dieses Kind gibt es keine Zuteilung.');
    const { renderNoteImage } = await import('./note-image.js');
    const blob = await renderNoteImage({
      giver: child.name,
      name: pair.giftee.name,
      wishes: pair.giftee.wishes,
      nogos: pair.giftee.nogos,
      hint: state.round.hint,
      title: roundLabel(),
    });
    if (!blob) throw new Error('Das Bild konnte nicht erstellt werden.');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // Der Dateiname nennt nur das abwesende Kind, nicht die Person, für die es wichtelt
    a.download = `Wichtelpost-an-${fileSlug(child.name)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast(`Bild für ${child.name} gespeichert ✓`);
  } catch (err) {
    console.error(err);
    toast(err.message || 'Das Bild konnte nicht erstellt werden.', { type: 'error', ms: 6000 });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function downloadCards(btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Wird erstellt …';
  try {
    const pairs = await api('GET', `/api/rounds/${code}/admin/pairs`, { headers: { 'X-Admin-Token': token } });
    const { buildCardsPdf } = await import('./cards-pdf.js');
    const blob = await buildCardsPdf({
      title: roundLabel(),
      hint: state.round.hint,
      pairs,
      onProgress: (done, total) => {
        btn.textContent = `⏳ Karte ${done} von ${total} …`;
      },
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Wichtelkarten-${fileSlug(roundLabel())}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const missing = pairs.filter((p) => p.giftee && !p.giftee.wishes && !p.giftee.nogos).length;
    toast(
      missing
        ? `PDF gespeichert ✓ – Achtung: ${missing} ${missing === 1 ? 'Kind hat' : 'Kinder haben'} noch keinen Wunschzettel geschrieben. Später nochmal speichern für den neuesten Stand.`
        : 'PDF gespeichert ✓ – beidseitig drucken (an der langen Kante wenden).',
      { ms: 7000 },
    );
  } catch (err) {
    console.error(err);
    toast(err instanceof ApiError ? err.message : 'Das PDF konnte nicht erstellt werden.', { type: 'error', ms: 6000 });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function showPairs() {
  const sure = await ask({
    title: '🔒 Geheime Zuteilung',
    text: 'Achtung: Nicht am Beamer anzeigen! Die Liste verrät, wer für wen wichtelt.',
    ok: 'Anzeigen',
  });
  if (!sure) return;
  try {
    const pairs = await api('GET', `/api/rounds/${code}/admin/pairs`, { headers: { 'X-Admin-Token': token } });
    const html = `<ul class="pairs">${pairs
      .map(
        (p) => `<li><div class="p-line">${esc(p.giver.name)} 🎁 → ${esc(p.giftee?.name ?? '?')}${p.previous?.length ? ` <small class="p-before">(früher: ${esc(p.previous.join(', '))})</small>` : ''}</div>
          ${p.giftee && (p.giftee.wishes || p.giftee.nogos) ? `<div class="p-details">${p.giftee.wishes ? `Wünsche: ${esc(p.giftee.wishes)}` : ''}${p.giftee.nogos ? `\nLieber nicht: ${esc(p.giftee.nogos)}` : ''}</div>` : ''}</li>`,
      )
      .join('')}</ul>`;
    await ask({ title: 'Wer wichtelt für wen?', html, ok: 'Schliessen', cancel: '', wide: true });
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
}

init().catch((err) => {
  console.error(err);
  showError('Fehler', err instanceof ApiError ? err.message : 'Da ist etwas schiefgelaufen. Bitte Seite neu laden.');
});
