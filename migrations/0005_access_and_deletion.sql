-- Access control and recoverable deletion (D-17, from the 2026-11-29 security review).
-- allowlist_mac: HMAC-SHA256(ALLOWLIST_KEY, lowercased Google email), refreshed at every sign-in.
-- Each request checks it against the current ALLOWED_EMAILS, so removing an email cuts access off
-- at once. The email itself is still never stored (D-02).
ALTER TABLE account ADD COLUMN allowlist_mac TEXT;
-- Deletion is a 7-day soft delete: deleted_at blocks every tool, signing in again before
-- purge_after restores the account, and the daily job purges it after.
ALTER TABLE account ADD COLUMN purge_after TEXT;
CREATE INDEX account_purge ON account (purge_after) WHERE deleted_at IS NOT NULL;
