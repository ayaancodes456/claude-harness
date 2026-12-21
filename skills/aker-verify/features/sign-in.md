# Sign in

A signed-out user who opens any dashboard route goes to the sign-in page.
Aker staff sign in with Microsoft. A local superuser can use the password
fallback page, which agents use with the agent login.

## Sub-features

- S1: a signed-out deep link redirects to `/login?next=<route>`.
- S2: the password fallback signs in and returns to `next`.
- S3: a wrong password shows an alert and does not sign in.
- S4: "Sign out" ends the session (not driven yet).

## How to get to it (user POV)

- Open any `/dashboard/...` route while signed out.
- On `/login`, click link "Superuser password fallback".
- Open `/login/password?next=<route>` directly.

## Driving it with the browser pane

Preconditions: the agent login exists on the backend (`ensure-login`).

- S1: open `http://signedout.localhost:<port>/dashboard/fs-generator`.
  Expect URL `/login?next=%2Fdashboard%2Ffs-generator`, heading "Sign in to
  AkerAI", and link "Superuser password fallback".
- S2: open `http://verify.localhost:<port>/login/password?next=%2Fdashboard%2Ffs-generator`.
  Fill textbox "you@akercompanies.com or jsmith" and textbox "Enter your
  password" from LOGINS.md. Click button "Verify and sign in". Expect URL
  `/dashboard/fs-generator`, button "Sign out", and button "Edit profile for
  Verify Agent".
- S3: as S2, with a wrong password. Expect alert "Incorrect email/username or
  password." and a URL with no form values.

## Gotchas

- On `http://127.0.0.1:<port>`, page scripts do not load. The form submits as
  a GET and puts the password in the URL. Use `verify.localhost`.
- Plain `localhost` shares cookies with the owner's sign-in. Signing in there
  ends the owner's session.
- Link "Continue with Microsoft" starts the owner's Microsoft sign-in. Do not
  click it.
- The backend allows password login only for approved, active superusers,
  from a local IP, until `LOCAL_PASSWORD_LOGIN_EXPIRES_AT`.
