import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('bare browser artifact registers the localized session composer dock', async () => {
  let descriptor;
  runInNewContext(await read('./client.js'), {
    window: { __ModuleLoader__: { load(value) { descriptor = value; } } },
  });
  assert.equal(descriptor.id, '@local/dsh-local-lite');
  const imports = [];
  const plugin = descriptor.factory((name) => {
    imports.push(name);
    return Object.freeze({}); // No views, hooks, or DOM are executed in this test.
  });
  assert.deepEqual(imports, ['react']);
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'remote']);

  let locale;
  let entry;
  const disposeLocale = () => {};
  const disposeEntry = () => {};
  plugin.apply({
    effect(activate) { assert.equal(activate(), disposeLocale); },
    locale: {
      register(ns, dictionaries) {
        locale = { ns, dictionaries };
        return disposeLocale;
      },
    },
    slots: {
      inject(owner, register) {
        assert.equal(owner, 'conversation.composer.dock');
        assert.equal(register(), disposeEntry);
      },
      register(options, component) {
        entry = options;
        assert.equal(typeof component, 'function');
        return disposeEntry;
      },
    },
  });
  assert.equal(entry.name, 'conversation.composer.dock');
  assert.equal(entry.id, 'local-lite-write');
  assert.equal(entry.locale, locale.ns);
  assert.deepEqual(Object.keys(locale.dictionaries.en), Object.keys(locale.dictionaries.zh));
  for (const key of ['label', 'readonly', 'enabled', 'checking', 'busy', 'sandbox', 'unavailable', 'denied', 'reopen']) {
    for (const dictionary of Object.values(locale.dictionaries)) assert.ok(dictionary[key]);
  }
});

test('bundle inventory has English and Chinese metadata', async () => {
  for (const language of ['en', 'zh']) {
    const { meta } = JSON.parse(await read(`./locale/${language}.json`));
    assert.ok(meta.title?.trim());
    assert.ok(meta.description?.trim());
  }
});
