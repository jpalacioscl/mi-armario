import { createWardrobeRepository } from './storage/repository.js';
import {
  ObjectUrlRegistry,
  blobToDataUrl,
  compressImageFileToBlob,
  makeSvgGarment
} from './utils/media.js';
import {
  VALID_CATEGORIES,
  VALID_COLORS,
  VALID_STYLES,
  escapeHtml,
  localDateISO,
  safeColorHex,
  safeImageUrl,
  validOption
} from './utils/sanitize.js';

const APP_VERSION = 'v2.0.0';
const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';
const CATEGORIES = ['Todas', 'Superior', 'Inferior', 'Abrigo', 'Calzado', 'Accesorio', 'En lavado'];
const WEEK_DAYS = [
  { key: 'lun', label: 'Lunes', defaultOccasion: 'Oficina' },
  { key: 'mar', label: 'Martes', defaultOccasion: 'Oficina' },
  { key: 'mie', label: 'Miércoles', defaultOccasion: 'Smart Casual' },
  { key: 'jue', label: 'Jueves', defaultOccasion: 'Smart Casual' },
  { key: 'vie', label: 'Viernes', defaultOccasion: 'Casual' },
  { key: 'sab', label: 'Sábado', defaultOccasion: 'Salida' },
  { key: 'dom', label: 'Domingo', defaultOccasion: 'Casual' }
];

const repo = createWardrobeRepository({ driver: 'indexeddb' });
const imageUrls = new ObjectUrlRegistry();

let garments = [];
let favorites = [];
let activeSuitcase = null;
let weeklyPlan = {};
let wearHistory = [];

let activeTab = 'closet';
let activeCategory = 'Todas';
let editingGarmentId = null;
let pendingPhotoBlob = null;
let pendingPreviewUrl = '';
let detectedWeatherMeta = null;
let pickingForDay = null;
let lastGeneratedOutfit = null;
let deferredInstallPrompt = null;
let toastTimer = null;

const dirtyTabs = new Set(['closet', 'outfit', 'week', 'colors', 'suitcase']);

function $(id) {
  return document.getElementById(id);
}

function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function getGarmentImageSrc(g) {
  if (!g) return '';
  const blobUrl = imageUrls.get(g.id);
  if (blobUrl) return blobUrl;
  const inline = safeImageUrl(g.image);
  if (inline) return inline;
  return makeSvgGarment(g.category, g.colorHex);
}

function clearPendingPreview() {
  if (pendingPreviewUrl) {
    URL.revokeObjectURL(pendingPreviewUrl);
    pendingPreviewUrl = '';
  }
  pendingPhotoBlob = null;
}

// --- PWA, CONECTIVIDAD E INSTALACIÓN ---
function updateOfflineUI(announce = false) {
  const offline = !navigator.onLine;
  const banner = $('offlineBanner');
  if (banner) banner.classList.toggle('show', offline);
  if (announce) {
    toast(offline ? 'Sin conexión: usando modo offline local' : 'Conexión restablecida');
  }
}

function initConnectivityStatus() {
  updateOfflineUI(false);
  window.addEventListener('offline', () => updateOfflineUI(true));
  window.addEventListener('online', () => updateOfflineUI(true));
}

function isStandaloneMode() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function updateInstallButtons() {
  const standalone = isStandaloneMode();
  const hdrBtn = $('btnInstallHeader');
  const modalBtn = $('btnInstallModal');
  const hint = $('installHint');
  if (hdrBtn) hdrBtn.style.display = (!standalone && deferredInstallPrompt) ? 'inline-flex' : 'none';
  if (modalBtn) modalBtn.style.display = standalone ? 'none' : 'inline-flex';
  if (hint && standalone) hint.style.display = 'none';
}

function initInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButtons();
    toast('¡App instalada correctamente! ✓');
  });

  const mq = window.matchMedia('(display-mode: standalone)');
  if (mq.addEventListener) mq.addEventListener('change', updateInstallButtons);
  updateInstallButtons();
}

async function promptInstallApp() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    updateInstallButtons();
    if (choice && choice.outcome === 'accepted') {
      toast('Instalando Armario Inteligente...');
    } else {
      toast('Instalación cancelada');
    }
    return;
  }

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const hintText = isIOS
    ? 'En iPhone/iPad (Safari): toca el botón <b>Compartir</b> y elige <b>"Agregar a inicio"</b>.'
    : 'Si Chrome no abrió el instalador automático (por ejemplo si ya estaba instalada o se cerró antes), usa el menú <b>⋮ → Transmitir, guardar y compartir → Instalar página como app…</b> (en ventana normal, no incógnito).';

  const hint = $('installHint');
  if (hint) {
    hint.innerHTML = hintText;
    hint.style.display = 'block';
  }
  if (!$('dataModal').classList.contains('open')) {
    await openDataModal();
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const isSecureLocal = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isSecureLocal) return;

  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshNotified = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshNotified) return;
    refreshNotified = true;
    const banner = $('swUpdateBanner');
    if (banner) banner.classList.add('show');
  });

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && !hadController) {
            toast('App lista para funcionar sin conexión ✓');
          }
        });
      });
    } catch (err) {
      console.warn('No se pudo registrar el Service Worker:', err);
    }
  });
}

async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      await navigator.storage.persist();
    }
  } catch (_) {}
}

// --- INICIALIZACIÓN Y CARGA DE ESTADO ---
async function loadStateFromRepo() {
  const [loadedGarments, loadedBlobs, loadedFavs, suitcase, week, history] = await Promise.all([
    repo.listGarments(),
    repo.getAllGarmentImageBlobs(),
    repo.listFavorites(),
    repo.getMeta('suitcase', null),
    repo.getMeta('weeklyPlan', {}),
    repo.getMeta('wearHistory', [])
  ]);

  imageUrls.revokeAll();
  for (const [id, blob] of loadedBlobs.entries()) {
    imageUrls.setBlob(id, blob);
  }

  garments = loadedGarments;
  favorites = loadedFavs;
  activeSuitcase = suitcase;
  weeklyPlan = week && typeof week === 'object' ? week : {};
  wearHistory = Array.isArray(history) ? history : [];
}

async function init() {
  await repo.init();
  await loadStateFromRepo();
  $('geminiKeyInput').value = localStorage.getItem('gemini_api_key') || '';
  updateAiButtonVisibility();
  initConnectivityStatus();
  requestPersistentStorage();
  markDirtyAndRender();
}

function updateAiButtonVisibility() {
  const hasKey = Boolean(localStorage.getItem('gemini_api_key'));
  $('btnAiTag').style.display = hasKey ? 'inline-flex' : 'none';
}

// --- NAVEGACIÓN Y RENDERIZADO SELECTIVO ---
function updateHeaderSubtitle() {
  const laundryCount = garments.filter((g) => g.inLaundry).length;
  const cleanText = laundryCount > 0 ? ` · ${laundryCount} en lavado` : ' · 100% Local';
  $('countSubtitle').textContent = `${garments.length} prenda${garments.length === 1 ? '' : 's'}${cleanText}`;
}

function renderTab(tabName) {
  if (tabName === 'closet') {
    renderCategoryPills();
    renderCloset();
  } else if (tabName === 'outfit') {
    renderFavorites();
    renderHistory();
  } else if (tabName === 'week') {
    renderWeek();
  } else if (tabName === 'colors') {
    renderColorPalettes();
  } else if (tabName === 'suitcase') {
    renderSuitcase();
  }
  dirtyTabs.delete(tabName);
}

function markDirtyAndRender(tabs = ['closet', 'outfit', 'week', 'colors', 'suitcase']) {
  for (const t of tabs) dirtyTabs.add(t);
  updateHeaderSubtitle();
  if (dirtyTabs.has(activeTab)) {
    renderTab(activeTab);
  }
}

function switchTab(name) {
  if (!['closet', 'outfit', 'week', 'colors', 'suitcase'].includes(name)) return;
  activeTab = name;
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  $('tab-' + name).classList.add('active');
  const navBtn = document.querySelector(`.nav-btn[data-tab="${name}"]`);
  if (navBtn) navBtn.classList.add('active');
  if (dirtyTabs.has(name)) {
    renderTab(name);
  }
}

function switchOutfitSub(sub) {
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.sub === sub));
  $('outfit-sub-today').style.display = sub === 'today' ? 'block' : 'none';
  $('outfit-sub-favs').style.display = sub === 'favs' ? 'block' : 'none';
  $('outfit-sub-history').style.display = sub === 'history' ? 'block' : 'none';
  if (sub === 'favs') renderFavorites();
  if (sub === 'history') renderHistory();
}

// --- ARMARIO ---
function renderCategoryPills() {
  const wrap = $('categoryPills');
  wrap.innerHTML = CATEGORIES.map((c) => {
    let count = 0;
    if (c === 'Todas') count = garments.length;
    else if (c === 'En lavado') count = garments.filter((g) => g.inLaundry).length;
    else count = garments.filter((g) => g.category === c).length;
    const label = c === 'En lavado' ? `🧺 En lavado (${count})` : `${c} (${count})`;
    const extraClass = c === 'En lavado' ? 'laundry-pill' : '';
    return `<button class="pill ${extraClass} ${activeCategory === c ? 'active' : ''}" data-action="set-category" data-category="${escapeHtml(c)}">${escapeHtml(label)}</button>`;
  }).join('');
}

function renderCloset() {
  const wrap = $('closetContainer');
  const banner = $('laundryBanner');
  const laundryItems = garments.filter((g) => g.inLaundry);

  if (activeCategory === 'En lavado' && laundryItems.length > 0) {
    banner.innerHTML = `
      <div class="card" style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;background:var(--laundry-bg);border-color:#C5DCF0">
        <span style="font-size:13px;color:var(--laundry)"><b>${laundryItems.length}</b> prenda${laundryItems.length === 1 ? '' : 's'} en lavado (excluidas de outfits)</span>
        <button class="btn btn-laundry btn-sm" style="background:#fff" data-action="mark-all-clean">✓ Todo limpio</button>
      </div>`;
  } else {
    banner.innerHTML = '';
  }

  let list = garments;
  if (activeCategory === 'En lavado') list = laundryItems;
  else if (activeCategory !== 'Todas') list = garments.filter((g) => g.category === activeCategory);

  if (garments.length === 0) {
    wrap.innerHTML = `
      <div class="empty-state">
        <div style="font-size:38px" aria-hidden="true">🧥</div>
        <h3>Tu armario está vacío</h3>
        <p>Sube fotos de tu ropa o carga un armario de ejemplo para probar outfits, semana, colores y maletas.</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
          <button class="btn btn-primary" data-action="open-add">+ Agregar mi primera prenda</button>
          <button class="btn btn-soft" data-action="load-sample">Cargar armario de ejemplo</button>
        </div>
      </div>`;
    return;
  }

  if (list.length === 0) {
    const msg = activeCategory === 'En lavado'
      ? '¡Genial! No tienes prendas en la lavadora.'
      : `No tienes prendas en <b>${escapeHtml(activeCategory)}</b> todavía.`;
    wrap.innerHTML = `<div class="empty-state"><p style="margin:0">${msg}</p></div>`;
    return;
  }

  wrap.innerHTML = `<div class="grid">${list.map((g) => {
    const idAttr = escapeHtml(g.id);
    const imgSrc = getGarmentImageSrc(g);
    const colorHex = safeColorHex(g.colorHex);
    const laundryLabel = g.inLaundry ? 'Marcar limpia' : 'Enviar a lavado';
    return `
      <article class="item-card ${g.inLaundry ? 'in-laundry' : ''}">
        <div class="item-img-wrap">
          <img src="${imgSrc}" alt="${escapeHtml(g.name)}" loading="lazy" />
          <span class="color-dot" style="background:${colorHex}" title="${escapeHtml(g.colorName)}"></span>
          ${g.inLaundry ? '<span class="laundry-badge">🧺 Lavado</span>' : ''}
          <div class="card-actions">
            <button class="icon-btn ${g.inLaundry ? 'active-laundry' : ''}" data-action="toggle-laundry" data-id="${idAttr}" title="${laundryLabel}" aria-label="${laundryLabel}: ${escapeHtml(g.name)}">🧺</button>
            <button class="icon-btn" data-action="edit-garment" data-id="${idAttr}" title="Editar prenda" aria-label="Editar ${escapeHtml(g.name)}">✎</button>
            <button class="icon-btn danger" data-action="delete-garment" data-id="${idAttr}" title="Eliminar prenda" aria-label="Eliminar ${escapeHtml(g.name)}">✕</button>
          </div>
        </div>
        <div class="item-body">
          <p class="item-name">${escapeHtml(g.name)}</p>
          <div class="item-meta">
            <span class="tag">${escapeHtml(g.category)}</span>
            <span class="tag">${escapeHtml(g.style)}</span>
            <span class="wear-pill" title="Veces usada">${g.wearCount || 0}×</span>
          </div>
        </div>
      </article>`;
  }).join('')}</div>`;
}

async function toggleLaundry(id) {
  const g = garments.find((x) => x.id === id);
  if (!g) return;
  g.inLaundry = !g.inLaundry;
  await repo.saveGarment(g, undefined);
  markDirtyAndRender(['closet', 'outfit', 'week', 'suitcase']);
  toast(g.inLaundry ? `"${g.name}" enviada a lavado` : `"${g.name}" marcada como limpia`);
}

async function markAllClean() {
  for (const g of garments) {
    if (g.inLaundry) {
      g.inLaundry = false;
      await repo.saveGarment(g, undefined);
    }
  }
  markDirtyAndRender(['closet', 'outfit', 'week', 'suitcase']);
  toast('Todas las prendas están limpias');
}

async function deleteGarment(id) {
  if (!confirm('¿Eliminar esta prenda de tu armario?')) return;
  await repo.deleteGarment(id);
  imageUrls.revoke(id);
  garments = garments.filter((g) => g.id !== id);

  // Integridad referencial en favoritos
  const nextFavs = [];
  for (const f of favorites) {
    if (f.itemIds.includes(id)) {
      const remaining = f.itemIds.filter((x) => x !== id);
      if (remaining.length) {
        const updated = { ...f, itemIds: remaining };
        await repo.saveFavorite(updated);
        nextFavs.push(updated);
      } else {
        await repo.deleteFavorite(f.id);
      }
    } else {
      nextFavs.push(f);
    }
  }
  favorites = nextFavs;

  // Integridad referencial en plan semanal
  let weekChanged = false;
  for (const [dayKey, plan] of Object.entries(weeklyPlan)) {
    if (plan && Array.isArray(plan.itemIds) && plan.itemIds.includes(id)) {
      const remaining = plan.itemIds.filter((x) => x !== id);
      if (remaining.length) {
        weeklyPlan[dayKey] = { ...plan, itemIds: remaining };
      } else {
        delete weeklyPlan[dayKey];
      }
      weekChanged = true;
    }
  }
  if (weekChanged) await repo.setMeta('weeklyPlan', weeklyPlan);

  // Integridad referencial en historial
  let historyChanged = false;
  const nextHistory = [];
  for (const h of wearHistory) {
    if (Array.isArray(h.itemIds) && h.itemIds.includes(id)) {
      const remaining = h.itemIds.filter((x) => x !== id);
      if (remaining.length) nextHistory.push({ ...h, itemIds: remaining });
      historyChanged = true;
    } else {
      nextHistory.push(h);
    }
  }
  if (historyChanged) {
    wearHistory = nextHistory;
    await repo.setMeta('wearHistory', wearHistory);
  }

  // Integridad referencial en maleta
  if (activeSuitcase && Array.isArray(activeSuitcase.items)) {
    const filtered = activeSuitcase.items.filter((it) => it.id !== id);
    if (filtered.length !== activeSuitcase.items.length) {
      activeSuitcase = { ...activeSuitcase, items: filtered };
      await repo.setMeta('suitcase', activeSuitcase);
    }
  }

  if (lastGeneratedOutfit && lastGeneratedOutfit.itemIds.includes(id)) {
    lastGeneratedOutfit = null;
    $('outfitResult').innerHTML = '';
  }

  markDirtyAndRender();
  toast('Prenda eliminada');
}

// --- AGREGAR / EDITAR PRENDA ---
function openAddModal() {
  editingGarmentId = null;
  clearPendingPreview();
  $('addModalTitle').textContent = 'Agregar prenda';
  $('btnSaveGarment').textContent = 'Guardar en mi armario';
  $('photoPreview').innerHTML = '<span style="color:var(--muted);font-size:13px">Toma una foto o elige de tu galería</span>';
  $('itemPhotoInput').value = '';
  $('itemName').value = '';
  $('itemCategory').value = 'Superior';
  $('itemStyle').value = 'Smart Casual';
  $('itemColorName').value = 'Azul marino';
  $('itemColorHex').value = '#1F324D';
  $('itemInLaundry').checked = false;
  $('addModal').classList.add('open');
}

function openEditModal(id) {
  const g = garments.find((x) => x.id === id);
  if (!g) return;
  editingGarmentId = id;
  clearPendingPreview();
  $('addModalTitle').textContent = 'Editar prenda';
  $('btnSaveGarment').textContent = 'Guardar cambios';
  const imgSrc = getGarmentImageSrc(g);
  $('photoPreview').innerHTML = imgSrc
    ? `<img src="${imgSrc}" alt="${escapeHtml(g.name)}" />`
    : '<span style="color:var(--muted);font-size:13px">Sin foto</span>';
  $('itemPhotoInput').value = '';
  $('itemName').value = g.name;
  $('itemCategory').value = validOption(g.category, VALID_CATEGORIES, 'Superior');
  $('itemStyle').value = validOption(g.style, VALID_STYLES, 'Smart Casual');
  $('itemColorName').value = validOption(g.colorName, VALID_COLORS, 'Otro');
  $('itemColorHex').value = safeColorHex(g.colorHex);
  $('itemInLaundry').checked = Boolean(g.inLaundry);
  $('addModal').classList.add('open');
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.remove('open');
  if (id === 'addModal') clearPendingPreview();
}

function closeAnyOpenModal() {
  document.querySelectorAll('.modal-backdrop.open').forEach((m) => closeModal(m.id));
}

function syncColorHex() {
  const sel = $('itemColorName');
  const hex = sel.options[sel.selectedIndex]?.dataset?.hex;
  if (hex) $('itemColorHex').value = safeColorHex(hex);
}

async function handlePhotoUpload(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const { blob, dominantColor } = await compressImageFileToBlob(file, 640, 0.8);
    clearPendingPreview();
    pendingPhotoBlob = blob;
    pendingPreviewUrl = URL.createObjectURL(blob);
    $('photoPreview').innerHTML = `<img src="${pendingPreviewUrl}" alt="Vista previa de prenda" />`;
    if (dominantColor) {
      $('itemColorHex').value = safeColorHex(dominantColor.hex);
      $('itemColorName').value = validOption(dominantColor.colorName, VALID_COLORS, 'Otro');
    }
  } catch (err) {
    toast(err.message || 'No se pudo procesar la foto');
  } finally {
    e.target.value = '';
  }
}

async function saveGarment() {
  const name = $('itemName').value.trim();
  const category = validOption($('itemCategory').value, VALID_CATEGORIES, 'Superior');
  const style = validOption($('itemStyle').value, VALID_STYLES, 'Smart Casual');
  const colorName = validOption($('itemColorName').value, VALID_COLORS, 'Otro');
  const colorHex = safeColorHex($('itemColorHex').value);
  const inLaundry = $('itemInLaundry').checked;
  if (!name) {
    toast('Escribe un nombre para la prenda');
    return;
  }

  if (editingGarmentId) {
    const existing = garments.find((g) => g.id === editingGarmentId);
    if (!existing) return;

    const updatedData = { ...existing, name, category, style, colorName, colorHex, inLaundry };
    let blobArg = undefined;
    if (pendingPhotoBlob) {
      blobArg = pendingPhotoBlob;
    } else if (!existing.hasBlob) {
      const isSvg = (existing.image || '').startsWith('data:image/svg+xml');
      if (isSvg || !existing.image) {
        updatedData.image = makeSvgGarment(category, colorHex);
      }
    }

    const saved = await repo.saveGarment(updatedData, blobArg);
    if (blobArg instanceof Blob) {
      imageUrls.setBlob(saved.id, blobArg);
    }
    const idx = garments.findIndex((g) => g.id === saved.id);
    if (idx >= 0) garments[idx] = saved;

    closeModal('addModal');
    markDirtyAndRender();
    toast('Cambios guardados');
  } else {
    const id = 'g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const hasRealBlob = pendingPhotoBlob instanceof Blob;
    const item = {
      id,
      name,
      category,
      style,
      colorName,
      colorHex,
      inLaundry,
      wearCount: 0,
      lastWorn: null,
      hasBlob: hasRealBlob,
      image: hasRealBlob ? '' : makeSvgGarment(category, colorHex),
      createdAt: Date.now()
    };

    const saved = await repo.saveGarment(item, hasRealBlob ? pendingPhotoBlob : undefined);
    if (hasRealBlob) {
      imageUrls.setBlob(saved.id, pendingPhotoBlob);
    }
    garments.unshift(saved);
    closeModal('addModal');
    markDirtyAndRender();
    toast('Prenda guardada localmente');
  }
}

// --- CLIMA REAL AUTOMÁTICO (OPEN-METEO) ---
function describeWmo(code) {
  if (code === 0) return ['☀️', 'Despejado'];
  if (code <= 3) return ['⛅', 'Parcialmente nublado'];
  if (code <= 48) return ['🌫️', 'Neblina'];
  if (code <= 67) return ['🌧️', 'Lluvia'];
  if (code <= 77) return ['❄️', 'Nieve'];
  if (code <= 82) return ['🌦️', 'Chubascos'];
  return ['⛈️', 'Tormenta'];
}

function detectWeather() {
  if (!navigator.onLine) {
    toast('Sin conexión: selecciona el clima manualmente');
    return;
  }
  if (!navigator.geolocation) {
    toast('Tu navegador no soporta geolocalización');
    return;
  }
  const btn = $('btnWeather');
  btn.disabled = true;
  btn.textContent = 'Buscando...';

  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      const { latitude, longitude } = pos.coords;
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude.toFixed(4)}&longitude=${longitude.toFixed(4)}&current=temperature_2m,weather_code&timezone=auto`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const temp = Math.round(data.current.temperature_2m);
      const code = data.current.weather_code;
      const [emoji, desc] = describeWmo(code);
      const isRain = code >= 51;

      let bucket = 'Templado';
      if (temp < 10 || isRain) bucket = 'Frío';
      else if (temp <= 15) bucket = 'Fresco';
      else if (temp >= 23) bucket = 'Caluroso';

      detectedWeatherMeta = { temp, desc, bucket };
      $('weatherEmoji').textContent = emoji;
      $('weatherTitle').textContent = `${temp}°C · ${desc}`;
      $('weatherDesc').textContent = `Clima ajustado a "${bucket}" automáticamente`;
      $('selWeather').value = bucket;
      toast(`Clima detectado: ${temp}°C (${bucket})`);
    } catch (_) {
      toast('No se pudo consultar el clima');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔄 Actualizar';
    }
  }, () => {
    btn.disabled = false;
    btn.textContent = '📍 Detectar';
    toast('Permiso de ubicación denegado');
  }, { timeout: 10000 });
}

// --- MOTOR DE OUTFITS ---
function colorGroup(name) {
  if (['Blanco', 'Negro', 'Gris'].includes(name)) return 'neutro';
  if (['Beige', 'Café', 'Verde oliva'].includes(name)) return 'tierra';
  if (['Azul marino', 'Celeste'].includes(name)) return 'azul';
  return 'acento';
}

async function generateOutfit() {
  const cleanPool = garments.filter((g) => !g.inLaundry);
  if (cleanPool.length < 2) {
    toast('Necesitas al menos 2 prendas limpias para armar un outfit');
    return;
  }
  const occasion = $('selOccasion').value;
  const weather = $('selWeather').value;
  const btn = $('btnGenerateOutfit');
  btn.disabled = true;
  btn.textContent = 'Armando combinación...';

  let chosen = null;
  let note = '';

  const apiKey = localStorage.getItem('gemini_api_key');
  if (apiKey && navigator.onLine) {
    try {
      const res = await askGeminiForOutfit(apiKey, cleanPool, occasion, weather);
      if (res && Array.isArray(res.ids) && res.ids.length >= 2) {
        chosen = res.ids.map((id) => cleanPool.find((g) => g.id === id)).filter(Boolean);
        note = String(res.note || '');
      }
    } catch (err) {
      if (err.status === 400 || err.status === 401 || err.status === 403) {
        toast('API Key de Gemini inválida: usando motor local');
      } else if (err.status === 429) {
        toast('Límite de Gemini alcanzado: usando motor local');
      }
      console.warn('Fallback a motor local:', err);
    }
  }

  if (!chosen || chosen.length < 2) {
    const local = pickLocalOutfit(cleanPool, occasion, weather);
    chosen = local.items;
    note = local.note;
  }

  btn.disabled = false;
  btn.textContent = '✨ Generar otro outfit';
  renderOutfitResult(chosen, note, occasion, weather);
}

function pickLocalOutfit(pool, occasion, weather, excludeIds = new Set()) {
  const scoreStyle = (g) => {
    if (occasion === 'Oficina') return g.style === 'Formal' ? 3 : g.style === 'Smart Casual' ? 2 : 0;
    if (occasion === 'Smart Casual') return g.style === 'Smart Casual' ? 3 : (g.style === 'Formal' || g.style === 'Casual') ? 2 : 0;
    if (occasion === 'Salida') return (g.style === 'Smart Casual' || g.style === 'Formal') ? 3 : 1;
    if (occasion === 'Deportivo') return g.style === 'Deportivo' ? 3 : g.style === 'Casual' ? 2 : 0;
    return g.style === 'Casual' ? 3 : g.style === 'Smart Casual' ? 2 : 1;
  };
  const pick = (cat, baseGroup) => {
    let candidates = pool.filter((g) => g.category === cat && !excludeIds.has(g.id));
    if (!candidates.length) candidates = pool.filter((g) => g.category === cat);
    if (!candidates.length) return null;
    const ranked = candidates.map((g) => {
      let s = scoreStyle(g) + Math.random() * 1.6;
      if (baseGroup) {
        const grp = colorGroup(g.colorName);
        if (grp === 'neutro' || grp === baseGroup) s += 1.5;
        if ((baseGroup === 'azul' && grp === 'tierra') || (baseGroup === 'tierra' && grp === 'azul')) s += 1.2;
      }
      return { g, s };
    }).sort((a, b) => b.s - a.s);
    return ranked[0].g;
  };

  const top = pick('Superior');
  const baseGrp = top ? colorGroup(top.colorName) : 'neutro';
  const bottom = pick('Inferior', baseGrp);
  const shoes = pick('Calzado', baseGrp);
  const needsLayer = (weather === 'Fresco' || weather === 'Frío' || occasion === 'Oficina' || occasion === 'Salida');
  const layer = needsLayer ? pick('Abrigo', baseGrp) : null;
  const acc = pick('Accesorio', baseGrp);

  const items = [top, bottom, layer, shoes, acc].filter(Boolean);
  const colors = [...new Set(items.map((i) => i.colorName))].join(', ');
  const tempTxt = detectedWeatherMeta ? ` (${detectedWeatherMeta.temp}°C)` : '';
  const note = `Combinación pensada para ${occasion.toLowerCase()} con clima ${weather.toLowerCase()}${tempTxt}. Armoniza ${colors}${layer ? ' con una tercera capa estructurada' : ' manteniendo frescura'}.`;
  return { items, note };
}

function renderOutfitResult(items, note, occasion, weather) {
  lastGeneratedOutfit = {
    id: 'fav_' + Date.now(),
    occasion,
    weather,
    note,
    itemIds: items.map((i) => i.id),
    createdAt: Date.now()
  };
  const wrap = $('outfitResult');
  wrap.innerHTML = `
    <div class="card">
      <div class="section-head" style="margin-bottom:8px">
        <h3 style="margin:0;font-size:16px">${escapeHtml(occasion)} · ${escapeHtml(weather)}</h3>
        <div style="display:flex;gap:6px">
          <button class="btn btn-success btn-sm" data-action="log-current-outfit">✓ Lo usé hoy</button>
          <button class="btn btn-accent btn-sm" data-action="save-current-fav">♥ Favorito</button>
        </div>
      </div>
      <div class="outfit-grid">
        ${items.map((g) => `
          <div class="item-card">
            <div class="item-img-wrap">
              <img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" />
              <span class="color-dot" style="background:${safeColorHex(g.colorHex)}"></span>
            </div>
            <div class="item-body">
              <p class="item-name">${escapeHtml(g.name)}</p>
              <div class="item-meta"><span class="tag">${escapeHtml(g.category)}</span></div>
            </div>
          </div>`).join('')}
      </div>
      <div class="stylist-note"><b>Nota del estilista:</b> ${escapeHtml(note)}</div>
    </div>`;
}

async function saveCurrentFavorite() {
  if (!lastGeneratedOutfit) return;
  if (favorites.some((f) => f.id === lastGeneratedOutfit.id)) {
    toast('Este outfit ya está guardado en favoritos');
    return;
  }
  const saved = await repo.saveFavorite(lastGeneratedOutfit);
  favorites.unshift(saved);
  renderFavorites();
  toast('Outfit guardado en favoritos');
}

async function recordWornOutfit(itemIds, occasion = 'Diario', note = '') {
  const validIds = (itemIds || []).filter((id) => garments.some((g) => g.id === id));
  if (!validIds.length) {
    toast('No hay prendas válidas para registrar');
    return;
  }
  const today = localDateISO();
  const entry = {
    id: 'wear_' + Date.now(),
    date: today,
    occasion,
    note,
    itemIds: validIds
  };
  wearHistory.unshift(entry);
  await repo.setMeta('wearHistory', wearHistory);

  for (const id of validIds) {
    const g = garments.find((x) => x.id === id);
    if (g) {
      g.wearCount = (g.wearCount || 0) + 1;
      g.lastWorn = today;
      await repo.saveGarment(g, undefined);
    }
  }
  markDirtyAndRender(['closet', 'outfit']);
  toast('Registrado en tu historial de uso ✓');
}

function renderFavorites() {
  const wrap = $('favoritesContainer');
  if (!favorites.length) {
    wrap.innerHTML = `<div class="empty-state"><p style="margin:0">Aún no has guardado outfits favoritos.</p></div>`;
    return;
  }
  wrap.innerHTML = favorites.map((f) => {
    const items = f.itemIds.map((id) => garments.find((g) => g.id === id)).filter(Boolean);
    const idAttr = escapeHtml(f.id);
    return `
      <div class="card">
        <div class="section-head" style="margin-bottom:8px">
          <strong style="font-size:14px">${escapeHtml(f.occasion)} · ${escapeHtml(f.weather)}</strong>
          <div style="display:flex;gap:6px">
            <button class="btn btn-success btn-sm" data-action="wear-fav" data-id="${idAttr}">✓ Usar hoy</button>
            <button class="btn btn-danger btn-sm" data-action="delete-fav" data-id="${idAttr}" aria-label="Eliminar favorito">✕</button>
          </div>
        </div>
        <div class="thumb-strip">
          ${items.map((g) => `<div class="thumb-item"><img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" loading="lazy" /><span>${escapeHtml(g.name)}</span></div>`).join('')}
        </div>
        <p style="margin:8px 0 0;font-size:12.5px;color:var(--muted)">${escapeHtml(f.note)}</p>
      </div>`;
  }).join('');
}

async function wearFavorite(id) {
  const f = favorites.find((x) => x.id === id);
  if (!f) return;
  await recordWornOutfit(f.itemIds, f.occasion, f.note);
}

async function deleteFavorite(id) {
  await repo.deleteFavorite(id);
  favorites = favorites.filter((f) => f.id !== id);
  renderFavorites();
}

// --- HISTORIAL ---
function renderHistory() {
  const statsWrap = $('historyStatsContainer');
  const logWrap = $('historyLogContainer');

  if (!garments.length) {
    statsWrap.innerHTML = `<div class="empty-state"><p style="margin:0">Agrega prendas y registra tus tenidas para ver estadísticas de uso.</p></div>`;
    logWrap.innerHTML = '';
    return;
  }

  const mostUsed = [...garments].filter((g) => (g.wearCount || 0) > 0).sort((a, b) => (b.wearCount || 0) - (a.wearCount || 0)).slice(0, 5);
  const forgotten = [...garments].sort((a, b) => (a.wearCount || 0) - (b.wearCount || 0)).slice(0, 5);

  statsWrap.innerHTML = `
    <div class="card">
      <h3 style="margin:0 0 8px;font-size:15.5px">🔥 Más usadas</h3>
      ${mostUsed.length ? mostUsed.map((g) => `
        <div class="stat-row">
          <img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" loading="lazy" />
          <div class="stat-main">
            <div class="stat-title">${escapeHtml(g.name)}</div>
            <div class="stat-sub">Último uso: ${escapeHtml(g.lastWorn || 'Nunca')}</div>
          </div>
          <span class="stat-badge">${g.wearCount}×</span>
        </div>`).join('') : '<p style="margin:0;font-size:13px;color:var(--muted)">Aún no has marcado ningún outfit como usado.</p>'}
    </div>
    <div class="card">
      <h3 style="margin:0 0 8px;font-size:15.5px">💤 Menos usadas / Sin estrenar</h3>
      ${forgotten.map((g) => `
        <div class="stat-row">
          <img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" loading="lazy" />
          <div class="stat-main">
            <div class="stat-title">${escapeHtml(g.name)}</div>
            <div class="stat-sub">${g.lastWorn ? 'Último uso: ' + escapeHtml(g.lastWorn) : 'Nunca registrada'}</div>
          </div>
          <span class="stat-badge">${g.wearCount || 0}×</span>
        </div>`).join('')}
    </div>`;

  if (!wearHistory.length) {
    logWrap.innerHTML = `<div class="card" style="color:var(--muted);font-size:13px">Cuando presiones <b>"✓ Lo usé hoy"</b> en un outfit, aparecerá aquí tu historial por fecha.</div>`;
    return;
  }

  logWrap.innerHTML = `
    <div class="section-head" style="margin-top:6px"><h2 style="font-size:16.5px">Registro por fecha (${wearHistory.length})</h2></div>
    ${wearHistory.map((h) => {
      const items = h.itemIds.map((id) => garments.find((g) => g.id === id)).filter(Boolean);
      return `
        <div class="card">
          <div class="section-head" style="margin-bottom:8px">
            <strong style="font-size:13.5px">📆 ${escapeHtml(h.date)} · ${escapeHtml(h.occasion)}</strong>
            <button class="btn btn-danger btn-sm" data-action="delete-history" data-id="${escapeHtml(h.id)}" aria-label="Eliminar registro">✕</button>
          </div>
          <div class="thumb-strip">
            ${items.map((g) => `<div class="thumb-item"><img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" loading="lazy" /><span>${escapeHtml(g.name)}</span></div>`).join('')}
          </div>
        </div>`;
    }).join('')}`;
}

async function deleteHistoryEntry(id) {
  wearHistory = wearHistory.filter((h) => h.id !== id);
  await repo.setMeta('wearHistory', wearHistory);
  renderHistory();
  toast('Registro eliminado');
}

// --- PLANIFICADOR SEMANAL ---
function renderWeek() {
  const wrap = $('weekContainer');
  wrap.innerHTML = WEEK_DAYS.map((day) => {
    const plan = weeklyPlan[day.key];
    const items = plan ? plan.itemIds.map((id) => garments.find((g) => g.id === id)).filter(Boolean) : [];
    return `
      <div class="card">
        <div class="section-head" style="margin-bottom:8px">
          <div>
            <strong style="font-size:15px">${day.label}</strong>
            <small style="display:block;color:var(--muted);font-size:11.5px">${plan ? escapeHtml(plan.occasion) : 'Sin outfit asignado'}</small>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-soft btn-sm" data-action="gen-day" data-day="${day.key}">✨ Generar</button>
            <button class="btn btn-outline btn-sm" data-action="pick-fav" data-day="${day.key}">♥ Favorito</button>
            ${plan ? `<button class="btn btn-success btn-sm" data-action="wear-day" data-day="${day.key}">✓ Usado</button>` : ''}
            ${plan ? `<button class="btn btn-danger btn-sm" data-action="clear-day" data-day="${day.key}" aria-label="Quitar outfit de ${day.label}">✕</button>` : ''}
          </div>
        </div>
        ${items.length ? `
          <div class="thumb-strip">
            ${items.map((g) => `<div class="thumb-item"><img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" loading="lazy" /><span>${escapeHtml(g.name)}</span></div>`).join('')}
          </div>` : `<p style="margin:4px 0 0;font-size:12.5px;color:var(--muted)">Toca "Generar" o elige uno de tus favoritos.</p>`}
      </div>`;
  }).join('');
}

async function generateForDay(dayKey) {
  const cleanPool = garments.filter((g) => !g.inLaundry);
  if (cleanPool.length < 2) {
    toast('Necesitas al menos 2 prendas limpias');
    return;
  }
  const dayDef = WEEK_DAYS.find((d) => d.key === dayKey);
  if (!dayDef) return;
  const usedTopsBottoms = new Set();
  for (const [k, p] of Object.entries(weeklyPlan)) {
    if (k === dayKey || !p) continue;
    for (const id of p.itemIds) {
      const g = garments.find((x) => x.id === id);
      if (g && (g.category === 'Superior' || g.category === 'Inferior')) usedTopsBottoms.add(id);
    }
  }
  const weather = $('selWeather').value;
  const local = pickLocalOutfit(cleanPool, dayDef.defaultOccasion, weather, usedTopsBottoms);
  weeklyPlan[dayKey] = {
    occasion: dayDef.defaultOccasion,
    itemIds: local.items.map((i) => i.id),
    note: local.note
  };
  await repo.setMeta('weeklyPlan', weeklyPlan);
  renderWeek();
  toast(`Outfit asignado para ${dayDef.label}`);
}

async function autoPlanWeek(includeWeekend) {
  const cleanPool = garments.filter((g) => !g.inLaundry);
  if (cleanPool.length < 2) {
    toast('Necesitas al menos 2 prendas limpias');
    return;
  }
  const days = includeWeekend ? WEEK_DAYS : WEEK_DAYS.slice(0, 5);
  const weather = $('selWeather').value;
  const usedTops = new Set();
  for (const d of days) {
    const local = pickLocalOutfit(cleanPool, d.defaultOccasion, weather, usedTops);
    local.items.forEach((i) => {
      if (i.category === 'Superior') usedTops.add(i.id);
    });
    weeklyPlan[d.key] = {
      occasion: d.defaultOccasion,
      itemIds: local.items.map((i) => i.id),
      note: local.note
    };
  }
  await repo.setMeta('weeklyPlan', weeklyPlan);
  renderWeek();
  toast(includeWeekend ? 'Semana completa planificada' : 'Lunes a viernes planificados');
}

function openPickFav(dayKey) {
  if (!favorites.length) {
    toast('Primero guarda al menos un outfit en Favoritos');
    return;
  }
  pickingForDay = dayKey;
  const dayDef = WEEK_DAYS.find((d) => d.key === dayKey);
  $('pickFavTitle').textContent = `Elegir para ${dayDef.label}`;
  $('pickFavList').innerHTML = favorites.map((f) => {
    const items = f.itemIds.map((id) => garments.find((g) => g.id === id)).filter(Boolean);
    return `
      <div class="card" style="padding:12px;margin-bottom:10px;cursor:pointer" data-action="assign-fav" data-id="${escapeHtml(f.id)}">
        <strong style="font-size:13.5px;display:block;margin-bottom:6px">${escapeHtml(f.occasion)} · ${escapeHtml(f.weather)}</strong>
        <div class="thumb-strip">
          ${items.map((g) => `<div class="thumb-item"><img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" /><span>${escapeHtml(g.name)}</span></div>`).join('')}
        </div>
      </div>`;
  }).join('');
  $('pickFavModal').classList.add('open');
}

async function assignFavToDay(favId) {
  const f = favorites.find((x) => x.id === favId);
  if (!f || !pickingForDay) return;
  weeklyPlan[pickingForDay] = { occasion: f.occasion, itemIds: [...f.itemIds], note: f.note };
  await repo.setMeta('weeklyPlan', weeklyPlan);
  closeModal('pickFavModal');
  renderWeek();
  toast('Favorito asignado al día');
}

async function wearDayPlan(dayKey) {
  const p = weeklyPlan[dayKey];
  if (!p) return;
  await recordWornOutfit(p.itemIds, p.occasion, p.note);
}

async function clearDayPlan(dayKey) {
  delete weeklyPlan[dayKey];
  await repo.setMeta('weeklyPlan', weeklyPlan);
  renderWeek();
}

async function clearWeeklyPlan() {
  if (!confirm('¿Vaciar todo el planificador semanal?')) return;
  weeklyPlan = {};
  await repo.setMeta('weeklyPlan', weeklyPlan);
  renderWeek();
  toast('Plan semanal limpiado');
}

// --- POR COLORES ---
function renderColorPalettes() {
  const wrap = $('palettesContainer');
  if (garments.length < 2) {
    wrap.innerHTML = `<div class="empty-state"><p style="margin:0">Agrega prendas a tu armario para ver tus paletas cromáticas.</p></div>`;
    return;
  }
  const defs = [
    {
      title: 'Azul Marino & Neutros',
      desc: 'Combinación atemporal de alto contraste limpio. Ideal para oficina y smart casual.',
      match: (g) => ['Azul marino', 'Celeste', 'Blanco', 'Gris'].includes(g.colorName)
    },
    {
      title: 'Tierra & Caramelo',
      desc: 'Tonos cálidos y orgánicos que transmiten cercanía y sofisticación relajada.',
      match: (g) => ['Beige', 'Café', 'Verde oliva', 'Blanco'].includes(g.colorName)
    },
    {
      title: 'Monocromático & Sobrio',
      desc: 'Escala acromática pulida y moderna, fácil de combinar sin fallos.',
      match: (g) => ['Negro', 'Gris', 'Blanco'].includes(g.colorName)
    },
    {
      title: 'Contraste con Acento',
      desc: 'Base neutra o azul acompañada de un punto focal de color con carácter.',
      match: (g) => ['Burdeo', 'Otro', 'Azul marino', 'Negro', 'Beige'].includes(g.colorName)
    }
  ];
  const blocks = defs.map((d) => ({ ...d, items: garments.filter(d.match) })).filter((d) => d.items.length >= 2);
  if (!blocks.length) {
    wrap.innerHTML = `<div class="card"><p style="margin:0;font-size:13.5px">Agrega un par de prendas neutras o de tonos combinables para generar paletas completas.</p></div>`;
    return;
  }
  wrap.innerHTML = blocks.map((b) => {
    const swatches = [...new Set(b.items.map((i) => safeColorHex(i.colorHex)))].slice(0, 6);
    return `
      <div class="card">
        <h3 style="margin:0 0 4px;font-size:16px">${escapeHtml(b.title)}</h3>
        <p style="margin:0;font-size:13px;color:var(--muted)">${escapeHtml(b.desc)}</p>
        <div class="palette-swatches">${swatches.map((hex) => `<span class="swatch" style="background:${hex}"></span>`).join('')}</div>
        <div style="display:flex;gap:10px;overflow-x:auto;padding-bottom:4px">
          ${b.items.map((g) => `
            <div style="min-width:100px;max-width:100px">
              <img src="${getGarmentImageSrc(g)}" alt="${escapeHtml(g.name)}" loading="lazy" style="width:100px;height:100px;border-radius:10px;object-fit:cover;border:1px solid var(--border)" />
              <div style="font-size:11px;font-weight:600;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(g.name)}</div>
            </div>`).join('')}
        </div>
      </div>`;
  }).join('');
}

// --- MALETA CÁPSULA (SENSIBLE AL TIPO DE VIAJE) ---
function scoreGarmentForTrip(g, type) {
  let score = 0;
  if (type === 'Trabajo') {
    if (g.style === 'Formal') score += 4;
    else if (g.style === 'Smart Casual') score += 3;
    else if (g.style === 'Casual') score += 1;
    else score -= 2;
  } else if (type === 'Playa') {
    if (g.style === 'Casual') score += 4;
    else if (g.style === 'Deportivo') score += 3;
    else if (g.style === 'Smart Casual') score += 1;
    else score -= 2;
    if (['Blanco', 'Celeste', 'Beige'].includes(g.colorName)) score += 1.5;
  } else if (type === 'Frío') {
    if (g.category === 'Abrigo') score += 3;
    if (g.style === 'Smart Casual' || g.style === 'Formal') score += 2;
    else if (g.style === 'Casual') score += 1.5;
    if (['Negro', 'Azul marino', 'Gris', 'Café', 'Verde oliva', 'Burdeo'].includes(g.colorName)) score += 1;
  } else {
    if (g.style === 'Smart Casual') score += 3;
    else if (g.style === 'Casual') score += 2.5;
    else if (g.style === 'Formal') score += 1.5;
  }
  // Leve preferencia por prendas menos gastadas como desempate
  score -= Math.min((g.wearCount || 0) * 0.05, 0.5);
  return score;
}

async function generateSuitcase() {
  const cleanPool = garments.filter((g) => !g.inLaundry);
  if (!cleanPool.length) {
    toast('Primero agrega prendas limpias a tu armario');
    return;
  }
  const dest = $('tripDest').value.trim() || 'Tu destino';
  const days = Math.max(1, Math.min(30, parseInt($('tripDays').value || '4', 10) || 4));
  const type = $('tripType').value;

  const topsNeeded = Math.min(days, 6);
  const bottomsNeeded = Math.max(2, Math.ceil(days / 2.5));
  const layersNeeded = type === 'Playa' ? 1 : (type === 'Frío' ? Math.min(3, Math.max(2, Math.ceil(days / 3))) : 2);
  const shoesNeeded = days >= 3 ? 2 : 1;
  const accNeeded = type === 'Trabajo' ? 3 : 2;

  const pickBestN = (cat, n) => cleanPool
    .filter((g) => g.category === cat)
    .sort((a, b) => scoreGarmentForTrip(b, type) - scoreGarmentForTrip(a, type))
    .slice(0, n);

  const selected = [
    ...pickBestN('Superior', topsNeeded),
    ...pickBestN('Inferior', bottomsNeeded),
    ...pickBestN('Abrigo', layersNeeded),
    ...pickBestN('Calzado', shoesNeeded),
    ...pickBestN('Accesorio', accNeeded)
  ];

  const extras = [
    { id: 'ex_1', label: `Ropa interior y calcetines (${days + 1} pares)`, done: false },
    { id: 'ex_2', label: 'Neceser y artículos de aseo personal', done: false },
    { id: 'ex_3', label: 'Cargadores y documentos de viaje', done: false }
  ];
  if (type === 'Playa') extras.push({ id: 'ex_4', label: 'Traje de baño, lentes de sol y bloqueador', done: false });
  if (type === 'Frío') extras.push({ id: 'ex_4', label: 'Bufanda, guantes o primera capa térmica', done: false });

  activeSuitcase = {
    dest,
    days,
    type,
    items: [
      ...selected.map((g) => ({ id: g.id, label: `${g.name} (${g.category} · ${g.style})`, done: false })),
      ...extras
    ]
  };
  await repo.setMeta('suitcase', activeSuitcase);
  renderSuitcase();
  toast('Maleta cápsula creada');
}

function renderSuitcase() {
  const wrap = $('suitcaseContainer');
  if (!activeSuitcase) {
    wrap.innerHTML = '';
    return;
  }
  const doneCount = activeSuitcase.items.filter((i) => i.done).length;
  wrap.innerHTML = `
    <div class="card">
      <div class="section-head" style="margin-bottom:8px">
        <div>
          <h3 style="margin:0;font-size:16px">Maleta: ${escapeHtml(activeSuitcase.dest)}</h3>
          <small style="color:var(--muted)">${escapeHtml(activeSuitcase.days)} días · ${escapeHtml(activeSuitcase.type)} · ${doneCount}/${activeSuitcase.items.length} empacados</small>
        </div>
        <button class="btn btn-danger btn-sm" data-action="clear-suitcase">Borrar</button>
      </div>
      <div>
        ${activeSuitcase.items.map((it, idx) => `
          <label class="check-row ${it.done ? 'done' : ''}" style="margin:0;cursor:pointer">
            <input type="checkbox" data-action="toggle-suitcase-item" data-idx="${idx}" ${it.done ? 'checked' : ''} />
            <span>${escapeHtml(it.label)}</span>
          </label>`).join('')}
      </div>
    </div>`;
}

async function toggleSuitcaseItem(idx) {
  if (!activeSuitcase || !activeSuitcase.items[idx]) return;
  activeSuitcase.items[idx].done = !activeSuitcase.items[idx].done;
  await repo.setMeta('suitcase', activeSuitcase);
  renderSuitcase();
}

async function clearSuitcase() {
  activeSuitcase = null;
  await repo.deleteMeta('suitcase');
  renderSuitcase();
}

// --- DATOS Y RESPALDO ---
async function openDataModal() {
  const stats = await repo.getStorageStats();
  const kb = (stats.bytes / 1024).toFixed(1);
  const blobInfo = stats.blobCount > 0 ? `, ${stats.blobCount} fotos Blob` : '';
  $('storageStats').textContent = `${stats.garments} prendas${blobInfo}, ${stats.favorites} favoritos, ${stats.wearHistory} usos (~${kb} KB)`;

  const versionBadge = $('appVersionBadge');
  if (versionBadge) versionBadge.textContent = APP_VERSION;

  const statusEl = $('pwaStatusLine');
  if (statusEl) {
    const swReady = 'serviceWorker' in navigator && Boolean(navigator.serviceWorker.controller);
    const appMode = isStandaloneMode() ? ' · App instalada ✓' : '';
    let quotaTxt = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        if (est.quota) {
          const usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(1);
          const quotaMb = Math.round(est.quota / (1024 * 1024));
          quotaTxt = ` · Cuota: ${usedMb} / ${quotaMb} MB`;
        }
      }
    } catch (_) {}
    statusEl.textContent = `Versión ${APP_VERSION} · PWA offline: ${swReady ? 'Activo ✓' : 'Instalándose o sin HTTPS'}${appMode} · Motor: ${repo.driverName}${quotaTxt}`;
  }
  updateInstallButtons();
  $('dataModal').classList.add('open');
}

async function exportBackup() {
  try {
    const data = await repo.exportSnapshot();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `armario-respaldo-${localDateISO()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('Respaldo descargado');
  } catch (err) {
    toast('No se pudo exportar el respaldo');
  }
}

async function importBackup(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    await repo.importSnapshot(parsed);
    await loadStateFromRepo();
    lastGeneratedOutfit = null;
    $('outfitResult').innerHTML = '';
    closeModal('dataModal');
    markDirtyAndRender();
    toast('Respaldo restaurado correctamente');
  } catch (_) {
    toast('Archivo de respaldo no válido');
  } finally {
    e.target.value = '';
  }
}

async function clearAllData() {
  if (!confirm('¿Borrar todas tus prendas, favoritos, semana, historial y maleta de este dispositivo?')) return;
  await repo.clearAll();
  imageUrls.revokeAll();
  garments = [];
  favorites = [];
  activeSuitcase = null;
  weeklyPlan = {};
  wearHistory = [];
  lastGeneratedOutfit = null;
  $('outfitResult').innerHTML = '';
  closeModal('dataModal');
  markDirtyAndRender();
  toast('Datos locales eliminados');
}

function saveGeminiKey() {
  const k = $('geminiKeyInput').value.trim();
  if (k) localStorage.setItem('gemini_api_key', k);
  else localStorage.removeItem('gemini_api_key');
  updateAiButtonVisibility();
  toast(k ? 'API Key guardada en este navegador' : 'API Key eliminada');
}

// --- INTEGRACIÓN OPCIONAL GEMINI (HEADER x-goog-api-key) ---
async function analyzePhotoWithGemini() {
  if (!navigator.onLine) {
    toast('Sin conexión: completa los campos manualmente');
    return;
  }
  const key = localStorage.getItem('gemini_api_key');
  if (!key) {
    toast('Configura tu API Key de Gemini en Datos primero');
    return;
  }

  let blobToSend = pendingPhotoBlob;
  if (!blobToSend && editingGarmentId) {
    blobToSend = await repo.getGarmentImageBlob(editingGarmentId);
  }
  if (!blobToSend) {
    toast('Sube una foto real primero');
    return;
  }

  const dataUrl = await blobToDataUrl(blobToSend);
  const b64 = dataUrl.split(',')[1];
  const btn = $('btnAiTag');
  btn.disabled = true;
  toast('Analizando prenda con Gemini...');
  try {
    const res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key
      },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: 'Identifica esta prenda en español. Responde SOLO JSON válido con las claves: name (corto), category (Superior|Inferior|Abrigo|Calzado|Accesorio), style (Formal|Smart Casual|Casual|Deportivo), colorName (Blanco|Negro|Azul marino|Celeste|Gris|Beige|Café|Verde oliva|Burdeo|Otro).' },
            { inline_data: { mime_type: blobToSend.type || 'image/jpeg', data: b64 } }
          ]
        }]
      })
    });
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const jsonMatch = txt.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const obj = JSON.parse(jsonMatch[0]);
      if (obj.name) $('itemName').value = String(obj.name).slice(0, 120);
      if (obj.category) $('itemCategory').value = validOption(obj.category, VALID_CATEGORIES, $('itemCategory').value);
      if (obj.style) $('itemStyle').value = validOption(obj.style, VALID_STYLES, $('itemStyle').value);
      if (obj.colorName) {
        $('itemColorName').value = validOption(obj.colorName, VALID_COLORS, 'Otro');
        syncColorHex();
      }
      toast('Campos completados con IA');
    } else {
      toast('La IA no devolvió datos legibles');
    }
  } catch (err) {
    if (err.status === 400 || err.status === 401 || err.status === 403) {
      toast('API Key de Gemini inválida o restringida');
    } else if (err.status === 429) {
      toast('Cuota de Gemini excedida temporalmente');
    } else {
      toast('No se pudo conectar con Gemini');
    }
  } finally {
    btn.disabled = false;
  }
}

async function askGeminiForOutfit(key, pool, occasion, weather) {
  const catalog = pool.map((g) => ({
    id: g.id,
    name: g.name,
    category: g.category,
    style: g.style,
    color: g.colorName,
    usos: g.wearCount || 0
  }));
  const extraTemp = detectedWeatherMeta ? ` (${detectedWeatherMeta.temp}°C, ${detectedWeatherMeta.desc})` : '';
  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': key
    },
    body: JSON.stringify({
      contents: [{
        parts: [{
          text: `Eres un estilista profesional. Elige un outfit usando SOLO prendas limpias de este catálogo: ${JSON.stringify(catalog)}. Ocasión: ${occasion}. Clima: ${weather}${extraTemp}. Prioriza prendas con menos usos si combinan bien. Responde SOLO JSON: {"ids":["id1","id2",...],"note":"explicación breve en español"}`
        }]
      }]
    })
  });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const jsonMatch = txt.match(/\{[\s\S]*\}/);
  return jsonMatch ? JSON.parse(jsonMatch[0]) : null;
}

// --- ARMARIO DE EJEMPLO ---
async function loadSampleWardrobe() {
  const samples = [
    ['Camisa Oxford Blanca', 'Superior', 'Formal', 'Blanco', '#F4F4F0'],
    ['Camisa Celeste Manga Larga', 'Superior', 'Smart Casual', 'Celeste', '#8FB4D9'],
    ['Polera Piqué Azul Marino', 'Superior', 'Casual', 'Azul marino', '#1F324D'],
    ['Camisa Arena Lino', 'Superior', 'Smart Casual', 'Beige', '#D7C7B2'],
    ['Pantalón Chino Beige', 'Inferior', 'Smart Casual', 'Beige', '#D7C7B2'],
    ['Pantalón de Vestir Gris', 'Inferior', 'Formal', 'Gris', '#7E8287'],
    ['Jeans Azul Oscuro', 'Inferior', 'Casual', 'Azul marino', '#24354F'],
    ['Blazer Azul Marino', 'Abrigo', 'Formal', 'Azul marino', '#1F324D'],
    ['Chaleco Punto Verde Oliva', 'Abrigo', 'Smart Casual', 'Verde oliva', '#596649'],
    ['Zapatos Derby Café', 'Calzado', 'Formal', 'Café', '#6E4B32'],
    ['Zapatillas Minimalistas Blancas', 'Calzado', 'Casual', 'Blanco', '#F0EFEA'],
    ['Corbata Seda Burdeo', 'Accesorio', 'Formal', 'Burdeo', '#6D2832']
  ];
  const baseTs = Date.now();
  for (let i = 0; i < samples.length; i++) {
    const [name, category, style, colorName, colorHex] = samples[i];
    const item = {
      id: `sample_${i}_${baseTs}`,
      name,
      category,
      style,
      colorName,
      colorHex,
      inLaundry: false,
      wearCount: 0,
      lastWorn: null,
      hasBlob: false,
      image: makeSvgGarment(category, colorHex),
      createdAt: baseTs + i
    };
    const saved = await repo.saveGarment(item, undefined);
    garments.unshift(saved);
  }
  closeModal('dataModal');
  markDirtyAndRender();
  toast('12 prendas de ejemplo cargadas');
}

// --- DELEGACIÓN DE EVENTOS (SIN INLINE ONCLICK) ---
function bindEvents() {
  document.addEventListener('click', (e) => {
    // Cerrar modal al hacer clic en el fondo (backdrop)
    if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
      closeModal(e.target.id);
      return;
    }

    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    switch (action) {
      case 'install-app': promptInstallApp(); break;
      case 'reload-app': window.location.reload(); break;
      case 'open-data': openDataModal(); break;
      case 'open-add': openAddModal(); break;
      case 'close-modal': closeModal(el.dataset.modal); break;
      case 'switch-tab': switchTab(el.dataset.tab); break;
      case 'switch-outfit-sub': switchOutfitSub(el.dataset.sub); break;
      case 'set-category':
        activeCategory = el.dataset.category || 'Todas';
        renderCategoryPills();
        renderCloset();
        break;
      case 'mark-all-clean': markAllClean(); break;
      case 'toggle-laundry': toggleLaundry(el.dataset.id); break;
      case 'edit-garment': openEditModal(el.dataset.id); break;
      case 'delete-garment': deleteGarment(el.dataset.id); break;
      case 'ai-tag': analyzePhotoWithGemini(); break;
      case 'save-garment': saveGarment(); break;
      case 'detect-weather': detectWeather(); break;
      case 'generate-outfit': generateOutfit(); break;
      case 'log-current-outfit':
        if (lastGeneratedOutfit) recordWornOutfit(lastGeneratedOutfit.itemIds, lastGeneratedOutfit.occasion, lastGeneratedOutfit.note);
        break;
      case 'save-current-fav': saveCurrentFavorite(); break;
      case 'wear-fav': wearFavorite(el.dataset.id); break;
      case 'delete-fav': deleteFavorite(el.dataset.id); break;
      case 'delete-history': deleteHistoryEntry(el.dataset.id); break;
      case 'clear-week': clearWeeklyPlan(); break;
      case 'auto-week': autoPlanWeek(el.dataset.weekend === 'true'); break;
      case 'gen-day': generateForDay(el.dataset.day); break;
      case 'pick-fav': openPickFav(el.dataset.day); break;
      case 'assign-fav': assignFavToDay(el.dataset.id); break;
      case 'wear-day': wearDayPlan(el.dataset.day); break;
      case 'clear-day': clearDayPlan(el.dataset.day); break;
      case 'recalc-colors': renderColorPalettes(); break;
      case 'generate-suitcase': generateSuitcase(); break;
      case 'clear-suitcase': clearSuitcase(); break;
      case 'export-backup': exportBackup(); break;
      case 'load-sample': loadSampleWardrobe(); break;
      case 'clear-all': clearAllData(); break;
      case 'save-gemini-key': saveGeminiKey(); break;
      default: break;
    }
  });

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'itemPhotoInput') handlePhotoUpload(e);
    else if (el.id === 'itemColorName') syncColorHex();
    else if (el.id === 'backupFileInput') importBackup(e);
    else if (el.dataset && el.dataset.action === 'toggle-suitcase-item') {
      toggleSuitcaseItem(Number(el.dataset.idx));
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAnyOpenModal();
  });
}

bindEvents();
initInstallPrompt();
registerServiceWorker();
init();
