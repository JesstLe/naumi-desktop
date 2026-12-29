'use strict';

/**
 * Naumi 常驻后台运行时管理：
 * - 系统托盘图标与右键菜单（恢复窗口 / 实时通道状态 / 后台常驻开关 / 开机自启开关 / 彻底退出）
 * - 关闭主窗口时最小化到系统托盘继续保持底层 DSH 后端与中台实时通道在线
 * - Windows 开机静默自启（--background 参数），测试模式绝不修改系统注册表
 * - 休眠/锁屏唤醒自动检测底层后端存活并触发实时通道重连
 */
const fs = require('node:fs');
const path = require('node:path');
const { atomic, exists } = require('./profile.cjs');

const CONFIG_FILE = 'desktop-background.json';
const DEFAULTS = Object.freeze({
  version: 1,
  keepRunningInBackground: true,
  autoStart: true,
  backgroundHintShown: false,
});

function configPath(userData) {
  return path.join(path.resolve(userData), CONFIG_FILE);
}

function readBackgroundConfig(userData) {
  const file = configPath(userData);
  if (!exists(file)) return { ...DEFAULTS };
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 8192) return { ...DEFAULTS };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || parsed.version !== 1) return { ...DEFAULTS };
    return {
      version: 1,
      keepRunningInBackground: parsed.keepRunningInBackground !== false,
      autoStart: parsed.autoStart !== false,
      backgroundHintShown: parsed.backgroundHintShown === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveBackgroundConfig(userData, patch = {}) {
  const current = readBackgroundConfig(userData);
  const next = {
    version: 1,
    keepRunningInBackground:
      typeof patch.keepRunningInBackground === 'boolean'
        ? patch.keepRunningInBackground
        : current.keepRunningInBackground,
    autoStart:
      typeof patch.autoStart === 'boolean'
        ? patch.autoStart
        : current.autoStart,
    backgroundHintShown:
      typeof patch.backgroundHintShown === 'boolean'
        ? patch.backgroundHintShown
        : current.backgroundHintShown,
  };
  fs.mkdirSync(path.resolve(userData), { recursive: true });
  atomic(configPath(userData), next);
  return next;
}

function isBackgroundLaunch(argv = process.argv) {
  return Array.isArray(argv) && argv.includes('--background');
}

function syncAutoStart(app, enabled, { env = process.env } = {}) {
  if (!app?.isPackaged || env.NAUMI_TEST === '1' || process.platform !== 'win32') {
    return { applied: false, openAtLogin: Boolean(enabled) };
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args: ['--background'],
    });
    return { applied: true, openAtLogin: Boolean(enabled) };
  } catch (error) {
    return { applied: false, openAtLogin: Boolean(enabled), error: error.message };
  }
}

function realtimeStatusLabel(status) {
  const labels = {
    connected: '已连接（可接收远程指令）',
    connecting: '正在连接…',
    reconnecting: '断线重连中…',
    unauthorized: '授权失效（请重新登录）',
    disconnected: '未连接',
  };
  return labels[status] || '未连接';
}

function createTrayController({
  Tray,
  Menu,
  nativeImage,
  iconPath,
  getState,
  onShowWindow,
  onToggleSkydive,
  onToggleBackground,
  onToggleAutoStart,
  onQuit,
}) {
  let tray = null;
  let destroyed = false;

  const ensure = () => {
    if (destroyed || tray) return tray;
    if (!Tray || !Menu) return null;
    try {
      const icon = nativeImage ? nativeImage.createFromPath(iconPath) : iconPath;
      tray = new Tray(icon);
      tray.setToolTip('Naumi · 后台常驻运行中');
      tray.on('double-click', () => onShowWindow?.());
      tray.on('click', () => onShowWindow?.());
      refresh();
      return tray;
    } catch {
      tray = null;
      return null;
    }
  };

  const refresh = () => {
    if (destroyed || !tray) return;
    const st = getState?.() || {};
    const accountLabel = st.userName ? `账号：${st.userName}` : '账号：未登录';
    const rtLabel = `中台通道：${realtimeStatusLabel(st.realtimeStatus)}`;
    const bgTip = st.keepRunningInBackground ? 'Naumi · 后台常驻运行中' : 'Naumi';
    tray.setToolTip(st.userName ? `${bgTip}（${st.userName}）` : bgTip);
    const menu = Menu.buildFromTemplate([
      { label: '打开 Naumi 工作台', click: () => onShowWindow?.() },
      ...(onToggleSkydive ? [{ label: '唤起 Skydive 悬浮框 (Alt+Space)', click: () => onToggleSkydive() }] : []),
      { type: 'separator' },
      { label: accountLabel, enabled: false },
      { label: rtLabel, enabled: false },
      { type: 'separator' },
      {
        label: '关闭窗口时后台常驻',
        type: 'checkbox',
        checked: st.keepRunningInBackground !== false,
        click: item => onToggleBackground?.(Boolean(item.checked)),
      },
      {
        label: '开机自动启动（后台静默）',
        type: 'checkbox',
        checked: st.autoStart !== false,
        click: item => onToggleAutoStart?.(Boolean(item.checked)),
      },
      { type: 'separator' },
      { label: '彻底退出 Naumi', click: () => onQuit?.() },
    ]);
    tray.setContextMenu(menu);
  };

  const notifyHidden = () => {
    if (destroyed || !tray || typeof tray.displayBalloon !== 'function') return;
    try {
      tray.displayBalloon({
        title: 'Naumi 已转入后台常驻',
        content: '底层工作引擎与企业中台通道保持在线，点击托盘图标可随时恢复窗口，右键可彻底退出。',
      });
    } catch {}
  };

  const destroy = () => {
    destroyed = true;
    if (tray) {
      try { tray.destroy(); } catch {}
      tray = null;
    }
  };

  return { ensure, refresh, notifyHidden, destroy };
}

function watchPowerRecovery({ powerMonitor, onResume, debounceMs = 2000 }) {
  if (!powerMonitor || typeof powerMonitor.on !== 'function') return () => {};
  let timer = null;
  const trigger = reason => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void Promise.resolve().then(() => onResume?.(reason)).catch(() => {});
    }, debounceMs);
    timer.unref?.();
  };
  const onSysResume = () => trigger('resume');
  const onUnlock = () => trigger('unlock-screen');
  powerMonitor.on('resume', onSysResume);
  powerMonitor.on('unlock-screen', onUnlock);
  return () => {
    if (timer) clearTimeout(timer);
    powerMonitor.removeListener?.('resume', onSysResume);
    powerMonitor.removeListener?.('unlock-screen', onUnlock);
  };
}

module.exports = {
  CONFIG_FILE,
  DEFAULTS,
  readBackgroundConfig,
  saveBackgroundConfig,
  isBackgroundLaunch,
  syncAutoStart,
  realtimeStatusLabel,
  createTrayController,
  watchPowerRecovery,
};
