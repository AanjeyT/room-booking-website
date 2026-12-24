# Galgotias University — Room & Auditorium Booking on Vercel

This is a new Vercel-ready conversion of the supplied PHP/Hostinger project. It retains the original public booking UI and office UI, rules, five venue sizes and seven rooms. Vercel's Node.js Functions replace PHP and a separate PostgreSQL database (Neon recommended) replaces MySQL. All booking and login data is stored in the database, not in Vercel's temporary server storage.

## Deploy from GitHub and Vercel

1. Extract this ZIP into a folder. Create a **private** repository at https://github.com/new (for example, room-booking-website). Upload the contents of the extracted folder, including the `api`, `server`, `public` and `database` folders, `package.json`, `package-lock.json`, `vercel.json` and `.gitignore`. Do not upload real credentials, `.env`, or `node_modules`.
2. Sign in at https://vercel.com and select **Add New → Project**, import the GitHub repository, choose the **Other** framework preset, and leave the Root Directory as the repository root (the folder with package.json). Vercel uses `vercel.json` to serve the `public` directory and create two API functions. Deploy. The UI will load, but bookings will be unavailable until the database is connected.
3. From the Vercel project, open **Storage** / **Marketplace** and connect a **Neon PostgreSQL** database. Choose a suitable region and plan. Verify that a database connection variable named `DATABASE_URL` is available to the Production deployment in **Settings → Environment Variables**. If the integration uses a different prefix, add `DATABASE_URL` with the supplied secure pooled connection URL. Keep database credentials private.
4. Open your Neon project/database and its SQL Editor. Check that you are connected to the same branch and database used by the Vercel project's Production `DATABASE_URL`. Copy and execute the entire `database/schema.sql` file. The script creates the rooms, bookings, slots, admins and session tables. It does not copy earlier MySQL records.
5. In your Vercel project's **Settings → Environment Variables**, add these two temporary Production variables:
   - `INITIAL_ADMIN_USERNAME` — your desired office username, 3–50 letters/digits/dot/dash/underscore.
   - `INITIAL_ADMIN_PASSWORD` — your own strong, unique password, at least 10 characters (prefer 16+).
   Do not share these in chat, commit them to GitHub, or give them to other people.
6. Redeploy the project (Deployments → latest deployment → Redeploy) to apply the variables.
7. Open your live Vercel URL and make a **test booking** with invented, non-personal details. Open `/admin/` on the same domain. Sign in with the username/password you created. The first successful login creates the office account only if the admins table is empty.
8. After signing in, remove both `INITIAL_ADMIN_*` variables in Vercel and redeploy. The office account remains in PostgreSQL with a salted scrypt password hash. You can add office accounts and change passwords from the Office logins tab. Cancel your test booking to release its slots.
9. Before inviting real users, confirm your university has approved public hosting of its booking data and review access, retention, backup, privacy notice, domain and service-plan requirements. Vercel Hobby is for personal/non-commercial uses; confirm eligibility or use an appropriate institutional plan. Preview deployments should use a separate test database; do not expose the live database to untrusted previews.

### URLs

- Public booking page: `https://YOUR-PROJECT.vercel.app/`
- Office: `https://YOUR-PROJECT.vercel.app/admin/`

Your actual Vercel project URL appears in the dashboard after deployment.

### Optional deployment via Vercel CLI

You can also work from the extracted local folder with Node.js 22 installed:
```sh
npm ci
npx vercel
```
Sign in and follow the prompts to link a project. Add the database and temporary admin variables in the Vercel dashboard, run the schema in the database's SQL Editor, and deploy to production with:
```sh
npx vercel --prod
```

## What is retained

- Seminar room: 36 seats (3 rooms); hall: 90 seats (1 room); auditoriums: 150, 250 and 362 seats (1 each).
- Hourly consecutive time slots between 8 AM and 6 PM, dates 7–90 days ahead, India time.
- Meeting, Workshop, Webinar and PhD Viva requests.
- Pending requests hold one room for all requested hours; confirmation, rejection, cancellation, reassignment, notes, day grid, list, search, CSV export.
- Office login and account management; room numbers only visible to office unless you explicitly enable confirmed-room display in `server/common.js`.
- PostgreSQL unique room/date/hour constraint and transactional booking operations prevent conflicting room allocations. Mutations are serialized at the database for this small booking system.
- Secure, server-stored office login sessions (12 hours), salted password hashing, CSRF checks, and request rate limits.
- Public status lookups use a POST request and a longer randomly generated booking reference.

## Differences and limitations

- The source ZIP includes schema and seed rooms but no exported booking or admin records. This version starts with an empty booking list. If you have an existing live MySQL database, export and migrate the data separately before launch; existing PHP password hashes are not compatible with the new login system.
- The optional PHP mail() notification in the original code is not included; it was disabled by default in the original configuration. The office must monitor the admin panel, or configure a transactional email provider in a future integration.
- No live hosting account, PostgreSQL cloud connection, billing plan or custom domain is configured by this archive.
- The server workflow was tested using an embedded PostgreSQL engine (PGlite) and the Node.js handlers; concurrent requests in the test were serialized on its single connection. A real Vercel + Neon deployment, multi-connection load test, and full browser UI test have not been completed.
- Review security, privacy, retention and backup requirements before production. The existing booking rate limit uses network IPs, which may be shared among users. Consider additional protections for public use.

## Local checks

With Node.js 22+ installed:
```sh
npm ci
npm test
```
The test creates a temporary PostgreSQL database with the seven rooms, verifies booking validation, duplicate/over-capacity refusal, status lookup, room reassignment, approval/cancellation, secure login, CSRF checks, password changes, and CSV output. It uses no live database or real personal information.

For a local Vercel preview after configuring a separate test database:
```sh
npx vercel env pull .env.local
npx vercel dev
```

Server configuration and policies: `server/common.js`. Text/layout and front-end JavaScript: `public/`. For changes to business hours or the lead-time policy, update both the configuration and the corresponding public-page text. To edit room definitions, change the rooms table in Neon (use caution with rooms that have bookings).

## Upgrade an existing deployment: booking email notifications

1. In your production Neon SQL editor execute `database/email-migration.sql` once before deploying this update. It adds a nullable email column and notification history without deleting or changing existing bookings, rooms or office logins. Historic requests have no recorded email and are not emailed automatically.
2. Select an authorized transactional email sender. For Resend, verify the sending domain, then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` (sending-only key), and `EMAIL_FROM` (approved bare sender email) in Vercel Production. Alternatively connect an approved Google Workspace/Gmail or supported Outlook mailbox via SendWith, then set `EMAIL_PROVIDER=sendwith`, `SENDWITH_API_KEY`, and `EMAIL_FROM`. Confirm service plan and organization data-sharing approval. Never commit secrets. Optional `EMAIL_OFFICE_COPY` adds an authorized BCC office recipient.
3. Deploy the updated files. The booking form requires both a valid email address and a valid mobile number. Indian 10-digit numbers are stored with +91; explicit international numbers are accepted. The existing contact column stores the normalized mobile for new bookings, so no destructive migration is needed. Legacy contact values remain available. Once an authorized provider is configured, an acknowledgement is sent on successful submission, and an update when an administrator confirms, cancels, rejects, or returns a booking to pending. Booking changes commit before attempting delivery; failure does not undo the booking. The recipient gets reference, date, time and requested venue, not private free text or notes. Room disclosure follows the existing office privacy setting.
4. In the office booking dialog, the email history reports whether the provider accepted, failed, queued, or did not confirm each notification. If necessary, retry the latest notification after correcting configuration. Retrying an uncertain send can duplicate a message; Resend idempotency helps within its provider retention period. Accepted does not mean inbox delivery. New notifications supersede older unsent notifications for the same booking to avoid sending obsolete statuses.
5. Test with a mailbox you control: submit a test booking, confirm it, then cancel it and check email receipt for all three. Do not send to invented or unauthorized addresses. The test booking must be cancelled to release its slots. `npm test` uses simulated email delivery and makes no real email requests.
