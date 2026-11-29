# SONORA

SONORA is a native Android music-player MVP built with Kotlin, Jetpack Compose, and AndroidX Media3.

## Features
- Import audio using Android's system document picker.
- Local audio playback with play, pause, and next.
- Persistent imported library.
- Create, open, rename-free local playlists, add songs, remove songs, and delete playlists.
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

## API setup (optional)
1. Install Node.js 22 or newer.
2. In `server/`, copy `.env.example` to `.env`.
3. Set `DATABASE_URL` to your Neon PostgreSQL connection string. Keep the provider's SSL mode enabled.
4. Set `CORS_ORIGINS` to a comma-separated allowlist of browser app origins, or leave it empty when only native clients call the API.
5. Run `npm install`.
6. Run `npm run db:generate` to generate migrations from the Drizzle schema.
7. Run `npm run db:migrate` to apply migrations to the configured database.
8. Run `npm run dev` and check `http://localhost:4000/health`.

Do not commit `.env` or paste database credentials into issues or chat. The API is a starter backend with a database schema for users, favorites, playlists, and ordered playlist tracks. It deliberately exposes no account or playlist mutation routes until authentication and user-scoped authorization are implemented.

## Automated checks

GitHub Actions runs an Android debug build and a TypeScript API compile on pushes to `main` and pull requests. When the Android build succeeds, the `sonora-debug-apk` artifact is attached to that workflow run.

## Structure
- `app/`: Kotlin Android application.
- `server/`: Node.js + TypeScript API starter and Drizzle schema.
- `docs/`: roadmap and setup notes.

## Current limitations
- Background playback is wired through Media3 MediaSessionService; physical-device verification of notification and lock-screen controls is still required.
- Queue playback, shuffle, repeat, and an expanded now-playing screen with a seek bar are implemented. The last track and playback position are restored locally when the app is reopened.
- Cloud login, Neon provisioning, and streaming-provider integration remain future work.


Playlist management has local persistence on Android. This note triggers CI verification for the current implementation.
