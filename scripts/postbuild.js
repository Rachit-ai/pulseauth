/**
 * PulseAuth post-build step. package.json runs it right after `vite build`.
 *
 *   1. Lists every file in dist/ that the service worker must precache for offline use.
 *   2. Computes a build hash over those files, so every release gets its own cache name.
 *   3. Writes the list and the hash into dist/sw.js in place of its two placeholders.
 *   4. Audits the output for the zero-network guarantee (spec section 1):
 *      - index.html carries the CSP <meta> (default-src and connect-src 'none', script-src
 *        'self', ...) ahead of every script, stylesheet and style, and has no inline code;
 *      - every src/href in index.html is relative ('./'), so the app runs from any sub-path;
 *      - no shipped text file mentions an http(s) URL other than XML namespace identifiers;
 *      - public/_headers carries the same CSP as the <meta> tag (warning only).
 *
 * Usage: node scripts/postbuild.js [distDir]      (default: <project>/dist)
 * Node >= 20, ES modules, no dependencies. Exits with status 1 when the build must not ship.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.resolve(process.argv[2] || path.join(PROJECT_ROOT, 'dist'));

/**
 * Root-level files that are never precached: the worker itself, host configuration files (hosts
 * that read them do not serve them, so fetching them would fail the install), and index.html,
 * which is cached as './' (the URL the app is opened at) instead.
 */
const NOT_PRECACHED = new Set(['sw.js', '_headers', '_redirects', 'index.html']);

/** Files whose text is scanned for external URLs. */
const TEXT_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.webmanifest']);

/** Generated code (bundled libraries, compiled CSS) only raises a warning; the lead decides. */
const WARN_ONLY_EXTENSIONS = new Set(['.js', '.mjs', '.css']);

/** XML namespace identifiers look like URLs but are never fetched. */
const ALLOWED_URLS = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/XML/1998/namespace',
]);

/** http(s) URLs, including the JSON-escaped spelling "https:\/\/host". */
const URL_PATTERN = /https?:(?:\/\/|\\\/\\\/)(?:\\\/|[^\s"'`<>()\\,;%])*/gi;

const HASH_PLACEHOLDER = 'const BUILD_HASH = "__BUILD_HASH__";';
const PRECACHE_PLACEHOLDER = 'const PRECACHE = [/*__PRECACHE__*/];';

/** CSP directives that carry the zero-network and no-inline-code guarantees. */
const REQUIRED_CSP = {
  'default-src': "'none'",
  'script-src': "'self'",
  'style-src': "'self'",
  'connect-src': "'none'",
  'object-src': "'none'",
  'base-uri': "'none'",
  'form-action': "'none'",
};

/** The only CSP source expressions the policy may use: nothing that names another host. */
const ALLOWED_CSP_SOURCES = new Set(["'self'", "'none'", 'data:', 'blob:']);

class BuildError extends Error {}

function main() {
  if (!existsSync(DIST) || !statSync(DIST).isDirectory()) {
    throw new BuildError(`${display(DIST)} does not exist. Run "vite build" first.`);
  }
  const indexPath = path.join(DIST, 'index.html');
  const swPath = path.join(DIST, 'sw.js');
  for (const required of [indexPath, swPath]) {
    if (!existsSync(required)) {
      throw new BuildError(`${display(required)} is missing from the build output.`);
    }
  }

  const files = listFiles(DIST).sort();
  const precacheFiles = files.filter(isPrecached);
  const unsafeNames = precacheFiles.filter((file) => /[\u0000-\u001f\u007f#?%\\]/.test(file));
  if (unsafeNames.length > 0) {
    throw new BuildError(
      `These file names cannot be used as precache URLs as-is (rename them): ${unsafeNames.join(', ')}`,
    );
  }

  // './' first (the shell), then every other file in a stable code-unit order.
  const precache = ['./', ...precacheFiles.map((file) => `./${file}`)];
  const swTemplate = readFileSync(swPath, 'utf8');
  const buildHash = computeBuildHash(precache, indexPath, swTemplate);

  let sw = replaceOnce(
    swTemplate,
    HASH_PLACEHOLDER,
    `const BUILD_HASH = ${JSON.stringify(buildHash)};`,
    'build hash',
  );
  sw = replaceOnce(
    sw,
    PRECACHE_PLACEHOLDER,
    `const PRECACHE = [\n${precache.map((url) => `  ${JSON.stringify(url)},`).join('\n')}\n];`,
    'precache list',
  );
  writeFileSync(swPath, sw);

  const errors = [];
  const warnings = [];
  const html = readFileSync(indexPath, 'utf8');
  const policy = auditIndexHtml(html, errors);
  const scanned = scanForExternalUrls(files, errors, warnings);
  auditHeadersFile(policy, warnings);

  console.log(`postbuild: precache list has ${precache.length} URLs ('./' + ${precacheFiles.length} files)`);
  console.log(`postbuild: build hash ${buildHash} -> cache "pulseauth-${buildHash}"`);
  console.log(
    `postbuild: audit scanned ${scanned} text files; ` +
      `${errors.length} error(s), ${warnings.length} warning(s)`,
  );

  if (warnings.length > 0) {
    const bar = '!'.repeat(78);
    console.warn(`\n${bar}\n!! postbuild WARNING: review before deploying\n${bar}`);
    for (const warning of warnings) console.warn(`!! ${warning}`);
    console.warn(`${bar}\n`);
  }
  if (errors.length > 0) {
    console.error('\npostbuild: BUILD REJECTED');
    for (const error of errors) console.error(`  x ${error}`);
    process.exit(1);
  }
  console.log('postbuild: OK');
}

/**
 * Every regular file under `dir`, as POSIX paths relative to it.
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {string[]}
 */
function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) files.push(...listFiles(path.join(dir, entry.name), `${relative}/`));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
}

/** @param {string} file POSIX path relative to dist/ */
function isPrecached(file) {
  if (NOT_PRECACHED.has(file)) return false; // root level only: nested paths contain '/'
  if (file.split('/').some((segment) => segment.startsWith('.'))) return false; // dotfiles
  return !file.endsWith('.map');
}

/** @param {string} file POSIX path relative to dist/ */
function distPath(file) {
  return path.join(DIST, ...file.split('/'));
}

/**
 * SHA-256 over every precached URL and its bytes (the './' shell is index.html), plus the
 * service-worker template, so a change to the worker's own logic also gets a fresh cache.
 * Each item is framed as "label NUL length NUL bytes", which keeps the input unambiguous.
 * @returns {string} first 16 hex characters
 */
function computeBuildHash(precache, indexPath, swTemplate) {
  const hash = createHash('sha256');
  const add = (label, bytes) => {
    hash.update(`${label}\0${bytes.length}\0`);
    hash.update(bytes);
  };
  for (const url of precache) {
    add(url, readFileSync(url === './' ? indexPath : distPath(url.slice(2))));
  }
  add('sw.js', Buffer.from(swTemplate, 'utf8'));
  return hash.digest('hex').slice(0, 16);
}

/** Replaces the single occurrence of `needle`; slicing avoids String.replace's `$` patterns. */
function replaceOnce(source, needle, replacement, label) {
  const at = source.indexOf(needle);
  if (at === -1) {
    throw new BuildError(
      `dist/sw.js: the ${label} placeholder is missing (expected the line ${needle}). ` +
        'Keep it in public/sw.js and run postbuild on a fresh "vite build" output.',
    );
  }
  if (source.includes(needle, at + needle.length)) {
    throw new BuildError(`dist/sw.js: the ${label} placeholder appears more than once.`);
  }
  return source.slice(0, at) + replacement + source.slice(at + needle.length);
}

/**
 * Checks the CSP <meta>, relative URLs and the absence of inline code in index.html.
 * @returns {string|null} the CSP found in the <meta>, if any
 */
function auditIndexHtml(html, errors) {
  let policy = null;
  const meta = /<meta\b[^>]*\bhttp-equiv\s*=\s*(["'])content-security-policy\1[^>]*>/i.exec(html);
  if (!meta) {
    errors.push(
      'index.html: the Content-Security-Policy <meta> is missing ' +
        '(vite.config.js puts it in place of the <!-- CSP --> placeholder).',
    );
  } else {
    const content = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(meta[0]);
    policy = content ? content[2].trim() : '';
    const directives = parsePolicy(policy);
    for (const [name, expected] of Object.entries(REQUIRED_CSP)) {
      const actual = directives.get(name);
      if (actual !== expected) {
        errors.push(
          `index.html: the CSP must contain "${name} ${expected}" ` +
            `(found ${actual === undefined ? 'no such directive' : `"${name} ${actual}"`}).`,
        );
      }
    }
    for (const [name, value] of directives) {
      for (const source of value.split(' ').filter(Boolean)) {
        if (!ALLOWED_CSP_SOURCES.has(source.toLowerCase())) {
          errors.push(`index.html: the CSP directive ${name} allows "${source}".`);
        }
      }
    }
    const firstResource = html.search(/<(script|link|style)\b/i);
    if (firstResource !== -1 && firstResource < meta.index) {
      errors.push(
        'index.html: the CSP <meta> must come before every <script>, <link> and <style>; ' +
          'a <meta> policy only covers what follows it.',
      );
    }
  }

  for (const match of html.matchAll(/\s(src|href)\s*=\s*(["'])(.*?)\2/gi)) {
    const value = match[3].trim();
    if (!value.startsWith('./') && !value.startsWith('#')) {
      errors.push(
        `index.html: ${match[1]}="${value}" is not a relative "./" URL ` +
          '(it breaks sub-path hosting or points outside the app).',
      );
    }
  }
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\ssrc\s*=/i.test(match[1])) {
      errors.push("index.html: inline <script> found; CSP script-src 'self' blocks it.");
    }
  }
  if (/<style\b/i.test(html)) {
    errors.push("index.html: inline <style> found; CSP style-src 'self' blocks it.");
  }
  if (/<[a-z][^>]*\sstyle\s*=/i.test(html)) {
    errors.push("index.html: inline style attribute found; CSP style-src 'self' blocks it.");
  }
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) {
    errors.push('index.html: inline event handler attribute found; the CSP blocks it.');
  }
  return policy;
}

/**
 * @param {string} policy
 * @returns {Map<string, string>} directive name -> normalized source list (first one wins, as in CSP)
 */
function parsePolicy(policy) {
  const directives = new Map();
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    if (!directives.has(name)) directives.set(name, tokens.slice(1).join(' '));
  }
  return directives;
}

/** @param {string} policy */
function normalizePolicy(policy) {
  return [...parsePolicy(policy)].map(([name, value]) => `${name} ${value}`.trim()).join('; ');
}

/**
 * Reports http(s) URLs in shipped text files. index.html, JSON, SVG and other hand-written files
 * fail the build; bundled JavaScript and compiled CSS raise a loud warning instead.
 * @returns {number} how many text files were scanned
 */
function scanForExternalUrls(files, errors, warnings) {
  let scanned = 0;
  for (const file of files) {
    const extension = path.posix.extname(file).toLowerCase();
    if (!TEXT_EXTENSIONS.has(extension)) continue;
    scanned += 1;
    const text = readFileSync(distPath(file), 'utf8');
    const found = new Set();
    for (const match of text.matchAll(URL_PATTERN)) {
      const url = match[0].replace(/\\\//g, '/');
      if (!ALLOWED_URLS.has(url)) found.add(url);
    }
    if (found.size === 0) continue;
    const message = `${file} references an external URL: ${[...found].join(', ')}`;
    if (WARN_ONLY_EXTENSIONS.has(extension)) warnings.push(message);
    else errors.push(message);
  }
  return scanned;
}

/** Warns when public/_headers and the <meta> tag no longer carry the same policy. */
function auditHeadersFile(metaPolicy, warnings) {
  const headersPath = path.join(DIST, '_headers');
  if (metaPolicy === null || !existsSync(headersPath)) return;
  const expected = normalizePolicy(`${metaPolicy}; frame-ancestors 'none'`);
  const values = readFileSync(headersPath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => /^\s+content-security-policy\s*:/i.test(line))
    .map((line) => line.slice(line.indexOf(':') + 1).trim());
  if (values.length === 0) {
    warnings.push('_headers: no Content-Security-Policy header found.');
    return;
  }
  if (values.some((value) => normalizePolicy(value) !== expected)) {
    warnings.push(
      "_headers: the Content-Security-Policy differs from the index.html <meta> policy plus " +
        "\"frame-ancestors 'none'\". Update public/_headers to match vite.config.js.",
    );
  }
}

/** @param {string} target */
function display(target) {
  return path.relative(process.cwd(), target) || '.';
}

try {
  main();
} catch (error) {
  if (error instanceof BuildError) {
    console.error(`postbuild: ${error.message}`);
  } else {
    console.error('postbuild: unexpected failure');
    console.error(error);
  }
  process.exit(1);
}
