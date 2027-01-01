const $ = id => document.getElementById(id);

const load = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const store = (key, value) => localStorage.setItem(key, JSON.stringify(value));

let scans = load('scans', []);
const items = load('items', {});

// Tallied separately because old scans are dropped from the history.
// On first run, start from the scans still on this phone.
let counts = load('counts', null);
if (!counts) {
  counts = {};
  [...scans].reverse().forEach(addToCounts);
  try { store('counts', counts); } catch { /* retried on the next save */ }
}

// Items without a barcode are counted by name.
function addToCounts({ barcode, item }) {
  const id = barcode || `item:${item}`;
  const previous = Object.hasOwn(counts, id) ? counts[id].count : 0;
  counts[id] = { name: item, count: previous + 1 };
}
// The connection is also kept after the # in the page address (never sent to the web host),
// so a bookmark or home screen icon can restore it if the browser discards its storage.
const readLink = () => {
  const link = new URLSearchParams(location.hash.slice(1));
  const url = link.get('url');
  const key = link.get('key');
  return url?.startsWith('https://script.google.com/') && key ? { url, key } : null;
};
let settings = load('settings', null) ?? readLink() ?? { url: '', key: '' };

function keepSettings() {
  if (!settings.url) return;
  history.replaceState(null, '', `#${new URLSearchParams(settings)}`);
  try {
    store('settings', settings);
  } catch {
    setStatus('This browser will not save settings. Bookmark this page to keep the connection.');
  }
}

let scanner = null;
let pending = null;
let position = null;
let syncing = false;
let lastCode = '';
let lastClosed = 0;

const setStatus = message => { $('status').textContent = message; };

// --- Location ---

const GPS_OPTIONS = { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 };

function toFix(p) {
  return { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() };
}

function describe(fix) {
  return fix ? `${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)} (±${Math.round(fix.accuracy)} m)` : 'not available';
}

function watchLocation() {
  if (!navigator.geolocation) {
    $('gpsStatus').textContent = 'Location: not supported by this browser';
    return;
  }
  navigator.geolocation.watchPosition(
    p => {
      position = toFix(p);
      $('gpsStatus').textContent = `Location: ${describe(position)}`;
    },
    error => {
      position = null;
      $('gpsStatus').textContent = error.code === error.PERMISSION_DENIED
        ? 'Location: blocked. Allow it in your browser settings.'
        : 'Location: no signal';
    },
    GPS_OPTIONS
  );
}

// A watch only reports changes, so ask again if the last fix is old.
function locate() {
  if (position && Date.now() - position.at < 30000) return Promise.resolve(position);
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(p => resolve(toFix(p)), () => resolve(null), GPS_OPTIONS);
  });
}

// --- Scanning ---

async function toggleCamera() {
  const button = $('cameraButton');
  button.disabled = true;
  try {
    if (scanner) {
      await scanner.stop();
      scanner.clear();
      scanner = null;
    } else {
      const camera = new Html5Qrcode('reader', { verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
      const qrbox = (width, height) => ({ width: Math.floor(width * 0.9), height: Math.floor(height * 0.6) });
      await camera.start({ facingMode: 'environment' }, { fps: 10, qrbox }, onDetected);
      scanner = camera;
      setStatus('');
    }
  } catch (error) {
    setStatus(`Camera problem: ${error.message || error}. Check camera permission, and that the page address starts with https.`);
  }
  button.textContent = scanner ? 'Stop scanning' : 'Start scanning';
  button.disabled = false;
}

function onDetected(code) {
  // Ignore the barcode that is still in front of the camera after closing the dialog.
  if ($('scanTab').hidden || pending || (code === lastCode && Date.now() - lastClosed < 3000)) return;
  navigator.vibrate?.(100);
  openScan(code);
}

function openScan(code, pickedItem) {
  const scan = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    barcode: code,
    time: new Date().toISOString()
  };
  pending = scan;
  scan.located = locate().then(fix => {
    if (fix) Object.assign(scan, { lat: fix.lat, lon: fix.lon, accuracy: fix.accuracy });
    if (pending === scan) $('scanPlace').textContent = describe(fix);
  });
  scanner?.pause(true);
  $('scanCode').textContent = code || 'None';
  $('scanTime').textContent = new Date(scan.time).toLocaleString();
  $('scanPlace').textContent = 'finding…';
  $('itemName').value = pickedItem ?? (Object.hasOwn(items, code) ? items[code] : '');
  $('itemName').readOnly = Boolean(pickedItem);
  $('scanDialog').showModal();
}

function onDialogClosed() {
  if (!pending) return;
  lastCode = pending.barcode;
  lastClosed = Date.now();
  pending = null;
  scanner?.resume();
}

async function saveScan(event) {
  event.preventDefault();
  const scan = pending;
  const name = $('itemName').value.trim();
  if (!scan || !name) return;
  const button = event.submitter;
  button.disabled = true;
  await scan.located;
  button.disabled = false;
  if (pending !== scan) return; // cancelled while waiting for the location

  const { located, ...record } = scan;
  record.item = name;
  if (record.barcode) items[record.barcode] = name;
  scans.unshift(record);
  addToCounts(record);
  try {
    store('items', items);
    store('scans', scans);
    store('counts', counts);
  } catch {
    setStatus('Phone storage is full. Keep this page open until everything shows as in the sheet.');
  }
  $('scanDialog').close();
  render();
  sync();
}

// --- Google Sheet ---

async function send(batch) {
  const response = await fetch(settings.url, {
    method: 'POST',
    // text/plain avoids a CORS preflight, which Apps Script cannot answer.
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ key: settings.key, scans: batch }),
    signal: AbortSignal.timeout(30000)
  });
  const result = await response.json();
  if (!result.ok) throw new Error(result.error);
  return result;
}

async function sync() {
  if (syncing) return;
  if (!settings.url) {
    setStatus('Not connected to a Google Sheet yet. Scans are kept on this phone; open Settings to connect.');
    return;
  }
  syncing = true;
  try {
    let batch;
    while ((batch = scans.filter(s => !s.synced).slice(-50).reverse()).length) {
      const saved = new Set((await send(batch)).saved);
      const done = batch.filter(s => saved.has(s.id));
      if (!done.length) throw new Error('The sheet did not confirm the scans.');
      done.forEach(s => { s.synced = true; });
      // Keep every unsent scan, but only the latest 100 sent ones.
      let sent = 0;
      scans = scans.filter(s => !s.synced || ++sent <= 100);
      store('scans', scans);
      render();
    }
    setStatus('');
  } catch (error) {
    setStatus(`Not sent yet: ${error.message}. Scans are safe on this phone and will be retried.`);
  } finally {
    syncing = false;
  }
}

// --- Page ---

// Adds every item saved against a barcode to the drop-down, after the built-in ones.
function renderItems() {
  const select = $('noBarcodeItem');
  select.querySelectorAll('[data-saved]').forEach(option => option.remove());
  const listed = new Set([...select.options].map(option => option.value.toLowerCase()));
  Object.values(items).sort((a, b) => a.localeCompare(b)).forEach(name => {
    if (listed.has(name.toLowerCase())) return;
    listed.add(name.toLowerCase());
    const option = new Option(name);
    option.dataset.saved = '';
    select.add(option);
  });
}

// Blank if the name has no barcode, or several, so the wrong one is never logged.
function barcodeFor(name) {
  const codes = Object.keys(items).filter(code => items[code].toLowerCase() === name.toLowerCase());
  return codes.length === 1 ? codes[0] : '';
}

function render() {
  renderItems();
  $('history').replaceChildren(...scans.slice(0, 30).map(scan => {
    const row = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = scan.item;
    const detail = document.createElement('small');
    detail.textContent = `${scan.barcode || 'No barcode'} · ${new Date(scan.time).toLocaleString()}`;
    const state = document.createElement('small');
    state.textContent = scan.synced ? '✓ In the sheet' : '⏳ Waiting to send';
    row.append(name, detail, state);
    return row;
  }));
  const waiting = scans.filter(s => !s.synced).length;
  $('syncButton').textContent = waiting ? `Sync now (${waiting})` : 'Sync now';
  renderCounts();
}

function renderCounts() {
  const entries = Object.entries(counts)
    .sort(([, a], [, b]) => b.count - a.count || a.name.localeCompare(b.name));
  const total = entries.reduce((sum, [, entry]) => sum + entry.count, 0);
  $('countsTotal').textContent = total ? `Total scans: ${total}` : 'Nothing scanned yet';
  $('counts').replaceChildren(...entries.map(([barcode, entry]) => {
    const row = document.createElement('li');
    const label = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = entry.name;
    const code = document.createElement('small');
    code.textContent = barcode.startsWith('item:') ? 'No barcode' : barcode;
    const count = document.createElement('b');
    count.textContent = entry.count;
    label.append(name, code);
    row.append(label, count);
    return row;
  }));
}

function showTab(selected) {
  ['scanTab', 'countsTab'].forEach(id => {
    $(id).hidden = id !== selected;
    $(`${id}Button`).setAttribute('aria-selected', String(id === selected));
  });
}

async function saveSettings(event) {
  event.preventDefault();
  settings = { url: $('scriptUrl').value.trim(), key: $('scriptKey').value };
  keepSettings();
  $('settingsMessage').textContent = 'Testing…';
  try {
    await send([]);
    $('settingsMessage').textContent = 'Connected.';
    sync();
  } catch (error) {
    $('settingsMessage').textContent = `Could not connect: ${error.message}`;
  }
}

$('scanTabButton').addEventListener('click', () => showTab('scanTab'));
$('countsTabButton').addEventListener('click', () => showTab('countsTab'));
$('cameraButton').addEventListener('click', toggleCamera);
$('manualForm').addEventListener('submit', event => {
  event.preventDefault();
  const code = $('manualCode').value.trim();
  if (!code) return;
  $('manualCode').value = '';
  openScan(code);
});
$('noBarcodeItem').addEventListener('change', event => {
  const name = event.target.value;
  event.target.value = '';
  if (name) openScan(barcodeFor(name), name);
});
$('scanForm').addEventListener('submit', saveScan);
$('cancelScan').addEventListener('click', () => $('scanDialog').close());
$('scanDialog').addEventListener('close', onDialogClosed);
$('syncButton').addEventListener('click', sync);
$('settingsButton').addEventListener('click', () => {
  $('scriptUrl').value = settings.url;
  $('scriptKey').value = settings.key;
  $('settingsMessage').textContent = '';
  $('settingsDialog').showModal();
});
$('settingsForm').addEventListener('submit', saveSettings);
$('closeSettings').addEventListener('click', () => $('settingsDialog').close());
window.addEventListener('online', sync);
setInterval(() => { if (scans.some(s => !s.synced)) sync(); }, 60000);

render();
keepSettings();
// Ask the browser not to clear saved settings and unsent scans when space is low.
navigator.storage?.persist?.();
watchLocation();
sync();
