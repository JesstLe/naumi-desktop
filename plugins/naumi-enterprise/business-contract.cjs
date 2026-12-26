'use strict';
// Shared by Desktop main and Host. Only domain actions, never arbitrary URLs/headers/SQL.
const ENDPOINT = '/enterprise/business';
const MAX_FILE = 20 * 1024 * 1024;
const MAX_DIRECT_UPLOAD = 128 * 1024 * 1024;
const MAX_MULTIPART_UPLOAD = 1024 * 1024 * 1024;
const MULTIPART_PART_BYTES = 8 * 1024 * 1024;
const MAX_BODY = 29 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z']);

function isArchiveFileName(name) {
  if (typeof name !== 'string') return false;
  const dot = name.lastIndexOf('.');
  if (dot < 1) return false;
  return ARCHIVE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const ASSIGN_FIELDS = [
  'id', 'revision', 'assigneeId', 'assigneeIds', 'reviewerId',
  'startDate', 'endDate', 'plannedStartAt', 'plannedEndAt',
  'estimatedHours', 'hours', 'reason',
];

const commands = {
  // Projects
  'project.save': {
    roles: ['governance'],
    collection: 'projects',
    fields: ['id', 'revision', 'name', 'description', 'ownerId', 'teamIds', 'startDate', 'endDate'],
    required: ['name', 'ownerId', 'teamIds'],
  },
  'project.transition': {
    roles: ['governance'],
    collection: 'projects',
    fields: ['id', 'revision', 'status', 'reason'],
    required: ['id', 'revision', 'status', 'reason'],
  },

  // Products
  'product.save': {
    roles: ['operations', 'owner'],
    collection: 'products',
    fields: ['id', 'revision', 'name', 'sku', 'brand', 'category', 'description', 'ownerId', 'supplierIds', 'imageIds'],
    required: ['name', 'sku'],
  },
  'product.transition': {
    roles: ['operations', 'owner'],
    collection: 'products',
    fields: ['id', 'revision', 'state', 'reason'],
    required: ['id', 'revision', 'state', 'reason'],
  },
  'product.archive': {
    roles: ['operations', 'owner'],
    collection: 'products',
    fields: ['id', 'revision', 'archived', 'reason'],
    required: ['id', 'revision', 'archived'],
  },

  // Requests
  'request.save': {
    roles: ['operations', 'owner'],
    collection: 'requests',
    fields: [
      'id', 'revision', 'productId', 'brand', 'productName', 'sku', 'title', 'brief',
      'priority', 'deadline', 'projectId', 'acceptorId', 'targetTeamId', 'deliverables',
      'specialty', 'requestType', 'deliveryPlan', 'estimatedHours', 'grade', 'skill',
      'imageIds', 'preferredDesignerId',
    ],
    required: ['title', 'brief', 'deadline'],
  },
  'request.publish': {
    roles: ['operations', 'owner'],
    collection: 'requests',
    fields: ['id', 'revision'],
    required: ['id', 'revision'],
  },
  'request.withdraw': {
    roles: ['operations', 'owner'],
    collection: 'requests',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision'],
  },
  'request.change': {
    roles: ['operations', 'owner'],
    collection: 'requests',
    fields: ['id', 'revision', 'reason', 'title', 'requestType', 'deadline', 'brief', 'projectId', 'addDeliverables', 'taskId'],
    required: ['id', 'revision', 'reason'],
  },
  'request.cancel': {
    roles: ['operations', 'owner'],
    collection: 'requests',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision', 'reason'],
  },
  'request.delete': {
    roles: ['operations', 'owner'],
    collection: 'requests',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision'],
  },
  'request.designEdit': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'requests',
    fields: ['id', 'revision', 'taskRevision', 'title', 'brief', 'deadline', 'estimatedHours', 'reason', 'spec'],
    required: ['id', 'revision', 'taskRevision', 'title', 'brief', 'deadline', 'estimatedHours', 'reason'],
  },

  // Tasks (designer & supervisor)
  'task.recommend': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'startDate', 'endDate', 'estimatedHours', 'plannedStartAt', 'plannedEndAt'],
    required: ['id'],
  },
  'task.assign': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ASSIGN_FIELDS,
    required: ['id', 'revision', 'startDate', 'endDate', 'estimatedHours'],
  },
  'task.assignBatch': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['assignments'],
    required: ['assignments'],
  },
  'task.selfClaim': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'plannedStartAt', 'plannedEndAt'],
    required: ['id', 'revision'],
  },
  'task.claim': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'startNow', 'actualStartedAt'],
    required: ['id', 'revision'],
  },
  'task.decline': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision', 'reason'],
  },
  'task.start': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'actualStartedAt'],
    required: ['id', 'revision'],
  },
  'task.progress': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'progress', 'reason'],
    required: ['id', 'revision', 'progress'],
  },
  'task.finish': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision'],
  },
  'task.archive': {
    roles: ['producer'],
    collection: 'tasks',
    fields: ['id', 'revision', 'assetId', 'assetIds'],
    required: ['id', 'revision'],
  },
  'task.pause': {
    roles: ['designer', 'design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision', 'reason'],
  },
  'task.resume': {
    roles: ['designer', 'design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision', 'reason'],
  },
  'task.plan': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'title', 'brief', 'deadline', 'estimatedHours', 'reason'],
    required: ['id', 'revision', 'title', 'brief', 'deadline', 'estimatedHours', 'reason'],
  },
  'task.designEdit': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: [
      'id', 'revision', 'title', 'requestType', 'brief', 'deadline', 'reason',
      'addDeliverables', 'renameDeliverables', 'removeDeliverableIds',
    ],
    required: ['id', 'revision', 'title', 'brief', 'deadline'],
  },
  'task.adjustDeadline': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'deadline', 'reason'],
    required: ['id', 'revision', 'deadline'],
  },
  'task.split': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason', 'parts'],
    required: ['id', 'revision', 'reason', 'parts'],
  },
  'task.cancel': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision', 'reason'],
  },
  'task.rejectRequest': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'revision', 'reason'],
    required: ['id', 'revision', 'reason'],
  },
  'task.remindAcceptance': {
    roles: ['designer', 'design_admin', 'director', 'owner'],
    collection: 'tasks',
    fields: ['id', 'note'],
    required: ['id'],
  },

  // Cross-group collaboration
  'collaboration.create': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'collaborations',
    fields: ['parentTaskId', 'revision', 'brief', 'deadline', 'targetTeamId', 'requestType', 'deliveryPlan', 'estimatedHours', 'grade'],
    required: ['parentTaskId', 'revision', 'brief', 'deadline', 'targetTeamId', 'requestType', 'deliveryPlan', 'estimatedHours'],
  },
  'collaboration.decide': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'collaborations',
    fields: ['id', 'revision', 'outcome', 'reason', 'submissions'],
    required: ['id', 'revision', 'outcome', 'reason', 'submissions'],
  },
  'collaboration.waive': {
    roles: ['design_admin', 'director', 'owner'],
    collection: 'collaborations',
    fields: ['id', 'revision', 'reason', 'releaseDependency'],
    required: ['id', 'revision', 'reason', 'releaseDependency'],
  },

  // Delivery / review / templates / notifications
  'deliverable.submit': {
    roles: ['producer'],
    collection: 'deliverables',
    fields: ['id', 'assetId', 'description'],
    required: ['id', 'assetId'],
  },
  'review.comment': {
    roles: ['designer', 'reviewer', 'operations', 'design_admin', 'director', 'owner'],
    collection: 'comments',
    fields: ['submissionId', 'body', 'kind', 'annotation'],
    required: ['submissionId', 'body'],
  },
  'review.resolve': {
    roles: ['designer', 'reviewer', 'operations', 'design_admin', 'director', 'owner'],
    collection: 'comments',
    fields: ['id', 'resolved'],
    required: ['id', 'resolved'],
  },
  'template.create': {
    roles: ['designer', 'design_admin', 'director', 'owner'],
    collection: 'templates',
    fields: [
      'taskId', 'title', 'specialty', 'requestType', 'colorTone',
      'previewAssetIds', 'coverAssetId', 'archiveAssetId', 'archiveAssetIds', 'contentSummary',
    ],
    required: ['taskId'],
  },
  'template.archive': {
    roles: ['designer', 'design_admin', 'director', 'owner'],
    collection: 'templates',
    fields: ['id', 'revision'],
    required: ['id', 'revision'],
  },
  'notification.read': {
    roles: ['any'],
    collection: 'notifications',
    fields: ['id'],
    required: ['id'],
  },
  'notification.readAll': {
    roles: ['any'],
    collection: 'notifications',
    fields: [],
    required: [],
  },
};

const collections = [
  'projects', 'products', 'requests', 'tasks', 'deliverables', 'submissions', 'assets',
  'members', 'teams', 'comments', 'decisions',
  'collaborations', 'requestReviews', 'requestChanges', 'notifications', 'templates',
  'satisfactions', 'schedules', 'designDirectory',
];

const SINGLE_UUID_KEYS = [
  'id', 'productId', 'projectId', 'assetId', 'ownerId', 'assigneeId', 'reviewerId',
  'acceptorId', 'preferredDesignerId', 'taskId', 'parentTaskId', 'submissionId',
  'coverAssetId', 'archiveAssetId',
];

const UUID_ARRAY_KEYS = [
  'supplierIds', 'imageIds', 'removeDeliverableIds', 'previewAssetIds',
  'archiveAssetIds', 'submissions',
];

const READONLY_BLOCKED_COMMAND = /^(request|task|review|deliverable|delivery|collaboration|schedule)\./;

function fail(code) { throw Error(code); }
function object(v) { return Boolean(v && typeof v === 'object' && !Array.isArray(v)); }
function only(v, keys) {
  if (!object(v) || Object.keys(v).some(k => !keys.includes(k))) fail('BUSINESS_INPUT_INVALID');
}
function sessionId(value) {
  if (typeof value !== 'string' || !value || value.length > 200) fail('BUSINESS_SESSION_REQUIRED');
  return value;
}
function actorKey(actor) {
  if (!actor || !uuid.test(actor.id ?? '') || !uuid.test(actor.tenantId ?? '')) fail('BUSINESS_ACTOR_INVALID');
  return { id: actor.id, tenantId: actor.tenantId };
}
const sameActor = (a, b) => a?.id === b?.id && a?.tenantId === b?.tenantId;

/** Design directors oversee teams and do not take/produce tasks unless also granted designer. */
function isNonProducingDirector(actor) {
  const roles = actor?.roles || [];
  return !roles.includes('designer') && (roles.includes('director') || actor?.centralTitle === 'design_director');
}

function mayProduceDesign(actor) {
  const roles = actor?.roles || [];
  if (isNonProducingDirector(actor)) return false;
  return roles.includes('designer') || roles.includes('design_admin');
}

function mayCommand(actor, name) {
  const spec = commands[name];
  if (!spec || !actor) return false;
  if ((actor.operationsScope?.readOnly === true || actor.operationsRequestsReadOnly === true) &&
      READONLY_BLOCKED_COMMAND.test(name)) {
    return false;
  }
  const roles = actor.roles || [];
  return spec.roles.some(r => {
    if (r === 'any') return true;
    if (r === 'governance') {
      return actor.centralManaged ? actor.centralTitle === 'system_admin' : roles.includes('owner');
    }
    if (r === 'producer') return mayProduceDesign(actor);
    if (r === 'operations') return roles.includes('operations') || roles.includes('operations_lead');
    if (r === 'reviewer') return roles.includes('reviewer') || roles.includes('design_admin');
    return roles.includes(r);
  });
}

function validateUuidArray(value, { min = 0, max = Infinity } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail('BUSINESS_INPUT_INVALID');
  for (const item of value) {
    if (typeof item !== 'string' || !uuid.test(item)) fail('BUSINESS_OBJECT_ID_INVALID');
  }
}

function validateAssignFields(input) {
  const hasSingle = input.assigneeId !== undefined && input.assigneeId !== null && input.assigneeId !== '';
  const hasMulti = input.assigneeIds !== undefined;
  if (!hasSingle && !hasMulti) fail('BUSINESS_COMMAND_FIELD_REQUIRED');
  if (hasMulti) validateUuidArray(input.assigneeIds, { min: 1, max: 5 });
  const hrs = input.estimatedHours !== undefined ? input.estimatedHours : input.hours;
  if (typeof hrs !== 'number' || !Number.isFinite(hrs) || hrs < 0.25 || hrs > 1000) {
    fail('BUSINESS_INPUT_INVALID');
  }
}

function command(name, input) {
  const spec = commands[name];
  if (!spec) fail('BUSINESS_COMMAND_UNSUPPORTED');
  only(input, spec.fields);
  for (const key of spec.required) {
    if (name === 'task.assign' && key === 'estimatedHours' &&
        input.hours !== undefined && input.hours !== null && input.hours !== '') {
      continue;
    }
    if (name === 'task.designEdit' && key === 'brief') {
      if (input.brief === undefined || input.brief === null) fail('BUSINESS_COMMAND_FIELD_REQUIRED');
      if (typeof input.brief !== 'string') fail('BUSINESS_INPUT_INVALID');
      continue;
    }
    if (input[key] === undefined || input[key] === null || input[key] === '') {
      fail('BUSINESS_COMMAND_FIELD_REQUIRED');
    }
  }
  for (const key of SINGLE_UUID_KEYS) {
    if (input[key] != null && input[key] !== '' && (typeof input[key] !== 'string' || !uuid.test(input[key]))) {
      fail('BUSINESS_OBJECT_ID_INVALID');
    }
  }
  for (const key of UUID_ARRAY_KEYS) {
    if (input[key] !== undefined) validateUuidArray(input[key]);
  }
  if (spec.fields.includes('revision') && (input.id || spec.required.includes('revision'))) {
    if (!Number.isSafeInteger(input.revision) || input.revision < 1) fail('BUSINESS_REVISION_REQUIRED');
  }
  if (name === 'request.save' && !input.id && !input.specialty && (!Array.isArray(input.deliverables) || !input.deliverables.length)) {
    fail('BUSINESS_DELIVERY_SPEC_REQUIRED');
  }
  if (name === 'request.designEdit') {
    if (!Number.isSafeInteger(input.taskRevision) || input.taskRevision < 1) fail('BUSINESS_REVISION_REQUIRED');
  }
  if (name === 'product.archive' && typeof input.archived !== 'boolean') {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (name === 'task.assign') {
    validateAssignFields(input);
  }
  if (name === 'task.assignBatch') {
    if (!Array.isArray(input.assignments) || input.assignments.length < 1 || input.assignments.length > 30) {
      fail('BUSINESS_INPUT_INVALID');
    }
    const seenIds = new Set();
    for (const item of input.assignments) {
      command('task.assign', item);
      if (seenIds.has(item.id)) fail('BUSINESS_INPUT_INVALID');
      seenIds.add(item.id);
    }
  }
  if (name === 'task.claim' && input.startNow !== undefined && typeof input.startNow !== 'boolean') {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (name === 'task.progress' && (!Number.isInteger(input.progress) || input.progress < 0 || input.progress > 99)) {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (name === 'task.archive') {
    const hasIds = input.assetIds !== undefined;
    const hasSingle = input.assetId !== undefined && input.assetId !== null && input.assetId !== '';
    if (!hasIds && !hasSingle) fail('BUSINESS_COMMAND_FIELD_REQUIRED');
    if (hasIds) validateUuidArray(input.assetIds, { min: 0, max: 20 });
  }
  if (name === 'task.designEdit' && input.renameDeliverables !== undefined) {
    if (!Array.isArray(input.renameDeliverables)) fail('BUSINESS_INPUT_INVALID');
    for (const entry of input.renameDeliverables) {
      only(entry, ['id', 'name']);
      if (typeof entry.id !== 'string' || !uuid.test(entry.id)) fail('BUSINESS_OBJECT_ID_INVALID');
      if (typeof entry.name !== 'string' || !entry.name.trim()) fail('BUSINESS_INPUT_INVALID');
    }
  }
  if (name === 'task.split') {
    if (!Array.isArray(input.parts) || input.parts.length < 2 || input.parts.length > 10) {
      fail('BUSINESS_INPUT_INVALID');
    }
    for (const part of input.parts) {
      only(part, ['title', 'brief', 'estimatedHours', 'deadline', 'deliverableIds']);
      validateUuidArray(part.deliverableIds, { min: 1 });
    }
  }
  if (name === 'collaboration.decide' && !['accepted', 'rejected'].includes(input.outcome)) {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (name === 'collaboration.waive' && input.releaseDependency !== true) {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (name === 'review.comment' && input.kind !== undefined && !['comment', 'issue'].includes(input.kind)) {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (name === 'review.resolve' && typeof input.resolved !== 'boolean') {
    fail('BUSINESS_INPUT_INVALID');
  }
  if (Buffer.byteLength(JSON.stringify(input)) > 128 * 1024) fail('BUSINESS_COMMAND_TOO_LARGE');
  return { name, input };
}

function selectContext(workspace, input) {
  only(input, ['projectId', 'requestId', 'taskId']);
  const refs = {};
  for (const [field, kind] of [['projectId', 'projects'], ['requestId', 'requests'], ['taskId', 'tasks']]) {
    if (input[field]) {
      if (!uuid.test(input[field]) || !(workspace[kind] || []).some(x => x.id === input[field])) {
        fail('BUSINESS_CONTEXT_NOT_VISIBLE');
      }
      refs[field] = input[field];
    }
  }
  const task = workspace.tasks?.find(x => x.id === refs.taskId);
  const request = workspace.requests?.find(x => x.id === (task?.requestId || refs.requestId));
  if (task && refs.requestId && task.requestId !== refs.requestId ||
      request && refs.projectId && request.projectId !== refs.projectId) {
    fail('BUSINESS_CONTEXT_RELATION_MISMATCH');
  }
  if (task && task.requestId) refs.requestId = task.requestId;
  if (request?.projectId) refs.projectId = request.projectId;
  // Reject an inferred parent hidden by an inconsistent/partial upstream projection.
  for (const [field, kind] of [['projectId', 'projects'], ['requestId', 'requests']]) {
    if (refs[field] && !(workspace[kind] || []).some(x => x.id === refs[field])) {
      fail('BUSINESS_CONTEXT_PARENT_NOT_VISIBLE');
    }
  }
  return refs;
}

function checkTaskHierarchy(workspace, refs, taskId, requestId, projectId) {
  if (taskId) {
    const task = workspace.tasks?.find(x => x.id === taskId);
    if (!task) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    requestId = task.requestId;
  }
  if (requestId) {
    const request = workspace.requests?.find(x => x.id === requestId);
    if (!request) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    projectId = request.projectId;
  }
  if (refs.taskId && taskId && refs.taskId !== taskId ||
      refs.requestId && requestId && refs.requestId !== requestId ||
      refs.projectId && projectId && refs.projectId !== projectId) {
    fail('BUSINESS_CONTEXT_TARGET_MISMATCH');
  }
}

function contextAllows(workspace, context, name, input) {
  if (!context) return;
  const refs = context.refs || {};
  if (name === 'notification.read' || name === 'notification.readAll') return;
  if (name === 'task.assignBatch') {
    for (const item of input.assignments || []) {
      checkTaskHierarchy(workspace, refs, item.id, undefined, undefined);
    }
    return;
  }
  let taskId, requestId, projectId;
  if (name === 'request.save' && !input.id && (refs.requestId || refs.taskId || refs.projectId && input.projectId !== refs.projectId)) {
    fail('BUSINESS_CONTEXT_TARGET_MISMATCH');
  }
  if (name.startsWith('product.') && refs.requestId) {
    const request = workspace.requests?.find(x => x.id === refs.requestId);
    if (!request || request.productId !== input.id) fail('BUSINESS_CONTEXT_TARGET_MISMATCH');
    return;
  }
  if (name === 'collaboration.create') {
    taskId = input.parentTaskId;
  } else if (name === 'collaboration.decide' || name === 'collaboration.waive') {
    const collab = workspace.collaborations?.find(x => x.id === input.id);
    const task = workspace.tasks?.find(x => x.id === input.id) || (collab && workspace.tasks?.find(x => x.id === collab.parentTaskId));
    if (!task && !collab) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    const parentId = collab?.parentTaskId || task?.parentTaskId;
    if (refs.taskId && refs.taskId !== input.id && refs.taskId !== parentId) {
      fail('BUSINESS_CONTEXT_TARGET_MISMATCH');
    }
    requestId = task?.requestId;
    if (requestId) {
      const request = workspace.requests?.find(x => x.id === requestId);
      if (!request) fail('BUSINESS_OBJECT_NOT_VISIBLE');
      projectId = request.projectId;
    }
    if (refs.requestId && requestId && refs.requestId !== requestId ||
        refs.projectId && projectId && refs.projectId !== projectId) {
      fail('BUSINESS_CONTEXT_TARGET_MISMATCH');
    }
    return;
  } else if (name.startsWith('task.')) {
    taskId = input.id;
  } else if (name === 'deliverable.submit') {
    const d = workspace.deliverables?.find(x => x.id === input.id);
    if (!d) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    taskId = d.taskId;
  } else if (name === 'review.comment') {
    const s = workspace.submissions?.find(x => x.id === input.submissionId);
    if (!s) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    taskId = s.taskId;
  } else if (name === 'review.resolve') {
    const cm = workspace.comments?.find(x => x.id === input.id);
    if (!cm) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    taskId = cm.taskId;
  } else if (name === 'template.create') {
    taskId = input.taskId;
  } else if (name === 'template.archive') {
    const templates = workspace.templates || workspace.assetTemplates || [];
    const tpl = templates.find(x => x.id === input.id);
    if (!tpl) fail('BUSINESS_OBJECT_NOT_VISIBLE');
    if (tpl.taskId) taskId = tpl.taskId;
    else if (tpl.requestId) requestId = tpl.requestId;
  } else if (name.startsWith('request.')) {
    requestId = input.id;
  } else if (name.startsWith('project.')) {
    projectId = input.id;
  }
  checkTaskHierarchy(workspace, refs, taskId, requestId, projectId);
}

const stable = v => Array.isArray(v)
  ? v.map(stable)
  : object(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])]))
    : v;

module.exports = {
  ENDPOINT,
  MAX_FILE,
  MAX_DIRECT_UPLOAD,
  MAX_MULTIPART_UPLOAD,
  MULTIPART_PART_BYTES,
  MAX_BODY,
  ARCHIVE_EXTENSIONS,
  isArchiveFileName,
  uuid,
  commands,
  collections,
  fail,
  only,
  object,
  sessionId,
  actorKey,
  sameActor,
  isNonProducingDirector,
  mayProduceDesign,
  mayCommand,
  command,
  selectContext,
  contextAllows,
  stable,
};
