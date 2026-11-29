# SONORA roadmap

## Phase 1: Android MVP
- [x] Dark Compose interface
- [x] Import audio through Android document picker
- [x] Local playback
- [x] Search local library
- [x] Persist imported tracks

## Phase 2: Player foundation
- [ ] MediaSessionService for background playback and notification controls
- [x] Persist favorites locally
- [ ] Persist playlists locally
- [ ] Queue, repeat, shuffle, seek bar, playback position
- [ ] Read audio metadata and album artwork

## Phase 3: Cloud account
- [ ] Provision Neon database
- [x] Add Drizzle migration commands and Neon setup documentation
- [ ] Add Better Auth or another supported auth provider
- [ ] User-scoped playlist and favorite sync
- [ ] Row-level access controls and rate limits

## Phase 4: Licensed streaming
- [ ] Select a provider with supported Android integration and commercial terms
- [ ] Validate SDK/API availability and eligibility
- [ ] Implement provider sign-in and authorization
- [ ] Stream only through provider-approved playback flow
- [ ] Respect subscription, territory, catalog, and playback restrictions

Never put database passwords, private keys, or provider secrets in the Android app or Git repository.
