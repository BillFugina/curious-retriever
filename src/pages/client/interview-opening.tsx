import type { ReactNode } from 'react'
import { Screen } from '@/components/screen'
import { SignOut } from '@/components/sign-out'
import type { View } from '@/pages/client/set-aside'
import { APP_SECTIONS, type ShownLine } from '../../../server/app-summary'
import { TRIAL_QUESTIONS } from '../../../server/trial-limits'

export const hello = ({ clientName }: View) => (clientName ? `Hi ${clientName}` : 'Hi there')
export const about = ({ projectName, kind }: View) =>
  projectName || (kind === 'changes' ? 'your app' : 'your software project')

/** Before the first question: what is about to happen, and for an existing app, what it does today. */
export function Intro({ view, children }: { view: Extract<View, { stage: 'intro' }>; children: ReactNode }) {
  const { trial, app, ownerName } = view
  if (trial) {
    return (
      <Screen
        place={view.stage}
        title="Ready when you are"
        hint={`About ${TRIAL_QUESTIONS} questions. The first asks what your idea is.`}
        action={<SignOut />}
      >
        {children}
      </Screen>
    )
  }
  return (
    <Screen
      place={view.stage}
      title={app ? `${hello(view)}. Here’s your app today` : hello(view)}
      hint={
        app
          ? `${ownerName} asked us to find out what you’d change.`
          : `An AI agent will ask you about ${about(view)}, one question at a time.`
      }
      action={<SignOut />}
    >
      {app && (
        <>
          <AppToday lines={app} />
          <p className="leading-6">
            Next, an AI asks a few questions: what works, what gets in the way and what’s missing. If anything above is
            wrong, say so as you answer.
          </p>
        </>
      )}
      <ul className="flex list-disc flex-col gap-2 pl-5 leading-6">
        <li>Go at your own pace. You can stop and come back.</li>
        <li>{ownerName} can read what you write.</li>
        <li>What you type and attach goes to Anthropic’s AI, and Anthropic keeps it for 30 days.</li>
        <li>Please don’t type passwords, ID numbers, bank or card details, or anyone’s private records.</li>
      </ul>
      {children}
    </Screen>
  )
}

/** What the app does now, as the owner said it is right. */
function AppToday({ lines }: { lines: ShownLine[] }) {
  return (
    <div className="flex flex-col gap-3">
      {APP_SECTIONS.map(({ key, title }) => {
        const some = lines.filter((l) => l.section === key)
        if (!some.length) return null
        return (
          <section key={key} className="flex flex-col">
            <h2 className="font-bold">{title}</h2>
            <ul className="flex flex-col">
              {some.map((line, i) => (
                <li key={i} className="border-b border-line py-2 leading-6 break-words">
                  {line.text}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
