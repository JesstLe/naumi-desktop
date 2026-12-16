'use strict';
// Lossless in-place migration from legacy 47 standalone profiles (identity-profiles/<47-hash>)
// to Middle Platform accounts (zt.naumi.top). Keeping the original directory path preserves
// DSH workspace.json paths, session directory names, desktop-instance.json homeHash, bots,
// memories, browser plugins and browser cookie partitions intact.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomic, exists } = require('./profile.cjs');
const { readWorkspaces, homeFor } = require('./workspaces.cjs');

const LEGACY_CANVAS_ORIGIN = 'https://47.105.59.142';
const MIDDLE_PLATFORM_ORIGIN = 'https://zt.naumi.top';
const PROFILE_LINK_FILE = 'identity-profile-link.json';
const MIGRATION_RECEIPT_FILE = 'identity-migration-receipt.json';
const MIGRATION_DISMISSED_FILE = 'identity-migration-dismissed.json';
const HEX64 = /^[a-f0-9]{64}$/;
const MAX_META_BYTES = 16384;

function isRealDir(p) {
  if (!exists(p)) return false;
  const st = fs.lstatSync(p);
  return st.isDirectory() && !st.isSymbolicLink();
}

function assertNotSymlinkDir(p) {
  if (exists(p) && (!fs.lstatSync(p).isDirectory() || fs.lstatSync(p).isSymbolicLink())) {
    throw Error('IDENTITY_DIRECTORY_UNMANAGED');
  }
}

function readJsonSmall(file) {
  if (!exists(file)) return null;
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_META_BYTES) {
    throw Error('IDENTITY_CONFIG_INVALID');
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw Error('IDENTITY_CONFIG_INVALID');
  }
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

function assertBackendNotRunning(home) {
  const receiptFile = path.join(home, 'desktop-backend.json');
  if (!exists(receiptFile)) return;
  try {
    const st = fs.lstatSync(receiptFile);
    if (!st.isFile() || st.isSymbolicLink()) return;
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    if (receipt && Number.isInteger(receipt.pid) && isAlive(receipt.pid)) {
      throw Error('LEGACY_PROFILE_BACKEND_RUNNING');
    }
  } catch (err) {
    if (err.message === 'LEGACY_PROFILE_BACKEND_RUNNING') throw err;
  }
}

function resolveHarnessHomes(profileRoot) {
  const defaultHome = path.join(profileRoot, 'harness');
  try {
    const idx = readWorkspaces(profileRoot);
    const activeHome = homeFor(profileRoot, idx.active);
    const allHomes = new Set([activeHome, defaultHome]);
    for (const entry of idx.entries) {
      allHomes.add(homeFor(profileRoot, entry.id));
    }
    return { activeHome, allHomes: [...allHomes] };
  } catch {
    return { activeHome: defaultHome, allHomes: [defaultHome] };
  }
}

function countSessionsInHome(home) {
  const sessionsDir = path.join(home, 'sessions');
  if (!isRealDir(sessionsDir)) return { count: 0, latestMs: 0 };
  let count = 0;
  let latestMs = 0;
  for (const wsEntry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (wsEntry.isSymbolicLink() || !wsEntry.isDirectory()) continue;
    const wsPath = path.join(sessionsDir, wsEntry.name);
    for (const item of fs.readdirSync(wsPath, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory() || (item.isFile() && item.name.endsWith('.jsonl'))) {
        count++;
        try {
          const st = fs.lstatSync(path.join(wsPath, item.name));
          if (st.mtimeMs > latestMs) latestMs = st.mtimeMs;
        } catch {}
      }
    }
  }
  return { count, latestMs };
}

function inspectProfileData(profileRoot) {
  const { allHomes } = resolveHarnessHomes(profileRoot);
  let sessionCount = 0;
  let hasBots = false;
  let hasEmployeesDb = false;
  let hasWorkspaces = false;
  let latestMs = 0;

  const trackMtime = p => {
    try {
      const st = fs.lstatSync(p);
      if (!st.isSymbolicLink() && st.mtimeMs > latestMs) latestMs = st.mtimeMs;
    } catch {}
  };

  for (const home of allHomes) {
    if (!isRealDir(home)) continue;
    const s = countSessionsInHome(home);
    sessionCount += s.count;
    if (s.latestMs > latestMs) latestMs = s.latestMs;

    const botsFile = path.join(home, 'naumi', 'bots.json');
    if (exists(botsFile) && !fs.lstatSync(botsFile).isSymbolicLink()) {
      hasBots = true;
      trackMtime(botsFile);
    }
    const empDb = path.join(home, 'naumi', 'employees.sqlite');
    if (exists(empDb) && !fs.lstatSync(empDb).isSymbolicLink()) {
      hasEmployeesDb = true;
      trackMtime(empDb);
    }
    const wsFile = path.join(home, 'storages', 'workspace.json');
    if (exists(wsFile) && !fs.lstatSync(wsFile).isSymbolicLink()) {
      trackMtime(wsFile);
      try {
        const ws = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
        const tables = Object.values(ws?.tables?.workspaces ?? {});
        if (tables.some(w => Array.isArray(w?.sessionIds) && w.sessionIds.length > 0)) {
          hasWorkspaces = true;
        }
      } catch {}
    }
    trackMtime(path.join(home, 'desktop-backend.json'));
  }

  const hasData = sessionCount > 0 || hasBots || hasEmployeesDb || hasWorkspaces;
  return {
    sessionCount,
    hasBots,
    hasEmployeesDb,
    hasWorkspaces,
    hasData,
    lastActiveAt: latestMs > 0 ? new Date(latestMs).toISOString() : null,
  };
}

function discoverLegacyProfiles(userData) {
  const base = path.join(userData, 'identity-profiles');
  if (!isRealDir(base)) return [];
  const found = [];
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || !HEX64.test(entry.name)) continue;
    const profileRoot = path.join(base, entry.name);
    let owner;
    try {
      owner = readJsonSmall(path.join(profileRoot, 'identity-owner.json'));
    } catch {
      continue;
    }
    if (
      !owner ||
      owner.version !== 1 ||
      owner.issuer !== LEGACY_CANVAS_ORIGIN ||
      owner.subject?.type !== 'naumi-email-v1' ||
      typeof owner.subject.value !== 'string' ||
      !owner.subject.value.trim()
    ) {
      continue;
    }
    const data = inspectProfileData(profileRoot);
    if (!data.hasData) continue;
    found.push({
      profileId: entry.name,
      email: owner.subject.value,
      sessionCount: data.sessionCount,
      hasBots: data.hasBots,
      lastActiveAt: data.lastActiveAt,
    });
  }
  found.sort((a, b) => (b.lastActiveAt || '').localeCompare(a.lastActiveAt || '') || b.sessionCount - a.sessionCount);
  return found;
}

function readProfileLink(canonicalRoot, origin, publicSubject) {
  if (origin !== MIDDLE_PLATFORM_ORIGIN) return null;
  const linkFile = path.join(canonicalRoot, PROFILE_LINK_FILE);
  const link = readJsonSmall(linkFile);
  if (!link) return null;
  if (
    link.version !== 1 ||
    typeof link.targetProfileId !== 'string' ||
    !HEX64.test(link.targetProfileId) ||
    link.issuer !== origin ||
    JSON.stringify(link.subject) !== JSON.stringify(publicSubject)
  ) {
    throw Error('IDENTITY_PROFILE_LINK_INVALID');
  }
  const base = path.dirname(canonicalRoot);
  const targetRoot = path.join(base, link.targetProfileId);
  if (!isRealDir(targetRoot)) throw Error('IDENTITY_PROFILE_LINK_INVALID');
  const targetOwner = readJsonSmall(path.join(targetRoot, 'identity-owner.json'));
  const expectedOwner = { version: 1, issuer: origin, subject: publicSubject };
  if (!targetOwner || JSON.stringify(targetOwner) !== JSON.stringify(expectedOwner)) {
    throw Error('IDENTITY_PROFILE_LINK_INVALID');
  }
  return {
    profileId: link.targetProfileId,
    root: targetRoot,
    migratedFrom: typeof link.sourceEmail === 'string' ? link.sourceEmail : '',
  };
}

function isMigrationDismissed(canonicalRoot) {
  const file = path.join(canonicalRoot, MIGRATION_DISMISSED_FILE);
  try {
    const val = readJsonSmall(file);
    return val?.version === 1 && val?.dismissed === true;
  } catch {
    return false;
  }
}

function dismissMigration(canonicalRoot) {
  assertNotSymlinkDir(canonicalRoot);
  fs.mkdirSync(canonicalRoot, { recursive: true });
  atomic(path.join(canonicalRoot, MIGRATION_DISMISSED_FILE), {
    version: 1,
    dismissed: true,
    dismissedAt: new Date().toISOString(),
  });
}

function sameContent(a, b) {
  if (fs.statSync(a).size !== fs.statSync(b).size) return false;
  const left = Buffer.allocUnsafe(128 * 1024), right = Buffer.allocUnsafe(left.length);
  const fd = fs.openSync(a, 'r');
  try {
    const other = fs.openSync(b, 'r');
    try {
      for (;;) {
        const n = fs.readSync(fd, left);
        if (fs.readSync(other, right) !== n || !left.subarray(0,n).equals(right.subarray(0,n))) return false;
        if (!n) return true;
      }
    } finally { fs.closeSync(other); }
  } finally { fs.closeSync(fd); }
}

// Only publish a fully copied file. A crash before publication leaves no final
// name; a retry walks existing directories again, without replacing originals.
function copyTreeNoClobber(src, dst) {
  if (!exists(src)) return 0;
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) return 0;
  if (st.isFile()) {
    if (exists(dst)) {
      const target = fs.lstatSync(dst);
      if (!target.isFile() || target.isSymbolicLink()) throw Error('LEGACY_PROFILE_FILE_CONFLICT');
      if (!sameContent(src, dst)) throw Error('LEGACY_PROFILE_FILE_CONFLICT');
      return 0;
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = path.join(path.dirname(dst), '.migration-' + randomUUID() + '.tmp');
    try {
      fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
      if (!sameContent(src, tmp)) throw Error('LEGACY_PROFILE_COPY_INCOMPLETE');
      fs.linkSync(tmp, dst);
    } finally { if (exists(tmp)) fs.unlinkSync(tmp); }
    return 1;
  }
  if (!st.isDirectory()) return 0;
  assertNotSymlinkDir(dst);
  fs.mkdirSync(dst, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    count += copyTreeNoClobber(path.join(src, entry.name), path.join(dst, entry.name));
  }
  return count;
}

function normalizeWsPath(p) {
  if (typeof p !== 'string') return '';
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function mergeNewSessions(sourceHome, targetHome) {
  const result = { copiedSessions: 0, copiedAttachments: 0, mergedWorkspaces: 0 };
  if (!isRealDir(sourceHome) || !isRealDir(targetHome)) return result;

  // 1. Copy newly created sessions without overwriting anything in targetHome
  const srcSessions = path.join(sourceHome, 'sessions');
  const dstSessions = path.join(targetHome, 'sessions');
  if (isRealDir(srcSessions)) {
    assertNotSymlinkDir(dstSessions);
    for (const wsEntry of fs.readdirSync(srcSessions, { withFileTypes: true })) {
      if (wsEntry.isSymbolicLink() || !wsEntry.isDirectory()) continue;
      const srcWsDir = path.join(srcSessions, wsEntry.name);
      const dstWsDir = path.join(dstSessions, wsEntry.name);
      assertNotSymlinkDir(dstWsDir);
      for (const item of fs.readdirSync(srcWsDir, { withFileTypes: true })) {
        if (item.isSymbolicLink()) continue;
        const srcItem = path.join(srcWsDir, item.name);
        const dstItem = path.join(dstWsDir, item.name);
        if (!item.isDirectory() && !(item.isFile() && item.name.endsWith('.jsonl'))) continue;
        if (item.isDirectory()) {
          assertNotSymlinkDir(srcItem);
          assertNotSymlinkDir(dstItem);
          const a = path.join(srcItem, 'events.jsonl'), b = path.join(dstItem, 'events.jsonl');
          // A pre-existing independent session wins. Never mix its files with
          // another session. A torn prefix, however, is not a complete session.
          if (exists(a) && exists(b)) {
            const sa = fs.lstatSync(a), sb = fs.lstatSync(b);
            if (!sa.isFile() || !sb.isFile()) throw Error('LEGACY_PROFILE_FILE_CONFLICT');
            if (!sameContent(a, b)) {
              if (sb.size < sa.size) throw Error('LEGACY_PROFILE_FILE_CONFLICT');
              continue;
            }
          }
        }
        if (copyTreeNoClobber(srcItem, dstItem) > 0) result.copiedSessions++;
      }
    }
  }

  // 2. Copy attachments created in the temporary profile without clobbering
  const srcAtt = path.join(sourceHome, 'attachments');
  const dstAtt = path.join(targetHome, 'attachments');
  if (isRealDir(srcAtt)) {
    result.copiedAttachments = copyTreeNoClobber(srcAtt, dstAtt);
  }

  // 3. Merge workspace.json entries that reference sessions from sourceHome
  const srcWsFile = path.join(sourceHome, 'storages', 'workspace.json');
  const dstWsFile = path.join(targetHome, 'storages', 'workspace.json');
  if (exists(srcWsFile) && !fs.lstatSync(srcWsFile).isSymbolicLink()) {
    let srcWs = null;
    try {
      srcWs = JSON.parse(fs.readFileSync(srcWsFile, 'utf8'));
    } catch { throw Error('LEGACY_PROFILE_WORKSPACE_INVALID'); }
    const srcTables = srcWs?.tables?.workspaces;
    if (srcTables && typeof srcTables === 'object') {
      const nonEmptyWorkspaces = Object.entries(srcTables).filter(
        ([, w]) => w && typeof w.path === 'string' && Array.isArray(w.sessionIds) && w.sessionIds.length > 0,
      );
      if (nonEmptyWorkspaces.length > 0) {
        if (!exists(dstWsFile)) {
          fs.mkdirSync(path.dirname(dstWsFile), { recursive: true });
          atomic(dstWsFile, srcWs);
          result.mergedWorkspaces = nonEmptyWorkspaces.length;
        } else if (!fs.lstatSync(dstWsFile).isSymbolicLink()) {
          let dstWs = null;
          try {
            dstWs = JSON.parse(fs.readFileSync(dstWsFile, 'utf8'));
          } catch { throw Error('LEGACY_PROFILE_WORKSPACE_INVALID'); }
          if (!dstWs?.tables?.workspaces || typeof dstWs.tables.workspaces !== 'object') throw Error('LEGACY_PROFILE_WORKSPACE_INVALID');
          if (dstWs?.tables?.workspaces && typeof dstWs.tables.workspaces === 'object') {
            const backupFile = path.join(targetHome, 'storages', 'workspace.pre-migration.json');
            if (!exists(backupFile)) {
              fs.copyFileSync(dstWsFile, backupFile, fs.constants.COPYFILE_EXCL);
            }
            dstWs.global = dstWs.global || {};
            dstWs.global.workspaceIds = Array.isArray(dstWs.global.workspaceIds) ? dstWs.global.workspaceIds : [];
            const byPath = new Map();
            for (const [id, w] of Object.entries(dstWs.tables.workspaces)) {
              if (w && typeof w.path === 'string') byPath.set(normalizeWsPath(w.path), id);
            }
            let changed = false;
            for (const [srcId, ws] of nonEmptyWorkspaces) {
              const key = normalizeWsPath(ws.path);
              const existingId = byPath.get(key);
              if (existingId) {
                const target = dstWs.tables.workspaces[existingId];
                target.sessionIds = Array.isArray(target.sessionIds) ? target.sessionIds : [];
                const seen = new Set(target.sessionIds);
                for (const sid of ws.sessionIds) {
                  if (typeof sid === 'string' && !seen.has(sid)) {
                    target.sessionIds.push(sid);
                    seen.add(sid);
                    changed = true;
                  }
                }
              } else {
                const nextId = dstWs.tables.workspaces[srcId] ? randomUUID() : srcId;
                dstWs.tables.workspaces[nextId] = { ...ws, sessionIds: [...ws.sessionIds] };
                if (!dstWs.global.workspaceIds.includes(nextId)) dstWs.global.workspaceIds.push(nextId);
                byPath.set(key, nextId);
                changed = true;
                result.mergedWorkspaces++;
              }
            }
            if (changed) atomic(dstWsFile, dstWs);
          }
        }
      }
    }
  }

  return result;
}

function migrateLegacyProfile({ userData, origin, publicSubject, ztProfileId, legacyProfileId, fault = () => {} }) {
  if (origin !== MIDDLE_PLATFORM_ORIGIN) throw Error('LEGACY_PROFILE_MIGRATION_UNSUPPORTED');
  if (!HEX64.test(ztProfileId) || !HEX64.test(legacyProfileId) || ztProfileId === legacyProfileId) {
    throw Error('LEGACY_PROFILE_INVALID');
  }

  const base = path.join(userData, 'identity-profiles');
  const ztRoot = path.join(base, ztProfileId);
  const legacyRoot = path.join(base, legacyProfileId);
  for (const dir of [userData, base, legacyRoot, ztRoot]) assertNotSymlinkDir(dir);
  if (!isRealDir(legacyRoot)) throw Error('LEGACY_PROFILE_NOT_FOUND');

  const newOwner = { version: 1, issuer: origin, subject: publicSubject };
  const linkFile = path.join(ztRoot, PROFILE_LINK_FILE);
  const existingLink = readJsonSmall(linkFile);
  if (existingLink) {
    if (
      existingLink.version === 1 &&
      existingLink.targetProfileId === legacyProfileId &&
      existingLink.issuer === origin &&
      JSON.stringify(existingLink.subject) === JSON.stringify(publicSubject)
    ) {
      return {
        profileId: legacyProfileId,
        root: legacyRoot,
        sourceEmail: existingLink.sourceEmail || '',
        alreadyMigrated: true,
        mergeResult: { copiedSessions: 0, copiedAttachments: 0, mergedWorkspaces: 0 },
      };
    }
    throw Error('LEGACY_PROFILE_ALREADY_LINKED');
  }

  const legacyOwnerFile = path.join(legacyRoot, 'identity-owner.json');
  const legacyOwner = readJsonSmall(legacyOwnerFile);
  if (!legacyOwner) throw Error('LEGACY_PROFILE_NOT_FOUND');

  const receiptFile = path.join(legacyRoot, MIGRATION_RECEIPT_FILE);
  const existingReceipt = readJsonSmall(receiptFile);
  let sourceOwner = null;
  let sourceEmail = '';

  const isLegacy47Owner =
    legacyOwner.version === 1 &&
    legacyOwner.issuer === LEGACY_CANVAS_ORIGIN &&
    legacyOwner.subject?.type === 'naumi-email-v1' &&
    typeof legacyOwner.subject.value === 'string' &&
    legacyOwner.subject.value.trim().length > 0;

  const isOwnRecovery =
    JSON.stringify(legacyOwner) === JSON.stringify(newOwner) &&
    existingReceipt?.version === 1 &&
    existingReceipt?.sourceProfileId === legacyProfileId &&
    existingReceipt?.targetProfileId === ztProfileId;

  if (isLegacy47Owner) {
    sourceOwner = legacyOwner;
    sourceEmail = legacyOwner.subject.value;
  } else if (isOwnRecovery) {
    sourceOwner = existingReceipt.sourceOwner;
    sourceEmail = existingReceipt.sourceOwner?.subject?.value || '';
  } else {
    throw Error('LEGACY_PROFILE_ALREADY_CLAIMED');
  }

  const legacyHomes = resolveHarnessHomes(legacyRoot);
  const ztHomes = resolveHarnessHomes(ztRoot);
  for (const h of [...legacyHomes.allHomes, ...ztHomes.allHomes]) {
    assertBackendNotRunning(h);
  }

  fs.mkdirSync(ztRoot, { recursive: true });
  const ztOwnerFile = path.join(ztRoot, 'identity-owner.json');
  const ztOwner = readJsonSmall(ztOwnerFile);
  if (ztOwner && JSON.stringify(ztOwner) !== JSON.stringify(newOwner)) {
    throw Error('IDENTITY_OWNER_MISMATCH');
  }
  if (!ztOwner) atomic(ztOwnerFile, newOwner);

  const mergeResult = mergeNewSessions(ztHomes.activeHome, legacyHomes.activeHome);
  // Transition stale legacy 47 account-models-managed.json so middle-platform bootstrap does not fail with ACCOUNT_MODEL_STATE_INVALID.
  const legacyModelMarker = path.join(legacyRoot, 'account-models-managed.json');
  const ztModelMarker = path.join(ztRoot, 'account-models-managed.json');
  const expectedMpSubject = 'zt-user:' + publicSubject.value;
  if (exists(legacyModelMarker) && !fs.lstatSync(legacyModelMarker).isSymbolicLink()) {
    let oldMarker = null;
    try { oldMarker = readJsonSmall(legacyModelMarker); } catch {}
    if (oldMarker && oldMarker.version === 1 && oldMarker.origin === LEGACY_CANVAS_ORIGIN) {
      const markerBackup = path.join(legacyRoot, 'account-models-managed.legacy-47.json');
      if (!exists(markerBackup)) {
        try { fs.copyFileSync(legacyModelMarker, markerBackup, fs.constants.COPYFILE_EXCL); } catch {}
      }
      let adoptedZtMarker = null;
      if (exists(ztModelMarker) && !fs.lstatSync(ztModelMarker).isSymbolicLink()) {
        try {
          const candidate = readJsonSmall(ztModelMarker);
          if (candidate && candidate.version === 1 && candidate.origin === origin && candidate.subject === expectedMpSubject && Number.isSafeInteger(candidate.revision) && HEX64.test(candidate.deviceId)) {
            adoptedZtMarker = candidate;
          }
        } catch {}
      }
      if (adoptedZtMarker) atomic(legacyModelMarker, adoptedZtMarker);
      else fs.unlinkSync(legacyModelMarker);
    }
  }
  fault('after-merge');

  atomic(receiptFile, {
    version: 1,
    sourceProfileId: legacyProfileId,
    sourceOwner,
    targetProfileId: ztProfileId,
    targetOwner: newOwner,
    mergeResult,
    migratedAt: new Date().toISOString(),
  });
  fault('after-receipt');

  if (!isOwnRecovery) {
    atomic(legacyOwnerFile, newOwner);
  }
  fault('after-owner');

  atomic(linkFile, {
    version: 1,
    targetProfileId: legacyProfileId,
    issuer: origin,
    subject: publicSubject,
    sourceEmail,
    linkedAt: new Date().toISOString(),
  });

  const dismissedFile = path.join(ztRoot, MIGRATION_DISMISSED_FILE);
  try {
    if (exists(dismissedFile)) fs.unlinkSync(dismissedFile);
  } catch {}

  return {
    profileId: legacyProfileId,
    root: legacyRoot,
    sourceEmail,
    alreadyMigrated: false,
    mergeResult,
  };
}

module.exports = {
  LEGACY_CANVAS_ORIGIN,
  PROFILE_LINK_FILE,
  MIGRATION_RECEIPT_FILE,
  MIGRATION_DISMISSED_FILE,
  discoverLegacyProfiles,
  inspectProfileData,
  readProfileLink,
  isMigrationDismissed,
  dismissMigration,
  mergeNewSessions,
  migrateLegacyProfile,
};
