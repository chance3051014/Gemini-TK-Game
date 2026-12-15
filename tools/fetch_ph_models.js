// Download PolyHaven CC0 glTF models (1k) into assets/models/ph/<slug>/
// Usage: node tools/fetch_ph_models.js slug1 slug2 ...
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'assets', 'models', 'ph');
const slugs = process.argv.slice(2);
if (!slugs.length) { console.log('usage: node tools/fetch_ph_models.js <slug>...'); process.exit(1); }

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' -> ' + r.status);
  return r.json();
}
async function download(url, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) return 'skip';
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' -> ' + r.status);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  return 'ok';
}

(async () => {
  for (const slug of slugs) {
    try {
      const info = await getJson('https://api.polyhaven.com/files/' + slug);
      const g = info.gltf && info.gltf['1k'] && info.gltf['1k'].gltf;
      if (!g) { console.log(slug + ': NO 1k gltf'); continue; }
      const dir = path.join(ROOT, slug);
      let n = 0;
      await download(g.url, path.join(dir, path.basename(new URL(g.url).pathname)));
      n++;
      for (const rel of Object.keys(g.include)) {
        const it = g.include[rel];
        await download(it.url, path.join(dir, rel));
        n++;
      }
      console.log(slug + ': ' + n + ' files');
    } catch (e) { console.log(slug + ': FAIL ' + e.message); }
  }
})();
