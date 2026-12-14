import { useState } from 'react';
import { useShell } from '../lib/pwa';

export function useJournalMap() {
  const online = useShell(s => s.online);
  const [tileFailed, setTileFailed] = useState(false);
  // Leaflet's SVG renderer needs a browser SVG implementation (absent in jsdom).
  const available = online && !tileFailed && typeof SVGSVGElement !== 'undefined'
    && typeof SVGSVGElement.prototype.createSVGRect === 'function';
  return { available, setTileFailed };
}
