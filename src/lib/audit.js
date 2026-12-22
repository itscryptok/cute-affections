// Admin audit log (Batch 5; Batch 6 adds ACCOUNT_DELETE): one row per moderation action so every ban,
// avatar decision, report triage and post hide/remove/restore is traceable
// to the admin who did it, with their note. Writing the log must never
// break the action itself — failures are logged to the server console only.
import { db } from './db';
import { logError } from './monitoring.js';

export async function audit(admin, action, targetType, targetId, { targetHandle = null, detail = '', note = null } = {}) {
  try {
    await db.adminAuditLog.create({
      data: {
        adminId: admin.id,
        adminHandle: admin.handle,
        action,
        targetType,
        targetId: String(targetId),
        targetHandle,
        detail: String(detail || '').slice(0, 500),
        note: note ? String(note).slice(0, 1000) : null,
      },
    });
  } catch (e) {
    logError('audit', e, { detail: `failed to record ${action}` });
  }
}
