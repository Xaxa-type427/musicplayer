# SONORA API

The API is an Express + TypeScript service backed by PostgreSQL through Drizzle ORM. Authentication uses Better Auth email/password sessions.

## Local setup

From this directory:

1. Copy `env.example` to `.env`.
2. Set `DATABASE_URL` to a Neon PostgreSQL connection string with SSL enabled.
3. Generate a unique secret of at least 32 characters for `BETTER_AUTH_SECRET`.
4. Set `BETTER_AUTH_URL` to the exact API origin.
5. Set `CORS_ORIGINS` to trusted browser origins only.
6. Run `npm install`.
7. Run `npm run db:migrate`.
8. Run `npm run dev`.

Do not commit `.env`. Use HTTPS for deployed environments. The current server derives the authentication rate-limit IP from the direct TCP peer; configure trusted proxy handling before placing it behind a reverse proxy.

## Authentication

Better Auth handles these endpoints under `/api/auth`:

- `POST /api/auth/sign-up/email` with `{ "name": "...", "email": "...", "password": "..." }`
- `POST /api/auth/sign-in/email` with `{ "email": "...", "password": "..." }`
- `GET /api/auth/get-session`
- `POST /api/auth/sign-out`

Passwords must be 12–128 characters. Sign-in and sign-up endpoints have dedicated rate limits. Session cookies are HttpOnly and secure in production.

Example session-based request flow:

```sh
API="http://localhost:4000"

curl -i -c cookies.txt -X POST "$API/api/auth/sign-up/email" \
  -H "Content-Type: application/json" \
  -d '{"name":"Demo User","email":"demo@example.com","password":"use-a-long-test-password"}'

curl -i -b cookies.txt "$API/api/auth/get-session"
```

Use a disposable test account. Never put real passwords in shell history, source control, or shared logs.

## Authenticated cloud library

All endpoints below require the Better Auth session cookie.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/me` | Current account ID |
| GET | `/api/v1/playlists` | List the signed-in user's playlists and ordered track IDs |
| POST | `/api/v1/playlists` | Create a playlist with `{ "name": "..." }` |
| PATCH | `/api/v1/playlists/:id` | Rename an owned playlist |
| DELETE | `/api/v1/playlists/:id` | Delete an owned playlist |
| PUT | `/api/v1/playlists/:id/tracks` | Replace order using `{ "trackIds": ["..."] }` |
| GET | `/api/v1/favorites` | List favorite track IDs |
| PUT | `/api/v1/favorites` | Add favorite using `{ "trackId": "..." }` |
| DELETE | `/api/v1/favorites` | Remove favorite using `{ "trackId": "..." }` |

Playlist names are limited to 80 characters. A playlist may contain up to 500 unique track IDs, each up to 512 characters. Playlist and favorite operations always derive the user ID from the verified session; clients cannot choose another user's ID.

## Production readiness still required

- Provision and configure the Neon database.
- Deploy the API over HTTPS and set production environment variables.
- Configure email verification and password-reset email delivery.
- Configure trusted proxy IP handling for the actual hosting topology.
- Connect the Android app's account UI and cloud sync client.
- Test account registration, session expiry, isolation between users, and database migrations against a non-production database before release.
