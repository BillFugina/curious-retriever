# Curious Retriever

An agent interviews a client and writes the requirements document they confirm.

This is step 1, the foundation: the app shell, the database, CI, previews, owner sign-in with a second factor, and client sign-in by emailed link.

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

## Checks

```sh
npm run lint && npm run format:check && npm run typecheck && npm test && npm run build
```

The sign-in tests need Postgres in `DATABASE_URL` and empty its tables, so point it at a throwaway database. They are skipped without one.
