/** The moments the app records, by whom they are for. */

/** A step a client can stall at. Each gets one reminder to them and one note to the owner. */
export const QUIET_STEPS = ['unopened', 'stalled', 'unchecked'] as const
export type QuietStep = (typeof QUIET_STEPS)[number]

export const REMINDER_KINDS = ['remind_unopened', 'remind_stalled', 'remind_unchecked'] as const

export const ALERT_KINDS = [
  // Emails the owner is owed, which their agent also hears as events.
  'answer_needed',
  'sign_off_ready',
  // Someone who tried the app asks to be invited. Emailed, and heard as an event.
  'trial_request',
  // Only an event: the owner did the signing off, so no email.
  'ready_to_build',
  // Emails about a client who has gone quiet.
  ...REMINDER_KINDS,
  'quiet_unopened',
  'quiet_stalled',
  'quiet_unchecked',
] as const
export type AlertKind = (typeof ALERT_KINDS)[number]
