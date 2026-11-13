// Gera os PNGs do PWA em web/public a partir de public/logo.svg (neon) e public/icon.svg (marca simples).
// O resvg não é dependência do projeto. Rode de web/ apontando para onde ele estiver instalado:
//   RESVG=/caminho/node_modules/@resvg/resvg-js node scripts/icons.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const { Resvg } = createRequire(import.meta.url)(process.env.RESVG ?? "@resvg/resvg-js");
const pub = new URL("../public/", import.meta.url);
const read = (name) => readFileSync(new URL(name, pub), "utf8");
const inner = (svg) => svg.slice(svg.indexOf(">", svg.indexOf("<svg")) + 1, svg.lastIndexOf("</svg>"));

const BG = "#05070a";
const neon = inner(read("logo.svg")).replace(/<title>.*?<\/title>/, "");

/** Ícone de app: fundo escuro em toda a área e a baleia neon ocupando `scale` do lado. */
const appIcon = (scale) => {
	const size = 64 / scale;
	const offset = (size - 64) / 2;
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-offset} ${-offset} ${size} ${size}" fill="none" stroke-linecap="round" stroke-linejoin="round">
<rect x="${-offset}" y="${-offset}" width="${size}" height="${size}" fill="${BG}"/>
<circle cx="32" cy="34" r="${size * 0.46}" fill="url(#halo)"/>
<defs><radialGradient id="halo"><stop offset="0" stop-color="#c5ff3d" stop-opacity="0.16"/><stop offset="1" stop-color="#c5ff3d" stop-opacity="0"/></radialGradient></defs>
${neon}</svg>`;
};

const png = (name, svg, size) => {
	const data = new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
	writeFileSync(new URL(name, pub), data);
	console.log(name, size, `${data.length} bytes`);
};

png("icon-192.png", appIcon(0.78), 192);
png("icon-512.png", appIcon(0.78), 512);
// Maskable: o conteúdo cabe no círculo central de 80% (zona segura).
png("icon-maskable-512.png", appIcon(0.58), 512);
// iOS arredonda sozinho e não aceita transparência.
png("apple-touch-icon.png", appIcon(0.74), 180);
png("icon-32.png", read("icon.svg"), 32);
