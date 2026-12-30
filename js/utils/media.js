import { safeColorHex } from './sanitize.js';

export function makeSvgGarment(category, hex) {
  const fill = safeColorHex(hex);
  let path = '';
  if (category === 'Superior') {
    path = 'M70 50 L100 35 L156 35 L186 50 L215 95 L188 112 L172 88 L172 210 L84 210 L84 88 L68 112 L41 95 Z';
  } else if (category === 'Inferior') {
    path = 'M82 40 L174 40 L182 215 L140 215 L128 115 L116 215 L74 215 Z';
  } else if (category === 'Abrigo') {
    path = 'M68 48 L106 32 L128 62 L150 32 L188 48 L220 110 L190 124 L176 95 L178 216 L78 216 L80 95 L66 124 L36 110 Z';
  } else if (category === 'Calzado') {
    path = 'M55 155 C55 130 85 110 115 110 L145 140 L200 150 C215 154 215 182 195 184 L55 184 Z';
  } else {
    path = 'M118 48 L138 48 L134 74 L144 185 L128 212 L112 185 L122 74 Z';
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <rect width="256" height="256" fill="#F8F7F5"/>
    <path d="${path}" fill="${fill}" stroke="#1C1B1A" stroke-opacity="0.18" stroke-width="5" stroke-linejoin="round"/>
  </svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

export function matchColorName(r, g, b) {
  const refs = [
    ['Blanco', 240, 240, 236], ['Negro', 30, 30, 30], ['Gris', 135, 138, 142],
    ['Azul marino', 31, 50, 77], ['Celeste', 143, 180, 217], ['Beige', 215, 199, 178],
    ['Café', 110, 75, 50], ['Verde oliva', 89, 102, 73], ['Burdeo', 109, 40, 50]
  ];
  let best = 'Otro';
  let bestD = Infinity;
  for (const [name, rr, gg, bb] of refs) {
    const d = (r - rr) ** 2 + (g - gg) ** 2 + (b - bb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = name;
    }
  }
  return best;
}

export function detectDominantColorFromCtx(ctx, w, h) {
  const x0 = Math.floor(w * 0.25);
  const y0 = Math.floor(h * 0.25);
  const sw = Math.max(1, Math.floor(w * 0.5));
  const sh = Math.max(1, Math.floor(h * 0.5));
  const data = ctx.getImageData(x0, y0, sw, sh).data;
  let r = 0, g = 0, b = 0, c = 0;
  for (let i = 0; i < data.length; i += 16) {
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    c++;
  }
  if (!c) return null;
  r = Math.round(r / c);
  g = Math.round(g / c);
  b = Math.round(b / c);
  const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  return { hex, colorName: matchColorName(r, g, b) };
}

export function compressImageFileToBlob(file, maxDim = 640, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const sourceUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        let w = img.width;
        let h = img.height;
        if (w > h && w > maxDim) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else if (h >= w && h > maxDim) {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const dominantColor = detectDominantColorFromCtx(ctx, w, h);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(sourceUrl);
          if (!blob) {
            reject(new Error('No se pudo comprimir la imagen'));
            return;
          }
          resolve({ blob, dominantColor });
        }, 'image/jpeg', quality);
      } catch (err) {
        URL.revokeObjectURL(sourceUrl);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(sourceUrl);
      reject(new Error('No se pudo leer la imagen seleccionada'));
    };
    img.src = sourceUrl;
  });
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Error al convertir Blob'));
    reader.readAsDataURL(blob);
  });
}

export function dataUrlToBlob(dataUrl) {
  const s = String(dataUrl || '');
  const match = s.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  const mimeType = match[1];
  const binary = atob(match[2].replace(/\s+/g, ''));
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export class ObjectUrlRegistry {
  constructor() {
    this.map = new Map();
  }

  setBlob(id, blob) {
    this.revoke(id);
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    this.map.set(id, url);
    return url;
  }

  get(id) {
    return this.map.get(id) || '';
  }

  revoke(id) {
    const prev = this.map.get(id);
    if (prev) {
      URL.revokeObjectURL(prev);
      this.map.delete(id);
    }
  }

  revokeAll() {
    for (const url of this.map.values()) {
      URL.revokeObjectURL(url);
    }
    this.map.clear();
  }
}
