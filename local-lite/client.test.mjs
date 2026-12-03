import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const leftToolbar = 'conversation.input.left';

async function loadClient(state) {
  let descriptor;
  const styles = new Set();
  runInNewContext(await read('./client.js'), {
    window: { __ModuleLoader__: { load(value) { descriptor = value; } } },
    document: {
      createElement(tag) {
        assert.equal(tag, 'style');
        return { remove() { styles.delete(this); } };
      },
      head: { append: (style) => styles.add(style) },
    },
  });
  assert.equal(descriptor.id, '@local/dsh-local-lite');
  const imports = [];
  const plugin = descriptor.factory((name) => {
    imports.push(name);
    return {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: (initial) => [state ?? initial, () => {}],
      useReducer: () => [0, () => {}],
      useRef: (current) => ({ current }),
      useId: () => 'status',
      useEffect() {}, // Check the visual state without sending commands.
    };
  });
  assert.deepEqual(imports, ['react']);
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'remote', 'remote.commands']);

  let locale;
  const entries = new Map();
  const disposeLocale = () => {};
  const disposeEntry = () => {};
  const disposers = [];
  const ctx = {
    effect(activate) { disposers.push(activate()); },
    locale: {
      register(ns, dictionaries) {
        locale = { ns, dictionaries };
        return disposeLocale;
      },
    },
    slots: {
      inject(owner, register) {
        assert.equal(owner, leftToolbar);
        assert.equal(register(), disposeEntry);
      },
      register(options, component) {
        entries.set(options.name, { options, component });
        return disposeEntry;
      },
    },
  };
  plugin.apply(ctx);
  assert.ok(disposers.includes(disposeLocale));
  return { entries, locale, styles, dispose: () => { for (const cleanup of disposers) cleanup(); } };
}

test('browser artifact registers a single toolbar item and removes its styles on unload', async () => {
  const { entries, locale, styles, dispose } = await loadClient();
  assert.equal(entries.size, 1);
  const { options, component } = entries.get(leftToolbar);
  assert.equal(typeof component, 'function');
  assert.equal(options.id, 'local-lite-write');
  assert.equal(options.locale, locale.ns);
  assert.deepEqual(Object.keys(locale.dictionaries.en), Object.keys(locale.dictionaries.zh));
  for (const key of ['label', 'readonly', 'enabled', 'checking', 'busy', 'sandbox', 'unavailable', 'denied', 'blocked', 'reopen', 'reopenHint']) {
    for (const dictionary of Object.values(locale.dictionaries)) assert.ok(dictionary[key]);
  }
  assert.equal(styles.size, 1);
  assert.match([...styles][0].textContent, /:focus-visible/);
  dispose();
  assert.equal(styles.size, 0);
});

test('left toolbar renders the write control before the first turn once the preset is applied', async () => {
  const { entries, locale } = await loadClient();
  const { component: Toolbar } = entries.get(leftToolbar);
  let preset = 'default';
  let allowed = true;
  const props = {
    sessionId: 'blank-session',
    useProjection(key) { assert.equal(key, 'agentPreset'); return preset; },
    useSession: (select) => select({ blank: true, running: false }),
    useSessionStatus: (select) => select(new Map()),
    useInput: (select) => select({ phase: 'idle' }),
    useAccess(action) { assert.equal(action, 'commands/execute'); return allowed; },
    t: (key) => locale.dictionaries.zh[key],
  };
  assert.equal(Toolbar(props), null);
  preset = 'local-lite';
  const node = Toolbar(props);
  assert.equal(typeof node.type, 'function');
  assert.equal(node.props.sessionId, props.sessionId);
  assert.equal(node.props.busy, false);
  assert.equal(Toolbar({ ...props, sessionId: undefined }), null);
  allowed = false;
  assert.equal(Toolbar(props).children[0], locale.dictionaries.zh.blocked);
});

test('compact button displays the confirmed mode and does not represent an unknown state as off', async () => {
  for (const [state, label, busy, disabled] of [
    [{ status: { enabled: false } }, '文件只读', false, false],
    [{ status: { enabled: true } }, '文件可写', false, false],
    [{ status: { enabled: true } }, '文件可写', true, true],
    [{ status: { enabled: false, writable: false } }, '文件只读', false, true],
    [{ pending: true }, '检查写入状态…', false, true],
    [{ error: 'unknown view' }, '重查写入状态', false, false],
  ]) {
    const { entries, locale } = await loadClient(state);
    const { component: Toolbar } = entries.get(leftToolbar);
    const t = (key) => locale.dictionaries.zh[key];
    const node = Toolbar({
      sessionId: 'session', useProjection: () => 'local-lite',
      useSession: (select) => select({ running: busy }),
      useSessionStatus: () => false, useInput: () => false, useAccess: () => true, t,
    });
    const [button] = node.type(node.props).children;
    assert.equal(button.type, 'button');
    assert.equal(button.props.disabled, disabled);
    assert.equal(button.props.role, state.status ? 'switch' : undefined);
    assert.equal(button.props['aria-checked'], state.status?.enabled);
    assert.equal(button.children[1].children[0], label);
  }
});

test('bundle inventory has English and Chinese metadata', async () => {
  for (const language of ['en', 'zh']) {
    const { meta } = JSON.parse(await read(`./locale/${language}.json`));
    assert.ok(meta.title?.trim());
    assert.ok(meta.description?.trim());
  }
});
