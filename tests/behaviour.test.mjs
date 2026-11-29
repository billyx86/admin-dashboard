/**
 * behaviour.test.mjs — zero-dependency vm-based behavioural test suite (#13)
 * for `data.js` and `theme.js` (including #12 guarded-storage regression).
 *
 * Uses only Node built-ins; no DOM library, no network, no real timers.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_JS = join(ROOT, 'data.js');
const THEME_JS = join(ROOT, 'theme.js');

const KNOWN_IDS = new Set([
  'data-status',
  'data-notice',
  'projects-list',
  'announcements-container',
  'trending-container',
  'theme-toggle',
]);

const DEFAULT_SNAPSHOT = {
  'projects-list': '<article class="project"><h4>Snapshot Project</h4></article>',
  'announcements-container': '<div class="announcement"><h4>Snapshot Notice</h4></div>',
  'trending-container': '<div class="trending-profile"><h4>@snapshot</h4></div>',
};

function makeEl(id, children = {}) {
  const listeners = new Map();
  return {
    id,
    hidden: false,
    textContent: '',
    innerHTML: '',
    dataset: {},
    attrs: new Map(),
    _children: children,
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    },
    getAttribute(k) {
      return this.attrs.get(k) ?? null;
    },
    querySelector(sel) {
      return this._children?.[sel] ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

function makeDom({ ids = {}, themeToggles = true, prefersDark = false } = {}) {
  const elements = new Map();
  const mainContent = makeEl('main-content');
  const docElement = makeEl('html');
  const docListeners = [];
  const mediaListeners = new Map();

  const createKnown = (id) => {
    const children = id === 'theme-toggle' && themeToggles
      ? {
          '[data-icon="sun"]': makeEl('icon-sun'),
          '[data-icon="moon"]': makeEl('icon-moon'),
        }
      : {};
    const el = makeEl(id, children);
    if (Object.hasOwn(ids, id)) el.innerHTML = ids[id];
    elements.set(id, el);
    return el;
  };

  for (const id of Object.keys(ids)) {
    createKnown(id);
  }

  const document = {
    documentElement: docElement,
    readyState: 'complete',
    getElementById(id) {
      if (elements.has(id)) return elements.get(id);
      if (id === 'theme-toggle' && !themeToggles) return null;
      if (KNOWN_IDS.has(id)) return createKnown(id);
      return null;
    },
    querySelector(sel) {
      return sel === '.main-content' ? mainContent : null;
    },
    addEventListener(type, fn) {
      docListeners.push([type, fn]);
    },
    _listeners: docListeners,
  };

  let darkMatches = prefersDark;
  const mediaQueryList = {
    get matches() {
      return darkMatches;
    },
    addEventListener(type, fn) {
      if (!mediaListeners.has(type)) mediaListeners.set(type, []);
      mediaListeners.get(type).push(fn);
    },
  };

  const window = {
    matchMedia() {
      return mediaQueryList;
    },
    _emitMediaChange(matches) {
      darkMatches = matches;
      for (const fn of mediaListeners.get('change') ?? []) {
        fn({ matches });
      }
    },
  };

  return { document, window };
}

function runScript(filePath, context) {
  return new vm.Script(readFileSync(filePath, 'utf8'), { filename: filePath })
    .runInContext(vm.createContext(context));
}

function makeClock() {
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    fireAll() {
      for (const [id, { fn }] of [...timers.entries()]) {
        timers.delete(id);
        fn();
      }
    },
    get pending() {
      return timers.size;
    },
    get delays() {
      return [...timers.values()].map((t) => t.ms);
    },
  };
}

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
}

function makeThrowingStorage() {
  return {
    getItem() {
      throw new Error('SecurityError: storage disabled');
    },
    setItem() {
      throw new Error('SecurityError: storage disabled');
    },
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeDataEnv(fetchImpl, snapshot = DEFAULT_SNAPSHOT) {
  const initialIds = structuredClone(snapshot);
  const { document, window } = makeDom({ ids: initialIds });
  const clock = makeClock();
  const warnings = [];
  const context = {
    document,
    window,
    fetch: fetchImpl,
    AbortController,
    DOMException,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    console: {
      warn(...args) {
        warnings.push(args);
      },
      error() {},
      log() {},
    },
  };
  return { document, window, clock, warnings, context };
}

// --- data.js behavioural tests (#13) -----------------------------------

describe('data.js', () => {
  test('escapes HTML special characters to prevent XSS', async () => {
    const { document, context } = makeDataEnv(async () => ({
      ok: true,
      json: async () => ({
        projects: [
          { title: '<img src=x onerror=alert(1)>', description: 'a & b "q"' },
        ],
      }),
    }));

    runScript(DATA_JS, context);
    await flush();

    const html = document.getElementById('projects-list').innerHTML;
    assert.ok(html.includes('&lt;img'), 'expected escaped opening tag');
    assert.ok(html.includes('&amp;'), 'expected escaped ampersand');
    assert.ok(html.includes('&quot;q&quot;'), 'expected escaped quotes');
    assert.ok(!html.includes('<img src=x'), 'raw injected img tag must not appear');
  });

  test('renders all three sections including announcement dividers', async () => {
    const { document, context } = makeDataEnv(async () => ({
      ok: true,
      json: async () => ({
        projects: [{ title: 'Super Cool Project', description: 'Grid layout demo' }],
        announcements: [
          { title: 'Site Maintenance', description: 'Window at 02:00 UTC' },
          { title: 'Community Share Day', description: 'Bring your dashboards' },
        ],
        trending: [
          {
            avatar: 'assets/trending-pet-1.jpg',
            alt: 'Tegan avatar',
            handle: '@tegan',
            project: 'World Peace Builder',
          },
        ],
      }),
    }));

    runScript(DATA_JS, context);
    await flush();

    const projectsHtml = document.getElementById('projects-list').innerHTML;
    const announcementsHtml = document.getElementById('announcements-container').innerHTML;
    const trendingHtml = document.getElementById('trending-container').innerHTML;

    assert.ok(projectsHtml.includes('Super Cool Project'));
    assert.ok(announcementsHtml.includes('Site Maintenance'));
    assert.ok(announcementsHtml.includes('Community Share Day'));
    assert.ok(announcementsHtml.includes('h-divider'));
    assert.ok(trendingHtml.includes('@tegan'));
    assert.ok(trendingHtml.includes('World Peace Builder'));
  });

  test('sets Live pill, clears aria-busy, and hides notice on success', async () => {
    const { document, clock, context } = makeDataEnv(async () => ({
      ok: true,
      json: async () => ({
        projects: [{ title: 'Live Item', description: 'Fresh' }],
      }),
    }));

    runScript(DATA_JS, context);
    await flush();

    const status = document.getElementById('data-status');
    const notice = document.getElementById('data-notice');
    const main = document.querySelector('.main-content');

    assert.equal(status.textContent, 'Live');
    assert.equal(status.dataset.state, 'live');
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(main.getAttribute('aria-busy'), 'false');
    assert.equal(notice.hidden, true);
    assert.equal(clock.pending, 0);
  });

  test('falls back to Offline with snapshot intact on non-2xx status', async () => {
    const { document, context } = makeDataEnv(async () => ({
      ok: false,
      status: 500,
    }));

    const before = {
      projects: document.getElementById('projects-list').innerHTML,
      announcements: document.getElementById('announcements-container').innerHTML,
      trending: document.getElementById('trending-container').innerHTML,
    };

    runScript(DATA_JS, context);
    await flush();

    const status = document.getElementById('data-status');
    const notice = document.getElementById('data-notice');

    assert.equal(document.getElementById('projects-list').innerHTML, before.projects);
    assert.equal(document.getElementById('announcements-container').innerHTML, before.announcements);
    assert.equal(document.getElementById('trending-container').innerHTML, before.trending);
    assert.equal(status.textContent, 'Offline');
    assert.equal(status.dataset.state, 'error');
    assert.equal(notice.hidden, false);
    assert.match(notice.textContent, /snapshot/i);
  });

  test('sets Offline notice when fetched payload has no recognisable sections', async () => {
    const { document, context } = makeDataEnv(async () => ({
      ok: true,
      json: async () => ({}),
    }));

    runScript(DATA_JS, context);
    await flush();

    const status = document.getElementById('data-status');
    const notice = document.getElementById('data-notice');

    assert.equal(status.textContent, 'Offline');
    assert.equal(status.dataset.state, 'error');
    assert.equal(notice.hidden, false);
    assert.match(notice.textContent, /no recognisable sections/i);
  });

  test('aborts fetch via manual timeout clock and falls back to Offline', async () => {
    const fetchMock = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });

    const { document, clock, context } = makeDataEnv(fetchMock);
    const before = {
      projects: document.getElementById('projects-list').innerHTML,
      announcements: document.getElementById('announcements-container').innerHTML,
      trending: document.getElementById('trending-container').innerHTML,
    };

    runScript(DATA_JS, context);

    assert.equal(document.getElementById('data-status').textContent, 'Syncing…');
    assert.equal(document.querySelector('.main-content').getAttribute('aria-busy'), 'true');
    assert.deepEqual(clock.delays, [4000]);

    clock.fireAll();
    await flush();

    const status = document.getElementById('data-status');
    const notice = document.getElementById('data-notice');

    assert.equal(status.textContent, 'Offline');
    assert.equal(status.dataset.state, 'error');
    assert.equal(document.querySelector('.main-content').getAttribute('aria-busy'), 'false');
    assert.equal(notice.hidden, false);
    assert.match(notice.textContent, /snapshot/i);
    assert.equal(document.getElementById('projects-list').innerHTML, before.projects);
    assert.equal(document.getElementById('announcements-container').innerHTML, before.announcements);
    assert.equal(document.getElementById('trending-container').innerHTML, before.trending);
  });

  test('preserves pre-run snapshot innerHTML across all failure cases', async () => {
    const failureCases = [
      ['network error', async () => { throw new TypeError('Failed to fetch'); }],
      ['HTTP 503', async () => ({ ok: false, status: 503 })],
      ['invalid JSON', async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token'); } })],
      ['empty object', async () => ({ ok: true, json: async () => ({}) })],
    ];

    for (const [label, fetchImpl] of failureCases) {
      const { document, context } = makeDataEnv(fetchImpl);
      const preRun = {
        'projects-list': document.getElementById('projects-list').innerHTML,
        'announcements-container': document.getElementById('announcements-container').innerHTML,
        'trending-container': document.getElementById('trending-container').innerHTML,
      };

      runScript(DATA_JS, context);
      await flush();

      for (const [id, expected] of Object.entries(preRun)) {
        assert.equal(
          document.getElementById(id).innerHTML,
          expected,
          `${label} should not mutate #${id}`,
        );
      }
    }
  });
});

// --- theme.js behavioural tests (#12, #13) -----------------------------

describe('theme.js', () => {
  test('applies saved dark theme and updates toggle attributes', () => {
    const { document, window } = makeDom({ prefersDark: false });
    const localStorage = makeStorage({ 'dashboard-theme': 'dark' });

    runScript(THEME_JS, { document, window, localStorage });

    const btn = document.getElementById('theme-toggle');
    assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.equal(btn.getAttribute('aria-label'), 'Switch to light theme');
    assert.equal(btn.querySelector('[data-icon="sun"]').hidden, false);
    assert.equal(btn.querySelector('[data-icon="moon"]').hidden, true);
  });

  test('applies saved light theme and updates toggle attributes', () => {
    const { document, window } = makeDom({ prefersDark: true });
    const localStorage = makeStorage({ 'dashboard-theme': 'light' });

    runScript(THEME_JS, { document, window, localStorage });

    const btn = document.getElementById('theme-toggle');
    assert.equal(document.documentElement.getAttribute('data-theme'), 'light');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('aria-label'), 'Switch to dark theme');
    assert.equal(btn.querySelector('[data-icon="sun"]').hidden, true);
    assert.equal(btn.querySelector('[data-icon="moon"]').hidden, false);
  });

  test('falls back to OS dark preference on unknown saved value', () => {
    const { document, window } = makeDom({ prefersDark: true });
    const localStorage = makeStorage({ 'dashboard-theme': 'banana' });

    runScript(THEME_JS, { document, window, localStorage });

    assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');
    assert.equal(document.getElementById('theme-toggle').getAttribute('aria-pressed'), 'true');
  });

  test('defaults to light when nothing is saved and OS prefers light', () => {
    const { document, window } = makeDom({ prefersDark: false });
    const localStorage = makeStorage();

    runScript(THEME_JS, { document, window, localStorage });

    assert.equal(document.documentElement.getAttribute('data-theme'), 'light');
    assert.equal(document.getElementById('theme-toggle').getAttribute('aria-pressed'), 'false');
  });

  test('click toggles theme from dark to light and persists to storage', () => {
    const { document, window } = makeDom({ prefersDark: false });
    const localStorage = makeStorage({ 'dashboard-theme': 'dark' });

    runScript(THEME_JS, { document, window, localStorage });
    const btn = document.getElementById('theme-toggle');
    btn.dispatch('click');

    assert.equal(document.documentElement.getAttribute('data-theme'), 'light');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('aria-label'), 'Switch to dark theme');
    assert.equal(localStorage.getItem('dashboard-theme'), 'light');
  });

  test('handles throwing localStorage without crashing and still toggles (#12)', () => {
    const { document, window } = makeDom({ prefersDark: true });
    const localStorage = makeThrowingStorage();

    assert.doesNotThrow(() => {
      runScript(THEME_JS, { document, window, localStorage });
    });

    assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');

    const btn = document.getElementById('theme-toggle');
    assert.doesNotThrow(() => {
      btn.dispatch('click');
    });

    assert.equal(document.documentElement.getAttribute('data-theme'), 'light');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  });

  test('follows OS matchMedia changes when unsaved and guards throwing storage (#12)', () => {
    // Working storage: follows OS changes only until a preference is saved.
    const working = makeDom({ prefersDark: false });
    const store = makeStorage();
    runScript(THEME_JS, { document: working.document, window: working.window, localStorage: store });

    assert.equal(working.document.documentElement.getAttribute('data-theme'), 'light');
    working.window._emitMediaChange(true);
    assert.equal(working.document.documentElement.getAttribute('data-theme'), 'dark');

    store.setItem('dashboard-theme', 'dark');
    working.window._emitMediaChange(false);
    assert.equal(working.document.documentElement.getAttribute('data-theme'), 'dark');

    // Throwing storage: matchMedia change handler must not throw (#12).
    const throwing = makeDom({ prefersDark: false });
    runScript(THEME_JS, {
      document: throwing.document,
      window: throwing.window,
      localStorage: makeThrowingStorage(),
    });
    assert.doesNotThrow(() => {
      throwing.window._emitMediaChange(true);
    });
    assert.equal(throwing.document.documentElement.getAttribute('data-theme'), 'dark');
  });
});
