import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { prepareRuntime } from '../desktop/scripts/prepare-runtime.mjs';
import { buildDesktop } from '../desktop/scripts/build-desktop.mjs';
import { CHAT_SHA, extendEnterpriseChat, installNativeDelivery } from '../scripts/native-delivery-extension.mjs';
import { backendEnvironment, ensureBackend, localSettings } from '../desktop/app/backend.cjs';
import { trialLaunch, seedTrialCredentials } from '../desktop/app/internal-trial.cjs';
import platform from '../desktop/app/platform-edition.cjs';
import beforePack from '../desktop/scripts/verify-staged-runtime.cjs';

const manifest = { edition: 'platform-text', personalCredentials: false,
  modelControl: { version: 1, mode: 'platform-text', transport: 'middle-platform' } };
function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'platform-edition-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('keyless preview cannot stage into release, mix credentials, create installers or reuse old output', async t => {
  const root = temporary(t);
  await assert.rejects(prepareRuntime({ root, embeddedInput: null, bundledInput: null }), /BUNDLED_RELEASE_INPUT_REQUIRED/);
  for (const extra of [{ trialInput: 'trial' }, { embeddedInput: 'test' }, { bundledInput: 'release' },
    { modelPolicy: 'three-options-vision-20261120' }, { target: path.join(root, 'runtime/desktop-backend') }]) {
    await assert.rejects(prepareRuntime({ root, platformText: true, ...extra }), /PLATFORM_TEXT_INPUT_CONFLICT/);
  }
  for (const args of [[], ['--dir', '--internal-trial'], ['--dir', '--reuse-packaged'], ['--dir', '--output=other']]) {
    await assert.rejects(buildDesktop(['--platform-text', ...args]), /PLATFORM_TEXT_PREVIEW_ONLY/);
  }
  const config = { extraMetadata: { naumiEdition: 'platform-text' },
    extraResources: [{ from: '../runtime/platform-backend' }, { from: '../runtime/desktop-backend' }] };
  await assert.rejects(beforePack({ packager: { config } }), /PLATFORM_TEXT_RESOURCE_CONFLICT/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('manifest and resources fail closed; preview does not seed or alter profile credentials', t => {
  const root = temporary(t);
  const backend = path.join(root, 'backend');
  fs.mkdirSync(path.join(backend, 'defaults'), { recursive: true });
  const app = { isPackaged: true, getAppPath: () => root };
  const metadata = path.join(root, 'package.json');
  fs.writeFileSync(metadata, '{"naumiEdition":"platform-text"}');
  assert.throws(() => platform.platformPreviewRoot(app, root), /EDITION_MISMATCH/);
  fs.writeFileSync(path.join(backend, 'runtime-manifest.json'), JSON.stringify({edition:'bundled-models'}));
  assert.throws(() => platform.platformPreviewRoot(app, root), /EDITION_MISMATCH/);
  fs.writeFileSync(path.join(backend, 'runtime-manifest.json'), JSON.stringify(manifest));
  assert.equal(platform.platformPreviewRoot(app, root), true);
  fs.writeFileSync(metadata, '{}');
  assert.throws(() => platform.platformPreviewRoot(app, root), /EDITION_MISMATCH/);
  assert.equal(platform.platformPreviewRoot({ isPackaged: false }, root), false);
  const settings = { isolated: true, root: backend, home: root, runtime: { root: backend } };
  const credentials = path.join(root, '.credentials.yaml');
  fs.writeFileSync(credentials, 'personal');
  assert.deepEqual(trialLaunch(settings), { args: [], env: {} });
  assert.deepEqual(seedTrialCredentials(settings), { seeded: false });
  assert.equal(fs.readFileSync(credentials, 'utf8'), 'personal');
  for (const conflict of [{ personalCredentials: true }, { edition: 'bundled-models' },
    { accountModels: {} }, { modelControl: {} }, { embeddedModels: {} }, { modelProxy: {} }]) {
    assert.throws(() => platform.isPlatformEdition({ ...manifest, ...conflict }, backend), /MANIFEST_INVALID/);
  }
  fs.writeFileSync(path.join(backend, 'defaults/bundled-models.json'), '{}');
  assert.throws(() => trialLaunch(settings), /MANIFEST_INVALID/);
});

test('preview refuses linked and cloud bootstraps, removes inherited model configuration only in preview', async t => {
  const root = temporary(t);
  const settings = { root, isolated: true, home: root, platformText: true };
  const app = { isPackaged: true, getPath: () => root };
  assert.throws(() => localSettings(app, { platformPreview: true, environment: { NAUMI_ROOT: root } }), /ISOLATION_REQUIRED/);
  fs.writeFileSync(path.join(root, 'backend-link.json'), 'must not load');
  assert.throws(() => localSettings(app, { platformPreview: true, environment: {} }), /ISOLATION_REQUIRED/);
  const source = { OPENAI_API_KEY: 'fixture', NAUMI_BUNDLED_MODELS_CONFIG: 'file', NAUMI_ACCOUNT_MODELS_TOKEN: 'old',
    ANTHROPIC_AUTH_TOKEN: 'example', DEEPSEEK_API_KEY: 'example', NAUMI_TRIAL_ACTIVE_TOKEN: 'example', OTHER: 'keep' };
  const preview = backendEnvironment(settings, source);
  const ordinary = backendEnvironment({ ...settings, platformText: false }, source);
  assert.equal(preview.OTHER, 'keep');
  for (const key of Object.keys(source).filter(key => key !== 'OTHER')) {
    assert.equal(preview[key], undefined);
    assert.equal(ordinary[key], source[key]);
  }
  for (const conflict of [{ linkedService: true }, { isolated: false }, { bundledModels: true }, { accountModels: {} }]) {
    await assert.rejects(ensureBackend({ ...settings, ...conflict }), /ISOLATION_REQUIRED/);
  }
});

test('only enterprise commands activate an otherwise empty native chat, without changing regular turns', t => {
  const file = 'node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js';
  const source = fs.readFileSync(file, 'utf8');
  const original = createHash('sha256').update(source).digest('hex') === CHAT_SHA ? source : fs.readFileSync(file + '.naumi-original', 'utf8');
  const patched = extendEnterpriseChat(original);
  const predicate = patched.match(/isActive: (\(snapshot\) => snapshot\.order\.some\(\(key\) => \{[^}]+\}\))/)[1];
  const active = vm.runInNewContext(predicate);
  const snapshot = node => ({ order: ['a'], nodes: new Map([['a', node]]) });
  assert.equal(active({ order: [], nodes: new Map() }), false);
  assert.equal(active(snapshot({ kind: 'command', data: { name: 'compact' } })), false);
  assert.equal(active(snapshot({ kind: 'command', data: { name: 'enterprise' } })), true);
  assert.equal(active(snapshot({ kind: 'message' })), true);
  const copy = path.join(temporary(t), 'client.js');
  fs.writeFileSync(copy, original);
  assert(installNativeDelivery(copy, 'chat').changed);
  assert(!installNativeDelivery(copy, 'chat').changed);
  assert.throws(() => extendEnterpriseChat(original + ' '), /UPSTREAM_CHANGED/);
});
