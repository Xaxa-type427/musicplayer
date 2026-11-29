# SONORA roadmap

## Phase 1: Android MVP
- [x] Dark Compose interface
- [x] Import audio through Android document picker
- [x] Local playback
- [x] Search local library
- [x] Persist imported tracks

## Phase 2: Player foundation
- [x] MediaSessionService foundation and system media session
- [ ] Verify background playback and notification controls on physical Android devices
- [x] Persist favorites locally
- [x] Build playlist management UI and local persistence
- [x] Queue playback, shuffle, and repeat controls
- [x] Seek bar in the expanded now-playing screen
- [x] Restore and persist the last playback position locally
- [x] Read embedded title and artist metadata
- [x] Display embedded album artwork

## Phase 3: Cloud account
- [ ] Provision Neon database and deploy API
- [x] Add Android account UI, Better Auth sign-in/registration, and encrypted session storage
- [ ] Connect Android cloud-library sync client
- [x] Add Drizzle migration commands and Neon setup documentation
- [x] Configure Better Auth email/password endpoints and database adapter
- [ ] Configure production email verification delivery and Android sign-in client
- [x] Add user-scoped playlist and favorite sync API
- [ ] Row-level access controls and rate limits

## Phase 4: Licensed streaming
- [ ] Select a provider with supported Android integration and commercial terms
- [ ] Validate SDK/API availability and eligibility
- [ ] Implement provider sign-in and authorization
- [ ] Stream only through provider-approved playback flow
- [ ] Respect subscription, territory, catalog, and playback restrictions

Never put database passwords, private keys, or provider secrets in the Android app or Git repository.
