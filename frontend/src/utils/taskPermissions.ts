export interface TaskAssignerFields {
  assignedBy?: string;
  assignedById?: string;
  assignedByName?: string;
  createdBy?: string;
  createdById?: string;
}

export interface TaskPermissionUser {
  id?: string;
  employeeId?: string;
  email?: string;
  name?: string;
}

export interface TaskPermissionEmployee {
  id?: string;
  employeeId?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
}

const stripRoleSuffix = (raw: string): string =>
  raw.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();

/**
 * Returns true strictly when the given user is the person who assigned/created the task.
 * Role privileges (HR, Manager, CEO, Super Admin) do NOT bypass this check.
 */
export const isTaskAssignedByUser = (
  task: TaskAssignerFields | null | undefined,
  currentUser: TaskPermissionUser | null | undefined,
  employees: TaskPermissionEmployee[]
): boolean => {
  if (!task || !currentUser) return false;

  const myNameClean = stripRoleSuffix(String(currentUser.name || ''));
  const myEmpRecord = employees.find(
    e =>
      (currentUser.employeeId && e.employeeId === currentUser.employeeId) ||
      (currentUser.id && e.id === currentUser.id) ||
      (e.email && currentUser.email && e.email.toLowerCase() === currentUser.email.toLowerCase()) ||
      (myNameClean && `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase() === myNameClean)
  );

  const myIds = new Set(
    [
      currentUser.employeeId,
      currentUser.id,
      myEmpRecord?.employeeId,
      myEmpRecord?.id,
    ]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
  );

  const idCandidates = [task.assignedById, task.createdById]
    .filter(Boolean)
    .map(v => String(v).trim().toLowerCase());

  if (idCandidates.some(id => myIds.has(id))) {
    return true;
  }

  const myEmpFullName = myEmpRecord
    ? `${myEmpRecord.firstName || ''} ${myEmpRecord.lastName || ''}`.trim().toLowerCase()
    : '';

  const rawNames = [task.assignedByName, task.assignedBy, task.createdBy]
    .filter(Boolean)
    .map(v => String(v));

  for (const raw of rawNames) {
    const clean = stripRoleSuffix(raw);
    if (!clean) continue;
    if (myIds.has(clean)) return true;
    if (myNameClean && clean === myNameClean) return true;
    if (myEmpFullName && clean === myEmpFullName) return true;
  }

  return false;
};

export interface TaskAssigneeFields {
  responsiblePersonId?: string;
  responsiblePersonName?: string;
  assignees?: Array<{
    id?: string;
    employeeId?: string;
    employeeEmail?: string;
    employeeName?: string;
  }>;
  assignedEmployees?: string[];
}

/**
 * Returns true strictly when the given user is assigned to the task.
 * Role privileges (HR, Manager, CEO, Super Admin) do NOT bypass this check.
 */
export const isTaskAssignedToUser = (
  task: TaskAssigneeFields | null | undefined,
  currentUser: TaskPermissionUser | null | undefined,
  employees: TaskPermissionEmployee[]
): boolean => {
  if (!task || !currentUser) return false;

  const myNameClean = stripRoleSuffix(String(currentUser.name || ''));
  const myEmpRecord = employees.find(
    e =>
      (currentUser.employeeId && e.employeeId === currentUser.employeeId) ||
      (currentUser.id && e.id === currentUser.id) ||
      (e.email && currentUser.email && e.email.toLowerCase() === currentUser.email.toLowerCase()) ||
      (myNameClean && `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase() === myNameClean)
  );

  const myIds = new Set(
    [
      currentUser.employeeId,
      currentUser.id,
      currentUser.email,
      myEmpRecord?.employeeId,
      myEmpRecord?.id,
      myEmpRecord?.email,
    ]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
  );

  const myEmpFullName = myEmpRecord
    ? `${myEmpRecord.firstName || ''} ${myEmpRecord.lastName || ''}`.trim().toLowerCase()
    : '';

  const matches = (raw?: string | null): boolean => {
    if (!raw) return false;
    const norm = String(raw).trim().toLowerCase();
    if (!norm) return false;
    if (myIds.has(norm)) return true;
    const clean = stripRoleSuffix(norm);
    if (!clean) return false;
    if (myIds.has(clean)) return true;
    if (myNameClean && clean === myNameClean) return true;
    if (myEmpFullName && clean === myEmpFullName) return true;
    return false;
  };

  if (Array.isArray(task.assignees) && task.assignees.length > 0) {
    return task.assignees.some(
      a => matches(a.employeeId) || matches(a.id) || matches(a.employeeEmail) || matches(a.employeeName)
    );
  }
  if (Array.isArray(task.assignedEmployees) && task.assignedEmployees.length > 0) {
    return task.assignedEmployees.some(v => matches(v));
  }
  return matches(task.responsiblePersonId) || matches(task.responsiblePersonName);
};

/**
 * Returns true strictly when the given user assigned the task AND at least one
 * assignee is someone other than the given user.
 * Keeps "My Tasks" (assigned to me) cleanly separated from "Assigned Tasks"
 * (tasks I assigned to others).
 */
export const isTaskAssignedByUserToOthers = (
  task: (TaskAssignerFields & TaskAssigneeFields) | null | undefined,
  currentUser: TaskPermissionUser | null | undefined,
  employees: TaskPermissionEmployee[]
): boolean => {
  if (!isTaskAssignedByUser(task, currentUser, employees) || !task || !currentUser) {
    return false;
  }

  const myNameClean = stripRoleSuffix(String(currentUser.name || ''));
  const myEmpRecord = employees.find(
    e =>
      (currentUser.employeeId && e.employeeId === currentUser.employeeId) ||
      (currentUser.id && e.id === currentUser.id) ||
      (e.email && currentUser.email && e.email.toLowerCase() === currentUser.email.toLowerCase()) ||
      (myNameClean && `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase() === myNameClean)
  );

  const myIds = new Set(
    [
      currentUser.employeeId,
      currentUser.id,
      currentUser.email,
      myEmpRecord?.employeeId,
      myEmpRecord?.id,
      myEmpRecord?.email,
    ]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
  );

  const myEmpFullName = myEmpRecord
    ? `${myEmpRecord.firstName || ''} ${myEmpRecord.lastName || ''}`.trim().toLowerCase()
    : '';

  const matchesSelf = (raw?: string | null): boolean => {
    if (!raw) return false;
    const norm = String(raw).trim().toLowerCase();
    if (!norm) return false;
    if (myIds.has(norm)) return true;
    const clean = stripRoleSuffix(norm);
    if (!clean) return false;
    if (myIds.has(clean)) return true;
    if (myNameClean && clean === myNameClean) return true;
    if (myEmpFullName && clean === myEmpFullName) return true;
    return false;
  };

  if (Array.isArray(task.assignees) && task.assignees.length > 0) {
    return task.assignees.some(
      a =>
        !(
          matchesSelf(a.employeeId) ||
          matchesSelf(a.id) ||
          matchesSelf(a.employeeEmail) ||
          matchesSelf(a.employeeName)
        )
    );
  }
  if (Array.isArray(task.assignedEmployees) && task.assignedEmployees.length > 0) {
    return task.assignedEmployees.some(v => !matchesSelf(v));
  }
  if (task.responsiblePersonId || task.responsiblePersonName) {
    return !(matchesSelf(task.responsiblePersonId) || matchesSelf(task.responsiblePersonName));
  }
  return false;
};
