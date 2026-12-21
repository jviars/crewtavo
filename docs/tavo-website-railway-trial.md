# Tavo website Railway trial

December 22, 2026, while phase 8 was built.

The handoff asked for one live trial before publishing was built on it: publish to Railway Websites
with each kind of access Crewtavo holds — Login with Railway (scope `project:member`) and a pasted
project token — and check what each can do, what a plain HTML bundle becomes, how long a publish
takes, and how a failed build is reported.

## What could be checked without the live account

The live half of the trial needs a real Railway project and its tokens, which this build machine
doesn't have: no Railway sign-in exists here, and this Crewtavo isn't itself on Railway. What could
be pinned down without it was, closely:

- **The implementation is the CLI's own sequence, re-read at the pinned commit.** Railway's CLI
  (`github.com/railwayapp/cli` at `3124fb465`, MIT) was fetched again while this was written:
  - `src/gql/mutations/strings/WebsiteServiceCreate.graphql` is exactly the mutation Crewtavo sends
    (`serviceCreate(input: {name, projectId, environmentId, kind: WEBSITE})`, answering `id` and
    `name`).
  - `src/controllers/upload.rs` POSTs the gzipped tar to
    `backboard.railway.com/project/{p}/environment/{e}/up?serviceId=…` with
    `Content-Type: application/gzip`, an optional `message` query param, and reads back
    `deploymentId`, `url`, `logsUrl` and `deploymentDomain` — trimming trailing `&` off the two
    URLs, which Crewtavo's uploader does too. Its tar entries are named with a `./` prefix; so are
    the ones Crewtavo packs.
  - `src/client.rs` sends `project-access-token` for a project token and `Authorization: Bearer`
    for a sign-in, exactly as the handoff said; Crewtavo chooses between them the same way.
- **The static-site question has a documented answer.** Railway's Websites documentation
  (docs.railway.com/websites) says a deploy whose output is static files with no start command is
  served from the edge with no container and no metering of traffic or requests — and that
  `_redirects` and `_headers` files, clean URLs and a custom `404.html` are compiled into the
  release. The bundle Crewtavo uploads is only rendered HTML, CSS, pictures and those two files:
  no `package.json` and nothing Railpack can read as a start command. Whether Railpack truly
  classifies exactly this bundle as static — and whether a release of it bills nothing — is the
  one point only the live trial can confirm.
- **Build failure reporting is known from the CLI's shape.** After `railway up` the CLI polls the
  deployment's status; terminal states are `FAILED`, `CRASHED` and `REMOVED`, and the upload's
  answer carries a `logsUrl` for the build logs. Crewtavo polls the same query, keeps the logs
  link on the failed publish, and puts it in the Publish sheet and the owner's notification.
- **Everything up to the network edge is tested end to end.** `apps/api/test/assistantWebsites.test.ts`
  drives the whole publish against a fake backboard and fake GraphQL: the Website service is created
  once beside Crewtavo's own, the tar goes up with the right headers for each kind of access, a
  second publish reuses the stored service id, an upload to Crewtavo's own service id is refused
  before anything is sent, and the zip fallback carries the same rendered files.

## What still has to be run live, and how

Once, with the owner's real Railway project, before the feature is called proven — the publish path
is written so this is safe to do: uploads only ever go to the stored Website service id, checked to
be `kind: WEBSITE` and never Crewtavo's own service. On a staging or throwaway copy of the owner's
Railway project:

1. Connect with **Login with Railway** (scope `project:member`) and publish a one-page site. Check:
   the `website` service appears beside the app's own, the site answers on its
   `*.up.railway.app` address, the Railway dashboard shows it as a static website with no running
   container, and the publish's time from upload to live is noted here.
2. Repeat with a **project token** instead, and check the same.
3. Add a custom domain to the Website service and check the app's own service and domain are
   untouched.
4. Publish once with a deliberately broken file (a page over 25 MiB is refused by Crewtavo itself;
   something Railway's build rejects instead is the interesting case) and write down how the
   failure reads in the sheet.
5. Watch one Railway bill or usage graph after a publish: static releases should add no container
   cost.

If either kind of access is refused at any of these, the scope is not widened: that owner connects
with the other kind, or publishes by downloading the zip, which needs no Railway at all.
