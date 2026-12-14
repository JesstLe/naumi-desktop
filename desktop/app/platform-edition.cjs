'use strict';
const fs = require('node:fs');
const path = require('node:path');

const edition = 'platform-text';
const control = { version: 1, mode: edition, transport: 'middle-platform' };
const modelsEdition = 'middle-platform-models';
const modelsControl = { version: 1, mode: 'middle-platform-newapi', transport: 'direct', outputLimit: 'provider-default' };
const privateResources = [
  'bundled-models.json', 'embedded-models.json', 'internal-trial-access.json',
  'internal-trial-initial.json', 'internal-trial.patch.json', 'naumi-middle-platform.json',
  'naumi-middle-platform-auth.json', 'account-models-catalog.json',
];

function isPlatformEdition(manifest, root) {
  if (manifest.edition !== edition && manifest.modelControl?.mode !== edition) return false;
  if (manifest.edition !== edition || manifest.personalCredentials !== false ||
      Object.entries(control).some(([key, value]) => manifest.modelControl?.[key] !== value) ||
      ['trial', 'embeddedModels', 'bundledModels', 'accountModels', 'modelProxy', 'modelPolicy'].some(key => key in manifest) ||
      privateResources.some(file => fs.existsSync(path.join(root, 'defaults', file)))) {
    throw Error('PLATFORM_TEXT_MANIFEST_INVALID');
  }
  return true;
}

function isMiddlePlatformModelsEdition(manifest, root) {
  if (manifest.edition !== modelsEdition && manifest.modelControl?.mode !== modelsControl.mode) return false;
  if (manifest.edition !== modelsEdition || manifest.personalCredentials !== false ||
      manifest.accountModels?.required !== true || manifest.accountModels?.authority !== 'middle-platform' ||
      Object.entries(modelsControl).some(([key, value]) => manifest.modelControl?.[key] !== value) ||
      ['trial', 'embeddedModels', 'bundledModels', 'modelProxy', 'modelPolicy'].some(key => key in manifest) ||
      privateResources.some(file => fs.existsSync(path.join(root, 'defaults', file)))) {
    throw Error('MIDDLE_PLATFORM_MODELS_MANIFEST_INVALID');
  }
  return true;
}

function platformPreviewRoot(app, resourcesPath) {
  if (!app.isPackaged) return false;
  const root = path.join(resourcesPath, 'backend');
  const file = path.join(root, 'runtime-manifest.json');
  const preview = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'))).naumiEdition === edition;
  const platformBackend = fs.existsSync(file) && isPlatformEdition(JSON.parse(fs.readFileSync(file)), root);
  if (preview !== platformBackend) throw Error('PLATFORM_TEXT_EDITION_MISMATCH');
  return preview;
}

function middlePlatformModelsRoot(app, resourcesPath) {
  if (!app.isPackaged) return false;
  const root = path.join(resourcesPath, 'backend');
  const file = path.join(root, 'runtime-manifest.json');
  const flagged = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'))).naumiEdition === modelsEdition;
  const backend = fs.existsSync(file) && isMiddlePlatformModelsEdition(JSON.parse(fs.readFileSync(file)), root);
  if (flagged !== backend) throw Error('MIDDLE_PLATFORM_MODELS_EDITION_MISMATCH');
  return flagged;
}

module.exports = {
  edition,
  control,
  modelsEdition,
  modelsControl,
  privateResources,
  isPlatformEdition,
  isMiddlePlatformModelsEdition,
  platformPreviewRoot,
  middlePlatformModelsRoot,
};
