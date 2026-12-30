import { blobToDataUrl, dataUrlToBlob, makeSvgGarment } from '../utils/media.js';
import { safeId, sanitizeGarment } from '../utils/sanitize.js';

const DEFAULT_DB_NAME = 'ArmarioInteligenteLocalDB';
const DB_VERSION = 2;

export class LocalIndexedDBRepository {
  constructor(config = {}) {
    this.dbName = config.dbName || DEFAULT_DB_NAME;
    this.db = null;
  }

  get driverName() {
    return 'indexeddb';
  }

  async init() {
    if (this.db) return this.db;
    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('garments')) {
          d.createObjectStore('garments', { keyPath: 'id' });
        }
        if (!d.objectStoreNames.contains('garment_blobs')) {
          d.createObjectStore('garment_blobs', { keyPath: 'id' });
        }
        if (!d.objectStoreNames.contains('favorites')) {
          d.createObjectStore('favorites', { keyPath: 'id' });
        }
        if (!d.objectStoreNames.contains('meta')) {
          d.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    await this._migrateBase64GarmentsToBlobs();
    return this.db;
  }

  async close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  _getAll(store) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  _get(store, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  _put(store, obj) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite');
      tx.objectStore(store).put(obj);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  _delete(store, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  _clear(store) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Migra de forma transparente fotos Base64 heredadas de DB v1 al store binario `garment_blobs`.
   * Escribe primero el Blob y luego actualiza el registro para no perder datos si se interrumpe.
   */
  async _migrateBase64GarmentsToBlobs() {
    const rows = await this._getAll('garments');
    let migrated = 0;
    for (const row of rows) {
      if (row.hasBlob) continue;
      if (typeof row.image === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(row.image)) {
        try {
          const blob = dataUrlToBlob(row.image);
          if (blob) {
            await this._put('garment_blobs', { id: row.id, blob, mimeType: blob.type });
            await this._put('garments', { ...row, hasBlob: true, image: '' });
            migrated++;
          }
        } catch (err) {
          console.warn('No se pudo migrar imagen a Blob para', row.id, err);
        }
      }
    }
    return migrated;
  }

  async listGarments() {
    const rows = await this._getAll('garments');
    return rows
      .map((g) => sanitizeGarment(g))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async getGarmentImageBlob(id) {
    const rec = await this._get('garment_blobs', id);
    return rec?.blob instanceof Blob ? rec.blob : null;
  }

  async getAllGarmentImageBlobs() {
    const rows = await this._getAll('garment_blobs');
    const map = new Map();
    for (const r of rows) {
      if (r?.blob instanceof Blob) {
        map.set(r.id, r.blob);
      }
    }
    return map;
  }

  async saveGarment(garment, imageBlob = undefined) {
    const clean = sanitizeGarment(garment);
    if (imageBlob instanceof Blob) {
      await this._put('garment_blobs', { id: clean.id, blob: imageBlob, mimeType: imageBlob.type });
      clean.hasBlob = true;
      clean.image = '';
    } else if (imageBlob === null) {
      await this._delete('garment_blobs', clean.id);
      clean.hasBlob = false;
    }
    await this._put('garments', clean);
    return clean;
  }

  async deleteGarment(id) {
    await this._delete('garments', id);
    await this._delete('garment_blobs', id);
  }

  async listFavorites() {
    const rows = await this._getAll('favorites');
    return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async saveFavorite(favorite) {
    const clean = {
      id: safeId(favorite?.id, 'fav'),
      occasion: String(favorite?.occasion || 'Diario').slice(0, 60),
      weather: String(favorite?.weather || 'Templado').slice(0, 40),
      note: String(favorite?.note || '').slice(0, 600),
      itemIds: Array.isArray(favorite?.itemIds) ? favorite.itemIds.map((x) => String(x)) : [],
      createdAt: Number.isFinite(Number(favorite?.createdAt)) ? Number(favorite.createdAt) : Date.now()
    };
    await this._put('favorites', clean);
    return clean;
  }

  async deleteFavorite(id) {
    await this._delete('favorites', id);
  }

  async getMeta(key, defaultValue = null) {
    const rec = await this._get('meta', key);
    return rec ? rec.value : defaultValue;
  }

  async setMeta(key, value) {
    await this._put('meta', { key, value });
  }

  async deleteMeta(key) {
    await this._delete('meta', key);
  }

  /**
   * Exporta un JSON portable versión 2 compatible con respaldos anteriores,
   * rehidratando Blobs a Data URL solo al momento de exportar.
   */
  async exportSnapshot() {
    const garments = await this.listGarments();
    const blobs = await this.getAllGarmentImageBlobs();
    const exportedGarments = [];

    for (const g of garments) {
      let image = g.image || '';
      if (g.hasBlob && blobs.has(g.id)) {
        image = await blobToDataUrl(blobs.get(g.id));
      } else if (!image) {
        image = makeSvgGarment(g.category, g.colorHex);
      }
      const { hasBlob: _drop, ...portable } = g;
      exportedGarments.push({ ...portable, image });
    }

    const favorites = await this.listFavorites();
    const activeSuitcase = await this.getMeta('suitcase', null);
    const weeklyPlan = await this.getMeta('weeklyPlan', {});
    const wearHistory = await this.getMeta('wearHistory', []);

    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      garments: exportedGarments,
      favorites,
      activeSuitcase,
      weeklyPlan,
      wearHistory
    };
  }

  /**
   * Restaura un respaldo limpiando por completo los 4 stores (incluyendo `meta` y `garment_blobs`)
   * y almacenando fotos reales como Blobs nativos.
   */
  async importSnapshot(parsed) {
    if (!parsed || !Array.isArray(parsed.garments)) {
      throw new Error('Formato de respaldo inválido: falta el arreglo garments');
    }

    await this.clearAll();

    const validGarmentIds = new Set();
    for (const raw of parsed.garments) {
      const clean = sanitizeGarment(raw);
      validGarmentIds.add(clean.id);

      const maybeBlob = typeof clean.image === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(clean.image)
        ? dataUrlToBlob(clean.image)
        : null;

      if (maybeBlob) {
        await this.saveGarment(clean, maybeBlob);
      } else {
        if (!clean.image) clean.image = makeSvgGarment(clean.category, clean.colorHex);
        clean.hasBlob = false;
        await this.saveGarment(clean, undefined);
      }
    }

    if (Array.isArray(parsed.favorites)) {
      for (const f of parsed.favorites) {
        const itemIds = Array.isArray(f?.itemIds)
          ? f.itemIds.filter((id) => validGarmentIds.has(String(id)))
          : [];
        if (itemIds.length) {
          await this.saveFavorite({ ...f, itemIds });
        }
      }
    }

    if (parsed.activeSuitcase && typeof parsed.activeSuitcase === 'object') {
      const s = parsed.activeSuitcase;
      const items = Array.isArray(s.items)
        ? s.items.map((it) => ({
            id: safeId(it?.id, 'sc'),
            label: String(it?.label || '').slice(0, 160),
            done: Boolean(it?.done)
          }))
        : [];
      await this.setMeta('suitcase', {
        dest: String(s.dest || 'Tu destino').slice(0, 100),
        days: Math.max(1, Math.min(30, parseInt(s.days || '4', 10) || 4)),
        type: String(s.type || 'Mixto').slice(0, 40),
        items
      });
    }

    if (parsed.weeklyPlan && typeof parsed.weeklyPlan === 'object' && !Array.isArray(parsed.weeklyPlan)) {
      const cleanWeek = {};
      for (const [dayKey, entry] of Object.entries(parsed.weeklyPlan)) {
        if (!['lun', 'mar', 'mie', 'jue', 'vie', 'sab', 'dom'].includes(dayKey) || !entry) continue;
        const itemIds = Array.isArray(entry.itemIds)
          ? entry.itemIds.filter((id) => validGarmentIds.has(String(id)))
          : [];
        if (itemIds.length) {
          cleanWeek[dayKey] = {
            occasion: String(entry.occasion || 'Diario').slice(0, 60),
            itemIds,
            note: String(entry.note || '').slice(0, 600)
          };
        }
      }
      await this.setMeta('weeklyPlan', cleanWeek);
    }

    if (Array.isArray(parsed.wearHistory)) {
      const cleanHistory = parsed.wearHistory
        .filter((h) => h && typeof h === 'object')
        .map((h) => ({
          id: safeId(h.id, 'wear'),
          date: typeof h.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(h.date) ? h.date : '',
          occasion: String(h.occasion || 'Diario').slice(0, 60),
          note: String(h.note || '').slice(0, 600),
          itemIds: Array.isArray(h.itemIds)
            ? h.itemIds.filter((id) => validGarmentIds.has(String(id)))
            : []
        }))
        .filter((h) => h.date && h.itemIds.length);
      await this.setMeta('wearHistory', cleanHistory);
    }
  }

  async clearAll() {
    await this._clear('garments');
    await this._clear('garment_blobs');
    await this._clear('favorites');
    await this._clear('meta');
  }

  async getStorageStats() {
    const [garments, blobs, favorites, metas] = await Promise.all([
      this._getAll('garments'),
      this._getAll('garment_blobs'),
      this._getAll('favorites'),
      this._getAll('meta')
    ]);
    const metaBytes = new Blob([JSON.stringify({ garments, favorites, metas })]).size;
    let blobBytes = 0;
    for (const b of blobs) {
      if (b?.blob instanceof Blob) blobBytes += b.blob.size;
    }
    const wearHistoryEntry = metas.find((m) => m.key === 'wearHistory');
    const wearHistoryCount = Array.isArray(wearHistoryEntry?.value) ? wearHistoryEntry.value.length : 0;
    return {
      garments: garments.length,
      favorites: favorites.length,
      wearHistory: wearHistoryCount,
      blobCount: blobs.length,
      bytes: metaBytes + blobBytes
    };
  }
}
