# Sign in with Google

SheepTrack signs people in with Google through its instance-wide OpenID Connect login (`OIDC_*` variables). When the issuer is Google, the sign-in and sign-up forms show **Continue with Google** instead of the generic SSO button. It is free and needs no paid module. An instance has one such provider: Google takes the place of any other one (Pocket ID, Keycloak...). The SSO of an organization (module `sso`) is separate and keeps working next to it.

The redirect URI is always:

```
<PUBLIC_URL>/api/v1/auth/oidc/callback
```

With `PUBLIC_URL=https://analytics.example.com`, that is `https://analytics.example.com/api/v1/auth/oidc/callback`.

## 1. Google Cloud

Everything is in the [Google Auth Platform](https://console.cloud.google.com/auth/overview) pages of the Google Cloud console.

1. Create a project (or pick one), then click **Get started** if Google asks you to register the app.
2. **Branding**: app name, support e-mail, developer contact. For an app open to everyone, Google also requires a home page that describes the app (not only a sign-in form), a privacy policy and terms of service. Add your domain (`example.com`) under **Authorized domains**.
3. **Audience**: choose **External** to accept any Google account, or **Internal** to accept only your own Google Workspace organization.
4. **Data Access**: nothing to add. SheepTrack only asks for `openid`, `email` and `profile`, which need no scope review.
5. **Clients > Create client**: type **Web application**. Under **Authorized redirect URIs**, add the redirect URI above. Leave **Authorized JavaScript origins** empty: the server does the exchange.
6. Copy the client ID and the client secret right away: Google shows the secret only once. If it is lost, create a new one on the client's page.
7. With an **External** audience, go back to **Audience** and click **Publish app**. Google shows the app name and logo on its consent screen only after it has verified the branding; until then people see your domain.

Google compares the redirect URI character by character: `https`, the exact host, no trailing slash. A public host name is required (no IP address, except localhost). A change can take from five minutes to a few hours to apply.

## 2. SheepTrack

Set these three variables and restart (in Dokploy: the Environment tab of the service; with `deploy/selfhost`: `.env.app`):

```
OIDC_ISSUER=https://accounts.google.com
OIDC_CLIENT_ID=<client id>.apps.googleusercontent.com
OIDC_CLIENT_SECRET=<client secret>
```

Check: `GET /api/v1/auth/config` answers `"oidcEnabled": true, "oidcProvider": "google"`, and the button is on the sign-in page.

## Who can sign in

| Situation | What happens |
|---|---|
| The Google account is linked to a SheepTrack account | Signed in (then the TOTP code, if the account has TOTP) |
| No SheepTrack account for this e-mail, sign-ups open | The account and its organization are created. Only if Google hosts the address (see below); otherwise refused: the person signs up with a password, then links Google |
| No SheepTrack account for this e-mail, sign-ups closed | Refused. The person needs an invitation, then links Google |
| An account with a password or TOTP has this e-mail | Refused. The person signs in as usual, then links Google in **My account > Google account** |
| An account without a password has this e-mail | Linked at the first sign-in, only if its e-mail is verified and Google hosts the address (see below) |

Sign-ups are open with `TENANCY_MODE=multi` and `SIGNUP_ENABLED=true`. The Google button does not open them.

Google sets `email_verified` for addresses it does not host as well, after one check when the Google account was created. The mailbox may have a new owner since then, so SheepTrack trusts the address only for `@gmail.com` and for Google Workspace accounts whose `hd` claim is the domain of the address. With any other address, people create their account with a password, or keep the one they have, and link Google themselves from their account page. An identity linked before the e-mail of an account was confirmed is dropped when the e-mail is confirmed or the password is reset. After the first link, SheepTrack recognizes the Google account by its permanent id (`sub`), not by its e-mail.

## When it fails

| Message | Cause |
|---|---|
| Google page: `redirect_uri_mismatch` | The URI of the client differs from `<PUBLIC_URL>/api/v1/auth/oidc/callback`, or the change has not applied yet |
| Google page: `org_internal` | The audience is **Internal** and the account is outside your organization |
| "Google did not confirm your identity" | Usually a wrong client secret. The server log has the reason (`callback failed: ...`) |
| "The Google sign-in could not be completed" | The server cannot reach `accounts.google.com`, or `OIDC_ISSUER` is not a full URL |
| It stopped working after months without use | Google deletes clients with no activity for six months, after a warning e-mail. They can be restored for 30 days |

Google's own documentation: [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [branding guidelines](https://developers.google.com/identity/branding-guidelines), [OAuth clients](https://support.google.com/cloud/answer/15549257).
