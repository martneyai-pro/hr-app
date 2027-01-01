import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * index.html with a version in the address of every script and stylesheet, taken from its content.
 * Web hosts let browsers keep those files for days, so a changed file needs a new address to be loaded.
 * The import map does the same for scripts that other scripts import.
 */
export function renderPage(folder) {
  const versions = Object.fromEntries(readdirSync(folder).filter((name) => /\.(js|css)$/.test(name)).map((name) =>
    [name, `${name}?v=${createHash('sha256').update(readFileSync(new URL(name, folder))).digest('hex').slice(0, 12)}`]));
  const imports = Object.fromEntries(Object.entries(versions).filter(([name]) => name.endsWith('.js'))
    .map(([name, address]) => [`./${name}`, `./${address}`]));
  return readFileSync(new URL('index.html', folder), 'utf8')
    .replace(/(href|src)="([\w-]+\.(?:js|css))"/g, (all, attribute, name) => versions[name] ? `${attribute}="${versions[name]}"` : all)
    .replace('</head>', `  <script type="importmap">${JSON.stringify({ imports })}</script>\n</head>`);
}
