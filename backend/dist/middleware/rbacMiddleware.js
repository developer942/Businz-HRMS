import { rbacRepository } from '../repositories/rbacRepository.js';
/**
 * Validates whether the authenticated user possesses one of the allowed role names.
 */
export const requireRoles = (allowedRoles) => {
    return (req, res, next) => {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'HRMS_UNAUTHENTICATED',
                    message: 'Authentication required. Please sign in to your HRMS account.',
                    details: [],
                },
            });
            return;
        }
        // Super Admin and CEO always possess full access
        if (req.user.role === 'Super Admin' || req.user.role === 'CEO') {
            return next();
        }
        if (!allowedRoles.includes(req.user.role)) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'HRMS_FORBIDDEN',
                    message: `Insufficient permissions: Your role (${req.user.role}) does not have permission for this action. Required: ${allowedRoles.join(', ')}`,
                    details: [`Allowed roles: ${allowedRoles.join(', ')}`],
                },
            });
            return;
        }
        next();
    };
};
/**
 * Validates dynamic module-level action permission for the user's role.
 * Example: requirePermission('employees', 'view'), requirePermission('payroll', 'edit')
 */
export const requirePermission = (moduleName, action) => {
    return (req, res, next) => {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'HRMS_UNAUTHENTICATED',
                    message: 'Authentication required to verify permissions',
                    details: [],
                },
            });
            return;
        }
        const userRole = req.user.role;
        // Super Admin and CEO retain master permission bypass
        if (userRole === 'Super Admin' || userRole === 'CEO') {
            return next();
        }
        const modules = Array.isArray(moduleName) ? moduleName : [moduleName];
        const companyId = req.tenant?.companyId || req.user.company_id || req.user.companyId || 'company-a';
        const roleConfig = rbacRepository.getRolePermissions(userRole, companyId);
        if (!roleConfig) {
            // Fallback: check standard roles
            if (['Admin', 'HR', 'HR Manager', 'HR Admin'].includes(userRole)) {
                return next();
            }
            res.status(403).json({
                success: false,
                error: {
                    code: 'HRMS_FORBIDDEN',
                    message: `No permission matrix configured for role: ${userRole}`,
                    details: [`Required module permission: ${Array.isArray(moduleName) ? moduleName.join(', ') : moduleName}.${action}`],
                },
            });
            return;
        }
        const hasPermission = modules.some(mod => {
            const moduleActions = roleConfig.modulePermissions[mod] || [];
            return moduleActions.includes(action);
        });
        if (!hasPermission) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'HRMS_FORBIDDEN',
                    message: `Access denied: Role "${userRole}" lacks "${action}" permission on ${modules.length > 1 ? `any of [${modules.join(', ')}]` : `module "${modules[0]}"`}.`,
                    details: modules.map(m => `Configured actions for ${m}: [${(roleConfig.modulePermissions[m] || []).join(', ') || 'none'}]`),
                },
            });
            return;
        }
        next();
    };
};
/**
 * Validates specific granular special permission (e.g. view_salary, edit_salary, process_payroll).
 */
export const requireSpecialPermission = (specialPermissionKey) => {
    return (req, res, next) => {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: {
                    code: 'HRMS_UNAUTHENTICATED',
                    message: 'Authentication required',
                    details: [],
                },
            });
            return;
        }
        const userRole = req.user.role;
        // Super Admin and CEO retain master permission bypass
        if (userRole === 'Super Admin' || userRole === 'CEO') {
            return next();
        }
        const companyId = req.tenant?.companyId || req.user.company_id || req.user.companyId || 'company-a';
        const roleConfig = rbacRepository.getRolePermissions(userRole, companyId);
        if (!roleConfig) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'HRMS_FORBIDDEN',
                    message: `Access denied: Special permission "${specialPermissionKey}" required.`,
                    details: [`Role "${userRole}" has no special permissions configured.`],
                },
            });
            return;
        }
        if (!roleConfig.specialPermissions.includes(specialPermissionKey)) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'HRMS_FORBIDDEN',
                    message: `Access denied: Role "${userRole}" lacks special permission "${specialPermissionKey}".`,
                    details: [],
                },
            });
            return;
        }
        next();
    };
};
/**
 * Scopes data access based on role's configured Data Access level:
 * - 'own': restricted to req.user.employeeId
 * - 'team': restricted to direct/indirect reportees or same department
 * - 'department': restricted to req.user.department
 * - 'all': unrestricted across all employees
 */
export const scopeDataAccess = (req, _res, next) => {
    if (!req.user) {
        return next();
    }
    const companyId = req.tenant?.companyId || req.user.company_id || req.user.companyId || 'company-a';
    const userRole = req.user.role;
    if (userRole === 'Super Admin' || userRole === 'CEO') {
        req.dataAccessScope = {
            level: 'all',
            employeeId: req.user.employeeId,
            department: req.user.department,
            companyId,
        };
        return next();
    }
    const roleConfig = rbacRepository.getRolePermissions(userRole, companyId);
    const level = roleConfig ? roleConfig.dataAccess : 'own';
    req.dataAccessScope = {
        level,
        employeeId: req.user.employeeId,
        department: req.user.department,
        companyId,
    };
    next();
};
//# sourceMappingURL=rbacMiddleware.js.map