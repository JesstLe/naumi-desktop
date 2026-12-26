import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DesktopEnterpriseTransport } from './desktop-enterprise.js';
import contract from './business-contract.cjs';

const { actorKey, collections, commands, uuid, selectContext } = contract;
const hash = v => createHash('sha256').update(v).digest('hex');

const fields = {
  projects: ['id', 'name', 'description', 'status', 'ownerId', 'teamIds', 'revision', 'startDate', 'endDate', 'createdAt'],
  products: ['id', 'name', 'sku', 'brand', 'category', 'status', 'lifecycleState', 'lifecycleBeforeArchive', 'deletedAt', 'ownerId', 'supplierIds', 'imageIds', 'revision', 'description', 'createdAt'],
  requests: [
    'id', 'title', 'brief', 'productId', 'priority', 'deadline', 'status', 'reviewStatus',
    'reviewReason', 'reviewedBy', 'reviewedAt', 'projectId', 'ownerId', 'acceptorId',
    'preferredDesignerId', 'targetTeamId', 'specialty', 'requestType', 'deliveryPlan',
    'referenceSnapshot', 'thumbnailReferences', 'sharedOperationsReview', 'firstPublishedAt',
    'createdAt', 'revision',
  ],
  tasks: [
    'id', 'requestId', 'parentTaskId', 'splitFromTaskId', 'supersededAt', 'title', 'productionBrief',
    'assigneeId', 'assignedBy', 'assignedAt', 'reviewerId', 'status', 'dueDate', 'startDate', 'endDate',
    'plannedStartAt', 'plannedEndAt', 'claimedAt', 'actualStartedAt', 'startedAt',
    'productionProgress', 'progress', 'productionFinishedAt', 'completedAt',
    'queueOrder', 'queueAhead', 'archiveAssetId', 'archiveAssetIds', 'statusReason', 'latestChange',
    'skill', 'estimatedHours', 'grade', 'targetTeamId', 'revision',
  ],
  deliverables: ['id', 'taskId', 'name', 'status', 'latestSubmissionId', 'weight', 'autoAccepted'],
  submissions: ['id', 'taskId', 'deliverableId', 'version', 'createdAt', 'createdBy', 'assetId', 'description'],
  assets: ['id', 'taskId', 'productId', 'name', 'mimeType', 'size', 'url', 'createdBy', 'createdAt', 'purpose', 'removedFromProduct'],
  members: [
    'id', 'name', 'roles', 'teamId', 'active', 'grade', 'skills', 'dailyCapacity',
    'centralManaged', 'centralTitle', 'managedTeamIds', 'reviewTeamIds', 'canTakeDesignTasks',
    'orgDeptId', 'managerMemberId', 'revision',
  ],
  teams: ['id', 'name', 'kind', 'status', 'description', 'memberCount', 'employeeCount', 'revision'],
  comments: ['id', 'taskId', 'submissionId', 'authorId', 'body', 'text', 'kind', 'annotation', 'createdAt', 'resolved'],
  decisions: ['id', 'submissionId', 'taskId', 'reviewerId', 'outcome', 'stage', 'reason', 'attribution', 'createdAt'],
  collaborations: [
    'id', 'parentTaskId', 'parentTitle', 'createdBy', 'createdByName', 'brief', 'requestType',
    'deliveryPlan', 'required', 'state', 'childStatus', 'deadline', 'estimatedHours',
    'assigneeName', 'targetTeamId', 'targetTeamName', 'targetLeadNames',
    'confirmedBy', 'confirmedAt', 'files', 'createdAt', 'revision',
  ],
  requestReviews: ['id', 'requestId', 'reviewerId', 'outcome', 'reason', 'requestRevision', 'createdAt'],
  requestChanges: ['id', 'requestId', 'actorId', 'reason', 'beforeState', 'afterState', 'createdAt'],
  notifications: ['id', 'title', 'body', 'href', 'read', 'createdAt'],
  templates: [
    'id', 'taskId', 'requestId', 'title', 'specialty', 'requestType', 'colorTone',
    'designerId', 'designerName', 'designerTitle', 'requesterId', 'requesterName', 'requesterGroup',
    'coverAssetId', 'archiveAssetId', 'archiveAssetIds', 'previewAssetIds', 'contentSummary',
    'fileSizeBytes', 'downloadCount', 'requestCreatedAt', 'designCompletedAt', 'finalUploadedAt',
    'createdBy', 'createdAt', 'revision',
  ],
  satisfactions: ['id', 'taskId', 'requestId', 'designerId', 'raterId', 'period', 'rating', 'comment', 'autoDefaulted', 'createdAt'],
  schedules: ['id', 'taskId', 'memberId', 'title', 'startDate', 'endDate', 'hours', 'kind', 'capacityFactor', 'revision'],
  designDirectory: [
    'id', 'name', 'teamId', 'roles', 'centralManaged', 'centralTitle', 'managedTeamIds',
    'canTakeDesignTasks', 'grade', 'skills', 'dailyCapacity', 'active', 'availableForDispatch',
  ],
};

const ACTOR_FIELDS = [
  'id', 'name', 'tenantId', 'tenantName', 'roles', 'teamId',
  'centralManaged', 'centralTitle', 'managedTeamIds', 'reviewTeamIds',
  'dispatchTeamIds', 'canTakeDesignTasks', 'grade', 'skills', 'dailyCapacity',
  'operationsScope', 'operationsRequestsReadOnly',
];

const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj && obj[k] !== undefined).map(k => [k, obj[k]]));

function sanitizeOperationsScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return undefined;
  const out = {};
  if (typeof scope.readOnly === 'boolean') out.readOnly = scope.readOnly;
  return Object.keys(out).length ? out : undefined;
}

export function projectBusinessWorkspace(data) {
  actorKey(data?.actor);
  if (!Array.isArray(data.tasks)) throw Error('BUSINESS_WORKSPACE_INVALID');
  const actor = pick(data.actor, ACTOR_FIELDS);
  if (actor.operationsScope !== undefined) {
    const cleanScope = sanitizeOperationsScope(actor.operationsScope);
    if (cleanScope) actor.operationsScope = cleanScope;
    else delete actor.operationsScope;
  }
  if (data.operationsRequestsReadOnly === true) {
    actor.operationsRequestsReadOnly = true;
    actor.operationsScope = { ...(actor.operationsScope || {}), readOnly: true };
  }
  const sourceFor = k => (k === 'templates' ? (data.templates || data.assetTemplates || []) : (data[k] || []));
  return {
    actor,
    revision: data.revision,
    today: data.today,
    ...(data.operationsRequestsReadOnly !== undefined ? { operationsRequestsReadOnly: Boolean(data.operationsRequestsReadOnly) } : {}),
    ...Object.fromEntries(collections.map(k => [k, sourceFor(k).map(x => pick(x, fields[k]))])),
  };
}

function resolveInsideWorkspace(cwd, relPath, { mustExist = true } = {}) {
  if (!cwd) throw Error('BUSINESS_FILE_WORKSPACE_REQUIRED');
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
    throw Error('BUSINESS_FILE_INVALID');
  }
  const root = fs.realpathSync(cwd);
  const candidate = path.resolve(root, relPath);
  const rawRelative = path.relative(root, candidate);
  if (!rawRelative || rawRelative === '.' || rawRelative === '..' ||
      rawRelative.startsWith('..' + path.sep) || path.isAbsolute(rawRelative)) {
    throw Error('BUSINESS_FILE_OUTSIDE_WORKSPACE');
  }
  // Walk each segment inside root to reject symlinks even when pointing back inside root.
  const segments = rawRelative.split(path.sep).filter(Boolean);
  let cur = root;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (err) {
      if (err.code === 'ENOENT' && !mustExist) break;
      if (err.code === 'ENOENT') throw Error('BUSINESS_FILE_INVALID');
      throw err;
    }
    if (st.isSymbolicLink()) throw Error('BUSINESS_FILE_OUTSIDE_WORKSPACE');
    if (i < segments.length - 1 && !st.isDirectory()) throw Error('BUSINESS_FILE_INVALID');
    if (i === segments.length - 1) {
      if (mustExist && !st.isFile()) throw Error('BUSINESS_FILE_INVALID');
      if (!mustExist && st.isDirectory()) throw Error('BUSINESS_FILE_INVALID');
    }
  }
  if (mustExist) {
    const file = fs.realpathSync(candidate);
    const relative = path.relative(root, file);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw Error('BUSINESS_FILE_OUTSIDE_WORKSPACE');
    }
    return { root, target: file };
  }
  const parentDir = path.dirname(candidate);
  fs.mkdirSync(parentDir, { recursive: true });
  const realDir = fs.realpathSync(parentDir);
  const dirRel = path.relative(root, realDir);
  if (dirRel === '..' || dirRel.startsWith('..' + path.sep) || path.isAbsolute(dirRel)) {
    throw Error('BUSINESS_FILE_OUTSIDE_WORKSPACE');
  }
  const target = path.join(realDir, path.basename(candidate));
  if (fs.existsSync(target)) {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink()) throw Error('BUSINESS_FILE_OUTSIDE_WORKSPACE');
    if (st.isDirectory()) throw Error('BUSINESS_FILE_INVALID');
  }
  return { root, target };
}

function streamHashFd(fd, size, signal) {
  const hasher = createHash('sha256');
  const buf = Buffer.allocUnsafe(Math.min(1024 * 1024, Math.max(1, size)));
  let pos = 0;
  while (pos < size) {
    signal?.throwIfAborted?.();
    const toRead = Math.min(buf.length, size - pos);
    const n = fs.readSync(fd, buf, 0, toRead, pos);
    if (n <= 0) throw Error('BUSINESS_FILE_CHANGED');
    hasher.update(buf.subarray(0, n));
    pos += n;
  }
  return hasher.digest('hex');
}

export class BusinessTransport extends DesktopEnterpriseTransport {
  async perform(input, { signal } = {}) {
    const d = this.descriptor();
    if (!d) throw Error('BUSINESS_DESKTOP_LOGIN_REQUIRED');
    if (d.enterprise.business?.protocolVersion !== 1) throw Error('BUSINESS_DESKTOP_UPGRADE_REQUIRED');
    const timeoutMs = input.action === 'asset.upload' || input.action === 'asset.download' ? 300000 : 45000;
    let response;
    try {
      response = await this.request(`http://127.0.0.1:${d.port}${contract.ENDPOINT}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + d.token, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        redirect: 'error',
        signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]),
      });
    } catch {
      throw Error('BUSINESS_CONNECTION_LOST_NO_REPLAY');
    }
    const text = await response.text();
    if (text.length > 9 * 1024 * 1024) throw Error('BUSINESS_RESPONSE_TOO_LARGE');
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      throw Error('BUSINESS_RESPONSE_INVALID');
    }
    if (!response.ok || !result.ok) {
      throw Error(/^BUSINESS_[A-Z_]+$/.test(result.error || '') ? result.error : 'BUSINESS_CONNECTION_LOST_NO_REPLAY');
    }
    return result.data;
  }
}

export class BusinessRuntime {
  constructor({ transport, creation, workingDirectory }) {
    Object.assign(this, { transport, creation, workingDirectory });
  }

  bridgeFeatures() {
    try {
      const f = this.transport?.descriptor?.()?.enterprise?.business?.features;
      return Array.isArray(f) ? f : [];
    } catch {
      return [];
    }
  }

  async workspace(sessionId, signal) {
    const data = await this.transport.perform({ action: 'workspace', sessionId }, { signal });
    return { ...projectBusinessWorkspace(data.workspace), operationStoreReady: data.operationStoreReady === true };
  }

  async status(sessionId, { agent, signal } = {}) {
    let enterprise, creation = { configured: false, ready: false };
    try {
      const w = await this.workspace(sessionId, signal);
      enterprise = {
        ready: true,
        operationStoreReady: w.operationStoreReady,
        actor: w.actor,
        revision: w.revision,
        counts: Object.fromEntries(collections.map(k => [k, w[k].length])),
        commands: Object.entries(commands).map(([name, s]) => ({
          name,
          fields: s.fields,
          required: s.required,
          roleEligible: contract.mayCommand(w.actor, name),
        })),
        authorization: 'server rechecks each command; role eligibility is not object access',
        uploadRecovery: 'manual_if_unknown',
      };
    } catch (e) {
      enterprise = { ready: false, error: e.message };
    }
    if (agent && this.creation?.()) {
      try { creation = await this.creation().health(agent); }
      catch { creation = { configured: true, ready: false, error: 'CREATION_NOT_READY' }; }
    } else if (this.creation?.()) {
      try { creation = { configured: !!this.creation().readBinding(), ready: false, requiresSession: true }; }
      catch { creation = { configured: false, ready: false, error: 'CREATION_BINDING_NOT_READY' }; }
    }
    return { enterprise, creation };
  }

  async read(sessionId, { collection, id, query = '', offset = 0, limit = 20, projectId, requestId, taskId } = {}, signal) {
    if (!collections.includes(collection) || !Number.isInteger(offset) || offset < 0 ||
        !Number.isInteger(limit) || limit < 1 || limit > 50 || typeof query !== 'string' || query.length > 200) {
      throw Error('BUSINESS_QUERY_INVALID');
    }
    for (const v of [id, projectId, requestId, taskId]) {
      if (v && !uuid.test(v)) throw Error('BUSINESS_OBJECT_ID_INVALID');
    }
    const w = await this.workspace(sessionId, signal);
    const refs = selectContext(w, {
      ...(projectId ? { projectId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(taskId ? { taskId } : {}),
    });
    let items = w[collection];
    const reqs = new Set(w.requests.filter(x => !refs.projectId || x.projectId === refs.projectId).filter(x => !refs.requestId || x.id === refs.requestId).map(x => x.id));
    const tasks = new Set(w.tasks.filter(x => reqs.has(x.requestId)).filter(x => !refs.taskId || x.id === refs.taskId).map(x => x.id));
    if (refs.projectId || refs.requestId || refs.taskId) {
      if (collection === 'projects') items = items.filter(x => x.id === refs.projectId);
      if (collection === 'requests') items = items.filter(x => reqs.has(x.id));
      if (collection === 'tasks') items = items.filter(x => tasks.has(x.id));
      if (['deliverables', 'submissions', 'assets', 'comments', 'decisions'].includes(collection)) {
        items = items.filter(x => tasks.has(x.taskId) || (x.submissionId && w.submissions.some(s => s.id === x.submissionId && tasks.has(s.taskId))));
      }
      if (collection === 'collaborations') items = items.filter(x => tasks.has(x.id) || tasks.has(x.parentTaskId));
      if (collection === 'requestReviews' || collection === 'requestChanges') items = items.filter(x => reqs.has(x.requestId));
      if (collection === 'templates') items = items.filter(x => (x.taskId && tasks.has(x.taskId)) || (x.requestId && reqs.has(x.requestId)));
      if (collection === 'satisfactions') items = items.filter(x => (x.taskId && tasks.has(x.taskId)) || (x.requestId && reqs.has(x.requestId)));
      if (collection === 'schedules') items = items.filter(x => x.taskId && tasks.has(x.taskId));
    }
    if (id) {
      items = items.filter(x => x.id === id);
      if (!items.length) throw Error('BUSINESS_OBJECT_NOT_VISIBLE');
    }
    const q = query.trim().toLocaleLowerCase();
    if (q) {
      items = items.filter(x => [x.title, x.name, x.brief, x.description, x.sku, x.body, x.reason, x.contentSummary, x.designerName]
        .some(v => typeof v === 'string' && v.toLocaleLowerCase().includes(q)));
    }
    return {
      actor: actorKey(w.actor),
      revision: w.revision,
      collection,
      total: items.length,
      offset,
      items: items.slice(offset, offset + limit),
      nextOffset: offset + limit < items.length ? offset + limit : null,
    };
  }

  async context(sessionId, args, signal) {
    const action = args.action || 'read';
    if (!['read', 'select', 'clear'].includes(action)) throw Error('BUSINESS_CONTEXT_ACTION_INVALID');
    return this.transport.perform({
      action: 'context.' + action,
      sessionId,
      ...(action === 'read' ? {} : { expectedContextVersion: args.expectedVersion, selection: args.selection }),
    }, { signal });
  }

  async command(sessionId, args, signal) {
    const w = await this.workspace(sessionId, signal);
    return this.transport.perform({
      action: 'command',
      sessionId,
      expectedActor: actorKey(w.actor),
      command: args.command,
      input: args.input,
      operationId: args.operationId,
      ...(args.contextVersion === undefined ? {} : { expectedContextVersion: args.contextVersion }),
    }, { signal });
  }

  async operation(sessionId, args, signal) {
    if (!['read', 'recover'].includes(args.action)) throw Error('BUSINESS_OPERATION_ACTION_INVALID');
    return this.transport.perform({ action: 'operation.' + args.action, sessionId, operationId: args.operationId }, { signal });
  }

  async upload(sessionId, args, agent, signal) {
    const cwd = await this.workingDirectory(agent, signal);
    const { target: file } = resolveInsideWorkspace(cwd, args.path, { mustExist: true });
    const features = this.bridgeFeatures();
    const supportsStream = features.includes('stream-upload');
    const supportsMultipart = features.includes('multipart-upload');
    const purpose = args.purpose || 'reference';
    const maxSize = supportsStream
      ? (args.productId || (args.taskId && purpose === 'reference' && contract.isArchiveFileName?.(path.basename(file)))) && supportsMultipart
        ? contract.MAX_MULTIPART_UPLOAD
        : contract.MAX_DIRECT_UPLOAD
      : contract.MAX_FILE;

    const fd = fs.openSync(file, 'r');
    let filePayload;
    try {
      const s = fs.fstatSync(fd);
      if (!s.isFile() || s.size < 1 || s.size > maxSize) throw Error('BUSINESS_FILE_INVALID');
      const useLocalPath = supportsStream;
      if (useLocalPath) {
        const sha256 = streamHashFd(fd, s.size, signal);
        const after = fs.fstatSync(fd);
        const current = fs.lstatSync(file);
        if (after.size !== s.size || after.mtimeMs !== s.mtimeMs || current.isSymbolicLink() ||
            current.ino !== s.ino || current.dev !== s.dev || fs.realpathSync(file) !== file) {
          throw Error('BUSINESS_FILE_CHANGED');
        }
        filePayload = {
          name: path.basename(file),
          localPath: file,
          size: s.size,
          sha256,
          ...(args.taskId ? { taskId: args.taskId } : {}),
          ...(args.productId ? { productId: args.productId } : {}),
          purpose,
        };
      } else {
        const bytes = fs.readFileSync(fd);
        const after = fs.fstatSync(fd);
        const current = fs.lstatSync(file);
        if (after.size !== s.size || after.mtimeMs !== s.mtimeMs || current.isSymbolicLink() ||
            current.ino !== s.ino || current.dev !== s.dev || fs.realpathSync(file) !== file) {
          throw Error('BUSINESS_FILE_CHANGED');
        }
        filePayload = {
          name: path.basename(file),
          content: bytes.toString('base64'),
          sha256: hash(bytes),
          ...(args.taskId ? { taskId: args.taskId } : {}),
          ...(args.productId ? { productId: args.productId } : {}),
          purpose,
        };
      }
    } finally {
      fs.closeSync(fd);
    }

    const w = await this.workspace(sessionId, signal);
    return this.transport.perform({
      action: 'asset.upload',
      sessionId,
      expectedActor: actorKey(w.actor),
      operationId: args.operationId,
      file: filePayload,
      ...(args.contextVersion === undefined ? {} : { expectedContextVersion: args.contextVersion }),
    }, { signal });
  }

  async download(sessionId, args, agent, signal) {
    if (!['asset', 'task-archive', 'template'].includes(args?.kind)) throw Error('BUSINESS_DOWNLOAD_INVALID');
    if (typeof args.id !== 'string' || !uuid.test(args.id)) throw Error('BUSINESS_OBJECT_ID_INVALID');
    if (args.assetId !== undefined && args.assetId !== '') {
      if (args.kind !== 'task-archive') throw Error('BUSINESS_DOWNLOAD_INVALID');
      if (typeof args.assetId !== 'string' || !uuid.test(args.assetId)) throw Error('BUSINESS_OBJECT_ID_INVALID');
    }
    const cwd = await this.workingDirectory(agent, signal);
    const { target: targetPath } = resolveInsideWorkspace(cwd, args.path, { mustExist: false });
    const w = await this.workspace(sessionId, signal);
    return this.transport.perform({
      action: 'asset.download',
      sessionId,
      expectedActor: actorKey(w.actor),
      download: {
        kind: args.kind,
        id: args.id,
        ...(args.assetId ? { assetId: args.assetId } : {}),
        targetPath,
      },
    }, { signal });
  }
}
