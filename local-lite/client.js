window.__ModuleLoader__.load({
  id: '@local/dsh-local-lite',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const dock = 'conversation.composer.dock';
    const namespace = 'localLite.write';
    // The package locale exports are inventory metadata. The bare Client factory
    // registers its UI dictionary with the Client locale service instead.
    const dictionaries = {
      en: {
        label: 'Allow file writes',
        readonly: 'Read-only',
        enabled: 'Write enabled',
        checking: 'Checking write access…',
        busy: 'Changes are unavailable while the session is busy.',
        sandbox: 'The file sandbox is read-only.',
        unavailable: 'Write status unavailable.',
        denied: 'This connection cannot manage write access.',
        reopen: 'Reopen read-only',
      },
      zh: {
        label: '允许写入文件',
        readonly: '只读',
        enabled: '已允许写入',
        checking: '正在检查写入权限…',
        busy: '会话忙碌时无法切换。',
        sandbox: '当前文件沙箱为只读。',
        unavailable: '无法确认写入状态。',
        denied: '当前连接不能管理写入权限。',
        reopen: '以只读模式重新打开',
      },
    };
    const row = {
      display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px',
      color: 'var(--dsw-alias-label-secondary)', fontSize: '12px',
    };
    const button = {
      font: 'inherit', color: 'inherit', background: 'transparent',
      border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '12px',
      minHeight: '24px', padding: '2px 8px',
    };

    // This id is a lifetime/correlation key, not an authentication credential.
    function newViewId() {
      return Array.from(crypto.getRandomValues(new Uint8Array(16)),
        (n) => n.toString(16).padStart(2, '0')).join('');
    }

    async function request(ctx, sessionId, action, viewId, signal) {
      const response = await ctx.remote.commands.execute(
        sessionId, `/local-lite-write ${action} ${viewId}`, [], signal,
      );
      if (response?.ok === false) return { error: response.error?.message };
      const result = response?.value?.result;
      if (result?.kind === 'error') return { error: result.text };
      if (response?.ok === true && result?.kind === 'success' && typeof result.text === 'string') {
        try {
          const status = JSON.parse(result.text);
          if (status?.viewId === viewId && typeof status.enabled === 'boolean'
              && (status.writable === undefined || typeof status.writable === 'boolean')) {
            return { status };
          }
        } catch {
          // An unrecognized response cannot confirm a write grant or a reset.
        }
      }
      return {};
    }

    function createView(ctx, sessionId, publish) {
      const id = newViewId();
      let active = true;
      let pending;
      let status;
      let opening = true;
      const run = async (action) => {
        if (!active || pending || (action !== 'open' && opening)) return;
        const controller = new AbortController();
        pending = controller;
        publish({ status, pending: true });
        let reply;
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
          reply = await request(ctx, sessionId, action, id, signal);
        } catch (error) {
          reply = { error: error?.message };
        }
        if (!active) return;
        pending = undefined;
        if (reply.status) opening = false;
        status = reply.status;
        publish({ status, error: reply.error, pending: false });
      };
      return {
        open: () => run('open'),
        refresh: () => run('status'),
        toggle() {
          if (status && (status.enabled || status.writable !== false)) {
            void run(status.enabled ? 'off' : 'on');
          }
        },
        close() {
          if (!active) return;
          active = false;
          pending?.abort();
          // Best effort during page/slot teardown; a delayed Close is scoped to
          // this id. A new view always opens read-only on the Host.
          void request(ctx, sessionId, 'close', id, AbortSignal.timeout(5000)).catch(() => {});
        },
      };
    }

    const initial = { pending: true };
    function WriteControl({ ctx, sessionId, t, busy }) {
      const [state, setState] = React.useState(initial);
      const [attempt, reopen] = React.useReducer((n) => n + 1, 0);
      const view = React.useRef(null);
      const statusId = React.useId();

      React.useEffect(() => {
        const begin = () => {
          if (view.current) return;
          const current = createView(ctx, sessionId, setState);
          view.current = current;
          void current.open();
        };
        const end = () => {
          view.current?.close();
          view.current = null;
        };
        const hide = () => {
          end();
          setState(initial);
        };
        const refresh = () => { void view.current?.refresh(); };
        begin();
        // Status is re-read only after a reconnect (the Host may have
        // restarted and reset to read-only). Focus changes would otherwise
        // append a command row to the Session for every window switch.
        window.addEventListener('pagehide', hide);
        window.addEventListener('pageshow', begin); // Also reopens after a bfcache restore.
        const disposeReset = ctx.on('connection/reset', refresh);
        return () => {
          disposeReset();
          window.removeEventListener('pagehide', hide);
          window.removeEventListener('pageshow', begin);
          end();
        };
      }, [ctx, sessionId, attempt]);

      const { status, pending, error } = state;
      const enabled = status?.enabled;
      const sandboxDenied = !enabled && status?.writable === false;
      const disabled = busy || pending || !status || sandboxDenied;
      const mode = enabled === true ? t('enabled') : enabled === false ? t('readonly') : null;
      const note = pending ? t('checking') : !status ? t('unavailable')
        : busy ? t('busy') : sandboxDenied ? t('sandbox') : null;
      return h('div', { style: row },
        h('button', {
          type: 'button', disabled, style: button,
          ...(status ? { role: 'switch', 'aria-checked': enabled } : {}),
          'aria-describedby': statusId,
          onClick: () => {
            if (!disabled) view.current?.toggle();
          },
        }, t('label')),
        h('span', { id: statusId, role: 'status' }, [mode, note, error].filter(Boolean).join(' · ')),
        !status && !pending ? h('button', {
          type: 'button', style: button,
          onClick: () => { setState(initial); reopen(); },
        }, t('reopen')) : null,
      );
    }

    return {
      inject: ['slots', 'locale', 'remote'],
      apply(ctx) {
        // The framework may inject a `t` seat; otherwise bind the dictionary
        // ourselves so the row still renders if the seat is absent.
        let translate;
        try {
          translate = ctx.locale.bind(namespace);
        } catch {
          translate = (key) => dictionaries.zh[key] ?? dictionaries.en[key] ?? key;
        }

        function LocalLiteDock({ sessionId, useProjection, useSession, useSessionStatus, useInput, useAccess, t }) {
          const text = typeof t === 'function' ? t : translate;
          const preset = useProjection('agentPreset');
          const running = useSession((s) => s?.running === true || s?.awaitingFirstTurn === true);
          const removed = useSession((s) => s?.removed === true);
          const statusBusy = useSessionStatus((s) => {
            const status = s.get(sessionId);
            return status?.running === true || status?.pendingInteraction != null;
          });
          const inputBusy = useInput((s) => s?.phase === 'adjudicating'
            || s?.phase === 'submitting' || s?.phase === 'sending');
          const allowed = useAccess('commands/execute');
          if (preset !== 'local-lite' || !sessionId || removed) return null;
          if (allowed !== true) return h('div', { style: row, role: 'status' }, text('denied'));
          return h(WriteControl, {
            key: sessionId, ctx, sessionId, t: text,
            busy: running || statusBusy || inputBusy,
          });
        }

        ctx.effect(() => ctx.locale.register(namespace, dictionaries), 'local-lite: write controls locale');
        ctx.slots.inject(dock, () => ctx.slots.register({
          name: dock, id: 'local-lite-write', locale: namespace, order: 5,
        }, LocalLiteDock));
      },
    };
  },
});
