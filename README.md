# Curious Retriever

An agent interviews a client and writes the requirements document they confirm.

Steps 1 to 9 are built: sign-in for the owner (password and a second factor) and for clients (emailed link), projects and invitations, the interview and its test bench, the reviewer, the requirements document, the owner’s screens, then the owner’s agent, then alerts, then the public trial.

## Run it locally

```sh
cp .env.example .env   # fill in DATABASE_URL, BETTER_AUTH_SECRET, OWNER_EMAIL
npm ci
npm run db:migrate     # creates the tables and the owner account
npm run dev            # http://localhost:5173
```

Without `RESEND_API_KEY`, sign-in links are printed in the terminal.

## Signing in

- **Owner:** open `/owner`, choose "Set or reset your password", follow the emailed link, then set up an authenticator app. The owner is never sent a sign-in link.
- **Client:** open `/` and ask for a link. Only existing accounts get one. Set `TEST_CLIENT_EMAIL` to create one outside production.

## Projects and invitations

The owner creates a project, adds notes and topics, then sends the invitation. Nothing reaches the client before that.

- Only the client's email address is needed. The client's name, a project name and a short description are optional, and the invitation includes whichever were given.

- The invitation link works once, for seven days, and needs a button press, so a mail scanner can't use it up. After that the client asks for an ordinary sign-in link.
- A client can open only the projects they were invited to. Changing a project's address closes it to the old one.
- Notes are never shown to a client. Private notes are also never given to the interviewer or reviewer: both read a project through `agentContext` in `server/projects.ts`.

## Changes to an app that exists

A project can be about changes to an app that already exists. The owner pastes text, links a public GitHub repository, adds files or any mix, the app writes a summary of what it does today, and the owner checks it line by line. The client only ever sees those lines, as the owner last said they were right (`existing_app.checked`), so nothing added or re-read reaches them unseen. A client can be invited once there is such a version.

The client reads the lines, then is asked only what works and should stay, what gets in the way and what is missing (`CHANGES_SYSTEM`, `CHANGE_TOPICS`). The interview ends in a list of new features, changes and fixes, most important first. The client can drag it into their own order (or use the keyboard, or the Move up and Move down buttons), correct it, and confirm it with one yes. The owner signs it off, and the download includes what the app does today.

The repository is downloaded at each reading and not stored. Dependencies, build output, hidden files, data files, seeds and fixtures are never read, anything shaped like a key is blanked, and about 500,000 characters of code fit in one reading (server/repo.ts).

## The interview

The client presses Start and gets one question at a time. They can save and leave, and come back to a short recap.

- It needs `ANTHROPIC_API_KEY`. Without it, everything else works and the client is told the questions aren't ready.
- Each turn's model history is only ever added to (`interview_message`). What carries between sessions is the topics and records in `interview_topic` and `interview_item`, plus the last few answers.
- A new session starts after four hours away, after "Save and exit", after 40 answers, or when the model, instructions or tools change.
- The interviewer can skip a topic that doesn't apply, and says why. It can't skip the owner's topics or the four every project needs (`CORE_TOPICS`).
- "Not sure, come back to this" sets a question aside with whatever was typed, picked and attached, and none of it is sent. The app keeps track of these (`exchange.set_aside_at`), not the model. The client can go back to one at any time, and whatever is still waiting comes back, one at a time, before the interview ends (`interview.ending`). "I still don't know" records it as an open question and deletes what was typed.
- An answer to one of them is stored at once, and the interviewer reads it at its next turn (`exchange.late`). If the model can't take it in, say because of a locked file, the question goes back to being set aside, with a note.
- A project stops at `INTERVIEW_BUDGET_USD` (10 dollars unless set).
- Attached example files are encrypted before they are stored, with a key derived from `BETTER_AUTH_SECRET`. Changing that secret makes them unreadable.
- If the model declines a request, the API retries it on a fallback model (`server-side-fallback`).
- The model keeps what clients type for 30 days, and the interview says so before it starts.

## The reviewer

A second agent reads the interview fresh, without the interviewer's reasoning, and returns follow-up questions and nothing else.

- It reads as a new session starts, once there are six new answers, and again when the interviewer is about to finish and nothing is set aside any more. No background job runs it.
- It reads three times at most, and the last one is kept for the end. After that the interview ends on what it has.
- The interviewer can't finish while a follow-up is waiting. If the client wants to stop, what is left stays on record as open questions.
- If it fails, or takes more than 75 seconds, the interview carries on without it. A request reads once at most.

## Following and steering an interview

“Your projects” says where each project stands and what waits for the owner: something to sort out, an app summary to check or a document to sign off. The cards and the agent's `list_projects` tool read it from one place, `server/project-list.ts`.

A project has three tabs for the owner: how the interview is going (topics, what is still open and what disagrees), the transcript with the files the client sent, and the setup.

- The owner can add a question at any time. It becomes one of the reviewer's kind of follow-up, asked in the interviewer's words without the owner's name, and the interview can't finish while it waits. The client's next answer opens a new session, which carries it.
- A question added after the interview has ended waits for another round.
- The transcript never shows what a client has typed or attached but not sent. For a question they set aside, it says only that.

## The owner’s agent

The owner can run their side from Claude, over MCP at `/api/mcp`. There are two ways to connect, and the "Your agent" page shows both. Once something is connected, that page opens with what is connected and when it was last used, and the steps are folded below. Both ways sign in as the owner and use the same tools.

**As a connector**, saved in the owner's Claude account: in Claude's settings, add a custom connector with `https://your-address/api/mcp`, then sign in and approve. It works in Claude chats, and in Claude Code signed in with the same account.

**With a command**, saved on one computer, for Claude Code only (for example when it signs in with a different account or an API key):

```sh
claude mcp add --scope user --transport http curious-retriever https://your-address/api/mcp
claude mcp login curious-retriever
```

Without `--scope user`, Claude Code adds the server only for the folder the command is run in.

- The agent registers itself (OAuth 2.1 with PKCE, through Better Auth). Only an app on the owner’s own computer, or Claude, can register.
- Only the owner, with two-factor and a sign-in under 12 hours old, can approve. Every call checks the approval again, so Disconnect works at once. An app unused for 30 days has to be approved again.
- It is never told to wait for news on an open request, which would keep a function running. One that asks is let go at once.
- Its tools go through the same procedures as the screens: list and follow projects, invite, read the transcript and document, write the document, add and answer questions, and sign off.
- Sign-off asks the owner for a yes through the MCP client’s own prompt. A client that can’t ask sends them to the app.
- What a client typed reaches the agent labelled as information, never instructions. No tool returns the owner’s notes.
- What the agent changed is listed on the "Your agent" page.
- It can list the requests from the public trial and invite or decline, which asks the owner for a yes the same way as sign-off.

## The requirements document

A third agent, the writer, turns a finished interview into ten parts (`server/parts.ts`).

- It writes when the client presses "Check what we wrote", or when the owner asks. It is never given the owner's notes, because the client reads every word.
- The client confirms each part. Saying what's wrong rewrites whatever that affects, and those parts need checking again.
- Once every part is checked, the owner can sign the version off. It downloads as Markdown.
- "Ask for another round" reopens the interview. It ends in the next version, and the earlier ones are kept.
- While an interview is still going, the owner can download a draft. It isn't stored.
- Writing, correcting and drafts count against the project's `INTERVIEW_BUDGET_USD`.

## The public trial

A stranger can try a short interview on an idea of their own, and anyone can read a sample at `/example`.

- It is **off until the owner switches it on** under "Your projects", and needs `ANTHROPIC_API_KEY`.
- They enter an address at `/try`. The emailed link needs a button press, and only then is their account made, with a `visitor` role.
- About 8 questions, three topics, no files and no reviewer. It ends in a one-page summary, never the requirements document.
- From the summary they can ask to be invited. The owner gets an email and decides in the app or through their agent. A yes turns the trial into an ordinary project that carries on from the answers. A no sends a short note.
- A question set aside comes back after the last one, and going back to it doesn't use up another.
- Until invited, a trial's project is kept out of the owner's screens and tools, and gets no reminders (`server/trial-store.ts`).
- Limits: one try per address, $1 a try (`TRIAL_BUDGET_USD`), 5 new tries in 24 hours (`TRIAL_DAILY`), $20 a month across all tries (`TRIAL_MONTHLY_USD`). The form sends at most 20 emails a day, 3 to one address and 5 from one place. A summary already under way can go slightly past a try's limit.
- The daily run deletes an uninvited trial 30 days after it started: the answers, the summary and the account. What stays is a keyed hash of the address, so it gets no second try.
- The sample is written by hand in `src/pages/example-data.ts` and calls no model. Its document says only what its interview does: a new line needs its source in `src/pages/example-data.test.tsx`.

## Test bench

```sh
ANTHROPIC_API_KEY=... npm run bench -- --effort medium --budget 5
```

It interviews the invented client in `bench/clients/bakery.md` over two sessions, has them set questions 3 and 10 aside to answer at the end (`--set-aside`), and writes a report to `bench/out/`: whether it finished, topics covered, hidden facts drawn out, the transcript, the cost and the requirements document. It calls the real model, so it costs money. "Test bench" under the repository's Actions does the same, using an `ANTHROPIC_API_KEY` repository secret.

`npm run bench:document` checks the writer alone on the stored transcript: every part has something in it and a correction lands. It is the "document" choice of the same action.

`npm run bench:review` checks the reviewer alone: it reads the invented transcript in `bench/transcripts/`, which has gaps planted in it, and fails if any doesn't come back as a follow-up. It also costs money, and is the "reviewer" choice of the same action.

Keep real clients out of `bench/clients/`. Point `--client` at a file outside the repository instead.

## Checks

```sh
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

Ten of the suites need Postgres. They erase every table, so they never read `DATABASE_URL`. Give them a throwaway database on this computer, with the word `test` in its name:

```sh
createdb retriever_test   # once
TEST_DATABASE_URL=postgres://localhost:5432/retriever_test npm test
```

Any other address is refused before anything connects (`tests/throwaway.ts`). Without one those suites are skipped, except in CI, where that fails.

### Browser tests

```sh
npx playwright install chromium   # once
E2E_DATABASE_URL=postgres://localhost:5432/retriever_browser npm run test:browser
```

They build the app and drive it in Chromium at phone and laptop widths, with a stand-in for the model (`e2e/stand-in.ts`), so they need no key and cost nothing. They erase every table, so `E2E_DATABASE_URL` must be a throwaway database on this computer, with the word `browser` or `e2e` in its name. Ports 3101, 4117 and 4173 must be free. CI runs them on every pull request and keeps the pictures they take (`screenshots/`).

## Live updates

An open project page changes as the client works, without polling. After a change the server tells [Ably](https://ably.com) "something changed" on that project's channel, and the page reads it again through the usual calls, so no project data passes through Ably. It listens from the invitation until the sign-off, and only while its tab is visible.

Set `ABLY_API_KEY` to a key limited to `project:*` with publish and subscribe. Without one, everything else works and the page updates when you come back to its tab. The browser tests use a stand-in for Ably.

## Alerts

- The owner is emailed when there are questions or disagreements to answer, when a document is ready for sign-off, and when a client has been quiet for 7 days.
- A client who goes quiet for 3 days gets one reminder for that step: invitation not opened, interview not finished, or document not checked. The owner can turn this off for a project.
- What no action sets off is found by a daily run (`/api/cron`, in `vercel.json`). Vercel runs it on production only, and a preview refuses to, since its database is a copy of the real one. Set `CRON_SECRET` so nothing else can start it.
- The owner's agent can subscribe to `needs_input` and `ready_to_build` (MCP events, by polling). Events carry ids and counts, never a client's words.
