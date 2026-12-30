import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { ALERT_KINDS } from '../alert-kinds.js'
import { ALL_KEYS, type Line, type PartKey } from '../parts.js'
import { PROJECT_KINDS, type AppSummary, type ShownLine } from '../app-summary.js'
import { TRIAL_STATUSES, type TrialSummary } from '../trial-limits.js'

/** Sign-in tables, as Better Auth expects them. */

export const userRole = pgEnum('user_role', ['owner', 'client', 'visitor'])

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date())

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  role: userRole('role').notNull().default('visitor'),
  twoFactorEnabled: boolean('two_factor_enabled').default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

const userId = () =>
  text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' })

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: userId(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('session_user_idx').on(t.userId)],
)

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: userId(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
)

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('verification_identifier_idx').on(t.identifier)],
)

export const twoFactor = pgTable(
  'two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: userId(),
    verified: boolean('verified').default(true),
    failedVerificationCount: integer('failed_verification_count').default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (t) => [index('two_factor_user_idx').on(t.userId)],
)

export const rateLimit = pgTable('rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
})

/**
 * The owner's agent signs in through Better Auth's OAuth provider and JWT
 * plugins. Property names follow the plugins' schemas.
 */

/** Key pairs that sign the connector's access tokens. Private keys are encrypted by Better Auth. */
export const jwks = pgTable('jwks', {
  id: text('id').primaryKey(),
  publicKey: text('public_key').notNull(),
  privateKey: text('private_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  alg: text('alg'),
  crv: text('crv'),
})

/** An app that asked to connect, such as the owner's Claude Code. Registered by the app itself (dynamic registration). */
export const oauthClient = pgTable(
  'oauth_client',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id').notNull().unique(),
    clientSecret: text('client_secret'),
    clientDiscoveryId: text('client_discovery_id'),
    disabled: boolean('disabled').default(false),
    skipConsent: boolean('skip_consent'),
    enableEndSession: boolean('enable_end_session'),
    subjectType: text('subject_type'),
    scopes: text('scopes').array(),
    clientCredentialsScopes: text('client_credentials_scopes').array(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    name: text('name'),
    uri: text('uri'),
    icon: text('icon'),
    contacts: text('contacts').array(),
    tos: text('tos'),
    policy: text('policy'),
    softwareId: text('software_id'),
    softwareVersion: text('software_version'),
    softwareStatement: text('software_statement'),
    redirectUris: text('redirect_uris').array().notNull(),
    postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
    backchannelLogoutUri: text('backchannel_logout_uri'),
    backchannelLogoutSessionRequired: boolean('backchannel_logout_session_required'),
    tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
    applicationType: text('application_type'),
    jwks: text('jwks'),
    jwksUri: text('jwks_uri'),
    grantTypes: text('grant_types').array(),
    responseTypes: text('response_types').array(),
    requirePKCE: boolean('require_pkce'),
    dpopBoundAccessTokens: boolean('dpop_bound_access_tokens').default(false),
    referenceId: text('reference_id'),
    metadata: jsonb('metadata'),
  },
  (t) => [index('oauth_client_user_id_idx').on(t.userId)],
)

/** The protected resource tokens are issued for: the connector's MCP endpoint. */
export const oauthResource = pgTable('oauth_resource', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull().unique(),
  name: text('name').notNull(),
  accessTokenTtl: integer('access_token_ttl'),
  refreshTokenTtl: integer('refresh_token_ttl'),
  signingAlgorithm: text('signing_algorithm'),
  signingKeyId: text('signing_key_id'),
  allowedScopes: text('allowed_scopes').array(),
  customClaims: jsonb('custom_claims'),
  dpopBoundAccessTokensRequired: boolean('dpop_bound_access_tokens_required').default(false),
  disabled: boolean('disabled').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  policyVersion: integer('policy_version'),
  metadata: jsonb('metadata'),
})

export const oauthClientResource = pgTable(
  'oauth_client_resource',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    resourceId: text('resource_id')
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: 'cascade' }),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }),
  },
  (t) => [
    index('oauth_client_resource_client_id_idx').on(t.clientId),
    index('oauth_client_resource_resource_id_idx').on(t.resourceId),
  ],
)

export const oauthRefreshToken = pgTable(
  'oauth_refresh_token',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    revoked: timestamp('revoked', { withTimezone: true }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    rotationReplayResponse: text('rotation_replay_response'),
    rotationReplayExpiresAt: timestamp('rotation_replay_expires_at', { withTimezone: true }),
    authTime: timestamp('auth_time', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (t) => [
    index('oauth_refresh_token_client_id_idx').on(t.clientId),
    index('oauth_refresh_token_session_id_idx').on(t.sessionId),
    index('oauth_refresh_token_user_id_idx').on(t.userId),
    index('oauth_refresh_token_authorization_code_id_idx').on(t.authorizationCodeId),
  ],
)

export const oauthAccessToken = pgTable(
  'oauth_access_token',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    refreshId: text('refresh_id').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    revoked: timestamp('revoked', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (t) => [
    index('oauth_access_token_client_id_idx').on(t.clientId),
    index('oauth_access_token_session_id_idx').on(t.sessionId),
    index('oauth_access_token_user_id_idx').on(t.userId),
    index('oauth_access_token_authorization_code_id_idx').on(t.authorizationCodeId),
    index('oauth_access_token_refresh_id_idx').on(t.refreshId),
  ],
)

/** A person's yes to an app. Deleting it (Disconnect in the app) cuts the app off at once. */
export const oauthConsent = pgTable(
  'oauth_consent',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    scopes: text('scopes').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('oauth_consent_client_id_idx').on(t.clientId), index('oauth_consent_user_id_idx').on(t.userId)],
)

export const oauthClientAssertion = pgTable('oauth_client_assertion', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})

/** Projects and invitations. */

export const project = pgTable(
  'project',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The name, the description and the client's name are optional, and empty when not given. */
    name: text('name').notNull(),
    /** A line or two from the owner. Unlike notes, the client sees it in the invitation. */
    about: text('about').notNull().default(''),
    clientName: text('client_name').notNull(),
    clientEmail: text('client_email').notNull(),
    /** Whether the interview is about a new app or changes to one that exists. Set when the project is made. */
    kind: text('kind', { enum: PROJECT_KINDS }).notNull().default('new'),
    /** Set only when an invitation goes out. It alone decides which client can open the project. */
    clientId: text('client_id').references(() => user.id, { onDelete: 'set null' }),
    invitedAt: timestamp('invited_at', { withTimezone: true }),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    /** When the client last did anything here. Quiet is counted from it. */
    clientSeenAt: timestamp('client_seen_at', { withTimezone: true }),
    /** Whether the client gets a reminder if they go quiet. */
    remind: boolean('remind').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('project_owner_idx').on(t.ownerId), index('project_client_idx').on(t.clientId)],
)

const projectId = () =>
  uuid('project_id')
    .notNull()
    .references(() => project.id, { onDelete: 'cascade' })

/** What the owner already knows. A private note is never given to an agent, and no note is shown to a client. */
export const projectNote = pgTable(
  'project_note',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    title: text('title').notNull().default(''),
    body: text('body').notNull(),
    private: boolean('private').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('project_note_project_idx').on(t.projectId)],
)

/**
 * For changes to an app that exists: what the owner gave, and the summary of
 * what the app does today. The client is only ever shown the lines in `checked`.
 */
export const existingApp = pgTable('existing_app', {
  projectId: projectId().primaryKey(),
  /** What the owner pasted: a requirements document, notes, an email. */
  pasted: text('pasted').notNull().default(''),
  /** A public repository on GitHub as "owner/name", or empty. Fetched at each reading and never stored. */
  repo: text('repo').notNull().default(''),
  /** Null until the sources have been read. */
  summary: jsonb('summary').$type<AppSummary>(),
  /** Set while the sources are being read. It only counts while the project is busy, so a killed call clears itself. */
  readingSince: timestamp('reading_since', { withTimezone: true }),
  /** One more on every change to the summary, so a yes is to what was on screen. */
  revision: integer('revision').notNull().default(0),
  /** When the owner said the summary is right. Cleared by any later change. */
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  /**
   * The lines as the owner last said they were right. The client and the
   * interview get these, so nothing the owner hasn't read reaches them.
   */
  checked: jsonb('checked').$type<ShownLine[]>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

/** A file the owner gave about the app, sealed like a client's. The client never sees it. */
export const appSource = pgTable(
  'app_source',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    size: integer('size').notNull(),
    data: text('data').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('app_source_project_idx').on(t.projectId)],
)

/** Topics the interview must cover. */
export const projectTopic = pgTable(
  'project_topic',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('project_topic_project_idx').on(t.projectId)],
)

/**
 * A question the owner wants asked. The interview takes it in as a follow-up
 * when its next session opens, and can't finish without asking it.
 */
export const ownerQuestion = pgTable(
  'owner_question',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    text: text('text').notNull(),
    /** The title of the topic it was asked from, or empty. A title, because refs don't exist before the start. */
    topic: text('topic').notNull().default(''),
    /** The follow-up it became. Empty until a session has taken it in. */
    itemRef: text('item_ref').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [index('owner_question_project_idx').on(t.projectId)],
)

/** What the owner answered about an open question or a disagreement. The records hold the answer itself. */
export const ownerAnswer = pgTable(
  'owner_answer',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    /** The open question or conflict it settled. */
    itemRef: text('item_ref').notNull(),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('owner_answer_project_idx').on(t.projectId)],
)

/** A single-use link that signs the client in. Only a hash of the token is kept. */
export const invitation = pgTable(
  'invitation',
  {
    tokenHash: text('token_hash').primaryKey(),
    projectId: projectId(),
    userId: userId(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('invitation_project_idx').on(t.projectId)],
)

/** Interviews. A project has at most one, spread over as many sessions as it takes. */

export const interview = pgTable('interview', {
  projectId: projectId().primaryKey(),
  status: text('status', { enum: ['open', 'finished'] })
    .notNull()
    .default('open'),
  /** The interviewer's last words. Kept for later while `ending` is set, and shown once finished. */
  closing: text('closing').notNull().default(''),
  /**
   * Set when only questions the client set aside are left, so the interview
   * waits for those: `covered` when the interviewer is done, `stopped` when the
   * client asked to stop.
   */
  ending: text('ending', { enum: ['', 'covered', 'stopped'] })
    .notNull()
    .default(''),
  /** How many times the reviewer has read the interview. It stops after a few. */
  reviewPasses: integer('review_passes').notNull().default(0),
  /** How many answers there were when it last did. */
  reviewedAnswers: integer('reviewed_answers').notNull().default(0),
  /** One more each time the owner reopens it. The document written from a round is that version. */
  round: integer('round').notNull().default(1),
  /** When the owner last reopened it. */
  reopenedAt: timestamp('reopened_at', { withTimezone: true }),
  /** Millionths of a dollar, spent on the model for this project. */
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  /** Held while one turn runs, so two presses can't both write to the history. */
  busyUntil: timestamp('busy_until', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const interviewSession = pgTable(
  'interview_session',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    number: integer('number').notNull(),
    /** The model, instructions and tools it started with. A session never outlives a change to them. */
    version: text('version').notNull(),
    /** What the model is still owed, and the number of the question it asked. */
    pending: json('pending'),
    answers: integer('answers').notNull().default(0),
    startedAt: createdAt(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [index('interview_session_project_idx').on(t.projectId)],
)

/**
 * The model's own history, only ever added to. Attached files are stored as
 * references. `json`, not `jsonb`: a replayed history must be the same text,
 * and `jsonb` reorders an object's keys.
 */
export const interviewMessage = pgTable(
  'interview_message',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => interviewSession.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    payload: json('payload').notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.seq] })],
)

export const interviewTopic = pgTable(
  'interview_topic',
  {
    projectId: projectId(),
    ref: text('ref').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    status: text('status', { enum: ['todo', 'active', 'covered', 'open', 'skipped'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.ref] })],
)

/** What the interview has established: answers, open questions, conflicts, requirements, skipped topics and follow-ups. */
export const interviewItem = pgTable(
  'interview_item',
  {
    projectId: projectId(),
    ref: text('ref').notNull(),
    position: integer('position').notNull(),
    topicRef: text('topic_ref').notNull(),
    kind: text('kind', { enum: ['answer', 'question', 'conflict', 'requirement', 'skipped', 'follow_up'] }).notNull(),
    text: text('text').notNull(),
    priority: text('priority', { enum: ['', 'must', 'should', 'could'] })
      .notNull()
      .default(''),
    closed: boolean('closed').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.ref] })],
)

/**
 * The transcript as people read it. The newest one is the question on screen,
 * unless it has an answer or was set aside. An older one with neither was
 * replaced by the next.
 */
export const exchange = pgTable(
  'exchange',
  {
    projectId: projectId(),
    number: integer('number').notNull(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => interviewSession.id, { onDelete: 'cascade' }),
    topicRef: text('topic_ref').notNull(),
    recap: jsonb('recap').$type<string[]>().notNull(),
    question: text('question').notNull(),
    why: text('why').notNull().default(''),
    choices: jsonb('choices').$type<string[]>().notNull(),
    /** What the client typed but the interviewer hasn't taken in yet, so a failure loses nothing. */
    draft: text('draft').notNull().default(''),
    /** The option picked along with it. */
    choice: text('choice').notNull().default(''),
    /** When the client set it aside to come back to. It waits for as long as `answer` is empty. */
    setAsideAt: timestamp('set_aside_at', { withTimezone: true }),
    /**
     * For an answer to a question that was set aside: `unread` until a turn has
     * given it to the interviewer, or `returned` when it couldn't be read and
     * the question is waiting again.
     */
    late: text('late', { enum: ['', 'unread', 'returned'] })
      .notNull()
      .default(''),
    answer: text('answer'),
    askedAt: createdAt(),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.number] })],
)

/**
 * `id` is made up by the page and stays the same when it is sent again, while
 * `run` is each attempt's own. `until` is in milliseconds since 1970.
 */
export type Fixing = { id: string; run: string; key: PartKey; words: string; until: number }

/** The requirements document. One version per round of the interview. */
export const prd = pgTable(
  'prd',
  {
    projectId: projectId(),
    version: integer('version').notNull(),
    /** How many records the interview held when it was written. */
    records: integer('records').notNull(),
    /** For a list of changes to an app: what it did when the list was written. */
    app: jsonb('app').$type<ShownLine[]>(),
    /** What the client said was wrong, oldest first. */
    corrections: jsonb('corrections').$type<string[]>().notNull().default([]),
    /**
     * Corrections the client has typed that aren't in the lines yet, by part.
     * Only the client ever sees them. They are here, not on the part, so that
     * keeping one and signing off can't both happen.
     */
    drafts: jsonb('drafts').$type<Partial<Record<PartKey, string>>>().notNull().default({}),
    /** The correction being made now. It runs out by itself if that is cut short. */
    fixing: jsonb('fixing').$type<Fixing>(),
    /** The ids of the corrections made, so one sent twice is made once. */
    made: jsonb('made').$type<string[]>().notNull().default([]),
    signedOffAt: timestamp('signed_off_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.version] })],
)

export const prdPart = pgTable(
  'prd_part',
  {
    projectId: projectId(),
    version: integer('version').notNull(),
    key: text('key', { enum: ALL_KEYS }).notNull(),
    lines: jsonb('lines').$type<Line[]>().notNull(),
    /** One more each time it is rewritten, so nobody confirms words they haven't seen. */
    revision: integer('revision').notNull().default(1),
    /** When the client said it was right. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.version, t.key] })],
)

/** Blank example files from the client, encrypted before they are stored. */
export const attachment = pgTable(
  'attachment',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: projectId(),
    /** The question it was attached to. */
    exchangeNumber: integer('exchange_number').notNull(),
    name: text('name').notNull(),
    type: text('type').notNull(),
    size: integer('size').notNull(),
    sealed: text('sealed').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('attachment_project_idx').on(t.projectId)],
)

/** What the owner's agent changed, for the "What it did" list. */
export const agentEvent = pgTable(
  'agent_event',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userId(),
    clientId: text('client_id').notNull(),
    projectId: uuid('project_id').references(() => project.id, { onDelete: 'cascade' }),
    what: text('what').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('agent_event_user_idx').on(t.userId, t.createdAt)],
)

/** When each connected app last called in. */
export const agentUse = pgTable(
  'agent_use',
  {
    userId: userId(),
    clientId: text('client_id').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] })],
)

/**
 * A moment worth telling someone about, at most once each: the unique key is what
 * stops a second email. The owner's agent reads some of them as events, in the
 * order of `seq`.
 */
export const alert = pgTable(
  'alert',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    projectId: projectId(),
    kind: text('kind', { enum: ALERT_KINDS }).notNull(),
    /** What tells one moment of this kind from the next, like a record's ref or a version. */
    key: text('key').notNull(),
    createdAt: createdAt(),
    /** When its email was taken to be sent. Empty while one is still owed. */
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('alert_once_idx').on(t.projectId, t.kind, t.key)],
)

/**
 * The public trial. A trial is a short interview a stranger starts on an idea of
 * their own. Its project is kept out of the owner's ordinary screens until the
 * owner invites them. The row stays after the trial is deleted, holding only a
 * hash of the address, so one address gets one try.
 */
export const trial = pgTable(
  'trial',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    emailHash: text('email_hash').notNull(),
    /** Empty once the trial has been deleted. */
    projectId: uuid('project_id').references(() => project.id, { onDelete: 'set null' }),
    status: text('status', { enum: TRIAL_STATUSES }).notNull().default('open'),
    summary: jsonb('summary').$type<TrialSummary>(),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    /** When the owner said yes or no, or began to. */
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('trial_email_idx').on(t.emailHash), uniqueIndex('trial_project_idx').on(t.projectId)],
)

/** A single-use link that starts a trial. It also counts what the sign-up form has sent. */
export const trialLink = pgTable('trial_link', {
  tokenHash: text('token_hash').primaryKey(),
  email: text('email').notNull(),
  /** A hash of where the request came from. */
  ipHash: text('ip_hash').notNull().default(''),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: createdAt(),
})

/** What all trials together have spent on the model in a month, such as "2027-01". */
export const trialSpend = pgTable('trial_spend', {
  month: text('month').primaryKey(),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
})

/** Switches the owner flips in the app. */
export const setting = pgTable('setting', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})
