# CHEGE Home Bill Ledger

A shared web app for a household. Everyone signs in on their own phone and sees the same data.

- **Two logins:** *Admin login* for the person who manages the bills, *Member login* for everyone else.
- Each person has a **fixed amount to pay** each month.
- Members upload **proof of payment**. Nothing counts as paid until the **admin approves** the proof.
- The admin records the **bills actually paid**, with proof. The app calculates the **remainder**: money collected minus bills paid, per month and as a running balance.
- Every action is saved in an **audit log** written by the database. The app cannot edit it.

Hosting: **Netlify** (the website) and **Supabase** (database, logins and proof files). Both have free plans.

## What is in this folder

| Path | What it is |
|---|---|
| `site/` | The website. This is the folder you upload to Netlify |
| `site/config.js` | Your Supabase URL, key and currency (you edit this in Part 3) |
| `site/logo.png`, `logo-mark.png`, `favicon*`, `icon-*`, `apple-touch-icon.png` | Your logo, made into a favicon and phone icons |
| `site/vendor/supabase.js` | The Supabase library, included so nothing loads from outside |
| `site/_headers` | Security settings Netlify applies to the site |
| `supabase/schema.sql` | Creates the database, security rules, audit log and file storage |
| `supabase/admin-code.sql` | Saves your secret code for creating the admin account |
| `netlify.toml`, `build-config.js` | Only needed if you deploy from GitHub (Option B in Part 4) |

---

## Part 1. Set up Supabase (about 10 minutes)

1. Go to **supabase.com**, create an account and click **New project**.
2. Give it a name such as `chege-home-bills`. Create a **database password** and save it somewhere safe. Choose the region closest to you. Click **Create new project** and wait until it is ready.
3. In the left menu open **SQL Editor** and click **New query**.
4. Open `supabase/schema.sql` in any text editor, copy **everything**, paste it into the query box and click **Run**. You should see *Success. No rows returned.*
5. Click **New query** again. Open `supabase/admin-code.sql`, replace `REPLACE-THIS-WITH-YOUR-OWN-SECRET-CODE` with your own secret phrase (keep the quotes), paste it and click **Run**. Write the code down. You will type it once to create the admin account.
6. In the left menu open **Authentication**, then **Sign In / Providers**, then **Email**. Make sure Email is enabled and switch **Confirm email** to **off**, then save. This lets people sign in straight after creating an account. (If you leave it on, each person must click a link in their email first. Supabase's free email service sends only a few emails per hour.)
7. Copy your two connection values: open **Project Settings**, then **API Keys** (on some dashboards it is called **API**).
   - **Project URL**, like `https://abcdxyz.supabase.co`.
   - The **Publishable key** (starts with `sb_publishable_`). If your dashboard shows the older **anon public** key (starts with `eyJ`), that works too.
   - Never copy the *secret* or *service_role* key.

## Part 2. Check the proof storage

In **Storage** you should see a bucket called **proofs** marked *private*. The SQL in Part 1 creates it. If it is missing, Part 1 step 4 did not finish: run `schema.sql` again in a new project.

## Part 3. Put your Supabase details in the app

Open `site/config.js` in a text editor and replace the two placeholders:

```js
window.APP_CONFIG = {
  SUPABASE_URL: "https://abcdxyz.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_xxxxxxxxxxxxxxxx",
  CURRENCY: "RWF"
};
```

Save the file. Change `CURRENCY` if you need another (for example `USD`).

## Part 4. Put the website on Netlify

### Option A: drag and drop (easiest)

1. Go to **netlify.com** and create an account.
2. Open **Sites**, then **Add new site**, then **Deploy manually**.
3. Drag the **`site` folder** (only that folder, not the whole project) onto the upload area.
4. When it finishes, Netlify shows your address, like `https://random-name-123.netlify.app`.
5. Optional: open **Site configuration**, then **Change site name**, and pick something like `chege-bills`. Your address becomes `https://chege-bills.netlify.app`.

To update the app later, open your site on Netlify, go to **Deploys** and drag the `site` folder in again.

### Option B: from GitHub (automatic updates)

1. Create a GitHub repository and upload this whole project folder to it.
2. In Netlify choose **Add new site**, then **Import an existing project**, and pick the repository. Netlify reads `netlify.toml` and fills in the build settings.
3. Before deploying, open **Site configuration**, then **Environment variables**, and add:
   - `SUPABASE_URL` = your Project URL
   - `SUPABASE_ANON_KEY` = your publishable (or anon) key
   - `CURRENCY` = `RWF`
4. Deploy. From then on, every change you push to GitHub updates the site.

## Part 5. Tell Supabase your website address

1. In Supabase open **Authentication**, then **URL Configuration**.
2. Set **Site URL** to your Netlify address, for example `https://chege-bills.netlify.app`.
3. Under **Redirect URLs** click **Add URL** and enter `https://chege-bills.netlify.app/**`. Save.

## Part 6. Create the admin account

1. Open your Netlify address.
2. Tap **Admin login**. Because no admin exists yet, the screen says **Set up the admin account**.
3. Enter your name, email, a password and the **secret code** from Part 1 step 5. Tap **Create admin account**.
4. You are now in the **Admin portal**.
5. Recommended: delete the secret code so it cannot be used again. In Supabase **SQL Editor** run:
   ```sql
   delete from public.app_settings where key = 'admin_setup_code';
   ```

Only one admin can be created this way. After that, the *Admin login* screen is sign-in only.

## Part 7. Add the household members

1. Share your Netlify address with everyone.
2. Each person opens it, taps **Member login**, then **Create a member account**, and fills in name, email and password.
3. They see **Waiting for activation**. In the **Members** tab, the admin taps **Activate** next to each person.
4. To make someone else an admin too, tap **Make admin** next to their name.

An admin account cannot sign in through the *Member login* screen, and a member account cannot sign in through the *Admin login* screen. The real protection is in the database: a member cannot approve payments or record bills even if they try.

**Add to the home screen** (so it opens like an app, with the CHEGE icon):
- Android Chrome: menu (three dots), then **Add to Home screen** or **Install app**.
- iPhone Safari: **Share** button, then **Add to Home Screen**.

## Part 8. How it is used each month

1. **Admin:** *Overview*, enter the fixed amount per person for the month, tap **Set amount**.
2. **Members:** *Payments*, choose the month, enter the amount, attach the proof (photo, screenshot or PDF), tap **Submit for approval**.
3. **Admin:** *Payments* shows a **Pending** badge. Tap **Review**, check the proof, then **Approve** (you can correct the amount) or **Reject** with a reason.
4. **Admin:** when you pay a bill, open *Bills paid*, enter the bill name and amount, attach the proof, tap **Record bill**.
5. **Everyone:** *Overview* shows expected, collected, bills paid and the **remainder** for the month, plus the running balance across all months.
6. **Everyone:** *Audit log* shows who did what and when.

The app flags a payment as **Reused proof** if the exact same file was already submitted on another payment.

## Troubleshooting

| Problem | What to do |
|---|---|
| Page says **Setup needed** | `site/config.js` still has the placeholders. Edit it and upload `site` again (Part 3 and 4) |
| **Cannot reach the database** on the sign-in screen | Wrong URL or key in `config.js`, or `schema.sql` was not run. Check both |
| **Invalid API key** | Try the other key type from Project Settings, then **API Keys** (publishable or anon) |
| Page is blank or buttons do nothing after deploy | Open `site/_headers`, delete the line that starts with `Content-Security-Policy`, and upload again |
| Admin setup says it could not create the account | The setup code is wrong, you did not run `admin-code.sql`, or an admin already exists |
| Someone cannot see anything after signing up | They are waiting for activation. Admin: *Members*, then **Activate** |
| Proof upload fails | Make sure `schema.sql` ran fully and the **proofs** bucket exists. Files must be images or PDFs under about 4 MB (photos are shrunk automatically) |
| Forgot a password | Supabase: **Authentication**, then **Users**, open the user and send a password recovery email, or delete the user and let them register again |
| App stopped loading after a quiet period | Free Supabase projects can pause when unused. Open the Supabase dashboard and restore the project |

## Good to know

- The publishable/anon key in `config.js` is meant to be public. The data is protected by the rules in `schema.sql`, not by hiding the key.
- Proof files are private. A member sees only their own proofs. The admin sees all. Bill proofs are visible to all active members.
- A submitted payment's member, month and proof can never be changed.
- Back up now and then: in Supabase **Table Editor**, export `payments`, `bill_payments` and `audit_log` to CSV.
- The fixed amount is the same for every active member in a month. For different amounts per person, ask for the change or edit `monthStats()` in `site/app.js`.
