// Notification type constants (Batch 4). Pure module for unit tests;
// src/lib/notify.js re-exports.
export const NOTIFICATION_TYPES = [
  'NEW_DM', 'NEW_SUBSCRIBER', 'OFFER_SUGGESTED', 'OFFER_ACCEPTED',
  'OFFER_DECLINED', 'TIP_RECEIVED', 'CHECKIN_RECEIVED',
  // Dec 23 2026: admin <-> CAF one-on-one chat + refund awareness.
  'ADMIN_MESSAGE', 'REFUND_NOTICE',
  // Dec 23 2026: a favorited Friend/CAF came online (opt-in toggle).
  'FAVORITE_ONLINE',
];
