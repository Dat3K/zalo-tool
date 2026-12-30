import type { RecipientCounts, RecipientStatus } from '../shared/types';

export const RECIPIENT_STATUSES: RecipientStatus[] = [
  'pending',
  'invalid',
  'duplicate',
  'sending',
  'sent',
  'partial',
  'failed',
  'held',
  'needs_friend',
  'already_friend',
];

export function emptyRecipientCounts(): RecipientCounts {
  return {
    pending: 0,
    invalid: 0,
    duplicate: 0,
    sending: 0,
    sent: 0,
    partial: 0,
    failed: 0,
    held: 0,
    needs_friend: 0,
    already_friend: 0,
  };
}
