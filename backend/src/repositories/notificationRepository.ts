import { query, withTransaction } from '../config/database.js';
import type { AuthenticatedUser } from '../types/auth.js';

export interface NotificationCreationParams {
  title: string;
  message: string;
  priority?: 'Urgent' | 'Important' | 'Normal';
  category?: string;
  link?: string;
  module?: string;
  recordId?: string;
  eventType?: string;
  dedupKey?: string;
  actionRequired?: boolean;
  actionStatus?: 'None' | 'Pending' | 'Handled' | 'Expired';
  senderId?: string;
  senderName?: string;
  targetRoles?: string[];
  targetEmployeeIds?: string[];
  companyId?: string;
  metadata?: Record<string, any>;
}

export interface NotificationQueryOptions {
  filter?: 'all' | 'unread' | 'action_required' | 'urgent' | 'important' | 'normal';
  module?: string;
  limit?: number;
  offset?: number;
}

const SETTING_KEY = 'shared_notifications_data';

const normalized = (val: unknown): string =>
  String(val ?? '').trim().toLowerCase();

export class NotificationRepository {
  /**
   * Determine identity keys for an authenticated user to match recipient records
   */
  getUserIdentities(user: AuthenticatedUser): string[] {
    return [...new Set([user.employeeId, user.id, user.email, user.name]
      .map(normalized)
      .filter(Boolean))];
  }

  /**
   * Determine audience roles for an authenticated user
   */
  getUserAudienceRoles(user: AuthenticatedUser): string[] {
    const role = normalized(user.role);
    const explicit = Boolean(user.roleExplicitlySet);
    const department = explicit ? '' : normalized(user.department);
    const designation = explicit ? '' : normalized(user.designation);
    const roles = new Set(['ALL']);

    if (role === 'ceo' || role === 'super admin' || (!explicit && (designation.includes('ceo') || designation.includes('managing director')))) {
      roles.add('CEO');
    }
    if (role === 'hr' || role === 'hr manager' || role === 'hr admin' || (!explicit && (department.includes('human resource') || department === 'hr' || /\bhr\b/.test(designation)))) {
      roles.add('HR');
    }
    if (role.includes('finance') || role.includes('account') || (!explicit && (department.includes('account') || department.includes('finance') || designation.includes('account') || designation.includes('finance')))) {
      roles.add('ACCOUNTS');
    }
    if (role.includes('manager') || (!explicit && (designation.includes('manager') || designation.includes('lead') || designation.includes('head')))) {
      roles.add('MANAGER');
    }
    return [...roles];
  }

  /**
   * Create an enterprise notification with explicit deduplication.
   * Safe for repeated or concurrent calls.
   */
  async createNotification(params: NotificationCreationParams): Promise<{ id: string; dedupKey: string; created: boolean }> {
    const companyId = params.companyId || 'company-a';
    const priority = params.priority || 'Normal';
    const category = params.category || 'Announcement';
    const actionRequired = Boolean(params.actionRequired);
    const actionStatus = params.actionStatus || (actionRequired ? 'Pending' : 'None');
    const targetRoles = (params.targetRoles || []).map(r => String(r).trim().toUpperCase());
    const metadata = params.metadata || {};

    // Auto-generate a stable deduplication key if none supplied
    const dedupKey = params.dedupKey || [
      companyId,
      params.module || 'system',
      params.recordId || 'global',
      params.eventType || 'notice',
      (params.targetEmployeeIds || []).sort().join(',') || targetRoles.sort().join(','),
    ].join(':');

    return withTransaction(async (client) => {
      // 1. Check if a notification with this dedup_key already exists
      const existing = await client.query<{ id: string; dedup_key: string }>(
        'SELECT id, dedup_key FROM public.notifications WHERE dedup_key = $1 LIMIT 1',
        [dedupKey]
      );

      if (existing.rows[0]) {
        return { id: existing.rows[0].id, dedupKey, created: false };
      }

      // 2. Resolve sender UUID if senderId is employee code
      let senderUuid: string | null = null;
      if (params.senderId) {
        const senderRes = await client.query<{ id: string }>(
          'SELECT id FROM public.employees WHERE (id::text = $1 OR employee_id = $1 OR email = $1) AND company_id = $2 LIMIT 1',
          [params.senderId, companyId]
        );
        senderUuid = senderRes.rows[0]?.id || null;
      }

      // 3. Insert notification
      const insertResult = await client.query<{ id: string }>(
        `INSERT INTO public.notifications (
          title, message, priority, category, link, company_id, module,
          record_id, event_type, dedup_key, action_required, action_status,
          sender_id, sender_name, target_roles, metadata, created_at, timestamp
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW(), NOW()
        )
        ON CONFLICT (dedup_key) DO NOTHING
        RETURNING id`,
        [
          params.title,
          params.message,
          priority,
          category,
          params.link || null,
          companyId,
          params.module || null,
          params.recordId || null,
          params.eventType || null,
          dedupKey,
          actionRequired,
          actionStatus,
          senderUuid,
          params.senderName || null,
          targetRoles,
          JSON.stringify(metadata),
        ]
      );

      let notificationId = insertResult.rows[0]?.id;
      if (!notificationId) {
        // Race condition hit ON CONFLICT DO NOTHING: retrieve existing
        const raced = await client.query<{ id: string }>(
          'SELECT id FROM public.notifications WHERE dedup_key = $1 LIMIT 1',
          [dedupKey]
        );
        return { id: raced.rows[0]!.id, dedupKey, created: false };
      }

      // 4. Resolve recipient employee UUIDs
      const recipientUuids = new Set<string>();

      // A. Specific employee targets (scoped strictly to companyId)
      if (params.targetEmployeeIds && params.targetEmployeeIds.length > 0) {
        const empRes = await client.query<{ id: string }>(
          `SELECT id FROM public.employees 
           WHERE (employee_id = ANY($1) OR id::text = ANY($1) OR email = ANY($1))
             AND company_id = $2`,
          [params.targetEmployeeIds, companyId]
        );
        empRes.rows.forEach(r => recipientUuids.add(r.id));
      }

      // B. Role targets (scoped strictly to companyId)
      if (targetRoles.length > 0) {
        const roleClauses: string[] = [];
        const roleParams: unknown[] = [companyId];

        if (targetRoles.includes('CEO')) {
          roleParams.push(['CEO', 'Super Admin']);
          roleClauses.push(`COALESCE(r.name, e.profile_data->>'role', '') = ANY($${roleParams.length}::text[]) OR e.designation ILIKE '%CEO%' OR e.designation ILIKE '%Managing Director%'`);
        }
        if (targetRoles.includes('HR')) {
          roleParams.push(['HR', 'HR Manager', 'HR Admin']);
          roleClauses.push(`COALESCE(r.name, e.profile_data->>'role', '') = ANY($${roleParams.length}::text[]) OR COALESCE(d.name, e.profile_data->>'department', '') ILIKE '%HR%' OR COALESCE(d.name, e.profile_data->>'department', '') ILIKE '%Human Resource%' OR e.designation ILIKE '%HR%'`);
        }
        if (targetRoles.includes('ACCOUNTS')) {
          roleParams.push(['Finance Manager', 'Finance', 'Accountant', 'Accounts']);
          roleClauses.push(`COALESCE(r.name, e.profile_data->>'role', '') = ANY($${roleParams.length}::text[]) OR COALESCE(d.name, e.profile_data->>'department', '') ILIKE '%Finance%' OR COALESCE(d.name, e.profile_data->>'department', '') ILIKE '%Account%' OR e.designation ILIKE '%Account%'`);
        }
        if (targetRoles.includes('ALL')) {
          roleClauses.push(`UPPER(COALESCE(e.account_status, 'ACTIVE')) = 'ACTIVE'`);
        }

        if (roleClauses.length > 0) {
          const roleEmpRes = await client.query<{ id: string }>(
            `SELECT e.id
             FROM public.employees e
             LEFT JOIN public.roles r ON r.id = e.role_id
             LEFT JOIN public.departments d ON d.id = e.department_id
             WHERE e.company_id = $1
               AND (${roleClauses.join(' OR ')})
               AND LOWER(COALESCE(e.status::text, 'active')) = 'active'`,
            roleParams
          );
          roleEmpRes.rows.forEach(r => recipientUuids.add(r.id));
        }
      }

      // Exclude sender from recipient list
      if (senderUuid) {
        recipientUuids.delete(senderUuid);
      }

      // 5. Insert rows into notification_recipients
      for (const empId of recipientUuids) {
        await client.query(
          `INSERT INTO public.notification_recipients (notification_id, employee_id, company_id, is_read, created_at)
           VALUES ($1, $2, $3, FALSE, NOW())
           ON CONFLICT (notification_id, employee_id) DO NOTHING`,
          [notificationId, empId, companyId]
        );
      }

      // 6. Synchronize with legacy company_settings.shared_notifications_data for seamless backward compatibility
      try {
        const legacyItem = {
          id: notificationId,
          title: params.title,
          message: params.message,
          priority,
          category,
          link: params.link,
          createdAt: new Date().toISOString(),
          timestamp: 'Just now',
          read: false,
          senderKey: params.senderId || '',
          targetRoles,
          targetEmployeeIds: params.targetEmployeeIds || [],
          readBy: [],
          module: params.module,
          recordId: params.recordId,
          actionRequired,
          actionStatus,
        };

        await client.query(
          `UPDATE public.company_settings
           SET setting_val = (
             SELECT jsonb_path_query_array(
               jsonb_insert(
                 COALESCE(setting_val, '[]'::jsonb),
                 '{0}',
                 $1::jsonb
               ),
               '$[0 to 299]'
             )
           ),
           updated_at = NOW()
           WHERE setting_key = $2 AND company_id = $3`,
          [JSON.stringify(legacyItem), SETTING_KEY, companyId]
        );
      } catch (legacyErr) {
        // Non-blocking fallback
      }

      return { id: notificationId, dedupKey, created: true };
    });
  }

  /**
   * Retrieve notifications for an authenticated user with filtering, pagination, and unread counts.
   */
  async getNotificationsForUser(
    user: AuthenticatedUser,
    options: NotificationQueryOptions = {}
  ): Promise<{
    data: any[];
    meta: { total: number; unread: number; actionRequired: number; limit: number; offset: number };
  }> {
    const limit = Math.min(100, Math.max(1, options.limit || 50));
    const offset = Math.max(0, options.offset || 0);
    const companyId = user.company_id || user.companyId || 'company-a';
    const audienceRoles = this.getUserAudienceRoles(user);
    const identities = this.getUserIdentities(user);

    // Resolve user's employee UUID within their active company
    let userUuid = user.id;
    if (user.employeeId) {
      const uRes = await query<{ id: string }>(
        'SELECT id FROM public.employees WHERE (employee_id = $1 OR id::text = $1 OR email = $2) AND company_id = $3 LIMIT 1',
        [user.employeeId, user.email, companyId]
      );
      if (uRes.rows[0]?.id) {
        userUuid = uRes.rows[0].id;
      }
    }

    // Build filter condition
    let filterClause = '';
    const queryParams: unknown[] = [userUuid, audienceRoles, identities, companyId];
    let paramIdx = 5;

    if (options.filter === 'unread') {
      filterClause += ' AND COALESCE(nr.is_read, FALSE) = FALSE';
    } else if (options.filter === 'action_required') {
      filterClause += " AND n.action_required = TRUE AND n.action_status = 'Pending'";
    } else if (['urgent', 'important', 'normal'].includes(options.filter || '')) {
      queryParams.push(options.filter!.charAt(0).toUpperCase() + options.filter!.slice(1));
      filterClause += ` AND n.priority = $${paramIdx++}`;
    }

    if (options.module) {
      queryParams.push(options.module);
      filterClause += ` AND (n.module = $${paramIdx++} OR n.link ILIKE '%' || $${paramIdx - 1} || '%')`;
    }

    // Main Query: notifications where user is an explicit recipient OR user belongs to target_roles
    const sql = `
      WITH user_visible_notifs AS (
        SELECT 
          n.id,
          n.title,
          n.message,
          n.timestamp,
          n.priority,
          n.category,
          n.link,
          n.company_id,
          n.module,
          n.record_id,
          n.event_type,
          n.dedup_key,
          n.action_required,
          n.action_status,
          n.handled_at,
          n.handled_by,
          n.sender_id,
          n.sender_name,
          n.target_roles,
          n.metadata,
          n.created_at,
          COALESCE(nr.is_read, FALSE) AS is_read,
          nr.read_at
        FROM public.notifications n
        LEFT JOIN public.notification_recipients nr 
          ON nr.notification_id = n.id AND nr.employee_id = $1
        WHERE 
          n.company_id = $4
          -- Match explicit recipient or target role
          AND (nr.employee_id = $1 OR n.target_roles && $2::text[])
          -- Exclude sender
          AND (n.sender_id IS NULL OR n.sender_id != $1)
          AND (n.sender_name IS NULL OR NOT (LOWER(n.sender_name) = ANY($3::text[])))
          ${filterClause}
      )
      SELECT 
        *,
        COUNT(*) OVER() as full_count,
        COUNT(CASE WHEN NOT is_read THEN 1 END) OVER() as unread_count,
        COUNT(CASE WHEN action_required AND action_status = 'Pending' THEN 1 END) OVER() as action_required_count
      FROM user_visible_notifs
      ORDER BY created_at DESC
      LIMIT $${paramIdx++} OFFSET $${paramIdx++};
    `;

    queryParams.push(limit, offset);
    const result = await query(sql, queryParams);

    const total = result.rows[0]?.full_count ? Number(result.rows[0].full_count) : 0;
    const unread = result.rows[0]?.unread_count ? Number(result.rows[0].unread_count) : 0;
    const actionRequired = result.rows[0]?.action_required_count ? Number(result.rows[0].action_required_count) : 0;

    const data = result.rows.map(row => ({
      id: row.id,
      title: row.title,
      message: row.message,
      timestamp: row.timestamp,
      priority: row.priority,
      category: row.category,
      link: row.link,
      module: row.module,
      recordId: row.record_id,
      eventType: row.event_type,
      dedupKey: row.dedup_key,
      actionRequired: row.action_required,
      actionStatus: row.action_status,
      handledAt: row.handled_at,
      senderName: row.sender_name,
      targetRoles: row.target_roles,
      metadata: row.metadata,
      createdAt: row.created_at,
      read: row.is_read,
      readAt: row.read_at,
    }));

    return {
      data,
      meta: {
        total,
        unread,
        actionRequired,
        limit,
        offset,
      },
    };
  }

  /**
   * Mark a notification as read by the user
   */
  async markNotificationRead(notificationId: string, user: AuthenticatedUser): Promise<boolean> {
    const companyId = user.company_id || user.companyId || 'company-a';
    const identities = this.getUserIdentities(user);
    const readKey = identities[0] || user.id;

    // Resolve employee UUID
    let empUuid = user.id;
    const empRes = await query<{ id: string }>(
      'SELECT id FROM public.employees WHERE (employee_id = $1 OR id::text = $1 OR email = $2) AND company_id = $3 LIMIT 1',
      [user.employeeId || user.id, user.email, companyId]
    );
    if (empRes.rows[0]?.id) {
      empUuid = empRes.rows[0].id;
    }

    return withTransaction(async (client) => {
      // Verify notification belongs to caller's company
      const notifCheck = await client.query<{ id: string }>(
        'SELECT id FROM public.notifications WHERE id = $1 AND company_id = $2 LIMIT 1',
        [notificationId, companyId]
      );
      if (!notifCheck.rows[0]?.id) {
        return false;
      }

      // Upsert notification_recipients row
      await client.query(
        `INSERT INTO public.notification_recipients (notification_id, employee_id, company_id, is_read, read_at)
         VALUES ($1, $2, $3, TRUE, NOW())
         ON CONFLICT (notification_id, employee_id) 
         DO UPDATE SET is_read = TRUE, read_at = NOW()`,
        [notificationId, empUuid, companyId]
      );

      // Also update legacy setting readBy array
      try {
        await client.query(
          `UPDATE public.company_settings
           SET setting_val = (
             SELECT jsonb_agg(
               CASE 
                 WHEN item->>'id' = $1 THEN 
                   jsonb_set(
                     item, 
                     '{readBy}', 
                     COALESCE(item->'readBy', '[]'::jsonb) || jsonb_build_array($2::text)
                   )
                 ELSE item 
               END
             )
             FROM jsonb_array_elements(setting_val) AS item
           ),
           updated_at = NOW()
           WHERE setting_key = $3 AND company_id = $4`,
          [notificationId, readKey, SETTING_KEY, companyId]
        );
      } catch { }

      return true;
    });
  }

  /**
   * Mark all notifications visible to user as read
   */
  async markAllNotificationsRead(user: AuthenticatedUser): Promise<number> {
    const companyId = user.company_id || user.companyId || 'company-a';
    const identities = this.getUserIdentities(user);
    const readKey = identities[0] || user.id;
    const audienceRoles = this.getUserAudienceRoles(user);

    let empUuid = user.id;
    const empRes = await query<{ id: string }>(
      'SELECT id FROM public.employees WHERE (employee_id = $1 OR id::text = $1 OR email = $2) AND company_id = $3 LIMIT 1',
      [user.employeeId || user.id, user.email, companyId]
    );
    if (empRes.rows[0]?.id) {
      empUuid = empRes.rows[0].id;
    }

    return withTransaction(async (client) => {
      // Find all visible unread notifications within caller's company
      const visible = await client.query<{ id: string }>(
        `SELECT n.id 
         FROM public.notifications n
         LEFT JOIN public.notification_recipients nr 
           ON nr.notification_id = n.id AND nr.employee_id = $1
         WHERE n.company_id = $3
           AND (nr.employee_id = $1 OR n.target_roles && $2::text[])
           AND COALESCE(nr.is_read, FALSE) = FALSE`,
        [empUuid, audienceRoles, companyId]
      );

      for (const row of visible.rows) {
        await client.query(
          `INSERT INTO public.notification_recipients (notification_id, employee_id, company_id, is_read, read_at)
           VALUES ($1, $2, $3, TRUE, NOW())
           ON CONFLICT (notification_id, employee_id)
           DO UPDATE SET is_read = TRUE, read_at = NOW()`,
          [row.id, empUuid, companyId]
        );
      }

      // Also update legacy setting readBy
      try {
        await client.query(
          `UPDATE public.company_settings
           SET setting_val = (
             SELECT jsonb_agg(
               jsonb_set(
                 item, 
                 '{readBy}', 
                 COALESCE(item->'readBy', '[]'::jsonb) || jsonb_build_array($1::text)
               )
             )
             FROM jsonb_array_elements(setting_val) AS item
           ),
           updated_at = NOW()
           WHERE setting_key = $2 AND company_id = $3`,
          [readKey, SETTING_KEY, companyId]
        );
      } catch { }

      return visible.rows.length;
    });
  }

  /**
   * Mark action item as handled (e.g. Leave approved, Correction approved, etc.)
   */
  async markActionHandled(
    module: string,
    recordId: string,
    handledByUuid?: string,
    companyId?: string
  ): Promise<number> {
    const sql = companyId
      ? `UPDATE public.notifications
         SET action_status = 'Handled', handled_at = NOW(), handled_by = $1
         WHERE module = $2 AND record_id = $3 AND company_id = $4 AND action_required = TRUE AND action_status = 'Pending'`
      : `UPDATE public.notifications
         SET action_status = 'Handled', handled_at = NOW(), handled_by = $1
         WHERE module = $2 AND record_id = $3 AND action_required = TRUE AND action_status = 'Pending'`;
    const result = await query(
      sql,
      companyId ? [handledByUuid || null, module, recordId, companyId] : [handledByUuid || null, module, recordId]
    );
    return result.rowCount || 0;
  }
}

export const notificationRepository = new NotificationRepository();
