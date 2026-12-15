// The only web pages Ledger has (D-07): the consent screen an AI client opens at connect time,
// and a plain message page for errors. Client-supplied text (name, domain, scopes) is
// attacker-controlled, so everything is escaped.
import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Knurling brand palette v1.0: dark first, navy ground and silver text;
// slate only for 1 px rules; no logo until vector masters exist, and no state colors. Inter is
// named, not loaded, so the page makes no third-party requests.
const shell = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>${escape(title)}</title>
<style>
  :root{--navy:#111827;--silver:#e5e7eb;--white:#ffffff;--slate:#4b5563;--muted:#9ca3af;
    --ground:var(--navy);--text:var(--silver);--strong:var(--white);--primary-bg:var(--silver);--primary-text:var(--navy)}
  @media (prefers-color-scheme:light){:root{--ground:var(--white);--text:var(--navy);--strong:var(--navy);--muted:#6b7280;--primary-bg:var(--navy);--primary-text:var(--white)}}
  body{font:17px/1.5 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1.25rem;color:var(--text);background:var(--ground)}
  header{border-bottom:1px solid var(--slate);padding-bottom:1rem;margin-bottom:1.5rem}
  .product{font-size:1.5rem;font-weight:600;color:var(--strong);margin:0}
  .tagline{color:var(--muted);margin:.15rem 0 0}
  .maker{color:var(--muted);font-size:.8rem;margin:.5rem 0 0}
  h1{font-size:1.25rem;font-weight:600;color:var(--strong)} strong{color:var(--strong)}
  .muted{color:var(--muted);font-size:.95rem}
  .check{border:1px solid var(--slate);border-radius:.4rem;padding:.6rem .8rem}
  .check-label{display:block;font-size:.8rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--strong)}
  button{font:inherit;padding:.7rem 1.2rem;border-radius:.5rem;border:1px solid var(--slate);background:transparent;color:var(--text);cursor:pointer}
  button.primary{background:var(--primary-bg);color:var(--primary-text);border-color:var(--primary-bg);font-weight:600}
  button:focus-visible{outline:2px solid var(--strong);outline-offset:2px}
  .actions{display:flex;flex-wrap:wrap;gap:.5rem}
  .actions button{flex:1 1 auto}
</style></head><body>
<header><p class="product">Lifters Ledger</p><p class="tagline">Your training. Your record. Your progress.</p><p class="maker">by Knurling</p></header>
${body}</body></html>`;

export function consentPage(details: ConsentDescription, handle: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app registered itself, so its name isn't verified.";
  const loopback = details.redirectIsLoopback
    ? `<p class="check"><span class="check-label">Check this app</span><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>`
    : "";
  return shell(
    `Connect ${details.clientName} to Lifters Ledger`,
    `<h1>Let ${name} use your Lifters Ledger?</h1>
<p>${name} will be able to read and record your workouts. ${origin}</p>
<p class="muted">Access goes to <strong>${escape(details.redirectHost)}</strong>. Next you'll sign in with Google.</p>
${loopback}
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <p class="actions"><button class="primary" name="decision" value="approve">Continue with Google</button><button name="decision" value="deny">Cancel</button></p>
</form>`,
  );
}

export function messagePage(title: string, message: string, status: number): Response {
  return new Response(shell(title, `<h1>${escape(title)}</h1><p>${escape(message)}</p>`), {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" },
  });
}
