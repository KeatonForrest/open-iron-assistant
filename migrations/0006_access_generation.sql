-- Access generation (D-24, security audit lead 2). Every OAuth grant records the generation its
-- sign-in saw; closing the account raises it. A grant from before a closure therefore stays
-- refused after the account is restored, even if revoking it in KV failed or a refresh wrote it
-- back. Existing accounts start at 1.
ALTER TABLE account ADD COLUMN access_generation INTEGER NOT NULL DEFAULT 1;
