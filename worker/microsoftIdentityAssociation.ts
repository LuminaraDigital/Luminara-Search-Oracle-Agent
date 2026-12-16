/**
 * Microsoft publisher-domain proof. Entra ID reads this file to show luminarasuite.com, rather
 * than an onmicrosoft.com placeholder, as the publisher on the "Sign in with Microsoft" consent
 * screen. The id is the public Application (client) ID of the "Luminara Suite" app registration.
 */
export const MICROSOFT_SIGN_IN_APP_ID = 'f2e944d8-94a8-4cd9-acc3-5868a527e864';

export function handleMicrosoftIdentityAssociation(request: Request): Response | null {
  if (new URL(request.url).pathname !== '/.well-known/microsoft-identity-association.json') return null;
  return new Response(
    JSON.stringify({ associatedApplications: [{ applicationId: MICROSOFT_SIGN_IN_APP_ID }] }),
    { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } },
  );
}
