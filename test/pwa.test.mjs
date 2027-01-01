import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(join(ROOT, relative), 'utf8');

function pngSize(relative) {
  const buffer = readFileSync(join(ROOT, relative));
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${relative} is not a PNG`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('web app manifest is installable and all icons exist with the right sizes', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.short_name, 'Fingers McGraw');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);

  const icons = new Map(manifest.icons.map((icon) => [icon.src, icon]));
  assert.ok(icons.has('icons/icon-192.png'));
  assert.ok(icons.has('icons/icon-512.png'));
  for (const icon of manifest.icons) {
    assert.ok(existsSync(join(ROOT, icon.src)), `${icon.src} is missing`);
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(icon.src), { width: w, height: h });
  }
  const maskable = manifest.icons.find((icon) => icon.purpose === 'maskable');
  assert.ok(maskable && maskable.sizes === '512x512');
});

test('index.html links the manifest, iOS meta tags and mobile controls', () => {
  const html = read('index.html');
  assert.match(html, /<link rel="manifest" href="manifest\.webmanifest"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /id="install-button"/);
  assert.match(html, /id="tab-search"/);
  assert.match(html, /id="tab-sheet"/);
  assert.deepEqual(pngSize('icons/apple-touch-icon.png'), { width: 180, height: 180 });
});

test('footer displays an app version that matches the service worker version', () => {
  const sw = read('sw.js');
  const swVersion = sw.match(/const VERSION = 'fingers-mcgraw-(v\d+)'/)?.[1];
  const app = read('js/app.js');
  const appVersion = app.match(/const APP_VERSION = '(v\d+)'/)?.[1];
  assert.ok(swVersion, 'service worker VERSION missing');
  assert.ok(appVersion, 'app APP_VERSION missing');
  assert.equal(appVersion, swVersion);
  const html = read('index.html');
  assert.match(html, /id="app-version"/);
  assert.ok(html.includes(`Version ${swVersion}`));
});

test('service worker precaches the app shell and app registers it', () => {
  const sw = read('sw.js');
  assert.match(sw, /APP_SHELL/);
  assert.match(sw, /'\.\/index\.html'/);
  assert.match(sw, /'\.\/js\/app\.js'/);
  assert.match(sw, /addEventListener\('fetch'/);
  assert.match(sw, /thesession\.org/);
  const app = read('js/app.js');
  assert.match(app, /serviceWorker[\s\S]*register\('\.\/sw\.js'\)/);
});

test('server serves PWA asset MIME types', () => {
  const server = read('server.mjs');
  assert.match(server, /'\.webmanifest': 'application\/manifest\+json/);
  assert.match(server, /'\.wasm': 'application\/wasm'/);
  assert.match(server, /'\.png': 'image\/png'/);
});
