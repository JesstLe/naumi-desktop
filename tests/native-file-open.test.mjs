import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  NATIVE_COMMAND_SHA,
  OPEN_IN_APP_CLIENT_SHA,
  SESSION_CONTROLLER_SHA,
  DELIVERABLES_HOST_SHA,
  extendNativeCommand,
  extendOpenInAppClient,
  extendSessionController,
  extendDeliverablesHost,
  installNativeFileOpen,
  installNativeFileOpenExtensions,
} from '../scripts/native-file-open-extension.mjs';

const require = createRequire(import.meta.url);
const linkedService = require('../desktop/app/linked-service.cjs');
const sha = s => createHash('sha256').update(s).digest('hex');

const nodeModulesRoot = path.resolve(process.env.NAUMI_NODE_MODULES ?? 'node_modules');

function readOriginal(rel, expectedSha) {
  const file = path.join(nodeModulesRoot, '@deepseek-ai', rel);
  const raw = fs.readFileSync(file, 'utf8');
  if (sha(raw) === expectedSha) return raw;
  const backup = file + '.naumi-original';
  assert(fs.existsSync(backup), `missing upstream backup for ${rel}`);
  const orig = fs.readFileSync(backup, 'utf8');
  assert.equal(sha(orig), expectedSha, `upstream hash mismatch for ${rel}`);
  return orig;
}

const TARGET_SPECS = [
  ['nativeCommand', 'dsh-native-command/lib/index.js', NATIVE_COMMAND_SHA, extendNativeCommand],
  ['openInApp', 'dsh-client-ui-open-in-app/lib/client.js', OPEN_IN_APP_CLIENT_SHA, extendOpenInAppClient],
  ['sessionController', 'dsh-api-session-controller/lib/index.js', SESSION_CONTROLLER_SHA, extendSessionController],
  ['deliverablesHost', 'dsh-client-ui-deliverables/lib/index.js', DELIVERABLES_HOST_SHA, extendDeliverablesHost],
];

for (const [kind, rel, expectedSha, extend] of TARGET_SPECS) {
  test(`pinned native ${kind} installs atomically, is idempotent, rejects drift, and is tracked in linked-service`, () => {
    assert(linkedService.nativeFiles.includes(rel), `linked-service.cjs nativeFiles must include ${rel}`);
    const original = readOriginal(rel, expectedSha);
    const transformed = extend(original);
    assert.notEqual(transformed, original);
    assert.throws(() => extend(original + ' '), /UPSTREAM_CHANGED/);
    assert.throws(() => extend(transformed), /USE_ORIGINAL_FOR_TRANSFORM/);

    // Verify valid JS syntax via Node --check on a temporary file.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `naumi-file-open-${kind}-`));
    const copy = path.join(dir, path.basename(rel).replace(/\.js$/, '.mjs'));
    try {
      const target = path.join(dir, path.basename(rel));
      fs.writeFileSync(target, original);
      const first = installNativeFileOpen(target, kind);
      assert.equal(first.changed, true);
      assert.equal(first.originalSHA256, expectedSha);
      assert.equal(fs.readFileSync(target, 'utf8'), transformed);
      assert.equal(sha(fs.readFileSync(target + '.naumi-original')), expectedSha);
      const second = installNativeFileOpen(target, kind);
      assert.equal(second.changed, false);
      assert.equal(second.sha256, first.sha256);

      // Verify JS syntax (ESM for host modules, classic/script for client bundle).
      if (rel.endsWith('client.js')) {
        new vm.Script(transformed, { filename: rel });
      } else {
        fs.writeFileSync(copy, transformed);
        const check = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
        assert.equal(check.status, 0, check.stderr);
      }

      // Drift detection
      fs.appendFileSync(target, '\n// drift');
      assert.throws(() => installNativeFileOpen(target, kind), /EXTENSION_CHANGED/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('installNativeFileOpenExtensions installs all 4 files cleanly under a staged node_modules copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-file-open-all-'));
  try {
    for (const [, rel, expectedSha] of TARGET_SPECS) {
      const dest = path.join(dir, '@deepseek-ai', rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, readOriginal(rel, expectedSha));
    }
    const r1 = installNativeFileOpenExtensions(dir);
    for (const [kind] of TARGET_SPECS) assert.equal(r1[kind].changed, true);
    const r2 = installNativeFileOpenExtensions(dir);
    for (const [kind] of TARGET_SPECS) assert.equal(r2[kind].changed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('patched open-in-app client keeps reveal and default-app open clickable even when applications() fails, has no default, or exceeds soft budget, and retries failed desktop probes', async () => {
  const transformed = extendOpenInAppClient(readOriginal('dsh-client-ui-open-in-app/lib/client.js', OPEN_IN_APP_CLIENT_SHA));
  let loadedModule;
  const storeStub = initial => {
    let val = initial;
    const subs = new Set();
    return {
      getSnapshot: () => val,
      set: next => { val = next; for (const s of subs) s(); },
      subscribe: fn => { subs.add(fn); return () => subs.delete(fn); },
    };
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) { loadedModule = entry; }
      }
    },
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    AbortSignal,
    URL,
    Promise,
    WeakMap,
    Map,
    Set,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Reflect,
    Symbol,
    encodeURIComponent,
    fetch: async () => ({ ok: true, json: async () => ({ apps: ['explorer'] }) }),
    navigator: { clipboard: { writeText: async () => {} } },
  };
  vm.runInNewContext(transformed, sandbox);
  assert(loadedModule, 'module should load');

  const mod = loadedModule.factory(name => {
    if (name === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: storeStub };
    if (name === 'react') return { useState: v => [v, () => {}], useEffect: () => {}, useCallback: f => f, useRef: v => ({ current: v }), useSyncExternalStore: () => null, createElement: () => null };
    if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') };
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return {
      isMobileDevice: () => false,
      IconRightUpOutlineRegular: () => null,
      IconFolderOpenOutlineRegular: () => null,
      IconCopyOutlineRegular: () => null,
      IconPanelLeftOutlineRegular: () => null,
      IconWarningOutlineRegular: () => null,
      IconChevronDownOutlineRegular: () => null,
      Menu: () => null,
      Tooltip: () => null,
      Toast: () => null,
    };
    throw Error('Unexpected require: ' + name);
  });

  const menus = new Map();
  const listeners = new Map();
  const openedRequests = [];
  let canOpenImpl = async () => ({ ok: false, error: { code: 'transient' } });
  let appsImpl = async () => ({ ok: true, value: [] });
  const ctx = {
    effect: fn => { fn(); },
    on: (ev, fn) => { listeners.set(ev, fn); },
    locale: {
      register: () => () => {},
      bind: () => (key, vars) => vars?.app ? `${key}:${vars.app}` : key,
    },
    slots: { inject: () => {}, register: () => {} },
    shortcuts: { register: () => () => {}, catalog: storeStub([]) },
    layout: { panelInfo: storeStub({ activePanelId: null }) },
    sessions: { list: storeStub({ byId: { s1: { cwd: 'E:\\work' } } }) },
    sidebarRight: { openResourceIn: () => {}, openTabIn: () => {} },
    sidebarRightTabs: { get: () => ({}) },
    contextMenus: {
      register: def => { menus.set(def.id, def); return () => {}; },
      notify: () => {},
    },
    remote: {
      workspaceFiles: {
        stat: async (_sid, p) => ({ ok: true, value: { absolutePath: p.startsWith('E:') ? p : 'E:\\work\\' + p } }),
      },
      session: {
        canOpenWorkspacePath: () => canOpenImpl(),
        workspacePathApplications: (req, sig) => appsImpl(req, sig),
        openWorkspacePath: async req => { openedRequests.push(req); return { ok: true, value: { opened: true } }; },
      }
    }
  };
  mod.apply(ctx);
  const fileMenu = menus.get('open-in-app.file');
  assert(fileMenu, 'open-in-app.file menu should be registered');

  // 1. Transient failure in canOpenWorkspacePath must NOT stick forever:
  const firstItems = await fileMenu.resolve({ sessionId: 's1', path: 'pic.png' }, new AbortController().signal);
  assert.equal(firstItems.find(i => i.id === 'reveal').disabled, true);
  assert.equal(firstItems.find(i => i.id === 'open').disabled, true);

  // Now backend recovers -> next resolve retries canOpenWorkspacePath and succeeds!
  canOpenImpl = async () => ({ ok: true, value: true });
  // Case A: applications() returns apps with NO default:true
  appsImpl = async () => ({ ok: true, value: [{ id: 'paint', name: 'Paint', default: false, icon: null }] });
  const noDefItems = await fileMenu.resolve({ sessionId: 's1', path: 'pic.png' }, new AbortController().signal);
  const revealA = noDefItems.find(i => i.id === 'reveal');
  const openA = noDefItems.find(i => i.id === 'open');
  assert.equal(revealA.disabled, false);
  assert.equal(openA.disabled, false);
  assert.equal(openA.label, 'menu.defaultApp');
  await openA.run();
  await revealA.run();
  assert.deepEqual(structuredClone(openedRequests), [
    { path: 'E:\\work\\pic.png' },
    { path: 'E:\\work\\pic.png', action: 'reveal' },
  ]);

  // Case B: applications() hangs >550ms -> soft budget falls back cleanly without aborting menu
  openedRequests.length = 0;
  appsImpl = async (_req, sig) => new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve({ ok: true, value: [] }), 3000);
    sig.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
  });
  const t0 = Date.now();
  const slowItems = await fileMenu.resolve({ sessionId: 's1', path: 'slow.html' }, AbortSignal.timeout(1000));
  const elapsed = Date.now() - t0;
  assert(elapsed < 900, `menu should resolve under 1000ms budget, took ${elapsed}ms`);
  assert.equal(slowItems.find(i => i.id === 'reveal').disabled, false);
  assert.equal(slowItems.find(i => i.id === 'open').disabled, false);
  await slowItems.find(i => i.id === 'open').run();
  assert.deepEqual(structuredClone(openedRequests), [{ path: 'E:\\work\\slow.html' }]);

  // Case C: applications() returns default:true -> shows app name and still opens via default OS association
  openedRequests.length = 0;
  appsImpl = async () => ({ ok: true, value: [{ id: 'C:\\chrome.exe', name: 'Chrome', default: true, icon: null }] });
  const defItems = await fileMenu.resolve({ sessionId: 's1', path: 'page.html' }, new AbortController().signal);
  const openC = defItems.find(i => i.id === 'open');
  assert.equal(openC.disabled, false);
  assert.equal(openC.label, 'open.title:Chrome');
  await openC.run();
  assert.deepEqual(structuredClone(openedRequests), [{ path: 'E:\\work\\page.html' }]);

  // Case D: connection/reset resets cached desktop availability and re-queries
  let probes = 0;
  canOpenImpl = async () => { probes++; return { ok: true, value: false }; };
  listeners.get('connection/reset')?.();
  const afterReset = await fileMenu.resolve({ sessionId: 's1', path: 'page.html' }, new AbortController().signal);
  assert.equal(probes, 1);
  assert.equal(afterReset.find(i => i.id === 'reveal').disabled, true);
  assert.equal(afterReset.find(i => i.id === 'open').disabled, true);
});

test('patched verifyDesktopPath and openVerified accept Windows casing differences, return canonical path, and still reject symlinks', async () => {
  const scPatched = extendSessionController(readOriginal('dsh-api-session-controller/lib/index.js', SESSION_CONTROLLER_SHA));
  const delivPatched = extendDeliverablesHost(readOriginal('dsh-client-ui-deliverables/lib/index.js', DELIVERABLES_HOST_SHA));
  assert.match(scPatched, /resolved\.toLowerCase\(\) !== hostPath\.toLowerCase\(\)/);
  assert.match(scPatched, /return resolved;/);
  assert.match(delivPatched, /resolved\.toLowerCase\(\) !== path\.toLowerCase\(\)/);
  assert.match(delivPatched, /workspacePathApplications\(\{ path: resolved \}/);
  assert.match(delivPatched, /path: resolved,/);

  // Exercise exact patched verifyDesktopPath logic via extracted method on a mock controller
  const m = scPatched.match(/async verifyDesktopPath\(path, signal\) \{[\s\S]*?\n\t\t\}/);
  assert(m, 'verifyDesktopPath method should be extractable');
  class RemoteError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const makeController = (realTarget) => {
    const fn = new Function('resolve', 'RemoteError', `return ({ ${m[0]} });`)(path.resolve, RemoteError);
    fn.ctx = {
      fs: {
        processPathFromHostPath: p => path.isAbsolute(p) ? path.resolve(p) : undefined,
        resolve: async () => ({ targetKey: realTarget }),
        processPath: t => t.targetKey,
      }
    };
    return fn;
  };

  if (process.platform === 'win32') {
    const canonical = 'E:\\Workspace\\naumi-desktop\\README.md';
    const ctrl = makeController(canonical);
    // Lowercase drive & directory casing accepted and canonicalized:
    assert.equal(await ctrl.verifyDesktopPath('e:\\workspace\\naumi-desktop\\readme.md', new AbortController().signal), canonical);
    // Symlink resolving to a different path is STILL rejected:
    await assert.rejects(
      ctrl.verifyDesktopPath('E:\\Workspace\\naumi-desktop\\symlink.md', new AbortController().signal),
      /Path has no verified Host path/
    );
  }
});

test('patched dsh-native-command handles Windows COM E_FAIL (.html), UWP defaults (.png), caching, extensionless files, and bounded Paint/Photos shell drain', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naumi-native-cmd-test-'));
  try {
    const patchedFile = path.join(dir, 'dsh-native-command.mjs');
    fs.writeFileSync(patchedFile, extendNativeCommand(readOriginal('dsh-native-command/lib/index.js', NATIVE_COMMAND_SHA)));
    const mod = await import(pathToFileURL(patchedFile).href);

    const html = path.join(dir, 'sample.html');
    const htm = path.join(dir, 'sample.htm');
    const png = path.join(dir, 'sample_naumi_test_9911.png');
    const unknown = path.join(dir, 'sample.unknownext9999');
    const noext = path.join(dir, 'README');
    fs.writeFileSync(html, '<!doctype html><html><body>hi</body></html>');
    fs.writeFileSync(htm, '<!doctype html><html><body>hi</body></html>');
    fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    fs.writeFileSync(unknown, 'x');
    fs.writeFileSync(noext, 'x');

    // 1. Extensionless file returns [] immediately without spawning PowerShell
    const tNoExt = Date.now();
    assert.deepEqual(await mod.nativeFileApplications(noext, AbortSignal.timeout(5000)), []);
    assert(Date.now() - tNoExt < 200, 'extensionless lookup should short-circuit');

    // 2. .html & .htm no longer crash with COMException E_FAIL
    const htmlApps = await mod.nativeFileApplications(html, AbortSignal.timeout(15000));
    assert(Array.isArray(htmlApps) && htmlApps.length > 0, '.html should return registered apps');
    const htmApps = await mod.nativeFileApplications(htm, AbortSignal.timeout(15000));
    assert(Array.isArray(htmApps), '.htm should not crash');

    // 3. Cached second call for .html returns rapidly and returns cloned objects
    const tCached = Date.now();
    const htmlApps2 = await mod.nativeFileApplications(html, AbortSignal.timeout(5000));
    assert(Date.now() - tCached < 100, 'cached .html lookup should return immediately');
    assert.deepEqual(htmlApps2, htmlApps);
    htmlApps2[0].name = 'MUTATED';
    const htmlApps3 = await mod.nativeFileApplications(html, AbortSignal.timeout(5000));
    assert.notEqual(htmlApps3[0].name, 'MUTATED');

    // 4. .png matches UWP default app (照片查看器 / Photos when Photos is Windows default) and does NOT falsely mark unknown extensions
    const pngApps = await mod.nativeFileApplications(png, AbortSignal.timeout(15000));
    assert(pngApps.length > 0, '.png should list apps');
    const pngDef = pngApps.find(a => a.default);
    assert(pngDef, '.png should identify a Windows default application');
    const unknownApps = await mod.nativeFileApplications(unknown, AbortSignal.timeout(15000));
    assert.equal(unknownApps.find(a => a.default), undefined, 'unassociated extension should not falsely claim a default app');

    // 5. Concurrent single-flight coalescing + aborting one caller does not abort the other
    const md = path.join(dir, 'co.md');
    fs.writeFileSync(md, '# hi');
    const ac1 = new AbortController();
    const p1 = mod.nativeFileApplications(md, ac1.signal);
    const p2 = mod.nativeFileApplications(md, AbortSignal.timeout(15000));
    ac1.abort();
    await assert.rejects(p1);
    const mdApps = await p2;
    assert(Array.isArray(mdApps) && mdApps.length > 0);

    // 6. openNativeFileApplication on .html with non-existent app returns "not registered" (NOT COMException E_FAIL!)
    await assert.rejects(
      mod.openNativeFileApplication(html, 'nonexistent-app-id', AbortSignal.timeout(10000)),
      /Application is not registered for this file/
    );

    // 7. openNativeFileApplication on Paint (.png) finishes cleanly within bounded drain (does NOT hang forever!)
    const paint = pngApps.find(a => /mspaint\.exe$/i.test(a.id));
    if (paint) {
      const tPaint = Date.now();
      await mod.openNativeFileApplication(png, paint.id, AbortSignal.timeout(10000));
      const paintMs = Date.now() - tPaint;
      assert(paintMs < 8000, `Paint launch should finish within bounded drain, took ${paintMs}ms`);
      // Clean up ONLY our test Paint window
      spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-Process -Name mspaint -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*sample_naumi_test_9911*' -or $_.StartTime -gt (Get-Date).AddSeconds(-15) } | Stop-Process -ErrorAction SilentlyContinue`
      ], { windowsHide: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
