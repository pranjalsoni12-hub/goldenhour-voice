/**
 * Downscale a photo to a small JPEG data URL so it can travel over
 * BroadcastChannel and fit inside localStorage snapshots.
 */
export function downscaleImage(file: File, maxSide = 640, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!ctx) {
        reject(new Error('Canvas unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read image'));
    };
    img.src = url;
  });
}

/** Illustrated stand-in crash-scene photo for demos (no camera needed). */
export function makeDemoPhoto(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
  <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#fde68a"/></linearGradient></defs>
  <rect width="480" height="360" fill="url(#sky)"/>
  <circle cx="390" cy="88" r="38" fill="#fff7ed" opacity="0.9"/>
  <rect y="170" width="480" height="190" fill="#a8a29e"/>
  <polygon points="0,360 190,170 290,170 480,360" fill="#57534e"/>
  <line x1="240" y1="176" x2="240" y2="360" stroke="#fafafa" stroke-width="6" stroke-dasharray="26 22"/>
  <g transform="translate(95 250) rotate(-18)">
    <circle cx="0" cy="40" r="30" fill="none" stroke="#111827" stroke-width="9"/>
    <circle cx="120" cy="40" r="30" fill="none" stroke="#111827" stroke-width="9"/>
    <path d="M0 40 L45 0 L95 0 L120 40" fill="none" stroke="#b91c1c" stroke-width="12" stroke-linejoin="round"/>
    <rect x="40" y="-14" width="50" height="16" rx="6" fill="#1f2937"/>
  </g>
  <g transform="translate(292 300)">
    <circle cx="0" cy="0" r="19" fill="#2563eb"/>
    <rect x="14" y="-12" width="92" height="24" rx="12" fill="#334155"/>
    <rect x="102" y="-8" width="50" height="16" rx="8" fill="#1e293b"/>
  </g>
  <path d="M330 318 q30 18 72 10" stroke="#b91c1c" stroke-width="9" fill="none" opacity="0.8"/>
  <rect x="12" y="12" width="190" height="28" rx="6" fill="#000" opacity="0.45"/>
  <text x="22" y="32" font-family="Arial, sans-serif" font-size="15" fill="#fff">Hosur Road - Electronic City</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
