# SONORA

SONORA is a native Android music-player MVP built with Kotlin, Jetpack Compose, and AndroidX Media3.

## Features
- Import audio using Android's system document picker.
- Local audio playback with play, pause, and next.
- Persistent imported library.
- Search the local library.
- Dark interface with electric-blue accents.
- Starter Node.js + TypeScript API and Drizzle schema for a future Neon PostgreSQL backend.

## Important scope
This version is a **local audio player**, not a licensed streaming catalog. Streaming copyrighted music requires a provider that authorizes the app, a supported Android playback integration, and compliance with provider subscription and licensing terms. SONORA does not scrape, download, or redistribute copyrighted tracks.

## Run the Android app
1. Install Android Studio and Android SDK Platform 35.
2. Open this repository as a project.
3. Use JDK 17 and allow Gradle sync.
4. Run on an Android device (API 26+) or emulator.

## Structure
- `app/`: Kotlin Android application.
- `server/`: Node.js + TypeScript API starter and Drizzle schema.
- `docs/`: roadmap and setup notes.

## Current limitations
- Background playback / lock-screen controls are not implemented yet.
- Favorites currently live only for the active app session.
- Cloud login, Neon provisioning, and streaming-provider integration remain future work.
