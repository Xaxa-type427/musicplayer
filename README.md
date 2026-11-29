# SONORA

SONORA is a native Android music-player MVP built with Kotlin, Jetpack Compose, and AndroidX Media3.

## Features
- Import audio using Android's system document picker.
- Local audio playback with play, pause, and next.
- Persistent imported library.
- Create, rename, open, add songs to, remove songs from, and delete local playlists.
- Play a playlist using its own ordered queue.
- Display embedded album artwork when available.
- Search the local library.
- Read embedded audio title and artist metadata when available.
- Queue playback, shuffle, repeat, seek controls, and local playback-position restoration.
- Dark interface with electric-blue accents.
- Starter Node.js + TypeScript API and Drizzle schema for a future Neon PostgreSQL backend.

## Important scope
This version is a **local audio player**, not a licensed streaming catalog. Streaming copyrighted music requires a provider that authorizes the app, a supported Android playback integration, and compliance with provider subscription and licensing terms. SONORA does not scrape, download, or redistribute copyrighted tracks.

## Run the Android app
1. Install Android Studio and Android SDK Platform 35.
2. Open this repository as a project.
3. Use JDK 17 and allow Gradle sync.
4. Run on an Android device (API 26+) or emulator.

## API setup
1. Install Node.js 22 or newer.
2. In `server/`, copy `env.example` to `.env`.
3. Set `DATABASE_URL` to your Neon PostgreSQL connection string. Keep SSL enabled.
4. Generate a random `BETTER_AUTH_SECRET` with at least 32 characters and set `BETTER_AUTH_URL` to the API's public base URL.
5. Set `CORS_ORIGINS` to a comma-separated allowlist of trusted browser origins. Native clients do not need browser CORS.
6. Run `npm install`.
7. Run `npm run db:migrate` to apply the checked-in PostgreSQL migration.
8. Run `npm run dev` and check `http://localhost:4000/health`.

Better Auth provides email/password registration and sign-in at `/api/auth`. Protected cloud-library endpoints require a valid Better Auth session:
- `GET /api/v1/me`
- `GET|POST /api/v1/playlists`
- `PATCH|DELETE /api/v1/playlists/:id`
- `PUT /api/v1/playlists/:id/tracks` with `{ "trackIds": ["..."] }`
- `GET|PUT|DELETE /api/v1/favorites`; write requests use `{ "trackId": "..." }`

Every playlist and favorite query is scoped to the authenticated user. Never trust a user ID supplied in a request body. Do not commit `.env` or share database credentials. Email verification delivery is not configured yet, so configure a mail provider before treating account registration as production-ready. The Android app now includes an account screen for Better Auth sign-up/sign-in, with the session cookie encrypted using Android Keystore. Set the API server URL in that screen (the default is the Android emulator's `10.0.2.2:4000`). The Android cloud-library sync client is not implemented yet; local audio files remain device-only. API hosting and Neon provisioning are also still pending.

## Automated checks

GitHub Actions runs an Android debug build and a TypeScript API compile on pushes to `main` and pull requests. When the Android build succeeds, the `sonora-debug-apk` artifact is attached to that workflow run.

## Structure
- `app/`: Kotlin Android application.
- `server/`: Node.js + TypeScript API, Better Auth, user-scoped sync endpoints, and Drizzle schema.
- `server/API.md`: API setup, authentication, and cloud-library endpoint reference.
- `docs/`: roadmap and setup notes.

## Current limitations
- Background playback is wired through Media3 MediaSessionService; physical-device verification of notification and lock-screen controls is still required.
- Queue playback, shuffle, repeat, and an expanded now-playing screen with a seek bar are implemented. The last track and playback position are restored locally when the app is reopened.
- Cloud login, Neon provisioning, and streaming-provider integration remain future work.
