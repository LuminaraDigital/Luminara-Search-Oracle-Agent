# Verify recipe: Google and Microsoft sign-in (web)

PR #559. Firebase Auth on the web, two Firebase projects: `luminara-suite` (production) and `luminara-suite-staging`. Every provider must be enabled in both.

## Feature map

| Place | What it does | Where |
|---|---|---|
| Sign-in / sign-up dialog | "Continue with Google" and "Continue with Microsoft", stacked; the pressed button reads "Opening Microsoft..." while the window opens | `components/auth/AuthPanel.tsx` |
| Popup, then full-page fallback | Popup opens inside the click. If the browser blocks it, or the page runs inside an in-app browser (Instagram, Facebook, LinkedIn, TikTok and others), the whole page goes to Google or Microsoft and comes back signed in | `services/auth/firebaseAuthService.ts` (`signInWithSocial`, `completeSocialRedirect`) |
| First-party auth pages | The Worker serves `/__/auth/*` from `<project>.firebaseapp.com`, so www and staging use their own host as Firebase `authDomain` | `worker/firebaseAuthProxy.ts`, `services/auth/socialRedirect.ts` |
| Same email, two providers | Signing in with the second provider, then with the first, links both to one account (emails must match) | `linkPendingSocialSignIn` in `firebaseAuthService.ts` |
| Account settings | "Managed by Google" or "Managed by Microsoft"; deleting the account re-asks that provider | `components/settings/AccountPanel.tsx` |
| Microsoft publisher proof | `/.well-known/microsoft-identity-association.json` names the Azure app | `worker/microsoftIdentityAssociation.ts` |

Kill switch: GitHub variable `VITE_FIRST_PARTY_AUTH=off` puts `authDomain` back to `<project>.firebaseapp.com`. Popups keep working; the full-page fallback is then skipped. It is read at build time: set it on the GitHub "production" or "staging" environment (not the repository) to switch one environment only, then re-run that environment's deploy (Actions, "Deploy to Cloudflare", Run workflow).

Release note: when this reaches production, production web sign-in moves to `https://www.luminarasuite.com/__/auth/handler`. The Google OAuth client, the Firebase authorized domains and the Azure app already list it (checked 2026-12-16), and the old firebaseapp.com URIs stay registered so the kill switch still works.

## Console set-up (once)

- Azure (Luminara Digital tenant), app "Luminara Suite", client ID `f2e944d8-94a8-4cd9-acc3-5868a527e864`, any Entra tenant plus personal accounts. Web redirect URIs: both `<project>.firebaseapp.com/__/auth/handler`, plus `https://www.luminarasuite.com/__/auth/handler` and `https://staging.luminarasuite.com/__/auth/handler`. The client secret expires in December 2028: make a new one and paste it into both Firebase Microsoft forms before then.
- Google Cloud OAuth web clients (one per project) list the www / staging origins and their `/__/auth/handler` redirect URIs.
- Firebase authorized domains include www and staging; account linking is "Link accounts that use the same email".

## Steps (staging)

1. `curl -sI https://staging.luminarasuite.com/__/auth/handler` and `/__/auth/iframe`: 200, `text/html`, no `set-cookie`.
2. `curl -s -X PUT -o /dev/null -w '%{http_code}' https://staging.luminarasuite.com/__/auth/handler`: 405.
3. `curl -s https://staging.luminarasuite.com/.well-known/microsoft-identity-association.json`: the client ID above.
4. The served `assets/index-*.js` contains `luminara-suite-staging.firebaseapp.com` (the staging Firebase config) and "Continue with Microsoft".
5. In a browser, open `https://staging.luminarasuite.com/`, open sign-in: both buttons show, the console has no errors.
6. A person (not an agent: the browser pane blocks popups an agent triggers) presses "Continue with Microsoft": Microsoft's consent screen names "Luminara Suite" (marked unverified until publisher verification is done); after consent the app is signed in. Settings shows "Managed by Microsoft".
7. Sign out, press "Continue with Google": signed in as before.
8. Production untouched: `https://www.luminarasuite.com/` is 200 and its deployment is unchanged.
