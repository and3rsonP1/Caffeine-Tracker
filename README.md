# Barcode  Logger V1

Scan a barcode with your phone, name the item, and log it with the time and GPS position to a Google Sheet.

## Setup (once)

### 1. Connect a Google Sheet

1. Create a new Google Sheet. Under **File > Settings**, check the time zone is yours.
2. Open **Extensions > Apps Script**, delete what is there, and paste in all of [google-sheet/Code.gs](google-sheet/Code.gs).
3. Change `change-me` to your own passphrase. Click **Save**. Then choose `fillPlaces` in the function list, click **Run** and approve the permissions, so the script can look up addresses.
4. Click **Deploy > New deployment**, choose type **Web app**, set **Execute as: Me** and **Who has access: Anyone**, then **Deploy** and approve the permissions.
5. Copy the **Web app URL** (it ends in `/exec`).

"Anyone" lets your phone send scans without signing in. Requests without your passphrase are rejected.

If you edit the script later, use **Deploy > Manage deployments > Edit > Version: New version**.

The **City**, **Suburb**, **State** and **Country** columns are looked up from the latitude and longitude. They stay blank if there was no location or the lookup failed (Google limits lookups per day). Running `fillPlaces` again fills any rows that are still blank.

### 2. Put the app online

Phones only allow camera and location on `https` pages, so the `app` folder needs to be hosted. Any static host works. For example, sign in at <https://app.netlify.com/drop> and drag the `app` folder onto the page.

Upload only `app`, not `google-sheet` (it may hold your passphrase).

### 3. On your phone

1. Open the hosted address and allow camera and location.
2. Tap **Settings**, paste the web app URL and passphrase, then **Save and test**.
3. After it says **Connected**, use **Add to Home Screen** (or bookmark the page) and open the app from there.

### If it keeps asking for the settings

The bookmark or icon made *after* connecting carries the connection, so delete any older one and make it again. The address then contains your passphrase, so don't share it.

Also check that you are not using private browsing, that the browser is not set to clear site data on close, and that the page is not opening inside another app (such as a messaging app).

To update the app, upload to the same site (in Netlify: your site's **Deploys** tab). A new Netlify Drop creates a new address, which has none of your settings or waiting scans.

## Using it

Tap **Start scanning** and point at a barcode. Type what it is (filled in automatically next time on the same phone), then **Save**. A new `Scans` tab in your sheet receives the rows.

To log something without scanning it, pick it from the drop-down, then **Save**. The list has **Long Black**, **Flat white** and **Coke Zero**, plus every item you have saved against a barcode on this phone. A saved item is logged with its barcode, unless several barcodes share that name. To change the built-in items, edit the options in [app/index.html](app/index.html).

The **Counts** tab shows how many times each item has been logged on this phone, most first. It does not include scans from other phones or changes made in the sheet.

Without signal, scans wait on the phone and send when the app is open and back online. The page itself needs signal to first load. Do not clear the browser's site data while scans are waiting.
