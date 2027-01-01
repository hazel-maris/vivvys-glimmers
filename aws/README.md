# Albums, photo storage and bulk import (AWS)

New photos, albums and imports live in AWS. Sign-in, glimmers, videos and
photos added before this release stay in Supabase. Nothing was migrated.

```
Browser ──(Supabase token)──> API Gateway ─> Lambda ─> DynamoDB (records)
   │                                            └────> SQS ─> Lambda (thumbnails)
   └──(short-lived signed link)──> private S3 bucket (the photos themselves)
```

**Status: built and tested locally. Nothing has been deployed.** See
"Not verified yet" below.

## Before anything else: the AWS plan

On AWS's **Free Plan the whole account closes after 6 months or when the
credits run out, whichever is first.** Access to everything in it stops, and
AWS deletes it 90 days later
([AWS: free tier plans](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html)).
Fine for the test stack. **Don't put the family's photos in a Free Plan
account: upgrade to the Paid Plan first (Ry's decision).** Check the current
plan and credits in the Billing console.

## Estimated cost: 14,000 photos, 70 GB

List prices for us-east-2, no free-tier allowances. Check the AWS Pricing
Calculator before deciding.

| | Every month | Import month only |
|---|---|---|
| S3: 70 GB originals + about 6 GB display copies, at $0.023/GB | $1.75 | |
| S3 requests: 42,000 uploads at $0.005 per 1,000 | | $0.21 |
| DynamoDB: about 1 million writes at $0.625 per million, plus reads | $0.05 | $0.70 |
| DynamoDB: storage and 35-day backup, under 0.2 GB | $0.10 | |
| Lambda: thumbnails (2 GB for about 2.5 s each) and API | $0.02 | $1.30 |
| API Gateway, SQS, logs | $0.05 | $0.15 |
| Downloads: under 100 GB a month is free; $0.09/GB after that | $0 | |
| **Total** | **about $2** | **about $2.50 extra** |

Assumes 5 MB per photo, 2,048 px previews of about 400 KB, thumbnails of
about 25 KB, and ordinary family viewing. Deleted photos are kept (and billed)
for 30 more days. Downloading the whole library once stays within the free
100 GB. The optional budget alarm emails if the forecast passes $10.

## Deploying

Needs the AWS CLI, the [SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html),
Node 24 and `make`. Each deploy shows its changes and waits for "y".

**1. Check first**

```sh
aws sts get-caller-identity          # the right account?
aws configure get region             # us-east-2
curl https://pmzfiubwcvxjkzbxbcsn.supabase.co/auth/v1/.well-known/jwks.json
aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions
```

- `jwks.json` with keys in it means tokens are checked here. An empty list
  means the project still uses the legacy signing secret: it works, but every
  request asks Supabase, which is slower. Switching to asymmetric keys
  in Supabase (Settings → JWT Keys) fixes that.
- New accounts may only allow 10 Lambda runs at once. That's enough.
- The site is `https://hazel-maris.github.io/vivvys-glimmers`, so `AppOrigins` in
  `samconfig.toml` is `https://hazel-maris.github.io` (an origin has no path).

**2. Test stack**

```sh
cd aws
sam validate --lint && sam build
sam deploy --config-env test
```

To try it, put the `ApiUrl` output in `js/lib/aws/config.js` (don't commit),
serve the repository at `http://127.0.0.1:8765`, and sign in with the test
account. Then work through "Not verified yet".

**3. Production** (needs Ry's approval)

```sh
cd aws
sam build && sam deploy --config-env prod          # starts paused
```

Put the production `ApiUrl` in `js/lib/aws/config.js`, then from the
repository root:

```sh
python3 tools/update_version.py 2.1.0-phase-5
git add -A && git commit -m "Turn on albums" && git push
```

Merge and publish the site the usual way. Check old photos, sign-out and the
demo while imports are still paused. Then open imports: change
`ImportsEnabled=false` to `true` in the `prod` section and deploy again.

**4. Pilot.** Import two small albums. Compare the phone's counts with the
"Details" in the upload panel and with the albums. Save an original and
compare it with the phone's. Only then import the rest. Keep a separate
backup of the originals: this is a copy, not the only one.

## Pausing and rolling back

Nothing here deletes data.

- **Pause new photos:** deploy with `ImportsEnabled=false`. Saved photos,
  albums and edits keep working. While paused, new photos can't be added at all
  (they don't fall back to Supabase).
- **Roll back the site:** publish the previous commit. Older photos show as
  before; newer ones are hidden but safe. Or set `AWS_API_URL` to `""`. Note
  that "Add photos" then goes to Supabase again.
- **Remove the stack:** the bucket and table are kept (`DeletionPolicy:
  Retain`), and the production table refuses deletion.
- **Undo a deleted photo:** the bucket keeps deleted files for 30 days, and the
  table can be restored to any moment in the last 35.

## How photos are stored

`users/{owner}/albums/{originAlbumId}/photos/{photoId}/original.jpg`, with
`thumb.webp` and `preview.webp` beside it (`unfiled` when there's no album).

The folder records where a photo was **first added** and never changes.
Renaming, moving between and deleting albums only touches DynamoDB. So a
folder isn't the same as an album's current photos. To save an album as it is
today: `python3 aws/tools/export_album.py STACK OWNER_ID ALBUM_ID FOLDER`.

Originals are stored byte for byte, including their EXIF. Display copies are
turned upright and hold no EXIF or GPS. HEIC originals are saved, but have no
preview: the standard image library can't decode them.

## Table design

One table (`pk`, `sk`) and four indexes (`g1`–`g4`). `o` is the owner's id.
Gallery reads are always bounded queries; there are no scans.

| To find | Key |
|---|---|
| Totals | `U#o` / `META` |
| A photo | `U#o` / `PHOTO#id` |
| Photos by date added | g1 `U#o#P` / `added#id` |
| Photos by date taken, then undated | g2 `U#o#PT`, then `U#o#PU` |
| Favorites by added / taken | g3 `U#o#F` / g4 `U#o#FT`, `U#o#FU` |
| Albums | `U#o` / `ALBUM#id` |
| Is this photo in this album? | `U#o#A#album` / `M#ref` |
| An album by added / taken | g1 `U#o#A#album#M` / g2 `...#MT`, `...#MU` |
| Which albums hold a photo | g3 `U#o#R#ref` |
| Identical photo already saved? | `U#o` / `HASH#sha256` |
| An import, and its photos | `U#o` / `JOB#id`, `U#o#J#job` / `I#item` |
| An upload in progress | `U#o` / `UP#photo` |
| Unfinished work (hourly sweeper) | g1 `PENDING` / time due |

`ref` is `aws:<id>`, or `legacy:<id>` for a photo in Supabase. A legacy
reference is accepted only after asking Supabase for it with the caller's own
token.

## Tests

```sh
node tests/run.js                              # planning, merging, dates...
(cd aws/worker && npm install)                 # once, for the thumbnail tests
node --test "aws/tests/*.test.mjs"             # API, security, 14,000-photo import
python3 tests/aws/browser_test.py              # the real site in Chrome, phone-sized
```

They run the real site, API and thumbnail code against stand-ins for
DynamoDB, S3 and Supabase (`aws/tests/fakes.mjs`). No account is needed.

## Not verified yet

These need the real services or a real phone:

- [ ] `sam validate --lint`, and a deploy of `template.yaml`
- [ ] Real S3: upload link accepted, wrong size/checksum refused, second upload refused (412), CORS from the site, bucket not public
- [ ] Real DynamoDB and API Gateway limits under a few thousand photos
- [ ] Real Supabase sign-in tokens and older photos in albums
- [ ] **Android Chrome:** does "Choose folders" return her folders and photo counts? How does it cope with a very large folder?
- [ ] **Location on her phone.** Android often removes GPS before a website gets the photo. Choose one photo with a known place, once with "Choose photos" and once with "Choose folders", and read the line under the previews. If both say no place, upload from a computer over USB. Settle this **before** the big upload: a stripped copy and the original count as different photos, so uploading again makes duplicates
- [ ] Android: photo picker, screen turning off, switching apps, mobile data
- [ ] Safari: `tests/browser/` (existing tests), Save original, HEIC in the viewer
- [ ] The production origin, how the site is published, and any CSP added in front of it. A CSP would need the API and bucket origins in `connect-src`, the bucket in `img-src`, `worker-src 'self'`, and a hash for the inline import map

## Known limits

- Albums made by Google Photos or the phone's gallery may not be real
  folders. They can't be detected; choose those photos album by album.
- Android may pause uploads when the screen is off or Chrome is in the
  background. She'll need to choose the photos again after closing the page.
  They're re-read to check them, but not uploaded again.
- Photos up to 100 MB. Videos can't be imported.
- The public demo has no albums: it never contacts AWS. Its "Add photos" still
  uses its own Supabase space, which is emptied every night.
- Signing out doesn't cancel a token that's already been issued; tokens
  expire within about an hour.
