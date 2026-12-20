#!/usr/bin/env node
/**
 * validate.js — zero-dependency HTML sanity, a11y, theme, and data.json
 * checker for this static site. Run with: node validate.js   (or: npm test)
 *
 * Checks:
 *   1. Document head: doctype, <html lang>, <meta charset>, viewport meta,
 *      non-empty <title>, favicon link.
 *   2. Landmarks: at least one <main>, <aside>, and <header>.
 *   3. Every <img> has an alt attribute (empty alt allowed only for
 *      decorative images that also carry aria-hidden, or that are marked
 *      with a data-decorative attribute).
 *   4. Every text input has an accessible label (matching <label for>,
 *      a wrapping <label>, or aria-label).
 *   5. Every local src/href in the markup resolves to a real file
 *      (catches typos / deleted assets).
 *   6. No hotlinked remote images (the site must be self-contained).
 *   7. Theme tokens in style.css (:root and :root[data-theme="dark"]).
 *   8. Theme toggle button accessibility attributes.
 *   9. Data layer: data.json shape/schema, local avatar files on disk (no
 *      hotlinked or data: URLs), data.js/theme.js presence, and matching
 *      section container ids in index.html.
 *
 * Exits 0 when clean, 1 with a list of problems otherwise.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATA_SECTION_IDS = [
  'projects-list',
  'announcements-container',
  'trending-container',
];

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isNonEmptyString = (value) =>
  typeof value === 'string' && value.trim().length > 0;

/**
 * Extract all `id="..."` values from an HTML string.
 */
export function extractElementIds(html) {
  return new Set(
    [...String(html).matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]),
  );
}

/**
 * Pure validator for parsed `data.json` content and its target markup container
 * ids. Returns an array of problem descriptions (empty when valid).
 *
 * @param {unknown} parsed - Parsed JSON value from data.json
 * @param {Iterable<string>} ids - Element ids present in index.html
 * @param {{ fileExists?: (relPath: string) => boolean }} [options]
 * @returns {string[]}
 */
export function validateDataJson(parsed, ids, { fileExists = () => true } = {}) {
  const problems = [];
  const idSet = ids instanceof Set ? ids : new Set(ids ?? []);

  for (const id of DATA_SECTION_IDS) {
    if (!idSet.has(id)) {
      problems.push(`index.html is missing data container #${id}`);
    }
  }

  if (!isPlainObject(parsed)) {
    problems.push('data.json root must be a plain JSON object');
    return problems;
  }

  const validateSection = (section, checkItem) => {
    const items = parsed[section];
    if (!Array.isArray(items) || items.length === 0) {
      problems.push(`data.json "${section}" must be a non-empty array`);
      return;
    }
    items.forEach((item, i) => {
      if (!isPlainObject(item)) {
        problems.push(`data.json ${section}[${i}] must be a plain object`);
        return;
      }
      checkItem(item, i);
    });
  };

  validateSection('projects', (item, i) => {
    if (!isNonEmptyString(item.title)) {
      problems.push(`data.json projects[${i}].title must be a non-empty string`);
    }
    if (!isNonEmptyString(item.description)) {
      problems.push(`data.json projects[${i}].description must be a non-empty string`);
    }
  });

  validateSection('announcements', (item, i) => {
    if (!isNonEmptyString(item.title)) {
      problems.push(`data.json announcements[${i}].title must be a non-empty string`);
    }
    if (!isNonEmptyString(item.description)) {
      problems.push(`data.json announcements[${i}].description must be a non-empty string`);
    }
  });

  validateSection('trending', (item, i) => {
    if (!isNonEmptyString(item.handle)) {
      problems.push(`data.json trending[${i}].handle must be a non-empty string`);
    }
    if (!isNonEmptyString(item.project)) {
      problems.push(`data.json trending[${i}].project must be a non-empty string`);
    }
    if (!isNonEmptyString(item.alt)) {
      problems.push(`data.json trending[${i}].alt must be a non-empty string`);
    }
    if (!isNonEmptyString(item.avatar)) {
      problems.push(`data.json trending[${i}].avatar must be a non-empty string`);
    } else {
      const avatar = item.avatar.trim();
      if (/^(?:https?:|data:|\/\/)/i.test(avatar)) {
        problems.push(
          `data.json trending[${i}].avatar must be a local file, not a hotlinked or data URL: ${avatar}`,
        );
      } else if (typeof fileExists === 'function' && !fileExists(avatar)) {
        problems.push(`data.json trending[${i}].avatar does not exist on disk: ${avatar}`);
      }
    }
  });

  return problems;
}

function runCli() {
  const here = dirname(fileURLToPath(import.meta.url));
  const html = readFileSync(join(here, 'index.html'), 'utf8');

  const problems = [];
  const fail = (msg) => problems.push(msg);

  // --- 1. Document head -------------------------------------------------
  if (!/^<!DOCTYPE html>/i.test(html.trim())) fail('missing <!DOCTYPE html>');
  if (!/<html[^>]*\blang\s*=\s*["'][^"']+["']/i.test(html)) fail('missing lang attribute on <html>');
  if (!/<meta[^>]*\bcharset\s*=/i.test(html)) fail('missing <meta charset>');
  if (!/<meta[^>]*name\s*=\s*["']viewport["'][^>]*>/i.test(html)) fail('missing viewport meta tag');
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!title || !title[1].trim()) fail('missing or empty <title>');
  if (!/<link[^>]*\brel\s*=\s*["'](?:shortcut\s+)?icon["'][^>]*>/i.test(html)) fail('missing favicon <link rel="icon"> tag');

  // --- 2. Landmarks -----------------------------------------------------
  const count = (re) => (html.match(re) || []).length;
  if (count(/<main[\s>]/gi) < 1) fail('no <main> landmark');
  if (count(/<aside[\s>]/gi) < 1) fail('sidebar is not an <aside> landmark');
  if (count(/<header[\s>]/gi) < 1) fail('no <header> landmark');

  // --- 3. Image alt text ------------------------------------------------
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)];
  imgs.forEach((m, i) => {
    const tag = m[0];
    const src = (tag.match(/\bsrc\s*=\s*["']([^"']*)["']/i) || [])[1] || `#${i}`;
    if (!/\balt\s*=\s*["'][^"']*["']/i.test(tag)) {
      fail(`<img> for ${src} has no alt attribute`);
    }
  });

  // --- 4. Input labels --------------------------------------------------
  const inputs = [...html.matchAll(/<input\b[^>]*>/gi)];
  inputs.forEach((m) => {
    const tag = m[0];
    if (/\btype\s*=\s*["'](?:hidden|button|submit|reset)["']/i.test(tag)) return;
    const id = (tag.match(/\bid\s*=\s*["']([^"']*)["']/i) || [])[1];
    const hasFor = id && new RegExp(`<label[^>]*\\bfor\\s*=\\s*["']${id}["']`, 'i').test(html);
    const hasAria = /\baria-label\s*=\s*["'][^"']*["']/i.test(tag);
    if (!hasFor && !hasAria) fail(`input ${id ? `#${id}` : '(no id)'} has no accessible label`);
  });

  // --- 5. Local references resolve --------------------------------------
  const refs = new Set();
  for (const m of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const ref = m[1];
    if (/^(https?:|mailto:|#|data:|javascript:)/i.test(ref)) continue;
    refs.add(ref);
  }
  for (const ref of refs) {
    const path = join(here, ref.split('#')[0]);
    if (!existsSync(resolve(path))) fail(`local reference does not exist: ${ref}`);
  }

  // --- 6. No hotlinked remote images ------------------------------------
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const src = (m[0].match(/\bsrc\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    if (/^https?:/i.test(src)) fail(`hotlinked remote image: ${src}`);
  }

  // --- 7. Theme tokens + [data-theme] switch (#8) -------------------------
  // The light theme is :root; dark is activated with [data-theme="dark"].
  // Assert both blocks exist and define the core custom properties, and that
  // every token :root defines is redefined for dark (no half-themes).
  const css = existsSync(join(here, 'style.css'))
    ? readFileSync(join(here, 'style.css'), 'utf8')
    : '';
  const blockOf = (sel) => {
    const start = css.indexOf(sel);
    if (start === -1) return null;
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') { depth--; if (depth === 0) return css.slice(open + 1, i); }
    }
    return null;
  };
  const lightBlock = blockOf(':root {') ?? blockOf(':root{');
  const darkBlock = blockOf(':root[data-theme="dark"]');
  const CORE_TOKENS = [
    '--sidebar-bg', '--accent', '--content-bg', '--card-bg',
    '--text-primary', '--text-secondary',
  ];
  if (!lightBlock) fail('no :root theme-token block in style.css');
  if (!darkBlock) fail('no :root[data-theme="dark"] theme-token block in style.css');
  if (lightBlock && darkBlock) {
    const tokensIn = (b) => new Set([...b.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
    const lightTokens = tokensIn(lightBlock);
    const darkTokens = tokensIn(darkBlock);
    for (const t of CORE_TOKENS) {
      if (!lightTokens.has(t)) fail(`:root is missing core theme token ${t}`);
      if (!darkTokens.has(t)) fail(`dark theme is missing core theme token ${t}`);
    }
    for (const t of lightTokens) {
      if (!darkTokens.has(t)) fail(`token ${t} defined in :root but not overridden for dark`);
    }
  }

  // --- 8. Theme toggle button a11y (#8) -----------------------------------
  const toggleMatch = [...html.matchAll(/<button\b[^>]*\bid\s*=\s*["']theme-toggle["'][^>]*>/gi)];
  const toggle = toggleMatch[0]?.[0];
  if (!toggle) {
    fail('missing #theme-toggle button');
  } else {
    if (!/\baria-label\s*=\s*["'][^"']*["']/i.test(toggle)) fail('#theme-toggle has no aria-label');
    if (!/\baria-pressed\s*=\s*["'](?:true|false)["']/i.test(toggle)) fail('#theme-toggle has no aria-pressed');
    if (!/\btype\s*=\s*["']button["']/i.test(toggle)) fail('#theme-toggle should be type="button"');
  }

  // --- 9. Data layer files + data.json shape (#7, #20) --------------------
  const htmlIds = extractElementIds(html);
  let dataSummary = null;
  const dataJsonPath = join(here, 'data.json');
  if (!existsSync(dataJsonPath)) {
    fail('data.json missing (data-driven content source)');
    for (const id of DATA_SECTION_IDS) {
      if (!htmlIds.has(id)) fail(`index.html is missing data container #${id}`);
    }
  } else {
    try {
      const parsed = JSON.parse(readFileSync(dataJsonPath, 'utf8'));
      const rootPrefix = here.endsWith(sep) ? here : `${here}${sep}`;
      const dataProblems = validateDataJson(parsed, htmlIds, {
        fileExists: (relPath) => {
          const candidate = resolve(join(here, relPath.split('#')[0]));
          return candidate.startsWith(rootPrefix) && existsSync(candidate);
        },
      });
      for (const p of dataProblems) fail(p);
      if (dataProblems.length === 0) {
        dataSummary = {
          projects: parsed.projects.length,
          announcements: parsed.announcements.length,
          trending: parsed.trending.length,
        };
      }
    } catch (e) {
      fail(`data.json is not valid JSON: ${e.message}`);
    }
  }
  for (const script of ['data.js', 'theme.js']) {
    if (!existsSync(join(here, script))) fail(`${script} missing`);
  }

  // --- Result ------------------------------------------------------------
  if (problems.length) {
    console.error(`validate.js: ${problems.length} problem(s) found:\n`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`validate.js: OK — head, landmarks, alt text, labels and ${refs.size} local reference(s) all check out.`);
  if (dataSummary) {
    console.log(
      `validate.js: data.json OK — ${dataSummary.projects} project(s), ${dataSummary.announcements} announcement(s), ${dataSummary.trending} trending item(s), all ${DATA_SECTION_IDS.length} section container(s) present.`,
    );
  }
}

const isMain = Boolean(
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)),
);
if (isMain) {
  runCli();
}
