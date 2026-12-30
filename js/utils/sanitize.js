export const VALID_CATEGORIES = ['Superior', 'Inferior', 'Abrigo', 'Calzado', 'Accesorio'];
export const VALID_STYLES = ['Formal', 'Smart Casual', 'Casual', 'Deportivo'];
export const VALID_COLORS = [
  'Blanco', 'Negro', 'Azul marino', 'Celeste', 'Gris',
  'Beige', 'Café', 'Verde oliva', 'Burdeo', 'Otro'
];

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

export function safeColorHex(hex, fallback = '#1F324D') {
  const s = String(hex ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

export function safeImageUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return '';
  if (
    s.startsWith('blob:') ||
    s.startsWith('data:image/jpeg;base64,') ||
    s.startsWith('data:image/png;base64,') ||
    s.startsWith('data:image/webp;base64,') ||
    s.startsWith('data:image/svg+xml')
  ) {
    // Rechazar comillas o saltos de línea que puedan romper atributos HTML
    if (/["'<>\r\n]/.test(s)) return '';
    return s;
  }
  return '';
}

export function validOption(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export function safeId(id, prefix = 'id') {
  const s = String(id ?? '').trim();
  if (/^[a-zA-Z0-9_-]{2,80}$/.test(s)) return s;
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export function localDateISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function sanitizeGarment(raw) {
  const category = validOption(raw?.category, VALID_CATEGORIES, 'Superior');
  const style = validOption(raw?.style, VALID_STYLES, 'Smart Casual');
  const colorName = validOption(raw?.colorName, VALID_COLORS, 'Otro');
  const colorHex = safeColorHex(raw?.colorHex);
  const wearCount = Number.isFinite(Number(raw?.wearCount)) && Number(raw.wearCount) >= 0
    ? Math.floor(Number(raw.wearCount))
    : 0;
  const lastWorn = typeof raw?.lastWorn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastWorn)
    ? raw.lastWorn
    : null;

  return {
    id: safeId(raw?.id, 'g'),
    name: String(raw?.name ?? 'Prenda sin nombre').trim().slice(0, 120) || 'Prenda sin nombre',
    category,
    style,
    colorName,
    colorHex,
    inLaundry: Boolean(raw?.inLaundry),
    wearCount,
    lastWorn,
    hasBlob: Boolean(raw?.hasBlob),
    image: safeImageUrl(raw?.image),
    createdAt: Number.isFinite(Number(raw?.createdAt)) ? Number(raw.createdAt) : Date.now()
  };
}
