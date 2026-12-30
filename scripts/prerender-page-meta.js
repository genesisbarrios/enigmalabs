// Link previews (iMessage, Instagram/WhatsApp DMs, Facebook, X, Slack) read
// the raw HTML and never run the app, so every URL used to preview with the
// home page's title. This writes build/<route>/index.html for each page with
// that page's own <title>, description and og/twitter tags.
//
// Titles and descriptions are read from each page's own source (its
// `document.title = ...` and description setAttribute), so a preview always
// matches the page — change the title in the page and the preview follows.
// Routes come from src/App.jsx. Skipped: "/" (build/index.html already is the
// home page), :param routes, redirects, /admin, and /web-design (its pages
// come from prerender-service-areas.js). Vercel serves these files before
// the catch-all rewrite, and the app still boots and renders normally.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const src = path.join(root, "src");
const buildDir = path.join(root, "build");
const SITE = "https://www.enigma-labs.com";

const escapeHtml = (v) =>
  String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function setMeta(html, attrMatch, value) {
  const re = new RegExp(`(<meta[^>]*${attrMatch}[^>]*content=")[^"]*(")`, "i");
  if (!re.test(html)) throw new Error(`meta ${attrMatch} not found in build/index.html`);
  return html.replace(re, (_m, pre, post) => `${pre}${escapeHtml(value)}${post}`);
}

// Web-design pages preview with the Nuralume hero (public/og/web-design.jpg)
// instead of the logo card, for now.
const WEB_DESIGN_IMAGE = "https://www.enigma-labs.com/og/web-design.jpg";
function setWebDesignImage(html) {
  html = setMeta(html, 'property="og:image"', WEB_DESIGN_IMAGE);
  html = setMeta(html, 'name="twitter:image"', WEB_DESIGN_IMAGE);
  html = setMeta(html, 'property="og:image:type"', "image/jpeg");
  return setMeta(html, 'property="og:image:alt"', "Website by Enigma Labs: Nuralume");
}

// Producer pages preview with their newest item: /plugins and /tools with the
// first entry of PLUGINS (src/Plugins.tsx), /templates with the vocal template.
function latestPluginImage() {
  const code = fs.readFileSync(path.join(src, "Plugins.tsx"), "utf8");
  const first = code.slice(code.indexOf("export const PLUGINS"));
  const field = (re) => {
    const m = first.match(re);
    if (!m) throw new Error(`prerender-page-meta: ${re} not found in PLUGINS`);
    return m[1];
  };
  const id = field(/\bid:\s*"([^"]+)"/);
  const alt = field(/\bimageAlt:\s*"([^"]+)"/);
  const card = `/og/plugins/${id}.jpg`;
  if (fs.existsSync(path.join(root, "public", card))) return { image: card, width: 1200, height: 630, alt };
  console.warn(`prerender-page-meta: no public${card}, using the ${id} screenshot`);
  return {
    image: encodeURI(field(/\bimage:\s*(?:encodeURI\()?"([^"]+)"/)),
    width: field(/\bimageWidth:\s*(\d+)/),
    height: field(/\bimageHeight:\s*(\d+)/),
    alt,
  };
}
// /Music previews with a screenshot of its Credits section (public/og/music-credits.jpg).
const MUSIC_IMAGE = {
  image: "/og/music-credits.jpg",
  width: 1200,
  height: 630,
  alt: "Enigma Labs music credits: 308M+ total streams, 84 verified credits on Muso.ai",
};
const TEMPLATE_IMAGE = {
  image: "/templates/r%26b_vocal/rnb-vocal-template.jpg",
  width: 1600,
  height: 900,
  alt: "FREE R&B Vocal Template for Logic Pro X by Enigma Labs",
};
function setImage(html, { image, width, height, alt }) {
  html = setMeta(html, 'property="og:image"', `${SITE}${image}`);
  html = setMeta(html, 'name="twitter:image"', `${SITE}${image}`);
  html = setMeta(html, 'property="og:image:type"', /\.png$/i.test(image) ? "image/png" : "image/jpeg");
  html = setMeta(html, 'property="og:image:width"', width);
  html = setMeta(html, 'property="og:image:height"', height);
  return setMeta(html, 'property="og:image:alt"', alt);
}

// A string literal, or the name of a `const NAME = "..."` in the same file.
function resolveString(code, expr) {
  const lit = expr.match(/^\s*(["'`])((?:\\.|(?!\1).)*)\1/s);
  if (lit) return lit[2].replace(/\\(["'`\\])/g, "$1");
  const ident = expr.match(/^\s*([A-Za-z_$][\w$]*)/);
  if (!ident) return null;
  const decl = code.match(new RegExp(`const\\s+${ident[1]}\\s*=\\s*(["'\`])((?:\\\\.|(?!\\1).)*)\\1`, "s"));
  return decl ? decl[2].replace(/\\(["'`\\])/g, "$1") : null;
}

function pageMeta(file) {
  const code = fs.readFileSync(file, "utf8");
  const t = code.match(/document\.title\s*=\s*([^;\n]+)/);
  const title = t && resolveString(code, t[1]);
  const d = code.match(/meta\[name="description"\]['"]\)\??\.setAttribute\(\s*["']content["']\s*,\s*([\s\S]{0,600}?)\)/);
  const description = d && resolveString(code, d[1]);
  return { title, description };
}

const app = fs.readFileSync(path.join(src, "App.jsx"), "utf8");
const imports = {};
for (const m of app.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+["']\.\/([^"']+)["']/g)) imports[m[1]] = m[2];

const routes = [];
for (const m of app.matchAll(/<Route\s+(?:exact\s+)?path="([^"]+)"\s+element=\{<([A-Za-z_$][\w$]*)/g)) {
  const [, route, component] = m;
  if (route === "/" || route.includes(":") || component === "Navigate") continue;
  if (/^\/(admin|web-design)(\/|$)/i.test(route)) continue;
  routes.push({ route, component });
}

const template = fs.readFileSync(path.join(buildDir, "index.html"), "utf8");
const homeDescription = (template.match(/<meta[^>]*name="description"[^>]*content="([^"]*)"/i) || [])[1];

let written = 0;
for (const { route, component } of routes) {
  const rel = imports[component];
  const file = rel && [".tsx", ".jsx", ".ts", ".js"].map((ext) => path.join(src, rel + ext)).find(fs.existsSync);
  if (!file) {
    console.warn(`prerender-page-meta: no source for ${component} (${route}), skipped`);
    continue;
  }
  const { title, description } = pageMeta(file);
  if (!title) {
    console.warn(`prerender-page-meta: no document.title in ${path.basename(file)} (${route}), skipped`);
    continue;
  }
  const url = `${SITE}${route}`;
  let html = template.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  // description is already HTML-escaped when it falls back to the home page's
  const desc = description || (homeDescription || "").replace(/&amp;/g, "&");
  html = setMeta(html, 'name="description"', desc);
  html = setMeta(html, 'property="og:url"', url);
  html = setMeta(html, 'property="og:title"', title);
  html = setMeta(html, 'property="og:description"', desc);
  html = setMeta(html, 'name="twitter:title"', title);
  html = setMeta(html, 'name="twitter:description"', desc);
  html = html.replace(/(<link[^>]*rel="canonical"[^>]*href=")[^"]*(")/i, `$1${url}$2`);
  if (/^\/(web|mockup|audit)$/i.test(route)) html = setWebDesignImage(html);
  if (/^\/(plugins|tools)$/i.test(route)) html = setImage(html, latestPluginImage());
  if (/^\/templates$/i.test(route)) html = setImage(html, TEMPLATE_IMAGE);
  if (/^\/music$/i.test(route)) html = setImage(html, MUSIC_IMAGE);
  const dir = path.join(buildDir, route);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
  written++;
}
console.log(`prerender-page-meta: wrote ${written} page(s)`);
