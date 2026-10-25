# Campaign inbox

Drop the files for a new campaign here, then run one command to build it.

## 1. Make a folder for the campaign

One folder per campaign, named however you like:

```
campaign-inbox/
  mike-party/
    contacts.csv        required — the Qomon contact export
    voicemail.mp3       required — the recording volunteers hand off to
    call-script.md      optional — leave it out to use the default script
```

Nothing in here is committed to git except this README. Contact lists are
personal information, so they stay on your machine.

## 2. Run it

```bash
npm run new-campaign -- \
  --name "Mike Party" \
  --password mike-party \
  --csv campaign-inbox/mike-party/contacts.csv \
  --voicemail campaign-inbox/mike-party/voicemail.mp3 \
  --script campaign-inbox/mike-party/call-script.md
```

Add `--prod` anywhere in the command to build the campaign in production
instead of your local database. Either way the script prints which database
it is about to write to before it touches anything.

`--name` is the campaign's display name; its slug comes from that name, so
"Mike Party" becomes `mike-party`. `--password` is the password volunteers
type at sign-in to reach this campaign — at least 8 characters, and not one
another active campaign is already using.

## 3. What happens

The script checks everything first — that the files exist, that the voicemail
is a non-empty MP3, that the CSV has at least one usable contact, and that the
name isn't already taken — and refuses to start if anything is wrong, so it
can't leave a half-built campaign behind. Then it creates the campaign, saves
the call script, uploads the voicemail, and imports the contacts, printing how
many were added, updated, and skipped.

Rows are skipped individually (and the reason printed) when the phone number
isn't a valid Canadian one, a name or Qomon ID is missing, or the contact
already belongs to a different campaign. That's normal — check the count at
the end looks about right.

Afterwards the campaign is manageable at `/admin`, where you can change its
password, script, voicemail, and owners.

## Adding to a campaign that already exists

`new-campaign` is only for new ones. To load more contacts into a campaign
that exists, use its slug:

```bash
npm run import-contacts -- mike-party campaign-inbox/mike-party/more.csv
```

That skips anyone who already belongs to a different campaign. If you meant
to take them — splitting a region out of a bigger list, say — move them
deliberately instead. It prints what would happen and changes nothing until
you add `--confirm`:

```bash
npm run reassign-contacts -- --csv campaign-inbox/mike-party/contacts.csv --to mike-party
```
