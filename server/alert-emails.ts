import { INVITATION_DAYS } from './invitations.js'
import type { QuietStep } from './alert-kinds.js'
import { TRIAL_LINK_MINUTES } from './trial-limits.js'

/** The wording of every alert. Plain text. */

interface Words {
  subject: string
  text: string
}

const body = (...lines: (string | false)[]) => lines.filter(Boolean).join('\n\n')

/** A client's words can end up in the owner's inbox, so nothing in them is left as a link. */
const plain = (text: string) => {
  const line = text.replace(/\s+/g, ' ').replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi, '[link removed]')
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

const LISTED = 8

export function answersEmail(label: string, items: string[], link: string): Words {
  const many = items.length === 1 ? '1 thing' : `${items.length} things`
  const shown = items.slice(0, LISTED).map((item) => `- ${plain(item)}`)
  if (items.length > LISTED) shown.push(`- and ${items.length - LISTED} more`)
  return { subject: `${label}: ${many} for you to answer`, text: body(shown.join('\n'), `Open the project:\n${link}`) }
}

/** `parts` is how many parts were confirmed, or null for a list of changes, which gets one yes. */
export function signOffEmail(label: string, client: string, parts: number | null, link: string): Words {
  const what = parts === null ? 'the list of changes' : `all ${parts} parts`
  return {
    subject: `${label} is ready for your sign-off`,
    text: body(`${client} confirmed ${what}.`, `Read it and sign off:\n${link}`),
  }
}

export interface Quiet {
  step: QuietStep
  client: string
  /** Days since they last did anything. */
  days: number
  /** Whether they have answered anything yet. */
  answered: boolean
  /** Whether what they check is a list of changes to an app. */
  changes: boolean
  /** When the reminder went to them, if one did. */
  reminded: string | null
  /** Where they stopped, like "7 of 12 topics done". */
  where: string
  link: string
}

export function quietEmail({ step, client, days, answered, changes, reminded, where, link }: Quiet): Words {
  const subject = {
    unopened: `${client} hasn’t opened your invitation`,
    stalled: answered ? `${client} stopped partway through` : `${client} hasn’t started the interview`,
    unchecked: `${client} hasn’t checked the ${changes ? 'list' : 'document'}`,
  }[step]
  const follow =
    reminded === null
      ? 'No reminder went to them.'
      : step === 'unopened'
        ? `I sent one reminder on ${reminded}. The link in it works for ${INVITATION_DAYS} days from then.`
        : `I sent one reminder on ${reminded}.`
  return {
    subject,
    text: body(
      step === 'unopened' ? `It was sent ${days} days ago.` : `${where}. Nothing from them for ${days} days.`,
      follow,
      `Open the project:\n${link}`,
    ),
  }
}

export interface Reminder {
  step: QuietStep
  clientName: string
  projectName: string
  fromName: string
  /** Whether they have answered anything yet. */
  answered: boolean
  /** Whether it is about changes to an app that exists. */
  changes: boolean
  link: string
}

export function reminderEmail({ step, clientName, projectName, fromName, answered, changes, link }: Reminder): Words {
  const about = projectName || (changes ? 'your app' : 'your software project')
  const words = {
    unopened: {
      subject: `A reminder: ${fromName} invited you to chat about ${about}`,
      lines: [
        `${fromName} invited you to chat with an AI agent about ${changes ? 'what you’d change in your app' : 'your software project'}. It’s still waiting for you.`,
      ],
      go: 'Start here:',
    },
    stalled: {
      subject: answered ? `Pick up where you left off: ${about}` : `Your interview is ready when you are: ${about}`,
      lines: [answered ? 'Your answers are saved.' : 'You can go at your own pace, and stop and come back.'],
      go: answered ? 'Carry on:' : 'Start here:',
    },
    unchecked: {
      subject: `Your ${changes ? 'list of changes' : 'document'} is ready to check: ${about}`,
      lines: [
        changes ? 'Put it in your order and say what’s wrong.' : 'Read it one part at a time and say what’s wrong.',
      ],
      go: 'Check it:',
    },
  }[step]
  return {
    subject: words.subject,
    text: body(
      clientName ? `Hi ${clientName},` : 'Hi,',
      ...words.lines,
      `${words.go}\n${link}`,
      `The link works once, for ${INVITATION_DAYS} days. This is the only reminder about it.`,
    ),
  }
}

/** The public trial's emails. */

export function trialLinkEmail(link: string): Words {
  return {
    subject: 'Your link to try Curious Retriever',
    text: body(
      `It works once, for ${TRIAL_LINK_MINUTES} minutes. If you didn’t ask for it, ignore this.`,
      `Start:\n${link}`,
    ),
  }
}

/** For an address that can't start another. The sign-up page says the same thing to everyone. */
export function trialKnownEmail(hasAccount: boolean, origin: string): Words {
  return hasAccount
    ? {
        subject: 'You already have a Curious Retriever account',
        text: body(`Sign in with this address to carry on:\n${origin}`),
      }
    : {
        subject: 'You’ve had your try of Curious Retriever',
        text: body('There is one try for each email address, so we haven’t started another.'),
      }
}

export function trialRequestEmail(address: string, title: string, problem: string, link: string): Words {
  return {
    subject: `${address} asks to be invited`,
    text: body(`${plain(title)}. ${plain(problem)}`, `Read it and decide:\n${link}`),
  }
}

export function trialInviteEmail(fromName: string, link: string, origin: string): Words {
  return {
    subject: `${fromName} invited you to carry on`,
    text: body(
      'Your answers are saved. The full interview picks up from them.',
      `Carry on:\n${link}`,
      `The link works once, for ${INVITATION_DAYS} days. After that, ask for a new one at ${origin} with this email address.`,
    ),
  }
}

export function trialDeclineEmail(fromName: string, deletedOn: Date): Words {
  const when = deletedOn.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })
  return {
    subject: 'About your request',
    text: body(
      `Thanks for trying Curious Retriever. ${fromName} isn’t taking this one on. Your trial is deleted on ${when}.`,
    ),
  }
}
