# Setting up Calendula

Calendula runs on your own free Cloudflare account and does two things for your Google Calendar:

- **Invitations.** It watches calendars in a second Google account (the "sender": event feeds such as Luma, group
  calendars, your optional series) and sends each event to your main account as an invitation. You accept the
  ones you're going to; only those remind you, and declined ones disappear from view.
- **Travel blocks.** For events you're going to, it adds "Leave for …" and "Return home from …" blocks, timed with
  live transit times from Google Maps.

If an AI agent (Claude) is helping you, give it [`SETUP-FOR-CLAUDE.md`](SETUP-FOR-CLAUDE.md) as well. It can do
most of the steps below; you'll still need to sign in, approve things and enter payment details.

## What you need

- **Two Google accounts.** Your *main* account holds your calendar. The *sender* account holds or subscribes to
  the calendars whose events you want as invitations. An old account you're moving away from works well as the
  sender; otherwise a fresh free Gmail account made just for this. It has to be a second account because Google
  doesn't send you invitations from yourself. Travel blocks alone need only the main account.
  - A **Google Workspace** account (a work or own-domain Google account) works as either one, as long as its admin
    allows it to sign in to apps that Google hasn't verified.
  - A Google Cloud **service account** (a "robot" account) can't be the sender: Google lets those invite people
    only inside a paid Workspace domain, by acting on behalf of a real user there, and Calendula doesn't support
    that. Use an ordinary account instead.
- **A Cloudflare account** on the free plan.
- **A Google Cloud project with billing turned on.** The Calendar API is free, but the Maps APIs (Geocoding and
  Routes, for travel times) need a billing account with a payment card, even if you stay within the free allowance.
- **A computer with Node.js 22.12 or newer** and a copy of this repository, to install and deploy it.

## Only one of the two?

Each function works on its own; skip the steps the other one needs.

- **Travel blocks only:** you need just your main account. Skip step 8 (the sender) and, in step 9, the Contacts
  bullet. The invitation pages stay empty until you connect a sender.
- **Invitations only:** you need no Maps key and no payment card for Google. In step 2, turn on only the Google
  Calendar API and skip billing; skip step 5 (the Maps key) and step 10 (the home address); then switch travel
  blocks off under **Travel**. (Didn't check Google's current billing rules: as far as we know, only Maps needs a
  billing account.)

## What it costs

- Cloudflare: nothing on the free plan.
- Google Calendar API: nothing.
- Google Maps (Geocoding and Routes): Google gives each Maps API a free number of calls per month and charges
  beyond that. The allowance and prices change; check Google Maps Platform pricing before you start (didn't check
  the current figures). One person's calendar makes few lookups, because travel times are cached, but how many per
  month: didn't check. Setting a budget alert in Google Cloud Billing is cheap insurance.

## Steps

### 1. Find your Cloudflare address

Decide where Calendula will live: on your own domain (a subdomain such as `calendula.example.com`, whose
domain is on the same Cloudflare account), or at the workers.dev address. For the latter, sign in to Cloudflare,
open **Workers & Pages** and note your workers.dev subdomain: the address is then
`https://calendar-helper.<your-subdomain>.workers.dev` (`calendar-helper` is the technical name of
Calendula's worker). Either way, it's called `<your-worker>` below. Google
needs this address in step 4, before anything is deployed.

### 2. Create the Google Cloud project and turn on the APIs

In the [Google Cloud console](https://console.cloud.google.com/), create a project and turn on (**APIs &
Services → Library**) the **Google Calendar API**, the **Geocoding API** and the **Routes API**. This lets
Calendula read and write calendars and look up travel times. Link a billing account to the project at the same time.

### 3. Set up Google's sign-in screen

Under **Google Auth Platform** (older consoles: **OAuth consent screen**), choose *External*, give the app a name
and your email address, and save. Then, under **Audience**, choose **Publish app**, so the publishing status says **In
production**. (The button stays grey until the app has its name and email address.)

This matters: while an app is in *Testing*, Google ends its sign-ins after 7 days, and Calendula would lose access
to your calendars every week.

You don't need Google to verify the app. Verification is for apps that serve the public; this one is used only by
you, on your own Cloudflare account.

### 4. Create the sign-in credentials

Under **Clients** (or **Credentials**), create an OAuth client of type **Web application** with this authorised
redirect URI:

```
https://<your-worker>/auth/google/callback
```

Keep the client ID and client secret for step 6. They let Calendula ask for access to your calendars.

### 5. Create the Maps key

Under **APIs & Services → Credentials**, create an API key. Edit it, and under **API restrictions** choose
*Restrict key* and tick only **Geocoding API** and **Routes API** (the list only has APIs you turned on in step 2). A key limited to these two can't be misused for
other paid Google services if it ever leaks.

### 6. Install and deploy Calendula

First build the app's screens: in the repository's `frontend/` folder, run `npm install` and then `npm run build`.
The deploy below serves them from `frontend/dist` and fails without them.

Then, in the `backend/` folder:

1. Run `npm install`.
2. In `wrangler.toml`, set `PUBLIC_ORIGIN` to `https://<your-worker>`. With your own domain, also set the
   `routes` line to it (Cloudflare creates its DNS record and certificate on deploy); without one, delete that
   line. Once your own domain is set, the workers.dev address forwards every visit to it.
3. Set the secrets with `npx wrangler secret put <NAME>` (the full list is in
   [`backend/README.md`](../backend/README.md#secrets)): the client ID and secret from step 4, the Maps key from
   step 5, freshly generated encryption keys, and `ALLOWED_ACCOUNTS`: the email address of your main account,
   the only one allowed to sign in.
4. **Keep a private copy of `MASTER_KEYS` and `LOOKUP_KEY`** somewhere safe, outside the repository. Calendula
   names the events it creates after `LOOKUP_KEY`; if that key is lost and replaced, it can't recognise its own
   events any more and creates every invitation and travel block a second time.
5. Run `npx wrangler deploy`.

Easier than step 3's one by one: Calendula's own guide (`/setup`, step "Hand it the keys") has a command that generates
the keys into one git-ignored file, `secrets.backup.local`, with empty places for the rest. Deploy first, fill it in,
then send all of them with `npx wrangler secret bulk secrets.backup.local`. That file is also the private copy.

Calendula also wakes itself once an hour as a safety net. Cloudflare's free plan allows 5 such schedules per
account. If yours already has 5, remove the `[triggers]` section from `wrangler.toml`: Calendula still works,
because it keeps its own timers.

### 7. Sign in and connect your main account

Open `https://<your-worker>` and choose **Sign in**, with your main account. Then, under **Settings › Google
accounts**, choose **Connect** for the main account, which gives Calendula access to its calendars.

Google will show **"Google hasn't verified this app"**. That's expected: you built this app yourself and it isn't
verified for the public. Choose **Go to … (unsafe)** (on some screens it's under **Advanced**), then tick every permission box.

### 8. Connect the sender account, then review its calendars

Before connecting, lower the invitation pace under **Settings › Advanced › Pace** to a few per hour. On its first look at the sender
account, Calendula adds every calendar that account *subscribes to* as a source, and starts sending invitations
for them.

Still signed in with your main account, choose **Connect** for the sender under **Settings › Google accounts**, and
pick the sender account in Google's account chooser. It doesn't need to be on `ALLOWED_ACCOUNTS`: connecting isn't
signing in.

Then open **Sources** straight away and delete the ones you don't want. A deleted source is never added
back automatically. When the list is right, raise the pace again (the default is 30 an hour, which keeps Gmail's
anti-spam limits happy).

### 9. Change three settings in your main Google Calendar

In Google Calendar (web) of the **main** account, under **Settings**:

- Turn on **"Notify me only if I have responded Yes or Maybe"**, so invitations you haven't answered don't remind
  you.
- Turn off **"Show declined events"**, so declined invitations disappear.
- Add the sender account to the main account's **Google Contacts**. Google puts invitations from a known sender
  straight into your calendar; from an unknown sender they may only arrive by email.

### 10. Set your home address

Travel blocks start and end at home, so Calendula needs your home address: enter it under **Travel › Where**. It's
stored encrypted.

### 11. Optional: move your old calendars

If the sender is an old account you're leaving, the one-off script in
[`scripts/migrate/`](../scripts/migrate/README.md) copies its calendars to the main account. It needs a second
OAuth client, of type **Desktop app**, in the same Google Cloud project. Events other people organised can't be
moved as such; they're copied as your own events, with an "Organized by" line in the description.
