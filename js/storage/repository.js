import { LocalIndexedDBRepository } from './indexeddb-repository.js';

/**
 * Contrato abstracto de persistencia para Armario Inteligente.
 * Permite alternar entre almacenamiento local (IndexedDB + Blob) y un backend remoto (ej. Supabase)
 * sin modificar la lógica de interfaz ni el motor de outfits.
 */
export class WardrobeRepository {
  get driverName() { return 'abstract'; }
  async init() { throw new Error('Not implemented: init'); }
  async close() {}
  async listGarments() { throw new Error('Not implemented: listGarments'); }
  async getGarmentImageBlob(_id) { throw new Error('Not implemented: getGarmentImageBlob'); }
  async getAllGarmentImageBlobs() { throw new Error('Not implemented: getAllGarmentImageBlobs'); }
  async saveGarment(_garment, _imageBlob) { throw new Error('Not implemented: saveGarment'); }
  async deleteGarment(_id) { throw new Error('Not implemented: deleteGarment'); }
  async listFavorites() { throw new Error('Not implemented: listFavorites'); }
  async saveFavorite(_favorite) { throw new Error('Not implemented: saveFavorite'); }
  async deleteFavorite(_id) { throw new Error('Not implemented: deleteFavorite'); }
  async getMeta(_key, _defaultValue = null) { throw new Error('Not implemented: getMeta'); }
  async setMeta(_key, _value) { throw new Error('Not implemented: setMeta'); }
  async deleteMeta(_key) { throw new Error('Not implemented: deleteMeta'); }
  async exportSnapshot() { throw new Error('Not implemented: exportSnapshot'); }
  async importSnapshot(_snapshot) { throw new Error('Not implemented: importSnapshot'); }
  async clearAll() { throw new Error('Not implemented: clearAll'); }
  async getStorageStats() { throw new Error('Not implemented: getStorageStats'); }
}

/**
 * Adaptador preparado para Fase 2 (Supabase: PostgreSQL + RLS + Storage bucket 'garment-photos').
 * Reutiliza el mismo contrato que LocalIndexedDBRepository para migración sin cambios en la UI.
 */
export class SupabaseWardrobeRepository extends WardrobeRepository {
  constructor(config = {}) {
    super();
    this.url = config.url || '';
    this.anonKey = config.anonKey || '';
    this.bucket = config.bucket || 'garment-photos';
  }

  get driverName() { return 'supabase'; }

  async init() {
    if (!this.url || !this.anonKey) {
      throw new Error('SupabaseWardrobeRepository requiere url y anonKey configurados.');
    }
    throw new Error('Driver Supabase listo para implementar en Fase 2 (PostgreSQL + Storage).');
  }
}

export function createWardrobeRepository({ driver = 'indexeddb', config = {} } = {}) {
  if (driver === 'supabase') {
    return new SupabaseWardrobeRepository(config);
  }
  return new LocalIndexedDBRepository(config);
}
