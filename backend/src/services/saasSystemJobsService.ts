import { hasDatabaseTable, query } from '../config/database.js';
import { runWithTenantContext } from '../config/tenantTxContext.js';
import { subscriptionLifecycleService } from './subscriptionLifecycleService.js';
import { renewalAlertService } from './renewalAlertService.js';
import { recordSuperAdminAudit } from './superAdminSecurityService.js';

export type SaasSystemJobKey = 'subscription_lifecycle_sweep' | 'renewal_alerts_sweep';

export interface SystemJobDescriptor {
  jobKey: SaasSystemJobKey;
  name: string;
  description: string;
  scheduleLabel: string;
  lastRunAt: string | null;
  lastCompletedAt: string | null;
  lastStatus: 'IDLE' | 'RUNNING' | 'SUCCESS' | 'FAILED';
  lastTriggeredBy: string | null;
  lastSummary: Record<string, unknown>;
  lastError: string | null;
}

const JOB_CATALOG: Array<{
  jobKey: SaasSystemJobKey;
  name: string;
  description: string;
  scheduleLabel: string;
}> = [
  {
    jobKey: 'subscription_lifecycle_sweep',
    name: 'Subscription & Trial Lifecycle Check',
    description:
      'Automatically moves ending trials to grace/expired and suspends overdue subscriptions using UTC server time (VRM legacy plan exempt).',
    scheduleLabel: 'Every 15 minutes (automatic)',
  },
  {
    jobKey: 'renewal_alerts_sweep',
    name: 'Renewal & Trial Expiry Alerts',
    description:
      'Evaluates upcoming trial and subscription renewal windows and queues idempotent in-app/email alerts.',
    scheduleLabel: 'Every 60 minutes (automatic)',
  },
];

const runningLocks = new Set<SaasSystemJobKey>();

export class SaasSystemJobsService {
  async runJob(
    jobKey: SaasSystemJobKey,
    triggeredBy = 'SCHEDULER',
    actor?: { userId?: string | null; email?: string; ipAddress?: string | null }
  ): Promise<SystemJobDescriptor> {
    if (runningLocks.has(jobKey)) {
      throw Object.assign(new Error(`Job "${jobKey}" is already running.`), {
        statusCode: 409,
        code: 'JOB_ALREADY_RUNNING',
      });
    }

    runningLocks.add(jobKey);
    let runId: string | null = null;
    try {
      return await runWithTenantContext(null, true, async () => {
        const hasLogTable = await hasDatabaseTable('saas_system_job_runs');
        if (hasLogTable) {
          const ins = await query<{ id: string }>(
            `INSERT INTO public.saas_system_job_runs (job_key, status, triggered_by, started_at)
             VALUES ($1, 'RUNNING', $2, NOW())
             RETURNING id`,
            [jobKey, triggeredBy]
          );
          runId = ins.rows[0]?.id || null;
        }

        try {
          const summary =
            jobKey === 'subscription_lifecycle_sweep'
              ? await subscriptionLifecycleService.evaluateAndTransitionSubscriptions(new Date())
              : await renewalAlertService.processDueRenewalAlerts(new Date());

          if (hasLogTable && runId) {
            await query(
              `UPDATE public.saas_system_job_runs
               SET status = 'SUCCESS', completed_at = NOW(), summary_json = $2::jsonb
               WHERE id = $1::uuid`,
              [runId, JSON.stringify(summary)]
            );
          }

          if (actor?.email) {
            await recordSuperAdminAudit({
              actorUserId: actor.userId || null,
              actorEmail: actor.email,
              action: `RUN_SYSTEM_JOB_${jobKey.toUpperCase()}`,
              targetEntityType: 'saas_system_job_runs',
              targetEntityId: runId || jobKey,
              newValues: summary as any,
              reason: `Manual run triggered from Settings > System Jobs`,
              ipAddress: actor.ipAddress || null,
            });
          }
        } catch (err: any) {
          if (hasLogTable && runId) {
            await query(
              `UPDATE public.saas_system_job_runs
               SET status = 'FAILED', completed_at = NOW(), error_message = $2
               WHERE id = $1::uuid`,
              [runId, String(err?.message || 'System job failed')]
            );
          }
          throw err;
        }

        const all = await this.listJobs();
        return all.find((j) => j.jobKey === jobKey)!;
      });
    } finally {
      runningLocks.delete(jobKey);
    }
  }

  async listJobs(): Promise<SystemJobDescriptor[]> {
    return runWithTenantContext(null, true, async () => {
      const latestByKey = new Map<string, any>();
      if (await hasDatabaseTable('saas_system_job_runs')) {
        const res = await query<any>(
          `SELECT DISTINCT ON (job_key) *
           FROM public.saas_system_job_runs
           ORDER BY job_key, started_at DESC`
        );
        for (const r of res.rows) {
          latestByKey.set(String(r.job_key), r);
        }
      }

      return JOB_CATALOG.map((meta) => {
        const last = latestByKey.get(meta.jobKey);
        return {
          ...meta,
          lastRunAt: last?.started_at ? new Date(last.started_at).toISOString() : null,
          lastCompletedAt: last?.completed_at ? new Date(last.completed_at).toISOString() : null,
          lastStatus: (last?.status || 'IDLE') as SystemJobDescriptor['lastStatus'],
          lastTriggeredBy: last?.triggered_by ? String(last.triggered_by) : null,
          lastSummary: (last?.summary_json && typeof last.summary_json === 'object' ? last.summary_json : {}) as Record<string, unknown>,
          lastError: last?.error_message ? String(last.error_message) : null,
        };
      });
    });
  }
}

export const saasSystemJobsService = new SaasSystemJobsService();
