import { AsyncLocalStorage } from 'node:async_hooks';
export const tenantTxStorage = new AsyncLocalStorage();
export const runWithTenantContext = (companyId, isPlatformSuperAdmin, fn) => tenantTxStorage.run({ companyId, isPlatformSuperAdmin }, fn);
export const getActiveTenantContext = () => tenantTxStorage.getStore();
//# sourceMappingURL=tenantTxContext.js.map