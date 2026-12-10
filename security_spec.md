# ShreyX Code Firestore Security Specification

## 1. Data Invariants

1. **Strict Owner Isolation (PII Protection)**: A `UserProfile` document at `/users/{userId}` contains private PII (`email`) and may ONLY be read, created, or updated by the authenticated user whose `request.auth.uid == userId`. No blanket `list` or cross-user `get` is permitted.
2. **Verified Email Requirement**: All writes require a verified identity (`request.auth.token.email_verified == true`).
3. **Master Gate for Subcollections**: A `WorkspaceMeta` document at `/users/{userId}/workspaces/{workspaceId}` cannot exist or be written unless the parent `/users/{userId}` profile document exists and `ownerId == request.auth.uid == userId`.
4. **Immutable Identity & Timestamps**: `uid`, `ownerId`, `id`, and `createdAt` are immutable after document creation. All `createdAt` (on create) and `updatedAt` (on create/update) values must equal `request.time`.
5. **Zero Shadow Fields & Bounded Sizes**: Every `create` enforces exact required + allowed keys (`hasAll` + `hasOnly`), every `update` enforces `isValid[Entity](incoming())` plus action-scoped `affectedKeys().hasOnly(...)`, and every string enforces explicit `.size()` bounds.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Target | Attack Vector | Expected Result |
|---|--------|---------------|-----------------|
| 1 | `/users/victim_uid` | Cross-user `get` by `attacker_uid` attempting to read victim PII (`email`) | `PERMISSION_DENIED` |
| 2 | `/users` | Collection `list` query by authenticated user attempting to enumerate all users | `PERMISSION_DENIED` |
| 3 | `/users/attacker_uid` | `create` with spoofed `uid: "victim_uid"` inside payload | `PERMISSION_DENIED` |
| 4 | `/users/attacker_uid` | `create` by unverified account (`email_verified: false`) | `PERMISSION_DENIED` |
| 5 | `/users/attacker_uid` | `create` with shadow privilege field (`isAdmin: true`, `role: "admin"`) | `PERMISSION_DENIED` |
| 6 | `/users/attacker_uid` | `create` with client-forged `createdAt` timestamp (`!= request.time`) | `PERMISSION_DENIED` |
| 7 | `/users/attacker_uid` | `update` attempting to mutate immutable `uid` or `createdAt` | `PERMISSION_DENIED` |
| 8 | `/users/attacker_uid` | `update` with oversized `displayName` (> 80 chars) or invalid `avatarColor` regex | `PERMISSION_DENIED` |
| 9 | `/users/attacker_uid` | `update` injecting ghost field `subscriptionTier: "enterprise"` | `PERMISSION_DENIED` |
| 10 | `/users/attacker_uid/workspaces/ws_1` | `create` orphaned workspace when parent `/users/attacker_uid` does not exist | `PERMISSION_DENIED` |
| 11 | `/users/attacker_uid/workspaces/<200-char-invalid-id!@#>` | ID poisoning attack with oversized/special-char document ID | `PERMISSION_DENIED` |
| 12 | `/users/victim_uid/workspaces` | Cross-user `list` query attempting to scrape another user's workspaces | `PERMISSION_DENIED` |
