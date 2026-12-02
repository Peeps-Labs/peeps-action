# Targeted runs: what the scan and the footprint can't see

The rule: what the scanner doesn't positively understand reads as global or unknown, and
the test runs. What's listed here can't be detected from the code or the trace, so a test
can be left out. The push after the merge catches these as escapes (the plan's PR 4); an
exotic form found there goes on this list rather than into a new special case.

## A footprint can miss a path

- A test takes a path only on a condition the recorded run didn't meet.
- A setup project's requests are that project's footprint, not its dependents'.
- A fixture requested by only some tests counts for every test using that `test`: this
  over-reports requests outside the trace, and never under-reports.
- What a server does behind a request. The reach walks that in the repository; another
  service isn't seen.
- A request from a Node client not in the list in `src/footprint/test-trace.ts`.

## The trace rule

- A library calling `test.use` at the top level of a module it's imported from. Recording
  deletes a trace that call asked for, unless the customer's own setting keeps it.
- A package's `test` handed to a local file through a path this can't follow, such as a
  function returning it, reads as a doubt: recording stays off, nothing is lost.

## The reach can miss a caller

- A request whose address can't be read is a doubt only where the walk reaches it. One
  elsewhere, calling a changed route by a computed address, isn't found.
- A browser file (`"use client"`) calling a route by a computed address. The trace shows
  the request on the recorded run.
- A client object not made by `.create()` of a known client, or a client library not on
  the list in `src/reach/adapters/fetch.ts`.
- A `.tsx` file with no `"use client"` that runs only in a browser reads as server code,
  which widens.
- A task, route or job dispatched by a name in data rather than code.
- Files read by a computed path: `readFileSync(join(dir, name))` on a source-adjacent
  file that isn't markdown or a known document. Unplaced files read global only when they
  are themselves changed and nothing names them.
- A change outside the repository: another service, a feature flag, data.

## Unsupported, so everything runs

- Reach: GitLab, attach mode, a head checkout, a framework with no adapter, routes outside
  the literal forms each adapter reads, Next `basePath`, `rewrites`, `i18n` and
  `pageExtensions`.
- Footprint: `--repeat-each`, a trace over 512 MB, more than 300 paths in one attempt.

## Verified selection (codec 3)

What the recording proves, and what it doesn't. Anything here that can't be checked keeps
the test in, or runs everything.

- **Unbounded tests always run.** A test whose bound can't be read (a script it evaluates, an
  address it can't follow, a link from a response the producer trace can't prove) runs on every
  pull request, whatever changed. The job log names why.
- **A change the scan can't place keeps today's selection.** When the only reason a change
  can't be checked against the routes is that it isn't text, or that it spans pages, the run
  keeps the earlier, smaller selection and says so (the "B" line). That selection has the
  footprint's limits above: a conditional path the recording didn't take can be left out,
  and the push after the merge catches it.
- **One release window.** From this action release until a base branch records with it, every
  project on `@v1` runs everything, proxy projects included ("no recording at this base yet").
  The next push to the base branch records, and narrowing resumes from there.
- **`--repeat-each` never verifies.** Repeats of one test can't be told apart in its HAR, so a
  recording with them is refused, as is one where Peeps hides a test's requests. A config with
  `repeatEach` above 1 records nothing at all for verified selection (as today): its repeats
  can't be written as attempts of one test.
- **A setup project keeps the recording at the earlier version.** A dependency or teardown
  project's tests run in every recording invocation, and Peeps can't yet place each of those
  attempts in its own invocation's isolation, so a repository with one records without
  isolation and doesn't narrow on it.
- **A test's own code counts for its whole file.** What a spec, its hooks, its fixtures and the
  helpers they import touch directly (a file, a table) counts for every test in that spec:
  Peeps can't tell which test a hook or fixture ran for. A spec that can't be read counts as
  touching everything. A package the tests import that Peeps doesn't know as a database, queue,
  HTTP or file client (an SMTP or queue SDK, say) is taken to touch nothing.
- **A shard that splits a file records nothing.** A sharded config records server evidence only
  when its shard holds every test of each of its files; each file then runs with the shard
  lifted. A shard holding part of a file records nothing, so that leg's tests don't narrow.
- **Recordings record snapshots.** When a job records for verified selection, every test's trace
  records with snapshots, whatever the config says: a trace without them holds no request. Peeps
  reads it and keeps only what your own `trace` option keeps; where you set `snapshots: false`,
  it deletes the trace after reading it, so you get no trace from that run.
- **Files the app serves must be tracked.** A `public/` file git doesn't track (a generated
  sitemap, built icons), or a build in a custom `distDir`, refuses the recording: the request
  can't be placed.
- **One worker for the reset.** Isolation evidence pairs each attempt with the requests the
  app served while it ran, which works only with `workers` = 1. With more workers the reset
  proves nothing, coupled tests stay in, and a change that writes shared state doesn't narrow.
  - A reset counts as total only when every path that answers success runs it unconditionally
    (an error answer first is fine) and it clears every registry prefix your code makes stores
    with. A reset behind a condition, one that drops only some of the slots it iterates, or one
    that leaves a second prefix's stores alive isn't total: the job keeps running every test
    those stores could couple, and the log says why.
  - A build asset (`/_next/static/…`) the browser loads after a test ends doesn't count against
    that test's teardown: Next serves it without running your code. Anything else that starts
    after the test ends and before the next reset does, `/_next/image` and `public/` files
    included.
  - A request the browser gave up on (the page closed, the test ended) counts as finished when
    your handler ended its response before the next reset, even though the connection closed
    first. Work the handler starts after ending the response isn't seen by this check.
- **Targeted runs start the app themselves** when `app-start` is given, as recording jobs do.
  Playwright's `webServer`, and its `env`, isn't used there: set the app's variables on the step.
- **The harness** binds the app start, the environment names the config, fixtures and server
  code read by name, the fixture files, the projects' `baseURL` and extra headers, and the
  resolved workers and retries.
  - A job's harness doesn't include its matrix values: two legs of one job that differ only
    in a matrix value read as the same harness. They are still two legs: the action puts a hash
    of the job's matrix entry (its values, keys sorted) into the leg, so one entry's retry never
    stands in for another's. Only the hash goes to Peeps; values with little entropy could be
    guessed from it. A dynamic matrix whose entries change from run to run (timing-based file
    splits, timestamps) is a new leg every time, so its base recording is never found.
  - Jobs in a reusable (called) workflow, and every job on GitHub Enterprise Server, need a
    `leg-key` for verified selection: the action can't see a caller's matrix, and Enterprise
    Server doesn't say which workflow file defines the job. Without one they record at version
    2. Set `leg-key` to something that differs for every caller entry, for example
    `toJSON(inputs)` in the called workflow; it adds to the job's own matrix, never replaces it.
    A matrix the action can't read runs as version 2 the same way.
  - Leave the action's hidden `leg-matrix`, `leg-job-total` and `leg-workflow-ref` inputs unset:
    the runner fills them, and a value of your own can merge legs that are distinct.
  - A matrix entry over about 128 KiB as JSON (a `fromJSON` matrix carrying a long file list)
    can't start the action's step: Linux caps one environment value there, and the runner passes
    the entry as one. Keep large lists out of the matrix, or pass them another way.
  - Code that reads the environment whole or by a computed name (`parse(process.env)`, a
    spread, `process.env[name]`) is logged and binds nothing: a difference visible only
    through such a read isn't bound. A name read over a constant list (`NAMES.filter((n) =>
    process.env[n])`, the list here or imported) is bound.
  - A value that changes on every commit (`SENTRY_RELEASE=${{ github.sha }}`, a per-job token
    in `extraHTTPHeaders`, a preview `baseURL`) makes every pull request's harness differ from
    its base's, so none narrows.
  - Every global setup and teardown is read from Playwright's internal config (1.55 to 1.63).
    A Playwright without it gives no list: the fixtures aren't bound and nothing narrows.
  - A fixture module imported by a workspace package name, not a path, isn't found, and its
    bytes aren't bound.
- **The app's request log** counts every request a Node HTTP server in the app takes. It can't
  see a server in a worker thread, a server class that overrides `emit`, or a request Node
  answers itself with no event (an unhandled `Expect` header gets a 417; a malformed request
  is a `clientError`). Playwright sends neither of the last two.
- **Followed addresses.** A test that follows an address from a response (a link in a JSON
  body) is bounded by what the code that made it can produce.
  - If that code reads a forwarded or host header, and the test sends one, the test can
    observe any page and always runs. A test that only inspects such a link stays bounded.
  - When the possible values pass 64, or a part can't be read, that part is any segment:
    the test is bounded by the whole path family (`/c/*`), never by the values it could read.
  - A part read as any segment is assumed to hold no `..`, `?` or `#`: a value that does
    could reach a page outside its path family.
  - Callers and writers are read from the repository's tracked files: code in untracked or
    generated files (a gitignored codegen module) isn't seen.
  - A module named like a test (`*.test.*`, `*.spec.*`) is taken to run in the tests' process,
    never the app's: an app module named that way isn't seen as a writer.
  - A store's writers are followed through every alias, argument and return. A store handed
    into an object or array literal is read there: code that later changes it through that
    literal isn't seen.
- **Workspace packages.** State effects are read through relative imports and the `@/`, `~/`
  and `#` aliases. A module imported by a workspace package name (`@acme/x`) is treated as an
  outside package, so its effects aren't read and the route counts as touching every store.
- **Precision, not safety.** A route that calls a logger or Sentry counts as possibly starting
  background work, so changes to it narrow less than they could.
  - A test that hands a Playwright object to code the scanner can't follow (a page object
    class, a helper from a package), or calls a method it doesn't recognise, runs every time.
  - An app address after a value that isn't a proven origin (`${base}/settings`) may carry a
    path prefix, so it reaches the bare path and any route ending in it.
  - A linked page counts with everything it links to and loads, not only what a prefetch runs.
  - An image whose `src` is an imported file (`import photo from "./photo.png"`) reads as an
    unread request, so the page's tests run every time.
  - A `Location` header whose value is an object is read as a document describing one (an
    OpenAPI schema), never as a redirect.
  - An origin whose host is built from more than one value (`https://${tenant}.example.com`)
    isn't proven own, so a link through it is followed as any page.
  - A request to another host whose address is built (`https://slack.com/api/${method}`) can
    read as a request to one of the app's own routes (`/api/*`), so changes there narrow
    less. Only a destination established as external (a configured app origin or alias, or
    an explicit declaration) would be dropped, never one that merely isn't localhost.



Of merges changing application code, the share that doesn't run everything:

- Peeps: about one in seven (12 of 83). Changes reach a composition root (`scripts/peeps-worker.ts`,
  `src/instrumentation.ts`), a CLI script's top-level `main()`, or the root layout through
  shared providers. Excusing every top-level effect would add 2 of 76.
- Umami (a single public Next.js app): none, because its `next.config.ts` uses `rewrites`
  and an environment `basePath`. Without that refusal, 34 of 76, and 24 more are blocked
  by a workspace package whose entry is `dist/`.

Not shipped, because none is provably sound or none gains anything: treating CLI scripts
as not the app (a worker is a script too); property assignments and registry calls as
pure (sound, gains 0 on both); ignoring files nothing names (`bunfig.toml`, a JSON in
`scripts/`); reading `rewrites` destinations and recording the base path.
