const errors = {
  MIDDLE_PLATFORM_ORIGIN_INVALID: '请填写有效的 HTTPS 中台地址。',
  MIDDLE_PLATFORM_PAT_INVALID: '请填写中台签发的个人访问令牌。',
  MIDDLE_PLATFORM_PAT_UNAUTHORIZED: '授权无效或已过期，请重新登录。',
  MIDDLE_PLATFORM_TICKET_INVALID: '免登票据已失效，请从中台重新唤起桌面端。',
  MIDDLE_PLATFORM_FORBIDDEN: '当前账号无权访问，请联系管理员。',
  MIDDLE_PLATFORM_VAULT_UNAVAILABLE: '系统安全存储不可用，未保存授权。',
  MIDDLE_PLATFORM_SKILL_CONFLICT: '技能文件冲突，请检查本地修改后再同步。',
  MIDDLE_PLATFORM_HTTP_503: '中台服务暂不可用，请稍后再试。',
};

async function result(call) {
  const reply = await call;
  if (!reply?.ok) throw Error(reply?.error);
  return reply.data;
}

export function installPlatformUI(ctx, React) {
  const api = globalThis.naumiDesktop?.middlePlatform;
  if (!api) return () => {};
  const h = React.createElement;
  function Platform() {
    const [state, setState] = React.useState(null);
    const [details, setDetails] = React.useState(null);
    const [busy, setBusy] = React.useState(true);
    const [error, setError] = React.useState('');
    const [ticket, setTicket] = React.useState(false);
    const [preview, setPreview] = React.useState(null);
    const origin = React.useRef(null);
    const secret = React.useRef(null);

    async function refresh() {
      const current = await result(api.state());
      setState(current);
      setDetails(null);
      if (!current.connected) {
        setTicket(await result(api.loginReady()));
        return;
      }
      const [user, models, manifest] = await Promise.all([
        result(api.profile()), result(api.models()), result(api.tools()),
      ]);
      setDetails({ user, models, tools: manifest.tools.length });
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
      return api.onDeepLink(link => {
        if (link.action === 'open_workspace') setTicket(true);
      });
    }, []);

    const button = (label, action, primary = false) => h('button', {
      type: 'button', disabled: busy, className: primary ? 'nb3d-primary' : '', onClick: () => run(action),
    }, label);
    const row = (label, value, key = label) => h('div', { key }, h('dt', null, label),
      h('dd', { style: { overflowWrap: 'anywhere' } }, value ?? '未提供'));
    const input = (label, ref, type, placeholder) => h('label', { style: { display: 'grid', gap: 6 } }, label,
      h('input', { ref, type, placeholder, disabled: busy, autoComplete: 'off', spellCheck: false,
        style: { width: '100%', padding: 10, border: '1px solid #dce2ec', borderRadius: 8 } }));
    const user = details?.user;
    return h('section', { className: 'nb3d', 'aria-label': '企业中台' },
      h('header', null, h('h2', null, '企业中台'), button('刷新', refresh)),
      error && h('p', { role: 'alert' }, error),
      busy && h('p', { role: 'status' }, '正在连接…'),
      state && !state.connected && !preview && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main', style: { display: 'grid' } },
          input('中台地址', origin, 'url', 'https://'),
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
        h('div', { className: 'nb3d-main' }, h('strong', null, details ? '已连接' : '已保存授权，待核验')),
        h('dl', null, row('中台', state.origin), row('设备', state.deviceName),
          user && [row('员工', user.nickName), row('部门', user.deptName), row('角色', user.roleKeys?.join('、')),
            row('剩余积分', user.creditBalance), row('月度额度', user.monthlyQuota), row('企业工具', details.tools)],
          row('本地技能', state.skillCount)),
        h('footer', null, button('断开连接', async () => {
          await result(api.disconnect());
          await refresh();
        }), button('同步技能', async () => {
          await result(api.syncSkills());
          await refresh();
        }, true))),
      details && h('article', { className: 'nb3d-panel' },
        h('div', { className: 'nb3d-main' }, h('div', null, h('h3', null, `中台模型（${details.models.length}）`),
          h('span', null, '仅展示中台目录和标价，当前会话仍使用原模型连接。'))),
        h('dl', null, details.models.map(m => row(m.naumi_capability === 'CHAT' ? '对话' :
          m.naumi_capability === 'IMAGE_GEN' ? '生图' : '模型',
          `${m.id} · ${m.naumi_credit_cost == null ? '未标价' : m.naumi_credit_cost + ' 积分'}`, m.id)))));
  }
  return ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'naumi-middle-platform', order: 32, label: () => '企业中台',
  }, Platform));
}
