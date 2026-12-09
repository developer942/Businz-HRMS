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
