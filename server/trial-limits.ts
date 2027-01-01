/** The public trial's shape and limits. The screens and the server share these. */

export const TRIAL_QUESTIONS = 8
/** What the public pages say a try takes, at most. An estimate: nothing stops a slower one. */
export const TRIAL_MINUTES = 10
/** One answer in a trial, in characters. */
export const TRIAL_ANSWER_LIMIT = 2000
/** An unapproved trial is deleted this long after it started. */
export const TRIAL_DAYS = 30
export const TRIAL_LINK_MINUTES = 15
export const TRIAL_BUDGET_USD = 1
export const TRIAL_MONTHLY_USD = 20
export const TRIAL_DAILY = 5
/** Emails the sign-up form may send in 24 hours, in all, to one address and from one place. */
export const TRIAL_EMAILS_DAILY = 20
export const TRIAL_EMAILS_PER_ADDRESS = 3
export const TRIAL_EMAILS_PER_PLACE = 5

/** A trial covers less: the problem, who it's for and what comes first. */
export const TRIAL_TOPICS = [
  'The problem today, with real numbers',
  'Who will use it, and what each person must not see',
  'What must be in the first version, and what can wait',
]

export const TRIAL_STATUSES = ['open', 'requested', 'declined', 'approved'] as const
export type TrialStatus = (typeof TRIAL_STATUSES)[number]

/** The one page a trial ends in. */
export interface TrialSummary {
  /** A few words naming the idea. */
  title: string
  problem: string
  users: string
  mustDo: string[]
  open: string[]
}
