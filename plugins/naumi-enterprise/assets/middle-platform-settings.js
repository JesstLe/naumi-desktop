const errors = {
  MIDDLE_PLATFORM_ORIGIN_INVALID: '请填写有效的 HTTPS 中台地址。',
  MIDDLE_PLATFORM_PAT_INVALID: '请填写中台签发的个人访问令牌。',
  MIDDLE_PLATFORM_PAT_UNAUTHORIZED: '授权无效或已过期，请重新登录。',
  MIDDLE_PLATFORM_TICKET_INVALID: '免登票据已失效，请从中台重新唤起桌面端。',
  MIDDLE_PLATFORM_FORBIDDEN: '当前账号无权访问，请联系管理员。',
  MIDDLE_PLATFORM_VAULT_UNAVAILABLE: '系统安全存储不可用，未保存授权。',
  MIDDLE_PLATFORM_SKILL_CONFLICT: '技能文件冲突，请检查本地修改后再同步。',
  MIDDLE_PLATFORM_HTTP_503: '中台服务暂不可用，请稍后再试。',
  MIDDLE_PLATFORM_PROMPT_INVALID: '远程指令内容不能为空，且不能超过 4000 字符。',
  COLLABORATION_UNAVAILABLE: '当前未配置协作中心连接，请检查企业中台登录状态。',
  COLLABORATION_URL_INVALID: '协作中心页面地址无效。',
  COLLABORATION_PREFS_INVALID: '提醒设置参数无效。',
  COLLABORATION_REQUEST_FAILED: '协作中心操作未完成，请稍后重试。',
};

const COLLAB_MATCH_TEXT = {
  ding_user_id: '钉钉组织匹配',
  flower_name: '花名匹配',
  manual: '手动登录',
};

const COLLAB_SSE_TEXT = {
  connected: '已连接 · 实时接收桌面提醒',
  connecting: '正在连接实时提醒通道…',
  disconnected: '未连接',
};

function formatCollaborationStatus(collab) {
  if (!collab) return '未连接';
  if (collab.status === 'connected') {
    const name = collab.actor?.name || '已登录';
    const match = COLLAB_MATCH_TEXT[collab.matchedBy] || '自动免登';
    return collab.matchedBy === 'manual'
      ? `已连接 · ${name}（${match}）`
      : `已免登 · ${name}（${match}）`;
  }
  if (collab.status === 'exchanging') return '正在自动免登…';
  if (collab.status === 'manual_required') return collab.lastError || '需要手动登录协作账号';
  if (collab.status === 'disabled') return collab.lastError || '协作中心尚未开启自动免登';
  if (collab.status === 'error') return collab.lastError || '自动免登暂未成功，请重试或手动登录';
  return '待连接';
}

const REALTIME_STATUS_TEXT = {
  connected: '已连接 · 可接收远程指令',
  connecting: '正在连接中台实时通道…',
  reconnecting: '断线重连中…',
  unauthorized: '授权失效，请重新登录中台账号',
  disconnected: '未连接',
};

const TASK_STATUS_TEXT = {
  PENDING: '等待执行',
  DISPATCHED: '已下发',
  QUEUED: '排队中',
  CLAIMING: '正在认领',
  ACK_UNKNOWN: '认领待确认',
  REPORT_PENDING: '已执行，结果待同步',
  RUNNING: '执行中',
  COMPLETED: '已完成',
  FAILED: '执行失败',
  CANCELLED: '已取消',
  SKIPPED: '已由其他设备接管',
};

async function result(call) {
  const reply = await call;
  if (!reply?.ok) throw Error(reply?.error);
  return reply.data;
}

export function installPlatformUI(ctx, React) {
  const api = globalThis.naumiDesktop?.middlePlatform;
  const bgApi = globalThis.naumiDesktop?.background;
  const collabApi = globalThis.naumiDesktop?.collaboration;
  if (!api) return () => {};
  const h = React.createElement;
  const disposers = [];

  if (collabApi?.onOpen) {
    const offOpen = collabApi.onOpen(payload => {
      const url = typeof payload?.url === 'string' ? payload.url : '';
      if (!url) return;
      const openInSidebar = sr => {
        if (!sr) return false;
        const mounted = sr.mounted?.getSnapshot?.();
        if (payload?.preferTabId && payload?.preferSessionId && mounted === payload.preferSessionId) {
          ctx.layout?.selectPanel?.(null);
          sr.focus?.(payload.preferTabId);
          return true;
        }
        if (mounted) {
          ctx.layout?.selectPanel?.(null);
          sr.openTab?.('browser', { params: { url } });
          return true;
        }
        return false;
      };
      const sidebar = ctx.get?.('sidebarRight');
      if (openInSidebar(sidebar)) return;
      try {
        ctx.layout?.selectPanel?.(null);
        ctx.uiWorkspace?.startSession?.(undefined);
      } catch {}
      const sr = ctx.get?.('sidebarRight');
      if (sr?.mounted?.subscribe) {
        let done = false;
        let timer = null;
        let offMounted = null;
        const finish = () => {
          if (done) return;
          if (openInSidebar(sr)) {
            done = true;
            clearTimeout(timer);
            offMounted?.();
          }
        };
        offMounted = sr.mounted.subscribe(finish);
        timer = setTimeout(() => {
          done = true;
          offMounted?.();
        }, 5000);
        finish();
      }
    });
    if (typeof offOpen === 'function') disposers.push(offOpen);
  }

  function Platform() {
    const [state, setState] = React.useState(null);
    const [details, setDetails] = React.useState(null);
    const [identity, setIdentity] = React.useState(null);
    const [bgState, setBgState] = React.useState(null);
    const [realtime, setRealtime] = React.useState(null);
    const [collab, setCollab] = React.useState(null);
    const [devices, setDevices] = React.useState([]);
    const [remoteTasks, setRemoteTasks] = React.useState([]);
    const [busy, setBusy] = React.useState(true);
    const [error, setError] = React.useState('');
    const [ticket, setTicket] = React.useState(false);
    const [preview, setPreview] = React.useState(null);
    const origin = React.useRef(null);
    const secret = React.useRef(null);

    async function refresh() {
      const [current, idState, bg, rt, cl] = await Promise.all([
        result(api.state()),
        globalThis.naumiDesktop?.identityState?.().catch(() => null),
        bgApi?.state?.().catch(() => null),
        api.realtimeState ? result(api.realtimeState()).catch(() => null) : Promise.resolve(null),
        collabApi?.state ? result(collabApi.state()).catch(() => null) : Promise.resolve(null),
      ]);
      setState(current);
      setIdentity(idState);
      if (bg) setBgState(bg);
      if (rt) setRealtime(rt);
      if (cl) setCollab(cl);
      setDetails(null);
      if (!current.connected) {
        setTicket(await result(api.loginReady()));
        setDevices([]);
        setRemoteTasks([]);
        return;
      }
      const [user, models, manifest, onlineDevices, taskList] = await Promise.all([
        result(api.profile()),
        result(api.models()),
        result(api.tools()),
        api.devices ? result(api.devices()).catch(() => []) : Promise.resolve([]),
        api.remoteTasks ? result(api.remoteTasks({ limit: 10 })).catch(() => []) : Promise.resolve([]),
      ]);
      setDetails({ user, models, tools: manifest.tools.length });
      setDevices(Array.isArray(onlineDevices) ? onlineDevices : []);
      setRemoteTasks(Array.isArray(taskList) ? taskList : []);
    }

    async function run(action) {
      setBusy(true);
      setError('');
      try {
        await action();
      } catch (err) {
        setError(errors[err.message] || '无法获取中台信息，请检查地址和网络后重试。');
        setDetails(null);
        setState(await result(api.state()).catch(() => null));
      } finally {
        setBusy(false);
      }
    }

    React.useEffect(() => {
      void run(refresh);
      const offLink = api.onDeepLink?.(link => {
        if (link.action === 'open_workspace') setTicket(true);
      });
      const offRt = api.onRealtimeState?.(next => {
        if (next) setRealtime(next);
      });
      const offCollab = collabApi?.onState?.(next => {
        if (next) setCollab(next);
      });
      return () => {
        offLink?.();
        offRt?.();
        offCollab?.();
      };
    }, []);

    const button = (label, action, primary = false) => h('button', {
      type: 'button', disabled: busy, className: primary ? 'nb3d-primary' : '', onClick: () => run(action),
    }, label);
    const row = (label, value, key = label) => h('div', { key }, h('dt', null, label),
      h('dd', { style: { overflowWrap: 'anywhere' } }, value ?? '未提供'));
    const input = (label, ref, type, placeholder) => h('label', { style: { display: 'grid', gap: 6 } }, label,
      h('input', { ref, type, placeholder, disabled: busy, autoComplete: 'off', spellCheck: false,
        style: { width: '100%', padding: 10, border: '1px solid #dce2ec', borderRadius: 8 } }));
    const toggle = (label, desc, checked, onChange) => h('label', {
      style: { display: 'flex', alignItems: 'flex-start', gap: 10, cursor: busy ? 'default' : 'pointer', padding: '6px 0' },
    },
    h('input', {
      type: 'checkbox',
      checked: Boolean(checked),
      disabled: busy,
      onChange: ev => run(() => onChange(Boolean(ev.target.checked))),
      style: { marginTop: 3 },
    }),
    h('span', { style: { display: 'grid', gap: 2 } },
      h('strong', { style: { fontWeight: 500 } }, label),
      h('span', { style: { fontSize: 12, opacity: 0.72 } }, desc)));

    const user = details?.user;
    const isMiddlePlatformAuth = identity?.user?.authMode === 'middle-platform';
    const rtStatus = realtime?.status || 'disconnected';
    const mergedTasks = (() => {
      const map = new Map();
      for (const item of remoteTasks) if (item?.taskId) map.set(item.taskId, item);
      for (const item of (realtime?.recentTasks || [])) {
        if (item?.taskId) map.set(item.taskId, { ...(map.get(item.taskId) || {}), ...item });
      }
      return Array.from(map.values()).slice(0, 10);
    })();

    return h('section', { className: 'nb3d', 'aria-label': '企业中台' },
      h('header', null,
        h('h2', null, '企业中台'),
        h('div', { style: { display: 'flex', gap: 8 } },
          api.openPortal && button('打开中台工作台', async () => { await result(api.openPortal()); }),
          button('刷新', refresh))),
      error && h('p', { role: 'alert' }, error),
      busy && h('p', { role: 'status' }, '正在连接…'),
      state && !state.connected && !preview && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main', style: { display: 'grid' } },
          input('中台地址', origin, 'url', 'https://zt.naumi.top'),
          input('个人访问令牌', secret, 'password', 'naumi-pat-…'),
          h('span', null, '也可以从企业中台唤起桌面端，填写中台地址后核对免登账号。')),
        h('footer', null,
          ticket && button('核对免登账号', async () => {
            setTicket(false);
            setPreview(await result(api.previewLogin(origin.current.value.trim())));
          }),
          button('使用令牌连接', async () => {
            const patToken = secret.current.value;
            secret.current.value = '';
            await result(api.connect({ origin: origin.current.value.trim(), patToken }));
            await refresh();
          }, true))),
      preview && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main' }, '请确认这是你本人的企业账号'),
        h('dl', null, row('中台', preview.origin), row('员工', preview.user.nickName), row('部门', preview.user.deptName)),
        h('footer', null, button('取消', () => setPreview(null)), button('确认登录', async () => {
          setPreview(null);
          await result(api.confirmLogin(preview.id));
          await refresh();
        }, true))),
      state?.connected && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main' }, h('strong', null, details ? '已连接企业中台' : '已保存授权，待核验')),
        h('dl', null,
          row('中台地址', state.origin),
          row('当前设备', state.deviceName),
          user && [
            row('员工', identity?.user?.flowerName ? `${identity.user.flowerName}（${user.nickName || identity.user.name || ''}）` : user.nickName),
            row('部门', user.deptName),
            row('角色', user.roleKeys?.join('、')),
            row('剩余积分', user.creditBalance),
            row('月度额度', user.monthlyQuota),
            row('企业工具', details.tools),
          ],
          row('本地技能', state.skillCount)),
        h('footer', null,
          !isMiddlePlatformAuth && button('断开连接', async () => {
            await result(api.disconnect());
            await refresh();
          }),
          button('同步企业技能', async () => {
            await result(api.syncSkills());
            await refresh();
          }, true))),
      collab && (collab.origin || collab.enabled) && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main' }, h('h3', null, '协作中心自动连接')),
        h('dl', null,
          row('协作中心地址', collab.origin || '未配置'),
          row('自动免登状态', formatCollaborationStatus(collab)),
          collab.actor?.tenantName && row('协作空间', collab.actor.tenantName),
          row('实时提醒通道', COLLAB_SSE_TEXT[collab.sseStatus] || '未连接')),
        collabApi?.updatePrefs && h('div', { style: { padding: '4px 16px 8px', display: 'grid', gap: 4 } },
          toggle(
            '实时桌面提醒',
            '收到新任务、审核反馈或验收提醒时弹出桌面通知，点击通知直接打开对应页面。',
            collab.notificationsEnabled,
            async checked => {
              const next = await result(collabApi.updatePrefs({ notificationsEnabled: checked }));
              setCollab(next);
            },
          )),
        h('footer', null,
          collabApi?.open && button('打开协作中心', async () => {
            await result(collabApi.open());
          }, true),
          collabApi?.reconnect && button('重新免登', async () => {
            const next = await result(collabApi.reconnect());
            setCollab(next);
          }),
          collab.status !== 'connected' && collabApi?.manualLogin && button('手动登录', async () => {
            await result(collabApi.manualLogin());
          }))),
      (bgState || realtime) && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main', style: { display: 'grid', gap: 6 } },
          h('h3', null, '后台常驻与远程指令通道'),
          h('span', null, '开启后台常驻后，关闭主窗口将最小化到系统托盘，本地执行引擎与中台实时通道保持在线，随时响应远程下发任务。')),
        h('dl', null,
          row('实时通道', REALTIME_STATUS_TEXT[rtStatus] || rtStatus),
          realtime?.deviceId && row('设备标识', realtime.deviceId.slice(0, 12) + '…'),
          row('在线客户端', devices.length ? `${devices.length} 台（${devices.map(d => d.deviceName || d.deviceId?.slice(0, 8)).join('、')}）` : (rtStatus === 'connected' ? '1 台（本机）' : '0 台')),
          realtime?.activeTaskId && row('正在执行', realtime.activeTaskId)),
        bgState && h('div', { style: { padding: '4px 16px 8px', display: 'grid', gap: 4 } },
          toggle(
            '关闭窗口时最小化到托盘后台常驻',
            '点击窗口右上角关闭按钮仅隐藏窗口，不中断本地引擎与远程指令接收；可在系统托盘右键彻底退出。',
            bgState.keepRunningInBackground,
            async checked => {
              const next = await bgApi.update({ keepRunningInBackground: checked });
              setBgState(next);
            },
          ),
          toggle(
            '开机自动启动（后台静默常驻）',
            '登录 Windows 后自动在后台启动 Naumi 并连接企业中台实时通道，不弹出主窗口打扰。',
            bgState.autoStart,
            async checked => {
              const next = await bgApi.update({ autoStart: checked });
              setBgState(next);
            },
          )),
        h('footer', null,
          api.realtimeReconnect && button('重连实时通道', async () => {
            const next = await result(api.realtimeReconnect());
            setRealtime(next);
          }),
          bgApi?.quit && button('彻底退出 Naumi', async () => {
            await bgApi.quit();
          }))),
      mergedTasks.length > 0 && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main' },
          h('div', null,
            h('h3', null, `远程指令记录（最近 ${mergedTasks.length} 条）`),
            h('span', null, '由企业中台远程派发至本机自动执行的任务回执。'))),
        h('dl', null, mergedTasks.map(t => row(
          `${TASK_STATUS_TEXT[t.status] || t.status}`,
          `${(t.prompt || '').slice(0, 60)}${t.resultPreview || t.resultText ? ` → ${(t.resultPreview || t.resultText).slice(0, 80)}` : (t.errorMessage ? `（${t.errorMessage}）` : '')}`,
          t.taskId,
        )))),
      details && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main' }, h('div', null, h('h3', null, `中台模型（${details.models.length}）`),
          h('span', null, isMiddlePlatformAuth
            ? '当前账号已通过企业中台自动下发个人动态模型配置，无需本地配置 API Key。'
            : '仅展示中台目录和标价，当前会话仍使用原模型连接。'))),
        h('dl', null, details.models.map(m => row(m.naumi_capability === 'CHAT' ? '对话' :
          m.naumi_capability === 'IMAGE_GEN' ? '生图' : '模型',
        `${m.id} · ${m.naumi_credit_cost == null ? '未标价' : m.naumi_credit_cost + ' 积分'}`, m.id)))));
  }
  disposers.push(ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'naumi-middle-platform', order: 32, label: () => '企业中台',
  }, Platform)));
  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose?.(); } catch {}
    }
  };
}
