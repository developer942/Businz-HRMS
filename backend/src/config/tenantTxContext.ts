import { AsyncLocalStorage } from 'node:async_hooks';

export interface TenantTxContext {
  companyId: string | null;
  isPlatformSuperAdmin: boolean;
}

export const tenantTxStorage = new AsyncLocalStorage<TenantTxContext>();

export const runWithTenantContext = <T>(
  companyId: string | null,
  isPlatformSuperAdmin: boolean,
  fn: () => T
): T => tenantTxStorage.run({ companyId, isPlatformSuperAdmin }, fn);

export const getActiveTenantContext = (): TenantTxContext | undefined =>
  tenantTxStorage.getStore();
