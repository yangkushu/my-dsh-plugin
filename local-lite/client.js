window.__ModuleLoader__.load({
  id: '@local/dsh-local-lite',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The left toolbar renders in both blank (hero) and regular composers.
    const toolbar = 'conversation.input.left';
    const namespace = 'localLite.write';
    // The package locale exports are inventory metadata. The bare Client factory
    // registers its UI dictionary with the Client locale service instead.
    const dictionaries = {
      en: {
        label: 'Allow file writes',
        readonly: 'Files read-only',
        enabled: 'Files writable',
        checking: 'Checking writes…',
        busy: 'Changes are unavailable while the session is busy.',
        sandbox: 'The file sandbox is read-only.',
        unavailable: 'Write status unavailable.',
        denied: 'This connection cannot manage write access.',
        blocked: 'Writes unavailable',
        reopen: 'Recheck writes',
        reopenHint: 'Reopen in read-only mode.'
      },
      zh: {
        label: '允许写入文件',
        readonly: '文件只读',
        enabled: '文件可写',
        checking: '检查写入状态…',
        busy: '会话忙碌时无法切换。',
        sandbox: '当前文件沙箱为只读。',
        unavailable: '无法确认写入状态。',
        denied: '当前连接不能管理写入权限。',
        blocked: '写入不可用',
        reopen: '重查写入状态',
        reopenHint: '以只读模式重新打开。'
      },
    };
    const css = `
      .dsh-local-lite-write { display: inline-flex; min-width: 0; }
      .dsh-local-lite-write__control {
        display: inline-flex; align-items: center; gap: 5px;
        min-width: 0; height: 28px; padding: 0 6px;
        border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent;
        color: var(--dsw-alias-label-secondary); font: inherit;
        font-size: 13px; line-height: 20px; font-weight: 500; cursor: pointer;
      }
      @media (hover: hover) {
        button.dsh-local-lite-write__control:hover:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .dsh-local-lite-write__control:focus-visible {
        outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 1px;
      }
      .dsh-local-lite-write__control:disabled, .dsh-local-lite-write__control--blocked {
        cursor: default; color: var(--dsw-alias-label-dimmed);
      }
      .dsh-local-lite-write__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dsh-local-lite-write__track {
        display: inline-flex; align-items: center; flex: none;
        box-sizing: border-box; width: 22px; height: 12px; padding: 1px;
        border: 1px solid currentColor; border-radius: 999px;
      }
      .dsh-local-lite-write__track::before {
        content: ''; width: 8px; height: 8px; border-radius: 50%; background: currentColor;
      }
      [aria-checked='true'] > .dsh-local-lite-write__track {
        justify-content: flex-end; color: var(--dsw-alias-state-business-primary, currentColor);
      }
      .dsh-local-lite-write__hint {
        position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
      }
    `;
    const prefix = 'dsh-local-lite-write';
    const controlClass = `${prefix}__control`;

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
      const retry = !status && !pending;
      const disabled = busy || pending || sandboxDenied;
      const mode = status ? t(enabled ? 'enabled' : 'readonly') : null;
      const label = mode ?? t(pending ? 'checking' : 'reopen');
      const note = pending ? t('checking') : retry ? `${t('unavailable')} ${t('reopenHint')}`
        : sandboxDenied ? t('sandbox') : busy ? t('busy') : null;
      const detail = [note, error].filter(Boolean).join(' · ');
      return h('span', { className: prefix, title: detail || t('label') },
        h('button', {
          type: 'button', disabled, className: controlClass,
          ...(status ? { role: 'switch', 'aria-label': t('label'), 'aria-checked': enabled } : {}),
          'aria-describedby': detail ? statusId : undefined,
          onClick: () => {
            if (disabled) return;
            if (retry) {
              setState(initial);
              reopen();
            } else {
              view.current?.toggle();
            }
          },
        },
        status ? h('span', { className: `${prefix}__track`, 'aria-hidden': true }) : null,
        h('span', { className: `${prefix}__label` }, label)),
        h('span', { className: `${prefix}__hint`, id: statusId, role: 'status' }, detail),
      );
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      apply(ctx) {
        // The framework may inject a `t` seat; otherwise bind the dictionary
        // ourselves so the row still renders if the seat is absent.
        let translate;
        try {
          translate = ctx.locale.bind(namespace);
        } catch {
          translate = (key) => dictionaries.zh[key] ?? dictionaries.en[key] ?? key;
        }

        function LocalLiteToolbar({ sessionId, useProjection, useSession, useSessionStatus, useInput, useAccess, t }) {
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
          if (allowed !== true) return h('span', {
            className: `${controlClass} ${controlClass}--blocked`, title: text('denied'), role: 'status',
          }, text('blocked'), h('span', { className: `${prefix}__hint` }, ` ${text('denied')}`));
          return h(WriteControl, {
            key: sessionId, ctx, sessionId, t: text,
            busy: running || statusBusy || inputBusy,
          });
        }

        ctx.effect(() => ctx.locale.register(namespace, dictionaries), 'local-lite: write controls locale');
        ctx.effect(() => {
          const style = document.createElement('style');
          style.textContent = css;
          document.head.append(style);
          return () => style.remove();
        }, 'local-lite: write controls styles');
        ctx.slots.inject(toolbar, () => ctx.slots.register({
          name: toolbar, id: 'local-lite-write', locale: namespace, order: 5,
        }, LocalLiteToolbar));
      },
    };
  },
});
