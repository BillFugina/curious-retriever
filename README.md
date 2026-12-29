# Curious Retriever

An agent interviews a client and writes the requirements document they confirm.

Steps 1 and 2 are built: sign-in for the owner (password and a second factor) and for clients (emailed link), then projects and invitations.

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

## Checks

```sh
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

The sign-in tests need Postgres in `DATABASE_URL` and empty its tables, so point it at a throwaway database. They are skipped without one.
