import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml, YamlError } from '../yaml.js';

test('parseYaml reads block maps, lists, scalars, block text and flow collections, and drops comments', () => {
  const doc = parseYaml([
    'openapi: 3.0.3   # a comment',
    'info:',
    '  title: "Shop API"',
    "  version: '1.2'",
    'paths:',
    '  /cart:',
    '    get: { summary: Cart }',
    '  /items/{id}:',
    '    delete:',
    '      tags: [items, admin]',
    'notes: |',
    '  line one',
    '  line two',
    'list:',
    '- 1',
    '- two',
    '- ~',
    '- true'
  ].join('\n')) as Record<string, any>;
  assert.equal(doc.openapi, '3.0.3');
  assert.equal(doc.info.title, 'Shop API');
  assert.equal(doc.info.version, '1.2', 'quoted numbers stay text');
  assert.deepEqual(doc.paths['/cart'].get, { summary: 'Cart' });
  assert.deepEqual(doc.paths['/items/{id}'].delete.tags, ['items', 'admin']);
  assert.equal(doc.notes, 'line one\nline two\n');
  assert.deepEqual(doc.list, [1, 'two', null, true]);
  assert.equal(parseYaml('# nothing\n'), null);
});

test('parseYaml refuses anchors and aliases instead of guessing', () => {
  assert.throws(() => parseYaml('a: &x 1\nb: *x\n'), (e: unknown) => e instanceof YamlError && /anchors/.test((e as Error).message));
});
