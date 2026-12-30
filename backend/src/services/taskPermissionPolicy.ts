export interface TaskPermissionActor {
  id?: string | null;
  employeeId?: string | null;
  email?: string | null;
  name?: string | null;
  role?: string | null;
}

export interface TaskActorRelationship {
  isAssigner: boolean;
  isAssignee: boolean;
}

export interface TaskMutationCheckResult {
  allowed: boolean;
  statusCode: number;
  code?: string;
  error?: string;
  isAssigner: boolean;
  isAssignee: boolean;
  sanitizedColumns?: {
    task_number: string;
    title: string;
    assigned_by: string;
    responsible_person_id: string | null;
    responsible_person_name: string | null;
    department: string;
    priority: string;
    due_date: any;
    overall_status: string;
    overall_progress: number;
    task_data: Record<string, any>;
  };
}

function stripRoleSuffix(raw: unknown): string {
  return String(raw || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeStatus(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, '_');
}

function normalizeDateOnly(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function normalizeText(raw: unknown): string {
  return String(raw ?? '').trim();
}

function normalizeProgress(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function buildActorMatcher(actor: TaskPermissionActor) {
  const ids = new Set(
    [actor.id, actor.employeeId, actor.email]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase())
  );
  const cleanName = stripRoleSuffix(actor.name);

  const matchesValue = (candidate: unknown): boolean => {
    if (candidate === null || candidate === undefined) return false;
    const raw = String(candidate).trim().toLowerCase();
    if (!raw) return false;
    if (ids.has(raw)) return true;
    const stripped = stripRoleSuffix(candidate);
    if (!stripped) return false;
    if (ids.has(stripped)) return true;
    if (cleanName && stripped === cleanName) return true;
    return false;
  };

  const matchesAssigneeEntry = (entry: any): boolean => {
    if (typeof entry === 'string') return matchesValue(entry);
    if (!entry || typeof entry !== 'object') return false;
    return (
      matchesValue(entry.id) ||
      matchesValue(entry.employeeId) ||
      matchesValue(entry.employee_id) ||
      matchesValue(entry.employeeEmail) ||
      matchesValue(entry.email) ||
      matchesValue(entry.employeeName) ||
      matchesValue(entry.name)
    );
  };

  return { ids, cleanName, matchesValue, matchesAssigneeEntry };
}

/**
 * Strictly determines whether the actor is the task's assigner and/or assignee.
 * Role privileges (CEO, HR, Super Admin, Manager) NEVER bypass this check.
 */
export function resolveTaskActorRelationship(
  existingRow: Record<string, any>,
  actor: TaskPermissionActor
): TaskActorRelationship {
  const { matchesValue, matchesAssigneeEntry } = buildActorMatcher(actor);
  const td =
    existingRow?.task_data && typeof existingRow.task_data === 'object'
      ? existingRow.task_data
      : {};

  const assignerCandidates = [
    existingRow?.assigned_by,
    existingRow?.created_by,
    td.assignedBy,
    td.assignedById,
    td.assignedByName,
    td.assigned_by_name,
    td.createdBy,
    td.createdById,
  ];
  const isAssigner = assignerCandidates.some((v) => matchesValue(v));

  const assigneesList: any[] = Array.isArray(td.assignees) ? td.assignees : [];
  const assignedEmployeesList: any[] = Array.isArray(td.assignedEmployees) ? td.assignedEmployees : [];

  let isAssignee = false;
  if (assigneesList.length > 0) {
    isAssignee = assigneesList.some((entry) => matchesAssigneeEntry(entry));
  } else if (assignedEmployeesList.length > 0) {
    isAssignee = assignedEmployeesList.some((entry) => matchesAssigneeEntry(entry));
  } else {
    const directAssigneeCandidates = [
      existingRow?.responsible_person_id,
      existingRow?.responsible_person_name,
      existingRow?.employee_id,
      existingRow?.assigned_to,
      existingRow?.assignee_id,
      td.responsiblePersonId,
      td.responsiblePersonName,
    ];
    isAssignee = directAssigneeCandidates.some((v) => matchesValue(v));
  }

  return { isAssigner, isAssignee };
}

function assigneeKey(item: any): string {
  if (!item || typeof item !== 'object') return '';
  return String(item.employeeId || item.employee_id || item.id || item.employeeEmail || item.email || item.employeeName || item.name || '')
    .trim()
    .toLowerCase();
}

function sanitizeAttachments(list: any): any[] {
  return (Array.isArray(list) ? list : []).map((a: any) => ({
    ...a,
    fileUrl:
      a?.fileUrl && typeof a.fileUrl === 'string' && a.fileUrl.startsWith('data:') && a.fileUrl.length > 7500000
        ? '#'
        : a?.fileUrl,
  }));
}

/**
 * Lossless additive merge for append-only task arrays (dailyReports, comments, updates,
 * timeline, auditLogs). Preserves all existing DB entries so a stale Web/Mobile snapshot
 * (e.g. from markTaskViewed or concurrent co-assignee edits) can NEVER erase reports or comments.
 */
function mergeAppendOnlyItems(
  existingList: unknown,
  incomingList: unknown,
  options?: { mergeSeenBy?: boolean }
): any[] {
  const existing = Array.isArray(existingList) ? existingList : [];
  const incoming = Array.isArray(incomingList) ? incomingList : [];
  if (incoming.length === 0) return [...existing];
  if (existing.length === 0) return [...incoming];

  const keyOf = (item: any, idx: number): string => {
    if (item && typeof item === 'object') {
      const id = String(item.id || '').trim();
      if (id) return `id:${id}`;
      const fp = `${item.reportDate || item.createdAt || item.submittedAt || item.timestamp || ''}|${item.employeeId || item.userId || item.actorName || ''}|${item.workDoneToday || item.content || item.description || item.action || ''}`;
      if (fp.replace(/\|/g, '').trim()) return `fp:${fp}`;
    }
    return `idx:${idx}:${JSON.stringify(item)}`;
  };

  const mergedByKey = new Map<string, any>();
  const order: string[] = [];

  for (let i = 0; i < existing.length; i++) {
    const item = existing[i];
    const k = keyOf(item, i);
    if (!mergedByKey.has(k)) order.push(k);
    mergedByKey.set(k, item);
  }

  for (let i = 0; i < incoming.length; i++) {
    const item = incoming[i];
    const k = keyOf(item, existing.length + i);
    const prev = mergedByKey.get(k);
    if (!prev) {
      order.push(k);
      mergedByKey.set(k, item);
    } else if (options?.mergeSeenBy && prev && typeof prev === 'object' && item && typeof item === 'object') {
      const seenBy = Array.from(
        new Set([
          ...(Array.isArray(prev.seenBy) ? prev.seenBy : []),
          ...(Array.isArray(item.seenBy) ? item.seenBy : []),
        ])
      );
      mergedByKey.set(k, {
        ...prev,
        ...(seenBy.length > 0 ? { seenBy } : {}),
        ...(item.seenAt && !prev.seenAt ? { seenAt: item.seenAt } : {}),
      });
    }
  }

  return order.map((k) => mergedByKey.get(k));
}

function mergeViewedBy(existingList: unknown, incomingList: unknown): string[] | undefined {
  const ex = Array.isArray(existingList) ? existingList : [];
  const inc = Array.isArray(incomingList) ? incomingList : [];
  if (ex.length === 0 && inc.length === 0) return undefined;
  return Array.from(new Set([...ex, ...inc].map((v) => String(v || '').trim()).filter(Boolean)));
}

function mergeViewedAt(existingMap: unknown, incomingMap: unknown): Record<string, any> | undefined {
  const ex = existingMap && typeof existingMap === 'object' && !Array.isArray(existingMap) ? existingMap : {};
  const inc = incomingMap && typeof incomingMap === 'object' && !Array.isArray(incomingMap) ? incomingMap : {};
  const merged = { ...(ex as Record<string, any>), ...(inc as Record<string, any>) };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Enforces the universal task permission rules for ALL roles (including CEO & HR):
 * 1. Only the person a task is assigned to can change its status and progress.
 * 2. The person who assigned it can view it, see progress, and edit task details
 *    (title, due date, description, priority, etc.), but CANNOT change status or progress.
 * 3. Others (neither assigner nor assignee) CANNOT update the task at all.
 */
export function evaluateTaskUpdatePermission(params: {
  existingRow: Record<string, any>;
  incomingPayload: Record<string, any>;
  actor: TaskPermissionActor;
  companyId: string;
}): TaskMutationCheckResult {
  const { existingRow, incomingPayload, actor, companyId } = params;
  const rel = resolveTaskActorRelationship(existingRow, actor);
  const { matchesAssigneeEntry } = buildActorMatcher(actor);

  // Rule 3: Others cannot update the task at all (applies to ALL roles including CEO and HR)
  if (!rel.isAssigner && !rel.isAssignee) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'TASK_UPDATE_FORBIDDEN',
      error: 'Only the task assigner or assigned person can update this task.',
      ...rel,
    };
  }

  const existingData: Record<string, any> =
    existingRow.task_data && typeof existingRow.task_data === 'object' ? existingRow.task_data : {};
  const incomingData: Record<string, any> =
    incomingPayload.task_data && typeof incomingPayload.task_data === 'object'
      ? incomingPayload.task_data
      : incomingPayload;

  const existingTitle = normalizeText(existingRow.title ?? existingData.title ?? '');
  const existingDueDate = normalizeDateOnly(existingRow.due_date ?? existingData.dueDate ?? existingData.due_date);
  const existingStartDate = normalizeDateOnly(existingData.startDate ?? existingData.start_date);
  const existingPriority = normalizeText(existingRow.priority ?? existingData.priority ?? '');
  const existingDepartment = normalizeText(existingRow.department ?? existingData.department ?? '');
  const existingDescription = normalizeText(existingData.description ?? '');
  const existingCategory = normalizeText(existingData.taskCategory ?? '');
  const existingStatus = normalizeStatus(existingRow.overall_status ?? existingData.overallStatus ?? 'OPEN');
  const existingProgress = normalizeProgress(existingRow.overall_progress ?? existingData.overallProgress ?? 0);
  const existingAssignees: any[] = Array.isArray(existingData.assignees) ? existingData.assignees : [];

  // Extract incoming status / progress (supporting both workspace camelCase and gateway snake_case)
  const rawIncomingStatus =
    incomingPayload.overall_status !== undefined
      ? incomingPayload.overall_status
      : incomingPayload.overallStatus !== undefined
        ? incomingPayload.overallStatus
        : incomingData.overallStatus !== undefined
          ? incomingData.overallStatus
          : incomingData.overall_status;

  const rawIncomingProgress =
    incomingPayload.overall_progress !== undefined
      ? incomingPayload.overall_progress
      : incomingPayload.overallProgress !== undefined
        ? incomingPayload.overallProgress
        : incomingData.overallProgress !== undefined
          ? incomingData.overallProgress
          : incomingData.overall_progress;

  const incomingAssignees: any[] | undefined = Array.isArray(incomingData.assignees)
    ? incomingData.assignees
    : Array.isArray(incomingPayload.assignees)
      ? incomingPayload.assignees
      : undefined;

  const statusChanged =
    rawIncomingStatus !== undefined &&
    rawIncomingStatus !== null &&
    String(rawIncomingStatus).trim() !== '' &&
    normalizeStatus(rawIncomingStatus) !== existingStatus;

  const progressChanged =
    rawIncomingProgress !== undefined &&
    rawIncomingProgress !== null &&
    String(rawIncomingProgress).trim() !== '' &&
    normalizeProgress(rawIncomingProgress) !== existingProgress;

  // Check if any existing assignee's individualStatus or progressPercentage changed
  let anyAssigneeProgressOrStatusChanged = false;
  let otherAssigneeProgressOrStatusChanged = false;
  if (incomingAssignees && existingAssignees.length > 0) {
    for (const ex of existingAssignees) {
      if (!ex || typeof ex !== 'object') continue;
      const exKey = assigneeKey(ex);
      if (!exKey) continue;
      const inc = incomingAssignees.find((item) => item && typeof item === 'object' && assigneeKey(item) === exKey);
      if (!inc) continue;

      const exSt = normalizeStatus(ex.individualStatus ?? ex.status ?? 'ASSIGNED');
      const incStRaw = inc.individualStatus ?? inc.status;
      const stDiff = incStRaw !== undefined && normalizeStatus(incStRaw) !== exSt;

      const exPct = normalizeProgress(ex.progressPercentage ?? ex.progress ?? 0);
      const incPctRaw = inc.progressPercentage ?? inc.progress;
      const pctDiff = incPctRaw !== undefined && normalizeProgress(incPctRaw) !== exPct;

      if (stDiff || pctDiff) {
        anyAssigneeProgressOrStatusChanged = true;
        if (!matchesAssigneeEntry(ex)) {
          otherAssigneeProgressOrStatusChanged = true;
        }
      }
    }
  }

  // Rule 2: Assigner (who is NOT also assigned to the task) CANNOT change status or progress
  if (rel.isAssigner && !rel.isAssignee) {
    if (statusChanged || progressChanged || anyAssigneeProgressOrStatusChanged) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'TASK_STATUS_ASSIGNEE_ONLY',
        error: 'Only the person assigned to this task can change its status or progress.',
        ...rel,
      };
    }

    // Assigner metadata edit: allow title, dueDate, description, priority, department, category, assignees list,
    // while strictly preserving authoritative status & progress on both columns and existing assignees.
    const nextTitle =
      normalizeText(incomingPayload.title ?? incomingData.title) || existingTitle || 'Untitled Task';
    const nextDueDate =
      incomingPayload.due_date !== undefined
        ? incomingPayload.due_date
        : incomingPayload.dueDate !== undefined
          ? incomingPayload.dueDate
          : incomingData.dueDate !== undefined
            ? incomingData.dueDate
            : (existingRow.due_date ?? existingData.dueDate ?? null);
    const nextDept =
      normalizeText(incomingPayload.department ?? incomingData.department) || existingDepartment || 'General';
    const nextPriority =
      normalizeText(incomingPayload.priority ?? incomingData.priority) || existingPriority || 'Medium';
    const nextRespId =
      incomingPayload.responsible_person_id !== undefined
        ? incomingPayload.responsible_person_id
        : incomingPayload.responsiblePersonId !== undefined
          ? incomingPayload.responsiblePersonId
          : incomingData.responsiblePersonId !== undefined
            ? incomingData.responsiblePersonId
            : (existingRow.responsible_person_id ?? existingData.responsiblePersonId ?? null);
    const nextRespName =
      incomingPayload.responsible_person_name !== undefined
        ? incomingPayload.responsible_person_name
        : incomingPayload.responsiblePersonName !== undefined
          ? incomingPayload.responsiblePersonName
          : incomingData.responsiblePersonName !== undefined
            ? incomingData.responsiblePersonName
            : (existingRow.responsible_person_name ?? existingData.responsiblePersonName ?? null);

    // Preserve existing assignees' authoritative status & progress even if assignees list is edited
    let safeAssignees = existingAssignees;
    if (incomingAssignees) {
      const existingMap = new Map<string, any>();
      for (const ex of existingAssignees) {
        const k = assigneeKey(ex);
        if (k) existingMap.set(k, ex);
      }
      safeAssignees = incomingAssignees.map((inc: any) => {
        if (!inc || typeof inc !== 'object') return inc;
        const prev = existingMap.get(assigneeKey(inc));
        if (!prev) {
          return {
            ...inc,
            individualStatus: inc.individualStatus || 'ASSIGNED',
            progressPercentage: 0,
          };
        }
        return {
          ...inc,
          individualStatus: prev.individualStatus ?? prev.status ?? 'ASSIGNED',
          progressPercentage: prev.progressPercentage ?? prev.progress ?? 0,
          ...(prev.completedDate !== undefined ? { completedDate: prev.completedDate } : {}),
          ...(prev.lastUpdatedAt !== undefined ? { lastUpdatedAt: prev.lastUpdatedAt } : {}),
        };
      });
    }

    const authoritativeStatus = existingRow.overall_status || existingData.overallStatus || 'OPEN';
    const authoritativeProgress = Number(existingRow.overall_progress ?? existingData.overallProgress ?? 0);
    const nextTaskNumber = existingRow.task_number || existingData.taskNumber || incomingData.taskNumber || '';
    const nextAssignedBy = existingRow.assigned_by || existingData.assignedBy || '';

    const mergedViewedBy = mergeViewedBy(existingData.viewedBy, incomingData.viewedBy);
    const mergedViewedAt = mergeViewedAt(existingData.viewedAt, incomingData.viewedAt);
    const mergedData: Record<string, any> = {
      ...existingData,
      ...incomingData,
      id: existingRow.id,
      companyId,
      taskNumber: nextTaskNumber,
      title: nextTitle,
      assignedBy: nextAssignedBy,
      assignedById: existingData.assignedById ?? incomingData.assignedById,
      assignedByName: existingData.assignedByName ?? incomingData.assignedByName,
      createdBy: existingData.createdBy ?? incomingData.createdBy,
      createdById: existingData.createdById ?? incomingData.createdById,
      responsiblePersonId: nextRespId,
      responsiblePersonName: nextRespName,
      department: nextDept,
      priority: nextPriority,
      dueDate: normalizeDateOnly(nextDueDate) || nextDueDate,
      overallStatus: authoritativeStatus,
      overallProgress: authoritativeProgress,
      assignees: safeAssignees,
      updates: mergeAppendOnlyItems(existingData.updates, incomingData.updates),
      dailyReports: mergeAppendOnlyItems(existingData.dailyReports, incomingData.dailyReports, { mergeSeenBy: true }),
      comments: mergeAppendOnlyItems(existingData.comments, incomingData.comments),
      attachments: sanitizeAttachments(mergeAppendOnlyItems(existingData.attachments, incomingData.attachments)),
      links: mergeAppendOnlyItems(existingData.links, incomingData.links),
      timeline: mergeAppendOnlyItems(existingData.timeline, incomingData.timeline),
      auditLogs: mergeAppendOnlyItems(existingData.auditLogs, incomingData.auditLogs),
      ...(mergedViewedBy !== undefined ? { viewedBy: mergedViewedBy } : {}),
      ...(mergedViewedAt !== undefined ? { viewedAt: mergedViewedAt } : {}),
      updatedAt: new Date().toISOString(),
    };

    return {
      allowed: true,
      statusCode: 200,
      ...rel,
      sanitizedColumns: {
        task_number: nextTaskNumber,
        title: nextTitle,
        assigned_by: nextAssignedBy,
        responsible_person_id: nextRespId,
        responsible_person_name: nextRespName,
        department: nextDept,
        priority: nextPriority,
        due_date: nextDueDate,
        overall_status: authoritativeStatus,
        overall_progress: authoritativeProgress,
        task_data: mergedData,
      },
    };
  }

  // Rule 1: Assignee (who is NOT the assigner) can ONLY change their own status & progress
  // (plus work updates/daily reports/comments/attachments/links), and CANNOT edit title,
  // due date, description, priority, department, assigner, or another assignee's progress.
  if (rel.isAssignee && !rel.isAssigner) {
    const rawIncomingTitle =
      incomingPayload.title !== undefined ? incomingPayload.title : incomingData.title;
    const rawIncomingDueDate =
      incomingPayload.due_date !== undefined
        ? incomingPayload.due_date
        : incomingPayload.dueDate !== undefined
          ? incomingPayload.dueDate
          : incomingData.dueDate !== undefined
            ? incomingData.dueDate
            : incomingData.due_date;
    const rawIncomingStartDate = incomingData.startDate ?? incomingData.start_date;
    const rawIncomingPriority =
      incomingPayload.priority !== undefined ? incomingPayload.priority : incomingData.priority;
    const rawIncomingDepartment =
      incomingPayload.department !== undefined ? incomingPayload.department : incomingData.department;
    const rawIncomingDescription = incomingData.description;
    const rawIncomingCategory = incomingData.taskCategory;

    const titleChanged =
      rawIncomingTitle !== undefined &&
      normalizeText(rawIncomingTitle) !== '' &&
      normalizeText(rawIncomingTitle) !== existingTitle;
    const dueDateChanged =
      rawIncomingDueDate !== undefined &&
      normalizeDateOnly(rawIncomingDueDate) !== existingDueDate;
    const startDateChanged =
      rawIncomingStartDate !== undefined &&
      existingStartDate !== '' &&
      normalizeDateOnly(rawIncomingStartDate) !== existingStartDate;
    const priorityChanged =
      rawIncomingPriority !== undefined &&
      normalizeText(rawIncomingPriority) !== '' &&
      normalizeText(rawIncomingPriority).toLowerCase() !== existingPriority.toLowerCase();
    const deptChanged =
      rawIncomingDepartment !== undefined &&
      normalizeText(rawIncomingDepartment) !== '' &&
      normalizeText(rawIncomingDepartment).toLowerCase() !== existingDepartment.toLowerCase();
    const descriptionChanged =
      rawIncomingDescription !== undefined &&
      existingDescription !== '' &&
      normalizeText(rawIncomingDescription) !== existingDescription;
    const categoryChanged =
      rawIncomingCategory !== undefined &&
      existingCategory !== '' &&
      normalizeText(rawIncomingCategory) !== existingCategory;

    if (
      titleChanged ||
      dueDateChanged ||
      startDateChanged ||
      priorityChanged ||
      deptChanged ||
      descriptionChanged ||
      categoryChanged
    ) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'TASK_DETAILS_ASSIGNER_ONLY',
        error: 'Only the person who assigned this task can edit its title, due date, or task details.',
        ...rel,
      };
    }

    if (otherAssigneeProgressOrStatusChanged) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'TASK_OTHER_ASSIGNEE_FORBIDDEN',
        error: 'You can only update your own task status and progress.',
        ...rel,
      };
    }

    const nextStatus =
      rawIncomingStatus !== undefined && String(rawIncomingStatus).trim() !== ''
        ? String(rawIncomingStatus).trim()
        : (existingRow.overall_status || existingData.overallStatus || 'OPEN');
    const nextProgress =
      rawIncomingProgress !== undefined && rawIncomingProgress !== null && String(rawIncomingProgress).trim() !== ''
        ? normalizeProgress(rawIncomingProgress)
        : existingProgress;

    const mergedAssignees = existingAssignees.map((ex: any) => {
      if (!ex || typeof ex !== 'object') return ex;
      if (!matchesAssigneeEntry(ex)) return ex;
      const exKey = assigneeKey(ex);
      const inc = (incomingAssignees || []).find(
        (item) => item && typeof item === 'object' && assigneeKey(item) === exKey
      );
      if (!inc) return ex;
      return {
        ...ex,
        ...(inc.individualStatus !== undefined ? { individualStatus: inc.individualStatus } : {}),
        ...(inc.progressPercentage !== undefined ? { progressPercentage: normalizeProgress(inc.progressPercentage) } : {}),
        ...(inc.completedDate !== undefined ? { completedDate: inc.completedDate } : {}),
        ...(inc.lastUpdatedAt !== undefined ? { lastUpdatedAt: inc.lastUpdatedAt } : {}),
        ...(inc.updatedAt !== undefined ? { updatedAt: inc.updatedAt } : {}),
      };
    });

    const nextTaskNumber = existingRow.task_number || existingData.taskNumber || '';
    const nextAssignedBy = existingRow.assigned_by || existingData.assignedBy || '';

    const mergedViewedBy = mergeViewedBy(existingData.viewedBy, incomingData.viewedBy);
    const mergedViewedAt = mergeViewedAt(existingData.viewedAt, incomingData.viewedAt);
    const mergedData: Record<string, any> = {
      ...existingData,
      id: existingRow.id,
      companyId,
      taskNumber: nextTaskNumber,
      title: existingRow.title || existingData.title || '',
      assignedBy: nextAssignedBy,
      responsiblePersonId: existingRow.responsible_person_id ?? existingData.responsiblePersonId ?? null,
      responsiblePersonName: existingRow.responsible_person_name ?? existingData.responsiblePersonName ?? null,
      department: existingRow.department || existingData.department || 'General',
      priority: existingRow.priority || existingData.priority || 'Medium',
      dueDate: normalizeDateOnly(existingRow.due_date ?? existingData.dueDate) || (existingRow.due_date ?? existingData.dueDate ?? null),
      overallStatus: nextStatus,
      overallProgress: nextProgress,
      ...(existingAssignees.length > 0 ? { assignees: mergedAssignees } : {}),
      updates: mergeAppendOnlyItems(existingData.updates, incomingData.updates),
      dailyReports: mergeAppendOnlyItems(existingData.dailyReports, incomingData.dailyReports, { mergeSeenBy: true }),
      comments: mergeAppendOnlyItems(existingData.comments, incomingData.comments),
      attachments: Array.isArray(incomingData.attachments)
        ? sanitizeAttachments(mergeAppendOnlyItems(existingData.attachments, incomingData.attachments))
        : sanitizeAttachments(existingData.attachments || []),
      links: Array.isArray(incomingData.links) ? incomingData.links : (existingData.links || []),
      timeline: mergeAppendOnlyItems(existingData.timeline, incomingData.timeline),
      auditLogs: mergeAppendOnlyItems(existingData.auditLogs, incomingData.auditLogs),
      ...(mergedViewedBy !== undefined ? { viewedBy: mergedViewedBy } : {}),
      ...(mergedViewedAt !== undefined ? { viewedAt: mergedViewedAt } : {}),
      updatedAt: new Date().toISOString(),
    };

    return {
      allowed: true,
      statusCode: 200,
      ...rel,
      sanitizedColumns: {
        task_number: nextTaskNumber,
        title: existingRow.title || existingData.title || '',
        assigned_by: nextAssignedBy,
        responsible_person_id: existingRow.responsible_person_id ?? existingData.responsiblePersonId ?? null,
        responsible_person_name: existingRow.responsible_person_name ?? existingData.responsiblePersonName ?? null,
        department: existingRow.department || existingData.department || 'General',
        priority: existingRow.priority || existingData.priority || 'Medium',
        due_date: existingRow.due_date ?? existingData.dueDate ?? null,
        overall_status: nextStatus,
        overall_progress: nextProgress,
        task_data: mergedData,
      },
    };
  }

  // Self-assigned task (actor is BOTH assigner and assignee): can edit details AND own status/progress,
  // but still cannot alter another co-assignee's status/progress.
  if (otherAssigneeProgressOrStatusChanged) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'TASK_OTHER_ASSIGNEE_FORBIDDEN',
      error: 'You can only update your own task status and progress.',
      ...rel,
    };
  }

  const nextTaskNumber = existingRow.task_number || existingData.taskNumber || incomingData.taskNumber || '';
  const nextTitle = normalizeText(incomingPayload.title ?? incomingData.title) || existingTitle || 'Untitled Task';
  const nextAssignedBy = existingRow.assigned_by || existingData.assignedBy || '';
  const nextRespId =
    incomingPayload.responsible_person_id !== undefined
      ? incomingPayload.responsible_person_id
      : incomingPayload.responsiblePersonId !== undefined
        ? incomingPayload.responsiblePersonId
        : incomingData.responsiblePersonId !== undefined
          ? incomingData.responsiblePersonId
          : (existingRow.responsible_person_id ?? existingData.responsiblePersonId ?? null);
  const nextRespName =
    incomingPayload.responsible_person_name !== undefined
      ? incomingPayload.responsible_person_name
      : incomingPayload.responsiblePersonName !== undefined
        ? incomingPayload.responsiblePersonName
        : incomingData.responsiblePersonName !== undefined
          ? incomingData.responsiblePersonName
          : (existingRow.responsible_person_name ?? existingData.responsiblePersonName ?? null);
  const nextDept =
    normalizeText(incomingPayload.department ?? incomingData.department) || existingDepartment || 'General';
  const nextPriority =
    normalizeText(incomingPayload.priority ?? incomingData.priority) || existingPriority || 'Medium';
  const nextDueDate =
    incomingPayload.due_date !== undefined
      ? incomingPayload.due_date
      : incomingPayload.dueDate !== undefined
        ? incomingPayload.dueDate
        : incomingData.dueDate !== undefined
          ? incomingData.dueDate
          : (existingRow.due_date ?? existingData.dueDate ?? null);
  const nextStatus =
    rawIncomingStatus !== undefined && String(rawIncomingStatus).trim() !== ''
      ? String(rawIncomingStatus).trim()
      : (existingRow.overall_status || existingData.overallStatus || 'OPEN');
  const nextProgress =
    rawIncomingProgress !== undefined && rawIncomingProgress !== null && String(rawIncomingProgress).trim() !== ''
      ? normalizeProgress(rawIncomingProgress)
      : existingProgress;

  const mergedViewedBy = mergeViewedBy(existingData.viewedBy, incomingData.viewedBy);
  const mergedViewedAt = mergeViewedAt(existingData.viewedAt, incomingData.viewedAt);
  const mergedData: Record<string, any> = {
    ...existingData,
    ...incomingData,
    id: existingRow.id,
    companyId,
    taskNumber: nextTaskNumber,
    title: nextTitle,
    assignedBy: nextAssignedBy,
    responsiblePersonId: nextRespId,
    responsiblePersonName: nextRespName,
    department: nextDept,
    priority: nextPriority,
    dueDate: normalizeDateOnly(nextDueDate) || nextDueDate,
    overallStatus: nextStatus,
    overallProgress: nextProgress,
    updates: mergeAppendOnlyItems(existingData.updates, incomingData.updates),
    dailyReports: mergeAppendOnlyItems(existingData.dailyReports, incomingData.dailyReports, { mergeSeenBy: true }),
    comments: mergeAppendOnlyItems(existingData.comments, incomingData.comments),
    attachments: sanitizeAttachments(
      Array.isArray(incomingData.attachments)
        ? mergeAppendOnlyItems(existingData.attachments, incomingData.attachments)
        : existingData.attachments
    ),
    timeline: mergeAppendOnlyItems(existingData.timeline, incomingData.timeline),
    auditLogs: mergeAppendOnlyItems(existingData.auditLogs, incomingData.auditLogs),
    ...(mergedViewedBy !== undefined ? { viewedBy: mergedViewedBy } : {}),
    ...(mergedViewedAt !== undefined ? { viewedAt: mergedViewedAt } : {}),
    updatedAt: new Date().toISOString(),
  };

  return {
    allowed: true,
    statusCode: 200,
    ...rel,
    sanitizedColumns: {
      task_number: nextTaskNumber,
      title: nextTitle,
      assigned_by: nextAssignedBy,
      responsible_person_id: nextRespId,
      responsible_person_name: nextRespName,
      department: nextDept,
      priority: nextPriority,
      due_date: nextDueDate,
      overall_status: nextStatus,
      overall_progress: nextProgress,
      task_data: mergedData,
    },
  };
}
