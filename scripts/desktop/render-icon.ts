// Renders desktop/icon/icon.svg (app icon) and public/dave.svg (favicon) from the real mascot engine.
// Run: node --experimental-strip-types scripts/desktop/render-icon.ts
import fs from "node:fs";
import { paintStaticDave, type DavePainter } from "../../src/ui/mascot/engine.ts";
import { DAVE_PALETTE } from "../../src/ui/mascot/palette.ts";

const n = (v: number) => Math.round(v * 100) / 100;
function svgPainter() {
  const out: string[] = [];
  const glows = new Map<string, string>();
  const a = (alpha?: number) => alpha === undefined || alpha >= 1 ? "" : ` opacity="${n(Math.max(0, alpha))}"`;
  const painter: DavePainter = {
    dot(x, y, r, color, alpha) { if ((alpha ?? 1) > 0.003) out.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${color}"${a(alpha)}/>`); },
    glow(x, y, r, color, alpha) {
      if ((alpha ?? 1) <= 0.003) return;
      let id = glows.get(color);
      if (!id) { id = `g${glows.size}`; glows.set(color, id); }
      out.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="url(#${id})"${a(alpha)}/>`);
    },
    roundRect(x, y, w, h, r, fill, stroke) { out.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(r)}" fill="${fill ?? "none"}"${stroke ? ` stroke="${stroke}"` : ""}/>`); },
    line(x1, y1, x2, y2, color, width) { out.push(`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${color}" stroke-width="${n(width)}" stroke-linecap="round"/>`); },
    ellipse(x, y, rx, ry, color, alpha) { if ((alpha ?? 1) > 0.003) out.push(`<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="${color}"${a(alpha)}/>`); },
    poly(points, fill, stroke) { const p = []; for (let i = 0; i + 1 < points.length; i += 2) p.push(`${n(points[i]!)},${n(points[i + 1]!)}`); out.push(`<polygon points="${p.join(" ")}" fill="${fill}"${stroke ? ` stroke="${stroke}"` : ""}/>`); },
  };
  const defs = () => [...glows].map(([c, id]) => `<radialGradient id="${id}"><stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`).join("");
  return { painter, out, defs };
}

function mascot(size: number) {
  const s = svgPainter();
  paintStaticDave("happy", s.painter, DAVE_PALETTE, size, 0xda7e);
  return s;
}

// App icon: Apple's 824/1024 rounded tile on a transparent canvas, violet stage so the dark head reads at Dock size.
const ART = 760;
const icon = mascot(ART);
const off = (1024 - ART) / 2;
fs.writeFileSync("desktop/icon/icon.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a3b85"/><stop offset="1" stop-color="#1a1530"/></linearGradient>
<radialGradient id="halo" cx=".5" cy=".55" r=".5"><stop offset="0" stop-color="#b8a6ff" stop-opacity=".35"/><stop offset="1" stop-color="#7b5cff" stop-opacity="0"/></radialGradient>
<clipPath id="tile"><rect x="100" y="100" width="824" height="824" rx="184"/></clipPath>${icon.defs()}</defs>
<rect x="100" y="100" width="824" height="824" rx="184" fill="url(#bg)"/>
<g clip-path="url(#tile)"><rect x="100" y="100" width="824" height="824" fill="url(#halo)"/><g transform="translate(${off} ${off + 12})">${icon.out.join("")}</g></g>
<rect x="100.5" y="100.5" width="823" height="823" rx="183.5" fill="none" stroke="#ffffff" stroke-opacity=".08"/>
</svg>
`);

// Favicon / in-app mark: just DAVE, transparent background.
const mark = mascot(256);
fs.mkdirSync("public", { recursive: true });
fs.writeFileSync("public/dave.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><defs>${mark.defs()}</defs>${mark.out.join("")}</svg>\n`);
console.log("wrote desktop/icon/icon.svg and public/dave.svg");
