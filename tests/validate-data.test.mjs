/**
 * validate-data.test.mjs — zero-dependency unit tests for `validateDataJson`
 * in `validate.js` (#20).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DATA_SECTION_IDS,
  extractElementIds,
  validateDataJson,
} from '../validate.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function makeValidData() {
  return {
    projects: [
      { title: 'Billing Portal', description: 'Self-serve card and invoice management.' },
    ],
    announcements: [
      { title: 'Maintenance', description: 'Sunday 02:00 UTC maintenance window.' },
    ],
    trending: [
      {
        handle: '@michael',
        project: 'Super Cool Project',
        avatar: 'assets/avatar.webp',
        alt: "Michael Scott's avatar",
      },
    ],
  };
}

const ALL_IDS = new Set(DATA_SECTION_IDS);
const alwaysExists = () => true;

describe('validateDataJson (#20)', () => {
  test('committed data.json and index.html pass validation', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const parsed = JSON.parse(readFileSync(join(ROOT, 'data.json'), 'utf8'));
    const rootPrefix = ROOT.endsWith(sep) ? ROOT : `${ROOT}${sep}`;

    const problems = validateDataJson(parsed, extractElementIds(html), {
      fileExists: (relPath) => {
        const candidate = resolve(join(ROOT, relPath.split('#')[0]));
        return candidate.startsWith(rootPrefix) && existsSync(candidate);
      },
    });

    assert.deepEqual(problems, []);
  });

  test('fails when a projects item is missing title', () => {
    const data = makeValidData();
    delete data.projects[0].title;

    const problems = validateDataJson(data, ALL_IDS, { fileExists: alwaysExists });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /projects\[0\]\.title/);
  });

  test('fails when an announcements item has an empty description', () => {
    const data = makeValidData();
    data.announcements[0].description = '   ';

    const problems = validateDataJson(data, ALL_IDS, { fileExists: alwaysExists });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /announcements\[0\]\.description/);
  });

  test('fails when a trending item references a missing avatar file', () => {
    const data = makeValidData();
    data.trending[0].avatar = 'assets/does-not-exist.png';

    const problems = validateDataJson(data, ALL_IDS, {
      fileExists: (p) => p === 'assets/avatar.webp',
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /trending\[0\]\.avatar.*does not exist/i);
  });

  test('fails when a trending item uses a hotlinked http(s) or data: avatar', () => {
    for (const badAvatar of [
      'https://example.com/avatar.png',
      'http://example.com/avatar.png',
      '//cdn.example.com/avatar.png',
      'data:image/png;base64,iVBORw0KGgo=',
    ]) {
      const data = makeValidData();
      data.trending[0].avatar = badAvatar;

      let checkedDisk = false;
      const problems = validateDataJson(data, ALL_IDS, {
        fileExists: () => {
          checkedDisk = true;
          return true;
        },
      });
      assert.equal(problems.length, 1, `expected failure for ${badAvatar}`);
      assert.match(problems[0], /hotlinked or data URL/i);
      assert.equal(checkedDisk, false, `should reject ${badAvatar} before checking disk`);
    }
  });

  test('fails when trending is not an array', () => {
    const data = makeValidData();
    data.trending = { handle: '@michael' };

    const problems = validateDataJson(data, ALL_IDS, { fileExists: alwaysExists });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /"trending".*non-empty array/i);
  });

  test('fails when an array contains a non-object item', () => {
    const data = makeValidData();
    data.projects.push(null);
    data.announcements.push('just a string');
    data.trending.push(['not', 'an', 'object']);

    const problems = validateDataJson(data, ALL_IDS, { fileExists: alwaysExists });
    assert.equal(problems.length, 3);
    assert.match(problems[0], /projects\[1\].*plain object/i);
    assert.match(problems[1], /announcements\[1\].*plain object/i);
    assert.match(problems[2], /trending\[1\].*plain object/i);
  });

  test('fails when required section container ids are missing from markup', () => {
    const data = makeValidData();
    const partialIds = ['projects-list'];

    const problems = validateDataJson(data, partialIds, { fileExists: alwaysExists });
    assert.equal(problems.length, 2);
    assert.match(problems.join('\n'), /#announcements-container/);
    assert.match(problems.join('\n'), /#trending-container/);
  });

  test('fails when root payload is not a plain object or required trending fields are missing', () => {
    assert.match(
      validateDataJson(null, ALL_IDS, { fileExists: alwaysExists }).join('\n'),
      /plain JSON object/i,
    );
    assert.match(
      validateDataJson([], ALL_IDS, { fileExists: alwaysExists }).join('\n'),
      /plain JSON object/i,
    );

    const data = makeValidData();
    data.trending[0] = { handle: '', project: 42, avatar: '', alt: null };
    const problems = validateDataJson(data, ALL_IDS, { fileExists: alwaysExists });
    assert.equal(problems.length, 4);
    assert.match(problems.join('\n'), /trending\[0\]\.handle/);
    assert.match(problems.join('\n'), /trending\[0\]\.project/);
    assert.match(problems.join('\n'), /trending\[0\]\.alt/);
    assert.match(problems.join('\n'), /trending\[0\]\.avatar/);
  });
});
