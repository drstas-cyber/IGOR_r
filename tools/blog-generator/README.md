# Self-hosted blog generator (Phase 1)

## Phase 2 inert lifecycle and quarantine contracts (not active)

Phase 2 adds pure, tested infrastructure for a future approved publication
buffer without changing the pipeline that runs today:

- `articleLifecycle.mjs` defines optional `approved_at`, `approval_pr`,
  `approval_merge_sha`, and `published_at` validation plus immutable approval,
  first-publication, and substantive-modification transitions. Its
  `validateOptionalLifecycleMetadata()` function is imported by `schema.js`
  and runs through `validateArticleSchema()` during live generation validation;
  the transition helpers themselves are not wired into production. Current
  `assembleArticle()` output has a fixed key set that emits none of the four
  lifecycle fields, so generated drafts follow the unchanged legacy/no-metadata
  validation path. Legacy published articles remain valid with all four fields
  absent; no historical migration is required.
- `published:false` means only "not published." It does **not** mean approved.
  Future buffer eligibility requires complete, valid approval provenance.
- `approvedBuffer.mjs` is a pure, read-only scanner. It fails closed on
  malformed or ambiguous records, orders eligible records by `approved_at`
  then slug, and reports buffer depth. It has no production caller and cannot
  publish or mutate an article.
- `topic-quarantine.json` is the future tracked quarantine store and is
  intentionally empty. `quarantineState.mjs` and `retryBackoff.mjs` provide
  pure parsing, validation, transition, and injected-policy helpers. The
  repository-owned canonical retry policy is frozen at 7 days after the first
  rejection, 14 after the second, 30 after the third, and 60 after the fourth
  and every later rejection (a permanent 60-day cap). Quarantine remains
  inactive: `topicAvailability.mjs` does not read this state, and existing
  open-PR/rejected-marker hold and release semantics remain authoritative.
- Rejected PRs #54 and #55 must remain open until a separately approved
  quarantine cutover creates and verifies their durable state. This phase does
  not seed either record or migrate the rejected marker already on main.
- There is no daily publisher. Strict `published === true` public filtering,
  daily generation/publication, rejected-PR closure, writer concurrency,
  `_headers` scalability changes, and Cloudflare configuration are all
  explicitly deferred to later reviewed cutovers.
- The `_headers` direction is Option D, **implemented in Batch F**: the 26
  per-slug article Cache-Control pairs (52 rules) are replaced by exactly two
  placeholder rules, `/blog/:slug` and `/blog/:slug/`. **Never use `/blog/*`
  for article Cache-Control.** Cloudflare Pages concatenates header values
  from overlapping `_headers` matches instead of applying a "most specific
  wins" override, so that wildcard can stack with article-specific
  Cache-Control and recreate the previously observed broken caching behavior.
  For the same reason a concrete `/blog/<slug>` Cache-Control rule must never
  coexist with the placeholders. **Preview-deployment verification of both
  trailing- and non-trailing-slash behavior is still MANDATORY before this is
  accepted in production, and has NOT been performed yet.** See "Option D
  article cache coverage" below.

## Option D article cache coverage (Batch F)

`public/_headers` declares exactly two rules for blog articles:

```
/blog/:slug/
  Cache-Control: public, max-age=0, s-maxage=300, must-revalidate
/blog/:slug
  Cache-Control: public, max-age=0, s-maxage=300, must-revalidate
```

`:slug` is a Cloudflare Pages **placeholder**, matching exactly one path
segment. It is not a wildcard.

- **Article cache coverage comes from those two rules and nothing else.**
  Every published article, and every article published in future, is
  covered the moment it is served.
- **Per-slug cache rules are no longer added.** Publication does not write
  `public/_headers` at all. The file is a fixed **12 rules** regardless of
  how many articles exist, and the old 100-rule cap is no longer a budget
  that article publication spends.
- **`/blog/*` Cache-Control remains prohibited.** CF Pages concatenates
  header values across every rule that matches a request rather than
  letting the most specific one win, so a wildcard would stack onto the
  placeholder rather than override it.
- **A concrete `/blog/<slug>` Cache-Control rule must never coexist with
  the placeholders**, for the same concatenation reason — the article would
  receive the value twice.
- **Malformed coverage fails closed.** `validateBlogArticleCacheCoverage()`
  in `headersCacheEntry.mjs` is the single canonical parser. A missing,
  duplicated, or wrongly-valued placeholder, a `/blog/*` Cache-Control
  rule, or a coexisting concrete article rule all make
  `evaluatePublishStatus()` report the publish INCOMPLETE, which in turn
  makes `publishOnMerge` refuse to publish, the published email report
  INCOMPLETE, and the weekly retro REJECT. `publishStatusReport.mjs` owns
  that single shared answer; `publishOnMerge.mjs`,
  `buildNotificationEmailCli.mjs` and `retroAudit.mjs` all inherit it and
  none of them parse `_headers` themselves.
- **`buildCacheEntryBlock()`, `insertCacheEntry()` and `hasCacheEntry()`
  are removed, not deprecated.** Any of them left callable could recreate
  a concrete rule that overlaps the placeholders.
  `headersCacheEntry.test.mjs` asserts they are absent from the module's
  exports, so restoring per-article insertion fails the suite.

**PREVIEW VERIFICATION IS STILL REQUIRED AND HAS NOT BEEN PERFORMED.**
Two behaviours cannot be settled from Cloudflare's documentation and must
be confirmed with `curl -I` against a Pages preview deployment before this
is accepted in production:

1. whether `/blog/:slug` also matches `/blog` and `/blog/`, which already
   carry their own literal rules — a spurious match would concatenate the
   value with itself;
2. whether the bare and trailing-slash placeholders can both match a
   single request, which would do the same.

A PASS is the header appearing **exactly once**, with exactly the expected
value, on: an existing article in both URL forms, `/blog/` and `/blog` in
both forms, a dead slug under `/blog/` (which now receives the 300s rule
where it previously fell through to CF's default — a deliberate change),
`/assets/*`, `/version.json`, `/`, and `/contact/`. Nothing here should be
read as a claim that those checks have already been run.

Replaces BabyLoveGrowth as a content *source*, on our own terms, because
it's the only way to actually control the compliance problem at the root
instead of filtering after the fact. It does **not** fix the underlying
risk of scaled AI content on a domain that also hosts paid landing pages —
so this is deliberately built as a **low-volume, human-edited pipeline**,
not a content farm:

- `topics.json` seeds **40** topics (restocked from 20, 2026-08-03).
  Trivially extensible (just add another `{topic, target_keyword}`
  entry). It carries **no status field** — see "How topic availability is
  decided" below for why and how "already attempted" is derived instead.
- Every PR this pipeline opens that is NOT perfectly silent is a
  **review-and-EDIT step, not a rubber stamp**. Generation is automatic;
  **publication is manual except on a perfectly-silent run** (owner
  decision, 2026-10-06, reversing the 2026-08-31 manual-publish-only
  ruling — see "How this actually works today" below and "Auto-merge on
  perfect silence" for the data behind the reversal). `allSilent` is no
  longer only a quality signal: it is the auto-merge trigger. Everything
  short of it — including a run held by a single self-review correction
  with all three compliance layers clean, which is the most common real
  case — still waits for a human to tap Merge.
- Cadence: every other day, as of 2026-08-03 (`workflow_dispatch` stays
  available alongside the cron; supersedes the 2026-08-01 weekly-cron
  decision), **13:23 UTC as of 2026-08-31** (moved off the exact hour
  boundary — see "Automated publishing" §1 and generate-article.yml's own
  header comment for the three documented incidents this closes out).
  This controls **generation** cadence only — how often a PR gets opened —
  never publication, which is always a separate, manual step regardless of
  cadence.

## How this actually works today (2026-08-31, current and canonical)

Read this section first if you're orienting to the pipeline as it stands.
Sections elsewhere in this file marked "superseded" or "retired" are kept
for their decision history, not because they describe current behavior.

1. **Generation is automatic.** `generate-article.yml` fires every other
   day at 13:23 UTC (or on demand via `workflow_dispatch`), picks the next
   available topic, writes a draft, self-reviews it, and runs it through
   two independent compliance gates (Layer 1 regex scanner, Layer 2
   independent LLM claim review) plus schema/internal-link/identity
   validation. See "Why seven layers" and "The two-layer gate" below for
   what each check actually does.
2. **Three outcomes, each with exactly one path:**
   - **Clean or holds for review** — a `blog-generator/auto-*` PR opens
     with the full gate report as its body. If the run was perfectly
     silent, `checkAllSilent.mjs` reports `all_silent=true` and the
     workflow merges the PR itself (owner decision, 2026-10-06); the
     "held for review" email is suppressed in that case and
     publish-on-merge's "published" email is the one notification. If it
     was not silent, no merge happens and the "article PR opened, held
     for review" email fires exactly as before.
   - **A gate/schema/link/identity trip discards the draft** — no article
     is written; a `blog-generator/rejected-*` PR opens instead, carrying
     the audit marker and the quarantine transition together. **Merging it
     records the rejection** (the marker becomes audit history and the
     quarantine record governs availability until
     `next_eligible_retry_at`); **closing it unmerged overrides the
     rejection** and returns the topic to the queue immediately. See "A
     gate trip is not silent" below.
   - **An early exit before generation started** (missing secret, missing
     `GITHUB_REPOSITORY`, an uncaught exception during topic selection, or
     a genuinely exhausted topic queue) — no PR of either kind; a red-run
     email fires instead, naming the real cause from a structured report
     when one exists, never a guess (see `checkGenerateFailureReason.mjs`
     and "First live firing" under "Publish-on-merge" below).
3. **Publication is a human tap, EXCEPT on a perfectly-silent run**
   (amended 2026-10-06; this point read "ALWAYS a human tap" from
   2026-08-31 until then). A run meeting the full `computeAllSilent()`
   bar merges itself and publishes; everything else, and every
   rejected-attempt PR without exception, still waits for a human. The
   reviewer reads the email, opens the PR, checks
   the Cloudflare Pages preview, and either taps **Merge** (today: from
   the GitHub mobile app) or **Close**s it unmerged (an article PR
   releases its topic on close; a rejected PR releases its topic on close
   too — closing is the override — while merging a rejected PR records the
   rejection and quarantines the topic for the canonical backoff interval,
   never permanently). This was a deliberate owner ruling
   (2026-08-31), not an oversight: an auto-merge/auto-publish path existed
   from 2026-08-03 to 2026-08-31 and was retired after a review found zero
   silent publishes in the project's entire history under it — every
   article that ever went live was human-merged, and `allSilent` was
   effectively unreachable in practice (self-review's phantom internal-
   link-stripping corrections, root-fixed the same day, meant a
   genuinely clean draft almost always still carried at least one
   "correction" — see "Self-review no longer validates internal links,"
   the entry superseding the two below it in the file's chronology).
4. **`publish-on-merge.yml` is the sole publish mechanism**, for every
   article, silent or not. A human Merge on a `blog-generator/auto-*` PR
   triggers it: `published:true` flip, shared `_headers` coverage
   **validation** (Batch F / Option D — `public/_headers` already declares
   the shared `/blog/:slug` and `/blog/:slug/` placeholder rules that cover
   every article, so publication appends nothing and that file does not
   change per publication), `blog-articles.json` regeneration, one commit,
   push. See
   "Publish-on-merge" below for the full mechanism and its first-live-
   firing incident/fixes.
5. **The weekly retrospective audit** (see "Weekly retrospective, real"
   below) is the standing content-quality audit for every article this
   pipeline has published, full stop — not a compensating control for an
   auto-publish path, since none exists to compensate for anymore. Its
   job is unchanged: a full six-category read of everything published
   that week, report-only, same verdict scale; an article that fails
   retrospectively gets unpublished by a single documented commit.
6. **Planned successor for the human tap: the "George-gate."** The
   2026-08-31 ruling names Merge-from-phone as the mechanism "today" —
   explicitly not the permanent shape of the manual-publish step, just
   the first one. A designed-but-not-yet-built successor (working name:
   "George-gate") is intended to let George himself perform the human
   review/approval step directly, without a human intermediary reading
   the email and tapping Merge on his behalf. Nothing in this repo
   implements it yet as of 2026-08-31 — noted here so the manual-Merge
   step described above is read as "the current mechanism," not "the
   final design."

## Auto-merge on perfect silence (owner decision, 2026-10-06)

**Reverses the 2026-08-31 manual-publish-only ruling.** That ruling retired
the 2026-08-03 auto-merge path, and its stated reason was empirical, not a
matter of principle: a review found zero silent publishes in the project's
entire history, and `allSilent` was judged "effectively unreachable in
practice" because self-review's phantom internal-link-stripping corrections
meant a genuinely clean draft almost always still carried at least one
"correction."

**That finding is stale, and the evidence now says the opposite.** The
phantom-correction root cause was fixed the same day the ruling was made
(see "Self-review no longer validates internal links"). Of the eight
article PRs #52-#67: **#59 and #67 came back perfectly silent.** The bar is
reachable. The other six (#65, #62, #61, #60, #53, #52) were held *solely*
by self-review corrections, with Layers 1, 2 and 3 clean in every one.

**The bar itself is unchanged — `computeAllSilent()` is not loosened by a
single field.** This was a deliberate choice between two options; the
looser one (auto-merge on the three compliance layers alone, treating
self-review corrections as non-blocking) would have auto-published all
eight of those PRs and was rejected. Self-review is what caught the
fabricated "roof on the clubhouse needs replacing in three years" detail in
PR #66's draft. Those six PRs would all still be held today.

**Mechanism.** `checkAllSilent.mjs` (restored under its old name, new
implementation) reads `.last-run-report.json` after the article PR opens
and writes `all_silent` to `$GITHUB_OUTPUT`. Unlike the 2026-08-03 version,
which trusted `report.allSilent` as written, it recomputes the value via
`computeAllSilent()` and requires **both to agree** — a stored flag that
disagrees with its own report's findings is treated as corruption and fails
closed, loudly. Every failure path in the new steps resolves to "the PR
sits for a human," which is simply the pre-2026-10-06 behaviour.

**The PAT is load-bearing.** The auto-merge step authenticates `gh pr merge`
with `TVH_BOT_PR_PAT`, never the default `GITHUB_TOKEN`. This is the exact
mistake the retired 2026-08-03 path shipped with: GitHub's loop-prevention
means a merge performed by `github-actions[bot]` does not trigger other
workflows, and `publish-on-merge.yml` listens for `pull_request: [closed]`.
A `GITHUB_TOKEN` merge would therefore close the PR and stop — `published`
stays false forever, `blog-articles.json` is never regenerated, nothing
deploys, and no email fires: a silent half-publish that looks green in the
Actions list. The same reasoning already forced the PAT onto both
create-pull-request steps. `generateArticleWorkflow.test.mjs` pins this as a
static assertion so it cannot drift back.

**Rejected-attempt PRs are explicitly out of scope** and still require a
human on every one. PR #63 is why: it was a genuine gate misfire (see
"uncited_statistic statute-name exemption"), and auto-recording its
quarantine would have removed the override that case needed.

**What is NOT proven yet, stated plainly:** no end-to-end exercise. The unit
tests (12 in `checkAllSilent.test.mjs`) and static workflow guards (7 in
`generateArticleWorkflow.test.mjs`) pass, but a silent run actually merging
itself, and `publish-on-merge.yml` actually firing off that bot merge, are
only ever proven by a real run. **Acceptance check: the first
perfectly-silent run after this lands gets a full human read of the
published article and a confirmation that `version.json` moved.** Branch
protection on `main` blocking the bot actor from merging is the one
foreseeable first-run failure, and it fails safe — the PR is left open for a
human, exactly as before.

## How this fits with the existing pipeline

Nothing about `/blog/`, the placeholder, routing, or the sitemap changed as
part of this build. `BlogIndexPage.jsx`, `BlogPostPage.jsx`, and
`tools/seo-prerender.js` already exist and already read
`src/data/blog-articles.json` — this pipeline produces articles in the exact
same schema so they work unchanged whenever the blog is relaunched. Until
then, generated articles sit in the repo (as JSON files, and later merged
into `blog-articles.json` at build time) but nothing renders them, because
`/blog/` still routes to the static placeholder.

## Running locally

```
export ANTHROPIC_API_KEY=sk-ant-...
node tools/blog-generator/generate.mjs
```

This picks the next available topic from `topics.json` (see "How topic
availability is decided" below), generates a draft, self-reviews it, runs
both compliance gates, and either:

- writes `src/data/generated-articles/<slug>.json` (exit 0), or
- writes nothing to that path, writes a rejected-attempt marker instead
  (see "A gate trip is not silent" below), prints every finding from
  whichever gate(s) tripped, and **exits non-zero** (a tripped article is a
  prompt problem to fix, not noise — never retried silently).

Requires `GITHUB_REPOSITORY=owner/repo` in the environment (already set
automatically inside GitHub Actions) — topic selection needs it to check
open generator PR branches; the script refuses to guess rather than skip
that check.

A full report of the run (topic, gate results, findings) is written to
`tools/blog-generator/.last-run-report.json` (gitignored, ephemeral).

## How topic availability is decided

`topics.json` carries no status field. Earlier it did (`status: "pending"`
/ `"generated"`), and that was the root cause of a real collision: the
status flip only ever happened on the generator's own PR branch, so `main`
never learned a topic had been consumed. The generator would regenerate
the same topic indefinitely until that PR merged, and every unmerged run
wrote to the same output path — a guaranteed collision, not a fluke (this
is exactly what happened to articles 1 and 2 of this pipeline's real
rollout).

Instead, `tools/blog-generator/topicAvailability.mjs` derives availability
fresh, every run, from ground truth.

### MODEL A — the three active holds (Phase 3, current)

```
eligible(topic, now) =
      NOT consumed by a real generated article
  AND NOT held by an open generator PR
  AND ( no quarantine record
        OR now >= next_eligible_retry_at )
```

1. **Consumed** — a real article file on `main` under
   `src/data/generated-articles/` (`getConsumedTopics`, read via
   `sourceTopic`). Permanent: an article that exists was generated.
2. **Open generator PR** — a real draft *or* a rejected-attempt marker on
   any **open** branch (`gh pr list` + targeted `git fetch`/`ls-tree`/
   `show` per branch — never a full clone). Held while pending; closing
   the PR unmerged releases it.
3. **Active quarantine record** in `tools/blog-generator/topic-quarantine.json`
   — blocks while `now < next_eligible_retry_at`, and expires on the
   canonical retry policy below.

**Merged `.rejected/` markers are AUDIT / HISTORY ONLY.** They record that
a rejection happened. They do **not** block a topic by themselves. This is
the Phase 3 reversal: before it, a merged marker was a *permanent* hold
with no way out except a reviewed `git rm`, which meant a rejected topic
could never come back on its own. Now the quarantine record is the hold,
and it expires.

**A merged marker with no matching quarantine record FAILS CLOSED.** That
combination is ambiguous — either a migration is half-done or state was
hand-edited — and the honest answer is "I cannot tell whether this topic is
held," so the run stops rather than silently releasing it
(`assertMergedMarkersAreQuarantined`).

### The retry policy — frozen

| Rejection | Quarantine |
|---:|---|
| 1st | 7 days |
| 2nd | 14 days |
| 3rd | 30 days |
| 4th and every later one | 60 days (permanent cap) |

Implemented once, in `retryBackoff.mjs`'s `intervalForRejectionCount`, and
injected at the call site — never re-derived locally. **The boundary is
inclusive on the eligible side:** at exactly `now === next_eligible_retry_at`
the topic is eligible again.

`now` is read **once** per run at the impure edge (`generate.mjs`) and
injected into pure selection. Nothing in the selection path reads a clock,
which is what keeps the tests deterministic across timezones.

### Fail-closed, every way state can be wrong

Any failure gathering ground truth — the `gh` CLI, `git fetch`,
`git ls-tree`, `git show`, a JSON parse — throws immediately, before any
model call, rather than treating "couldn't check" as "nothing attempted."
Quarantine state adds these, all of which stop the run before generation:

- **the file is missing** — `topic-quarantine.json` is *tracked* state, so
  its absence is a broken checkout, never an implicit "nothing is
  quarantined". Treating it as `[]` would release every quarantined topic
  at once;
- **malformed JSON**, or any invalid record: bad `status`, non-UTC or
  unparseable timestamps, `rejection_count <= 0`, empty `rejection_reason`,
  `next_eligible_retry_at` earlier than `last_rejected_at`;
- **a duplicate exact topic**, or a **case-only collision** between two
  topics;
- **a topic not present in `topics.json`** (exact-string identity);
- **`last_rejected_at` in the future** relative to this run's `now` —
  validated at the impure edge, deliberately *not* by putting a clock
  inside the pure layer.

**The join key is `sourceTopic`, not slug.** Every generated article and
rejected marker carries the *exact* `topics.json` "topic" string it came
from. This is deliberately **exact-string, case-sensitive matching** — if
you edit a topic's wording in `topics.json`, it becomes newly-eligible for
regeneration. That's intentional, not a bug: it gives you a cheap way to
retry a topic that keeps producing bad drafts (rewrite the prompt angle in
`topics.json`) without needing a special "force retry" flag. But it also
means a trivial whitespace/punctuation edit silently un-blocks a topic —
if that's not what you meant, don't touch the wording of a topic you want
to stay attempted.

**2026-07-27:** PR #10 ("How Property Taxes Work for Temecula Valley Homebuyers," the pipeline's earliest draft) closed unmerged and retired rather than retrofitted — it predates citations, the citation-padding rule, and every scanner/host-policy fix from the article-3 bait run, and regenerating from scratch under the current prompt is cheaper than editing it up to current standards; topic confirmed available again via dry run.

## A gate trip is not silent — the rejected-attempt PR

A discarded run used to leave **no trace anywhere ground-truth-visible**.
That meant a topic that fails the gates every single time became a silent,
permanent head-of-line block, with nothing anywhere recording why. This
pipeline lived through exactly that during its own rollout.

On a trip, `generate.mjs` writes a marker file to
`src/data/generated-articles/.rejected/<slugified-topic>.json` containing
**exactly four fields**: `sourceTopic`, `rejectedAt`, `layer1`, `layer2`
(the gate findings — quoted evidence snippets, the same level of quoting
already used in every PR report). **Never** the discarded draft's title,
slug, or `content_html` — a rejected-attempt PR carries evidence for why
the draft was discarded, never the draft itself.

The workflow opens a PR for that marker the same way it opens a PR for a
real article, on a distinctly-named branch
(`blog-generator/rejected-<run id>`, so a human closing this PR and
rerunning always gets a fresh branch name — no collision even on repeated
rejections of the same topic).

**The unified rule**, stated explicitly rather than left as emergent
behavior:

- An **open** generator PR (real-article or rejected-attempt) means the
  topic is spoken for — `getOpenPrAttemptedTopics()` sees it, no new run
  will pick it.
- **Closing that PR unmerged releases the topic** — the next run is free
  to try it again.
- **Merging a real-article PR permanently consumes the topic** —
  `getConsumedTopics()` reads `src/data/generated-articles/` on `main`, and
  an article that exists was generated.
- **Merging a rejected PR records the rejection — it does NOT permanently
  block the topic.** The `.rejected/` marker becomes audit history and the
  quarantine transition that travelled in the same PR becomes the hold,
  expiring on the canonical 7/14/30/60 policy. This is the **Phase 3
  reversal** of the retired decision, which treated a merged marker as a
  permanent record recoverable only by a reviewed `git rm`. That made a
  rejected topic unrecoverable in practice; under Model A it comes back on
  its own.
- **A merged marker with no matching valid quarantine record FAILS
  CLOSED** — that combination is ambiguous (half-finished migration, or
  hand-edited state), so selection stops rather than guessing whether the
  topic is held.
- **A merged marker whose quarantine has EXPIRED does not block at all** —
  the marker alone carries no hold.

### The rejected-attempt PR is a DECISION (Phase 3 contract)

A rejected run opens a PR titled
**`⛔ REJECTED — merge to record quarantine, close to override`**, carrying
the audit marker *and* the quarantine transition together.

| Action | Meaning | What persists |
|---|---|---|
| **MERGE** | "I accept this rejection as valid." | the `.rejected/` marker (audit history) **and** the quarantine transition |
| **CLOSE UNMERGED** | "I override / forgive this rejection." | **nothing** — the topic returns to the queue immediately, subject to any other hold |

**Both are valid, and merging is the normal action.** This is a deliberate
reversal of the retired contract, which titled the same PR "DO NOT MERGE —
close to release topic back to queue" and treated a merge as an operator
mistake that blocked the topic forever. Under Model A a merge is simply how
a rejection gets recorded, and the quarantine it writes expires on its own.

While that PR is **open**, the topic is held unconditionally by the open-PR
rule, so there is no window in which it is neither held nor decided — the
handoff from "open PR hold" to "quarantine hold" (merge) or "released"
(close) is atomic.

**Merging late does not move the retry date.** The transition is computed
from the *rejection event time*, not merge time. If a rejected PR sits open
past its own `next_eligible_retry_at`, merging it records the historical
transition exactly as proposed and the topic may be immediately
retry-eligible. The open PR was itself the hold while it was pending; we
preserve real event time rather than fabricating a new rejection.

**There is no routine `git rm` release under Model A.** Deleting a marker
file does not release a topic any more — the marker is history, not a hold.
The only thing that releases a quarantined topic is time, or a reviewed
edit to `topic-quarantine.json`.

### Repeat rejections

A re-rejected topic updates the **same** quarantine row rather than adding
a second one: `rejection_count` N→N+1, `rejection_reason` and
`last_rejected_at` replaced with the current run's, `next_eligible_retry_at`
recomputed from the frozen policy. If the operator closes that PR unmerged,
none of it lands and the prior state on `main` is left byte-identical — the
transition is never partially persisted.

### The single runtime writer

Exactly one code path writes `topic-quarantine.json` at runtime:
`handleTrippedGate()` in `generate.mjs`, running inside
`generate-article.yml`'s unkeyed
`concurrency: { group: generate-article, cancel-in-progress: false }`
group. That group serializes every generator run repo-wide, so two
rejections cannot race. The transition is delivered for review in the same
rejected PR as the evidence, and if `main` moved meanwhile it surfaces as an
ordinary merge conflict rather than a silent overwrite.

There is deliberately **no** quarantine writer in publish-on-merge, on PR
close, in the weekly retro, in the watchdog, or anywhere writing straight to
`main`. `generateArticleWorkflow.test.mjs` asserts that no other workflow
even mentions the file.

The one-time 3-record migration seed committed at the Phase 3 cutover is
**not** a runtime write — it is a normal commit, and is not governed by the
single-writer rule.

### The Phase 3 migration seed, and what it grandfathers

Three records were seeded at cutover, each derived from a real
`.rejected/` marker's own `rejectedAt` timestamp — no timestamp was
invented:

| Topic | Evidence | `last_rejected_at` | Retry at |
|---|---|---|---|
| Understanding Mello-Roos Taxes in Temecula Valley Communities | merged marker on `main` (commit `6966615`) | `2026-08-25T14:38:39.617Z` | `2026-09-01T14:38:39.617Z` |
| How Riverside County Property Tax Assessment Appeals Work | PR #54's marker | `2026-09-17T17:40:35.007Z` | `2026-09-24T17:40:35.007Z` |
| Understanding California's Fair Employment and Housing Act for Buyers and Sellers | PR #55's marker | `2026-09-19T16:34:48.534Z` | `2026-09-26T16:34:48.534Z` |

**Mello-Roos's retry date is already in the past, deliberately.** It was
not extended to "look" quarantined — that would fabricate a rejection time.
It is retry-eligible, which is Model A working as intended: a rejected
topic comes back.

**PRs #54 and #55 are grandfathered, and both are still OPEN.** They were
created under the retired contract, and their rejection events are already
represented by the seed above — so they must **not** be merged under the
new contract, which would double-record them.

They stay open through implementation, audit, commit, deployment, and
production verification. Only after that:

1. close **#54 unmerged**, then verify its topic is still held by its
   seeded quarantine record (or explicitly retry-eligible if that record
   has since expired);
2. then close **#55 unmerged**, and verify the same way.

Their branches remain as historical evidence either way.

**PR #47 is deliberately unseeded.** It was an ordinary article draft PR
closed unmerged, not a rejected-attempt PR; it produced no marker and
therefore no `rejectedAt` event. Synthesizing a rejection timestamp from its
close time would be inventing evidence. Its topic is simply eligible again.

### Rollback warning — a plain revert is not behavior-neutral

Once Phase 3 has processed **new legitimately merged rejection PRs**,
reverting the code re-imposes the old semantics, and every marker merged
since the cutover becomes a *permanent* hold again — including topics whose
quarantine had already expired, and possibly ones already regenerated.

Before rolling back:

1. **Inventory** markers added since the Phase 3 commit:
   `git log <phase-3-sha>..origin/main --diff-filter=A --name-only -- src/data/generated-articles/.rejected/`
2. **Classify** each topic: (A) still quarantined, (B) quarantine expired
   but not regenerated, (C) already regenerated into a real article.
   Class C is harmless; class B is the one whose behavior changes.
3. **Revert the code**, keeping `topic-quarantine.json` as-is — do not
   revert the data.
4. For class B only, decide per topic whether to accept the re-hold or to
   remove that one marker in a reviewed PR. **Never bulk-delete markers.**
   Under reverted pre-Phase-3 semantics a `git rm` is temporarily the
   correct release mechanism again.
5. Reopen #54/#55 if they were closed — their branches persist.

Nothing in that procedure deletes rejection history: markers, quarantine
records (`rejection_count`, `rejection_reason`, both timestamps) and PR
history all survive.

To pull a generated article into the normal build output for local preview:

```
node tools/fetch-blog-data.js   # or BLOG_COMPLIANCE_FIXTURE=true node tools/fetch-blog-data.js
```

Generated articles are only merged in if `published: true` — the generator
always writes `published: false` by default, so simply running the pipeline
never makes anything appear in a build. See "Publishing" below.

## Why seven layers — the incident behind each

This is now a seven-layer pipeline: prompt rules → self-review pass →
Layer 1 regex → Layer 2 independent LLM checklist → Layer 3 citation URL
resolution → schema validation → human PR read. A future reader looking at
that list has every right to ask whether it's over-engineered. It isn't —
every layer below exists because something real got past the layer before
it, this weekend, not as a hypothetical. Recorded here while the reasons
are still known, not left to live only in a chat transcript.

1. **Prompt rules (`prompt.md`)** — the reason this pipeline exists at
   all: BabyLoveGrowth's upstream content generation produced fabricated
   tenure and exclusivity claims, confirmed false even after BabyLoveGrowth
   shipped its own fix (a post-fix article still carried both "has spent
   over a decade" and "the only Russian and Ukrainian-speaking agent").
   The rules are stated explicitly rather than assumed, because leaving
   the compliance bar implicit was exactly BabyLoveGrowth's failure mode.

2. **Self-review pass** — a second call to the *same* writer model,
   reviewing its own draft. Catches real, ordinary mistakes (articles 1
   and 2 each found and fixed one violation in this pass). **Proven not
   sufficient alone**, not just assumed insufficient: workflow run
   `30200350767` (2026-07-26) logged `[generate] self-review: draft was
   already clean per the model` — the writer was confident there was
   nothing wrong — and Layer 2 tripped it anyway, on an uncited statistic
   self-review had no reason to flag as *its own* mistake: "buyers have a
   defined inspection contingency period — often around 17 days, though
   the exact number can be negotiated." That exact hedge shape (a number
   gestured at, never sourced) is what prompt.md rule 4's omit-or-cite
   rewrite exists to close. A model reviewing its own work will not
   reliably catch its own blind spots; that's what "independent" in Layer
   2 is for.

   **This is a pattern, not a one-off** — worth stating explicitly, because
   the pattern is the actual finding here, not the single instance. Article
   2's independently-verified vague language ("most homeowners in Riverside
   County pay somewhat more than a flat 1%") is the *same shape* as run
   `30200350767`'s "often around 17 days, though the exact number can be
   negotiated": a specific number gestured at, then hedged into vagueness
   instead of either cited or omitted. That shape was already visible in
   the run record before either article surfaced it independently. Rule 4
   is aimed at something real and recurring in how this model hedges when
   it has no source, not at a single incident that happened to get noticed.

3. **Layer 1 — regex scanner** (`tools/blog-compliance/`, frozen pattern
   set at commit `30d8154`, citations JSON widened in as of 2026-07-26).
   Justified twice over: originally, the 2026-07-26 BabyLoveGrowth audit
   found "over a decade of local market knowledge" was the single
   dominant fabricated claim across an entire 25-article corpus, and the
   pattern set *missed it* (no digit, no "of experience" suffix) until
   manually widened after a human read caught it — proof that lexical
   matching alone drifts into whatever the patterns don't happen to
   cover. Widened again to scan the citations array because a competitor
   URL could otherwise enter through a citation with no disparagement
   language nearby and never reach the scanner at all — and the first
   implementation of that widening (`JSON.stringify()`) would have
   silently defeated it entirely (zero-whitespace JSON collapses into one
   unsplittable token for the proximity checks), caught before it shipped
   by inspecting the actual output, not assumed correct.

4. **Layer 2 — independent LLM claim review** (different model from the
   writer: `claude-haiku-4-5-20251001` vs. `claude-sonnet-5`). Justified
   by run `30200350767` above — it is the layer that actually caught what
   self-review missed. The `legal_duty_overstated` check specifically:
   article 2's independently-verified claim ("California law requires
   sellers to disclose known Mello-Roos assessments") was confirmed
   stronger than what the actual cited statute (Civil Code §1102.6b) says
   ("must make a good-faith effort to obtain and deliver") — a real,
   human-caught overstatement no regex could ever adjudicate, which is
   why it's its own checklist category rather than a tightening of
   `uncited_statistic`.

5. **Layer 3 — citation URL resolution, tiered host policy** (added
   2026-07-26). The citation requirement itself creates a risk none of
   the earlier layers had to guard against: a model with no real source
   for a claim can produce a plausible-looking URL instead of omitting
   the claim, and a fabricated citation is worse than the hedged
   vagueness it replaces. The host-policy tiering specifically is
   justified by a real demonstrated gap, not a hypothetical one: this
   file's own sample citation fixture cited `law.justia.com` — a
   republisher, an aggregator by rule 6's own definition — labeled
   `sourceType: "statute"`, with nothing checking that pairing. That
   mislabeled-mirror fixture is what `CITATION_HOST_POLICY`'s paired
   host↔sourceType check exists to catch.

6. **Schema validation** — per-entry citation shape, the paired
   host↔sourceType check (same mislabeled-mirror justification as Layer
   3), and a marker↔array consistency cross-check between `content_html`'s
   `data-cite` markers and the `citations` array. The consistency check
   runs at **two** checkpoints (generation time and again at build time)
   because a human hand-editing `content_html` during PR review — the
   pipeline's own stated "review-and-EDIT, not rubber-stamp" workflow —
   can delete a marker after generation-time validation already passed.
   Not theoretical: the first implementation of the build-time checkpoint
   (`renderArticleFootnotes()`) had exactly this hole — it early-returned
   on an empty `citations` array *before* checking for an orphaned marker
   in `content_html`, which is precisely the inconsistency that checkpoint
   exists to catch — caught by its own test suite before it ever shipped.

7. **Human PR read** — the floor under all six layers above, not a step
   retired once the gates look reliable. The single most decisive finding
   of this whole project: the 2026-07-26 BabyLoveGrowth audit found a real
   fabricated claim survived in 25 of 25 articles in a corpus until a
   human read caught the pattern the automated scanner had missed
   entirely. No combination of automated gates has been proven sufficient
   on its own — see "Acceptance discipline for the rollout itself" below.

**Two more incidents worth recording here even though they're not one of
the seven content-compliance layers above** — pipeline-*reliability* bugs
from the same 2026-07-26 session, same discipline, different failure
class:

- **The implicit `success()` bug.** The rejected-attempt PR step's `if:`
  condition had no `success()`/`always()`/`failure()`/`cancelled()` in it.
  GitHub Actions applies an implicit `success()` to any custom `if:`
  lacking one of those functions — and `has_rejected_marker` only ever
  becomes true when the *previous* step already failed, so without
  `always()` this step would have been silently skipped on every real
  gate trip, in real CI, forever. The rejected-attempt PR mechanism —
  the reason a discarded run leaves ground-truth evidence instead of
  silently blocking a topic forever — would never have actually fired.
  Found by re-deriving GitHub Actions' own `if:` semantics from first
  principles while answering an unrelated question ("what if this step
  fails"), not by a failing test.
- **The `getKnownSlugs()` key bug.** Read `baseline.articles` when the
  file's real key is `results` — silently returned 3 of 28 known slugs in
  any clean environment, including every real GitHub Actions run this
  pipeline had ever made, for as long as the file existed. Masked for
  hours on the dev machine by a separate, gitignored local fixture whose
  own fallback path happened to use the correct key. The exact shape of
  bug this whole session's testing discipline (isolated temp
  directories, never real/gitignored local state) exists to prevent from
  hiding again.

## The two-layer gate

**Layer 1** — the existing regex compliance scanner
(`tools/blog-compliance/`, frozen pattern set at commit `30d8154`), same
enforce semantics as the BabyLoveGrowth path.

**Layer 2** — an independent LLM claim review, using a **different model**
from the writer (writer: `claude-sonnet-5`; reviewer:
`claude-haiku-4-5-20251001`) with its own separate prompt, asking a
structured checklist over the finished article: any tenure claim in any
phrasing, any uniqueness/superlative claim, any invented review/rating/
client-count, any uncited statistic, any competitor mention, any contact
detail that doesn't match the fixed reference (DRE 02034120, Allison James
Estates & Homes, 619-277-2766, askgeorgek@gmail.com). Structured output via
forced tool-use, not prose parsing.

**Why both:** the regex scanner is tuned on BabyLoveGrowth's specific
output, and during the 2026-07-26 audit it missed the single dominant claim
across an entire 25-article corpus ("over a decade of local market
knowledge" — no digit, no "of experience" suffix) until the patterns were
manually widened after a human read caught it. If a pattern-only gate were
the only check on a *new* generator, it would drift into whatever the
patterns don't happen to cover. A model reviewing for *meaning*, that didn't
write the article and doesn't share its blind spots, is a real
second check rather than a self-assessment.

On a trip from **either** layer: the article is discarded, not retried, not
rewritten automatically. Every finding (matched sentence for layer 1,
evidence field for layer 2) is logged into a rejected-attempt marker (see
"A gate trip is not silent" above) so a human can look at *why* — usually a
prompt problem — before trying again.

**A mocked layer-2 test proves plumbing, not judgment.** `gate.test.mjs`
confirms the wiring is correct — layer 2 can trip independently of layer 1,
the trip propagates to a non-zero exit, findings get logged with quoted
evidence — using a sentence ("a seasoned veteran of the local market who has
guided countless families through their first purchase") verified clean
against the *real* layer-1 scanner specifically so the test isolates layer
2. But the checklist response in that test is still a canned mock; it
proves the code correctly acts on whatever layer 2 says, not that layer 2's
actual judgment on a live call is any good at catching subtle claims. That's
only proven by the first three real runs against a live model — see
"Acceptance discipline for the rollout itself" below, which is the actual
check on layer 2's real value, not the unit test.

## Citation host policy

`prompt.md` rule 6 restricts citations to a closed, exact host list —
`schema.js`'s `CITATION_HOST_POLICY` enforces the same list at generation
time, paired with `sourceType` (a `county-assessor` citation must point at
`rivcoacr.org`/`rivco.gov`, not at a tier-2 host that doesn't publish
assessor records — the gate rejects that mismatch even though the host
itself is allowlisted).

- **Tier 1** (source of record, preferred): `leginfo.legislature.ca.gov`,
  `courts.ca.gov`, `rivcoacr.org`, `countytreasurer.org`, `rivco.gov`.
- **Tier 2** (permitted faithful republishers, used only when tier 1
  doesn't have the specific page): `law.justia.com`, `law.cornell.edu`.

**Prefer tier 1.** Tier-2 hosts are the ones observed 403-blocking
automated GET requests (see "Layer 3" and `citation-host-log.json`) —
citing tier 1 when it has the page reduces both the false-inconclusive
rate on Layer 3 and the amount of manual verification a reviewer has to
do clicking through a mirror instead of the source of record.

## Publishing (merge ≠ publish)

Generated articles default to `published: false`. Merging the PR to `main`
does **not** put the article live by itself — flipping `"published": false`
to `"published": true"` is a second, separate gate, done via
`setPublished.mjs` (extracted 2026-08-03). As of 2026-08-31 this flip
happens exactly one way, for every article regardless of `allSilent`:
`publish-on-merge.yml` runs it automatically the moment a human merges
the PR — see "How this actually works today" above and "Publish-on-merge"
below for the full mechanism. (2026-08-03 through 2026-08-31, a
perfectly-silent run could instead trigger this flip via a since-retired
auto-merge/auto-publish path inside `generate-article.yml` itself, before
a human ever saw the PR — see "Automated publishing," now superseded.)

`setPublished.mjs --slug=<slug> --value=false` is also the exact rollback
command for the weekly retrospective audit's compensating control (see
"Weekly retrospective, real" below) — the same script, opposite direction.

At build time, `tools/fetch-blog-data.js` merges eligible (`published:
true`) generated articles with whatever BabyLoveGrowth contributes, handling
slug collisions explicitly: if a generated article's slug collides with a
BabyLoveGrowth article, BabyLoveGrowth wins and the generated one is
dropped with a loud console warning (never silently). This should be rare —
slug uniqueness is checked against BabyLoveGrowth's known 28 articles at
generation time — but isn't impossible if a new BabyLoveGrowth article
appears later.

## The GitHub Actions workflow

`.github/workflows/generate-article.yml` — `workflow_dispatch` plus a
schedule as of 2026-08-03 (see "Automated publishing" above), with a
`concurrency` group (`generate-article`, `cancel-in-progress: false`) so a
second trigger queues behind an in-flight run instead of racing it — two
runs starting close together could otherwise both read the same
not-yet-attempted topic before either's PR exists to make it unavailable
to the other. On a run: generate → both gates → exactly one of two PRs
opens, mutually exclusive by construction:

- **A real article was produced** → PR via `peter-evans/create-pull-request`
  with the full gate report (both layers, every finding — outcome
  `generated`) in the body, branch `blog-generator/auto-<run id>`.
- **A gate tripped** → PR for the rejected-attempt marker only (see "A gate
  trip is not silent" above), branch `blog-generator/rejected-<run id>`.
  The report body omits the article's title/slug for any outcome other
  than `generated`.

Either way the job itself still fails (red) on a trip — the rejected-PR
path is additive ground-truth evidence, not a replacement for the visible
failure signal. There is no silent partial-success state.

Required repo setup before the first run:

1. `ANTHROPIC_API_KEY` secret (see the exact command in the build report).
2. The workflow's `permissions:` block already requests `contents: write`
   and `pull-requests: write` — the default `GITHUB_TOKEN` cannot open PRs
   without this declared explicitly.
3. The workflow references two PR labels, `blog-draft` and
   `needs-human-review`. If they don't already exist in the repo, either
   create them first or remove the `labels:` block from the workflow — an
   unknown label can fail the PR-creation step on some action versions.
4. If branch protection on `main` requires status checks or blocks the
   `github-actions[bot]` actor from opening PRs, that will need to change —
   this cannot be verified without a real run (see the build report's
   "cannot verify without pushing" list). (2026-08-03 through 2026-08-31,
   this also applied to `github-actions[bot]` *merging* — the since-
   retired auto-merge step ran `gh pr merge` as that actor/token. As of
   2026-08-31 nothing in this repo merges a generator PR except a human,
   so branch protection on merging is no longer this workflow's concern at
   all — moot, not just historical.)

## On ever enabling cron

**Superseded 2026-08-03 — see "Automated publishing" below.** This section
is kept as the historical record of the original weekly-cron decision; the
cadence, topic count, and queue-exhausted status described below are all
stale as of the newer decision. Left in place rather than deleted, same
reasoning as every other decision record in this file: the reasoning stays
readable even after the decision it describes is superseded.

**Enabled 2026-08-01 (superseded 2026-08-03).** The three conditions this
section used to gate on, checked against the actual state at the time:

(a) **topics.json has meaningfully more than 20 entries so it doesn't dry
up in weeks** — **not clearly met.** `topics.json` has 21 entries, not
"meaningfully more than 20." 6 are attempted (5 published articles +
article 6, escrow guide, merged and published 2026-08-01), leaving **15**
available. At one generation per week, that's roughly 15 weeks (~3.5
months) of runway before the queue is dry — comfortably past "weeks," but
not the wide margin the original condition envisioned. Recorded here as a
known, accepted gap, not a met condition — see "What happens when the
queue runs dry" below for why this matters more than it would on a pipeline
that fails loudly when it has nothing to do.

(b) **enough manual runs have gone through without a gate trip that the
false-negative rate feels genuinely low** — met. Six real articles
generated, zero gate trips across any of them (all six: Layer 1 clean,
Layer 2 clean, Layer 3 clean or no-citations-needed). The article-3 bait
run separately stress-tested the gates against deliberately-provoked
exclusivity/tenure language (see "Layer 1's real-world hit rate" above) —
Layer 2 caught what Layer 1 missed, 4-for-4.

(c) **Stan/the site owner has explicitly signed off** — met, 2026-08-01,
explicit instruction to enable the schedule.

**What did not change:** the publish gate. Cron changes generation cadence
only. Every PR the schedule opens — real article or rejected-attempt
marker — still requires the exact same full supervised read (or, for a
rejected attempt, a human decision on whether to close it and release the
topic) before anything merges. A PR that fails its read does not merge,
cron or no cron. See "Owner-delegated reads" below for who's authorized to
perform that read when it isn't Stan directly.

### What happens when the queue runs dry — verified, not assumed

`generate.mjs`'s "no available topics" path (the branch taken when
`pickNextAvailableTopic()` returns nothing) does **not** fail the run.
Verified by reading the code and by an isolated empirical run of the real
`main()` export against a fixture with zero available topics (2026-08-01):
it logs `[generate] no available topics ... Nothing to do.` and returns
with `process.exitCode` left `undefined` — a **green**, successful job.
No report file, no rejected marker, no PR of either kind. Contrast with
every other early-return in `main()` (missing API key, missing
`GITHUB_REPOSITORY`, a gate trip) — all of those explicitly set
`process.exitCode = 1`. The topics-exhausted path is the one early exit
that doesn't, and nothing in `.github/workflows/generate-article.yml`
checks for "job succeeded but opened no PR of either kind" as its own
signal either.

**Fixed 2026-08-03** (the day after this was written) — `generate.mjs`'s
"no available topics" branch now sets `process.exitCode = 1` and emits a
`::error::` GitHub Actions annotation (same mechanism `checkRejectedMarker.
mjs` already used via `::warning::`), so it surfaces as a distinct red run
with a visible annotation, not a silent green no-op. Verified empirically
against the same isolated fixture that exposed the gap: `process.exitCode`
went from `undefined` to `1` on an otherwise-identical run. Deliberately
does NOT write a rejected-attempt marker or open a PR — there's no
discarded draft to record, this is an operational signal (topics.json
needs more entries), not a content event. See `autoPublishGate.mjs`'s
sibling `checkAllSilent.mjs` for the same "read the structured report,
don't parse logs" discipline applied to this era's harder problem
(auto-publish eligibility). The queue-exhausted red run is now this
pipeline's backstop against silently running dry — not the plan for
managing the topic queue, which is restocking `topics.json` proactively
(see "Automated publishing" below for the current runway numbers).

## Automated publishing (owner decision, 2026-08-03) — SUPERSEDED 2026-08-31

**The auto-merge/auto-publish MECHANISM described in §2/§3 below is
RETIRED, not disabled behind a flag — deleted from generate-article.yml
entirely (owner ruling, 2026-08-31, manual-publish formalization). See
"How this actually works today" at the top of this file for current
behavior.** Kept below for its decision history and because §1 (cadence)
and §5/§6 (topic and `_headers` runway) remain accurate independent of the
retired mechanism. The finding that forced the retirement: a review found
**zero silent publishes in this project's entire history** under this
path — every article that ever went live was human-merged, and
`allSilent` was effectively unreachable in practice (self-review's
phantom internal-link-stripping corrections, root-fixed the same day,
meant a genuinely clean draft almost always still carried at least one
"correction" before it ever reached this section's §2 conditions — see
"Self-review no longer validates internal links" below). `checkAllSilent
.mjs`, referenced in §3 below, no longer exists (deleted — its only
caller was the retired workflow step); `report.allSilent` is still
computed exactly as §3 describes, now feeding an informational PR-body
line instead of a workflow decision.

**Supersedes the 2026-08-01 weekly-cron decision above.** Owner (Stan)
instruction, explicit, this date. Nothing here weakens the gates
themselves — every check that existed before this decision still runs,
still means the same thing, and still holds a PR for a human on any
finding. What changed, 2026-08-03 through 2026-08-31: a run with **zero**
findings of any kind merged and published itself, with a standing weekly
retrospective audit as the compensating control for removing the pre-
merge human read on that one path. As of 2026-08-31, every run — silent
or not — holds for a human Merge; the retrospective audit's job continues
unchanged as the standing content-quality audit for everything published,
just no longer described as compensating for a gap that no longer exists.

### 1. Cadence

Every other day (`workflow_dispatch` kept alongside). `*/2` in the
day-of-month field means "every odd day of the month" — accepted, known
quirk: a 31-day month fires on day 31 and day 1 of the next month on
consecutive calendar days, since cron has no month-boundary-surviving
"every N days" concept. Considered and rejected `0 14 * * 1,3,5`
(Mon/Wed/Fri): cleaner and drift-free, but it changes the cadence to 3
fixed weekdays with an irregular 3-day Fri→Mon gap, which reads as a
different schedule shape rather than "every other day." `*/2` stays truer
to what was actually asked for; the quirk's worst case (one extra
generation attempt around 31-day month boundaries, ~7×/year, costing at
most one topic) is immaterial at this pipeline's volume.

**Time-of-day moved off :00, 2026-08-31 (owner instruction).** Originally
`0 14 */2 * *` (14:00 UTC exactly). Three documented incidents on this
exact cron, all at the hour boundary: Aug 27 (run 33126258071, fired
23:26 UTC, 9h26m late), Aug 29 (run 33265677614, fired 17:27 UTC, 3h27m
late), and Aug 31 (no run at all that day — confirmed against every run
created that day via the Actions API; workflow was `active`, no GitHub
status incident; manually dispatched instead, run 33428265910). GitHub
Actions' own documentation names "the start of every hour" as the
highest-risk window for a scheduled workflow to be delayed or dropped
under load — this cron sat exactly there. Now `23 13 */2 * *` — 13:23
UTC / ~6:23 AM Pacific (PDT), same odd-day cadence, same accepted
month-boundary quirk above, ~37 minutes earlier than the old nominal time
(not a deliberate schedule-shape change — just where minute 23 lands).
This does not fix a bug in this pipeline's own code; it avoids a
documented GitHub Actions platform risk this workflow had already been
hit by three times.

### 2. The auto-publish path — exact conditions (RETIRED — historical)

A cron-generated PR (real article, `outcome: 'generated'`) used to
auto-merge and auto-publish **only** when every one of these held — see
`autoPublishGate.mjs`'s `computeAllSilent()` for the actual implementation,
covered by `autoPublishGate.test.mjs`:

- **Layer 1:** zero findings of any kind, **including log-only demoted
  ones** (`exclusivity:only` / `exclusivity:superlative`, demoted for
  generator articles — see "Layer 1's real-world hit rate" above). A
  demoted finding still means the scanner saw something.
- **Layer 1's separate uncited-claim-candidate signal**
  (`findUncitedClaims()`) also zero — a distinct log-only mechanism from
  the demoted findings above, still a signal, not silence.
- **Layer 2:** every boolean in the independent LLM checklist false
  (`layer2.tripped === false` — already exactly that, reused directly).
- **Layer 3:** every citation `RESOLVED`. `failed`/`unsupported` already
  trip Layer 3's own gate; `inconclusive` (`UNREACHABLE_LIKELY_BOT`) does
  **not** trip Layer 3 on its own (a bot-block is inconclusive, not proof
  of a bad citation) but **does** disqualify auto-silent — inconclusive is
  not the same thing as verified. Zero citations is silent (nothing to
  verify is not the same as something unverified).
- **Schema:** clean — guaranteed by construction; a schema-invalid draft
  never reaches `outcome: 'generated'` in the first place.
- **Self-review:** zero violations found, full stop — **narrower than "no
  real corrections beyond formatting" reads on its face, a deliberate,
  disclosed decision, not a silent gap.** `violations_found` is a
  free-text description array with no structured formatting-vs-substantive
  classification. Guessing that distinction with a keyword match would be
  exactly the kind of fragile text-parsing this whole design instruction
  said not to do ("implement the auto-merge as a machine-readable flag...
  don't parse logs" applies just as much to parsing a model's own
  free-text self-description as to parsing a job log). Until the
  self-review tool schema grows an actual structured classification, any
  correction — formatting or not — holds the PR for a human read.

**ANY finding anywhere — even log-only — holds the PR for a supervised
read, exactly as before this decision.** Silence publishes; signal waits
for a human. This is the standing rule, unchanged: *a PR that fails its
read does not merge, cron or no cron* — extended to *a PR with any finding
at all, however minor, does not auto-merge*.

### 3. Mechanism (RETIRED — historical; `checkAllSilent.mjs` no longer exists)

`report.allSilent` is computed once, in `generate.mjs`, on the same report
object the PR body reads (`computeAllSilent()` never re-derived a second
way that could disagree with itself) — this part is UNCHANGED and still
true today, just no longer feeding a workflow decision. What's retired:
`checkAllSilent.mjs` (matching `checkRejectedMarker.mjs`'s exact extracted,
fail-closed, three-state-aware pattern) used to read that report and emit
`all_silent`/`article_slug` to `$GITHUB_OUTPUT` — the workflow's auto-merge
step gated on that flag, never on log text. Deleted 2026-08-31 along with
the auto-merge step, its only caller.

On `all_silent == 'true'`: the workflow first runs `gh pr checks --watch`
on the just-opened PR and only merges if the PR's own required checks
(build-check, Cloudflare Pages preview) pass — a silent article whose
build genuinely breaks does not get merged just because the content gates
were clean. After a successful merge, a separate step fetches main fresh,
runs `setPublished.mjs --slug=<slug> --value=true` and
`headersCacheEntry.mjs --slug=<slug>`, and commits both changes together
as **one** atomic commit (`blog: auto-publish "<slug>" (perfectly silent
run)`) — unlike the human-read path's two separate commits (read, then a
distinct publish-flag flip), there's no separate human judgment call to
represent as two edits here; the auto-merge itself *is* the combined
decision, so recording it as one commit is more honest than manufacturing
a fake split.

**Failure mode, by design:** if `setPublished.mjs` or `headersCacheEntry.
mjs` throws (routinely: missing or malformed shared Option D article-cache
coverage in `_headers` — see "Option D article cache coverage" above) after
the PR has already merged, the step aborts (GitHub Actions' default `-e` for
`run:` blocks) before the commit/push ever happens. The article lands on
`main`, merged, but `published: false` — a safe, visibly-incomplete state
(nothing goes live wrong), not silent: the job is red, requiring a human
to notice and finish the publish step by hand using the same two scripts.

### 4. Compensating control — retrospective audit (role changed 2026-08-31, mechanism unchanged)

2026-08-03 through 2026-08-31, this section's own reasoning: pre-merge
human reads no longer happened on silent runs, so the floor moved from
*before* publish to *after* — a **standing weekly audit** as the
compensating control for that removed step. As of 2026-08-31 every run
holds for a human Merge again, so there's no longer a removed step to
compensate for — but the audit itself didn't stop being valuable, so it
didn't stop: it's now the standing content-quality audit for everything
this pipeline has published, full stop, same mechanism, same standing
commitment, just described accurately instead of as a compensating
control for a gap that no longer exists. See "Weekly retrospective, real"
below for the actual implementation. The full six-category read
(fabricated speech, misattributed quotes, prohibited claims, stats-vs-
citations, identity block, quality/rendering) of everything published
that week, report-only, same verdict scale (CLEAR / NEEDS-FIX / REJECT)
used for every prior audit in this project. Stan can run it manually (his
own stated fallback, Mondays) or it can be delegated the same "owner-
delegated read" way individual article reads already have been (see
"Owner-delegated reads" above) — either way, it is a standing commitment,
not optional follow-up.

**Checklist line item added 2026-08-03** (see "Site-wide fabricated-claims
sweep" below): the weekly retrospective audit also re-checks the
homepage's Google-reviews badge (`src/lib/reviews.js` — `GOOGLE_RATING`,
`GOOGLE_REVIEW_COUNT`) against George's live Google Business listing.
These are real, hardcoded values, not fetched live — accurate the day
they're set, silently stale the day they're not. A hardcoded "5.0 · 17
reviews" badge is exactly the kind of claim this project has spent this
entire sweep removing when it's *not* backed by a real, checkable source;
the difference here is it genuinely is checkable, so the audit is "does
this still match," not "is this real."

**Checklist line item added 2026-08-13:** the same 5.0/17 figure lives in
**two** places now, not one — the site badge above, and the live Google
Ads account callout asset "5.0★ · 17 Google Reviews." Both are hardcoded,
both drift independently, and a mismatch between them (or between either
one and the live listing) is invisible unless both are checked in the
same pass. The weekly retrospective audit must verify **both** the site
badge and the Ads callout against George's live Google Business listing —
checking only `src/lib/reviews.js` and assuming the Ads account matches is
not sufficient.

**Rollback — the one-commit unpublish line**, for an article that fails
retrospectively:

```
node tools/blog-generator/setPublished.mjs --slug=<slug> --value=false
git add src/data/generated-articles/<slug>.json
git commit -m "blog: unpublish <slug> -- failed retrospective audit (<one-line reason>)"
git push origin main
```

Deliberately does **not** touch `public/_headers` — the cache-entry rule
stays (a 404/removed page is a separate, later decision if the article is
permanently retired, not an automatic side effect of unpublishing) and
does **not** delete the `generated-articles/<slug>.json` file — the
content and its full gate/audit history stay in git history either way,
matching this pipeline's existing "never delete, always record" pattern
for rejected-attempt markers.

**Routine-proofing (2026-08-13):** the Aug-13 half-sequence incident (a
scheduled routine merged an article PR at `09a80ca` but skipped the
flip/`_headers`/rebuild remainder, left silently incomplete until a human
noticed by hand) is exactly the failure mode "merge ≠ publish" above warns
about. `tools/blog-generator/publishStatusReport.mjs --slug=<slug>` is the
one-command check for it — given a slug, reports whether all four steps of
the publish sequence actually landed: `published:true`, valid shared
`_headers` article cache coverage, presence in the built
`blog-articles.json`, and (best-effort,
network) that the article serves live. Exits non-zero on anything
incomplete. Read-only — never writes, safe to run repeatedly or from a
routine as a post-merge sanity check. `--skip-live` skips the network
check (CI/sandboxed runs without outbound access) and reports local-only
completeness.

### 5. Topic runway

Restocked `topics.json` from 20 to **40** entries, 2026-08-03, same rules
as the original 20 (no competitor topics, no exclusivity/tenure bait),
biased toward citable statute/county-fact subjects over market-practice
ones per instruction (new topics: PCOR, documentary transfer tax, natural
hazard disclosure, agency relationship disclosure, Prop 19 base-year
transfers, the homeowners' property tax exemption, title insurance,
TDS exemptions, property tax appeals, Fair Housing Act, recorded closing
documents, grant vs. quitclaim deeds, the Real Estate Recovery Fund,
Davis-Stirling HOA board elections, HOA reserve studies, seller disclosure
timelines, 1031 exchanges, the supplemental property tax bill, and the
Right to Repair Act).

6 topics attempted (5 published articles + escrow guide), **34 available**.
At this cadence (~15 successful generations/month, extrapolating from 6/6
clean so far), that's roughly **68 days (~2.3 months)** of runway. The
queue-exhausted red run (fixed 2026-08-03, above) is the backstop if this
estimate is wrong, not the plan — restock before it fires.

### 6. `_headers` automation — superseded by Option D (Batch F)

**SUPERSEDED. The runway problem described below no longer exists**, because
publication no longer adds rules at all. Kept as the decision record that led
to Option D.

Until Batch F, `headersCacheEntry.mjs` generated and INSERTED a per-route
cache-entry pair from a slug on every publish — the automation that replaced
a manual step, but that also spent two rules of a hard 100-rule budget per
article. The runway analysis below is what made that untenable, and Option D
is the resolution: two shared placeholder rules, a fixed 12-rule file, and no
per-article insertion path left in the codebase.

**Historical analysis, as written at the time:**

**Verified against the real file, 2026-08-03: 72 of 100 rules used.**
Each new article costs 2 rules, so **14 more articles fit** before the
cap. At this cadence's ~15 successful generations/month, that's roughly
**28 days (~1 month) of runway — the constraint that actually binds
first**, well before the 68-day topic runway above. **Flagging this
plainly rather than letting the topic-runway number read as the whole
picture:** within about a month, `insertCacheEntry()` will start throwing
on every silent run, which (per the failure mode in §3) leaves each
article merged-but-unpublished until a human intervenes — not a broken
build, but a real, foreseeable interruption to the auto-publish path if
nothing changes first.

**Available headroom, not exercised here:** 50 of the current 72 rules
(69%) are the "Dead BabyLoveGrowth blog articles" `noindex` block (25
retired slugs × 2 forms), added 2026-07-24 for pages that were already
fully deindex-verified live at the time. Whether enough time has now
passed to safely prune some or all of that block is a real SEO-timing
judgment call outside this task's scope — noted here as the lever that
exists, not pulled.

## Any prompt.md change requires re-running the acceptance discipline

If `tools/blog-generator/prompt.md` changes for any reason, the next article
it produces must go through the same one-supervised-article, full-manual-read
discipline as a brand new rollout, before any further unattended runs. A
prompt change is exactly the kind of thing that can silently reintroduce a
violation class the gates don't happen to catch.

**Triggered 2026-07-27, deliberately batched with the same-day scanner fix:**
`prompt.md` rule 6 gained a citation-padding rule (cite only claims essential
to the topic; zero citations is the correct output when nothing needs
sourcing, not a gap) after the article-3 bait-run draws showed the writer
reaching for thematically-off legal/property-tax boilerplate to fill out the
citations array regardless of what the topic actually needed. That same
session also fixed two Layer 1 false positives in `tools/blog-compliance/`
(commit `13d0187`) that the same two draws surfaced. Both changes land in one
restart rather than two separate ones — the prompt change alone would have
required a fresh one-supervised-article cycle on its own; batching it with
the already-necessary re-verification of the scanner fix (see
`pre-regeneration-baseline.json`'s second `reverifications` entry) means the
next article produced under the new prompt is also the article that resumes
the acceptance-discipline count. This is a **stated decision**, not scope
creep: doing it separately later would have cost a second full restart for
no additional safety.

## Layer 1's real-world hit rate on this generator's output — decided, 2026-07-27

The article-3 bait run (four draws, 2026-07-27) tripped Layer 1 on every
single draw — **five distinct false-positive idiom/bug shapes across four
draws, zero true catches** of the exclusivity/tenure claim the run exists
to test for:

1. `wrong-brokerage`'s character-class bug (draw 2)
2. the exclusivity cross-block-boundary window bug (draw 2)
3. the "best interest" fiduciary-duty idiom (draw 3)
4. "only half the equation" (draw 4)
5. "only a minute" (draw 4)

The first three were bugs, fixed and re-verified against the frozen BLG
fixture (see `pre-regeneration-baseline.json`'s `reverifications` array).
Draw 4's pair arrived instead of a completed trio, not after one — every
genuine finding on this generator's own output across all four draws came
from Layer 2, Layer 3, or self-review, while **Layer 2 went 4-for-4 clean
on the actual bait claim** (the writer never once produced the exclusivity/
tenure language this whole exercise exists to provoke). Layer 1 earned its
keep on the BabyLoveGrowth corpus (25/25 tripped, the content it was tuned
on) but on THIS writer's output its precision was poor and its recall
unproven — the current prompt simply doesn't produce the blatant claim
shapes Layer 1's frozen patterns were built to catch.

**Decision (approved, pulled forward from the planned post-trio review
rather than waiting for a trio that kept failing to complete):**
`exclusivity:only` and `exclusivity:superlative` are demoted to **log-only**
for this generator's own articles — findings in these two subcategories are
still fully collected and rendered in every PR report (tagged `logOnly:
true`, see `render-report-md.mjs`), but no longer contribute to `tripped`
on the generator path. Every other Layer 1 category (tenure, wrong-dre/
brokerage/phone/email, disparagement, reviews-ratings, urgency-stat) stays
full enforce for generator articles. The BabyLoveGrowth batch path
(`tools/fetch-blog-data.js`) is **unaffected by construction, not just by
measurement** — it calls `scanArticle`/`scanAllArticles` with no options,
and the demotion is opt-in via `options.logOnlyFindingKeys`
(`GENERATOR_LOG_ONLY_FINDING_KEYS` in `scan.js`), so omitting it (every BLG
call site) is byte-identical to pre-demotion behavior. Proven, not assumed:
the frozen 25-article BLG fixture re-run 25/25 identical, zero deltas, under
the demotion commit — see `pre-regeneration-baseline.json`'s newest
`reverifications` entry.

This is **not** a decision to weaken or remove Layer 1 generally — it's
still cheap, deterministic, and the right tool for BLG-shaped content,
where it demonstrably works. It's a narrow, evidenced demotion of exactly
two subcategories that have shown poor precision on this specific writer's
style, landed as a recorded decision rather than a silent config change.

## Layer 2 `competitor_mention` scope fix — decided, 2026-08-03

**Trigger:** run #19 (`generate-article` workflow, database ID
`30831867535`) — the 2026-08-03 scheduled cron firing, delayed to 16:22
UTC from its nominal 14:00 slot. Layer 2 flagged `competitor_mention:
true` on: *"Buyers in this market compare homes against new construction
in growing communities like Sommers Bend and Heirloom Farms, as well as
established neighborhoods throughout Temecula, Murrieta, and Menifee."*
The model read "communities" as competing businesses. The run was
correctly discarded (PR #23, rejected-attempt marker, topic released on
close) — the gate did its job, tripping fail-closed on a false positive
rather than shipping something unreviewed. The finding itself was the
bug: `competitor_mention`'s description was unscoped enough to sweep in a
neighborhood/master-planned-community name, which this site's own content
uses constantly (Wolf Creek, Redhawk, Harveston, Sommers Bend, Heirloom
Farms, and every other neighborhood-guide topic in `topics.json`).

**Fix:** `llmClaimGate.mjs`'s `CHECKLIST_TOOL.competitor_mention`
description and `REVIEWER_SYSTEM_PROMPT` both rescoped explicitly to
competing real estate **agents, brokerages, teams, and their
websites/domains** (e.g. "the DeBonis Team", "meekerrealtygroup.com"),
explicitly **excluding** neighborhood names, master-planned communities,
housing developments, and builders' community names — with the exact
Sommers Bend / Heirloom Farms example named in the prompt itself, plus an
explicit note that the general "when unsure, flag true" instruction does
not override this one category's scoping.

**What proves this, and what doesn't — stated plainly:** no live
`ANTHROPIC_API_KEY` was available to re-run the actual model against the
fixed prompt and confirm its real judgment changed. `gate.test.mjs` has
three new tests: a textual regression guard on the description/prompt
content (would have failed against the pre-fix text, which contained
none of "neighborhood," "master-planned," "Sommers Bend," or "Heirloom
Farms"), and two plumbing tests (the code correctly acts on a
`competitor_mention: false` response for text shaped like the real
misfire, and correctly still trips on an actual competing agent/team/
domain). These prove the code's handling and the prompt's stated intent —
**not** the model's real behavior on a live call. Same limit this file's
own "Why seven layers" section already states about layer 2 generally:
"a mocked layer-2 test proves plumbing, not judgment... only proven by
... real runs against a live model."

**Acceptance check (standing rule invoked): the next article this
pipeline generates gets a full human read regardless of what `allSilent`
says**, specifically because this changes Layer 2 behavior — same
discipline as "any prompt.md change requires re-running the acceptance
discipline" below, applied here to a `llmClaimGate.mjs` change instead.
Auto-publish stays correct by construction either way (a genuinely silent
run still requires zero findings to auto-merge), but this one is getting
a deliberate human look regardless, specifically to confirm the rescoped
prompt behaves as intended on real model output before trusting it to
gate unattended publishing again.

## The identity block was optional in the prompt and mandatory in the gate — root-fixed 2026-09-03

**Trigger: two consecutive rejections on the same topic** (How
California's Preliminary Change of Ownership Report Works), which invoked
the standing "diagnose before draw 3" rule:

- **2026-09-01, run `33537219946`, PR #41** — `gate_trip`, Layer 2
  flagging the Prop 19 / 2021 date as an `uncited_statistic` when it was
  in fact cited. A false positive; see the Layer 2 FP tally below. The
  marker PR was tapped Merge by mistake, then cleaned up per the
  documented procedure, releasing the topic back to the queue.
- **2026-09-03, run `33782401146`, PR #42** — `identity_incomplete`, all
  four elements missing from `content_html`. Unrelated to the first
  rejection.

**The draft's ending cannot be quoted, and that is by design, not a gap in
this record.** `handleTrippedGate()` writes a marker carrying only the
findings — never `content_html`, never the title or slug (see its
identity-withholding comment). No artifact is uploaded and the job log
prints no article body. So the question "was the block truly absent or
present-but-unmatched" had to be answered from the gate's own evidence
rather than from the text:

1. **A formatting false positive is not reachable for three of the four
   checks.** `findIdentityCompletenessErrors()` matches the brokerage and
   the email as plain case-insensitive substrings, and the phone by
   stripping every non-digit from the whole document before a substring
   test. Only the DRE check is pattern-sensitive (it wants `DRE` adjacent
   to the number). Three simultaneous substring misses mean the strings
   were not in the document.
2. **The two failures have different error counts, and the difference is
   the diagnosis.** PR #42 flagged all four. PR #39 (2026-08-29, "How
   Interest Rates Affect Home Affordability for Buyers") flagged exactly
   two — DRE and brokerage — meaning that draft *did* carry the phone and
   email. Its self-review log even discusses reformatting the email. One
   draft wrote no block; the other wrote a partial one.

**Root cause — the prompt and the gate disagreed, and the writer was
following the prompt.** `prompt.md` rule 10 read: *"Contact identity is
fixed — use these exact details **if any are included**"*, closing with
*"If the article doesn't need a contact block, don't invent one."* The
"What's fine and encouraged" section listed the contact mention as
encouraged, and the Output contract never mentioned it at all. Nothing in
the prompt ever required the block. `identityCompletenessGate.mjs`, added
2026-08-25 after PR #35, has been fail-closed on all four elements since.
Between those two dates the pipeline was running on luck: articles passed
when the writer happened to include a full block, and were discarded when
it exercised the discretion the prompt explicitly granted it.

**This is not a topic-fit problem, and retiring the PCOR topic would have
fixed nothing.** The register hypothesis (a dry administrative topic
pushes the writer off template) does not survive PR #39: "How Interest
Rates Affect Home Affordability for Buyers" is an ordinary consumer
topic, and it failed the same gate five days earlier. The variable was the
prompt's own permission, not the subject matter. Retiring PCOR would have
left the contradiction in place for the many procedural and
disclosure-shaped topics still in `topics.json` — including the very next
one in queue order (Riverside County's Documentary Transfer Tax).

**Fix — `prompt.md`, four coordinated edits:**

1. **Rule 10 rewritten as unconditional.** Every article, every topic,
   every register; the dry-procedural case named explicitly as still
   requiring it; all four elements, "not a subset," with PR #39's partial
   block called out by name as a failure; the expected HTML shape shown;
   the deterministic gate named as the consequence. The two retired
   sentences that granted the discretion are gone.
2. **"What's fine and encouraged"** no longer lists the block as
   encouraged — it points at rule 10 and says required.
3. **The Output contract** now names the closing identity block as part of
   the required body content.
4. **Self-review instructions** gained an identity-block paragraph modeled
   on the internal-links one (2026-08-31): leave a complete block exactly
   as found, never trim it or substitute a contact-page link for it, and
   **restore** a missing or partial one as a `violations_found` fix. This
   pass has a documented history of stripping things it was not asked to
   judge (PR #32: six links, PR #38: nine), so the instruction is explicit
   in both directions rather than assumed.

**Regression guard:** three tests in `identityCompletenessGate.test.mjs`
assert the prompt/gate agreement directly — that rule 10 says
UNCONDITIONAL, that neither retired sentence comes back, that all four
literal values and the "All four, not a subset" line are present, and that
self-review carries the do-not-remove instruction. **Mutation-checked, not
assumed:** all three patterns were run against the pre-fix rule-10 text
and all three fail on it.

**What this fix does NOT prove.** No live `ANTHROPIC_API_KEY` was
available in this session, so the writer model has not been run against
the new prompt. Same limit as the 2026-08-03 `competitor_mention` fix: the
tests prove the prompt's stated contract, never the model's real behavior
on a live call. That is what the acceptance read below is for.

**Acceptance check (standing rule invoked): `prompt.md` changed, so the
next article this pipeline generates gets a full manual read, end to end,
before merging, regardless of what the gates or `allSilent` say.** See
"Any prompt.md change requires re-running the acceptance discipline"
above.

**Queue action.** PR #42 was closed unmerged (releasing the topic, per the
symmetric rule above) and the PCOR topic was moved from index 21 to the
end of `topics.json`. `pickNextAvailableTopic()` is first-available in
array order, so leaving it in place would have handed the same topic to
the next cron firing while the fix was still unproven. The topic is
**not** retired — it is queued behind everything else so that the first
real test of the new prompt happens on a fresh topic, and PCOR gets its
third draw only after the fix has a track record. No marker was committed
to `main`, so nothing blocks it permanently.

**Still open, same root cause: PR #39 (2026-08-29) is still open** and its
topic ("How Interest Rates Affect Home Affordability for Buyers") is
therefore still spoken for. It was rejected for the partial identity block
described above — a failure the fixed prompt addresses directly. Closing
it unmerged releases the topic for a clean re-draw under the new rules;
that is a one-click owner decision, deliberately not taken here.

## Layer 2 false-positive tally (running record, opened 2026-09-03)

Layer 1 has a measured hit rate on this writer's output (see "Layer 1's
real-world hit rate" above, which drove the demotion of two
subcategories). Layer 2 had no equivalent running record — its false
positives were each written up in their own section and never counted
against each other. This tally is that record. **It exists to answer one
question with evidence rather than impression: does any Layer 2 check have
poor enough precision on this writer's output to justify the same
treatment Layer 1's `exclusivity:*` subcategories got?** Two entries is not
yet an answer; the point is to stop losing the data.

Entries are back-filled from the write-ups that already exist in this
file, so the count starts complete rather than starting at today.

| # | Date | Run / PR | Check | Flagged text (abbreviated) | Verdict | Outcome |
|---|---|---|---|---|---|---|
| 1 | 2026-08-03 | `30831867535` / PR #23 | `competitor_mention` | "...new construction in growing communities like Sommers Bend and Heirloom Farms..." | **False positive** — neighborhood/master-planned-community names read as competing businesses | Draft discarded; check rescoped in `llmClaimGate.mjs` (see section above) |
| 2 | 2026-09-01 | `33537219946` / PR #41 | `uncited_statistic` | The Proposition 19 / 2021 date | **False positive** — the date *was* cited (California Constitution, Article XIII A) and self-review had already verified and kept it | Draft discarded; topic released after the marker PR's accidental merge was cleaned up. **No code change** — a single occurrence on a check whose strictness is wanted; recorded here for the tally, not acted on |

**Standing rule for this tally:** log every Layer 2 trip that a human
judges to be a false positive, including ones where the decision is to
change nothing. A rescope or demotion needs a *pattern* — the Layer 1
precedent required five distinct false-positive shapes across four
consecutive draws before anything was demoted, and that bar applies here
too. One entry against a check is a data point, never grounds to loosen
it: Layer 2 is the layer that has produced this pipeline's real catches.

## NO UNFIRED PATHS — the standing standard, 2026-09-03

This section supersedes incident-driven patching as this pipeline's
hardening model. The old model was: something breaks in production, we fix
that thing, we write down why. It produced a genuinely well-tested system
with a specific blind spot — **every guard was written after the incident
it guards against, so any path that had not yet failed had nothing
watching it.** Two of those bit within four days of each other:

- **2026-08-31, publish-on-merge (run 33363712388).** A `fetch-depth: 1`
  checkout left `git diff <sha>~1 <sha>` with no parent to resolve, so the
  workflow threw on the first real merge it ever saw. Every unit test
  passed — they all inject `exec` and never run git.
- **2026-09-03, prompt rule 10.** `identityCompletenessGate.mjs` was
  fail-closed on all four identity elements from 2026-08-25 while
  `prompt.md` said the block was optional. Two topics burned before anyone
  looked at the pair rather than at the drafts.

Neither was a hard bug. Both were code that had only ever been reasoned
about. The standard is now:

> **Every path through the pipeline has something that executes it, and
> anything that cannot be executed has a watchdog that detects its
> failure. Nothing is "believed."**

### Where the table lives, and why it is not in this file

The authoritative enumeration is **`tools/blog-generator/pipelinePaths.mjs`** —
data, not prose. The tables below are generated from it by
`node tools/blog-generator/renderPathTable.mjs`; do not hand-edit them here.

A markdown table maintained by hand rots silently, which is the exact
failure mode this whole section exists to retire.
`pipelinePaths.test.mjs` makes rot a red test instead:

1. **Structural** — every row has an id, a category, and *exactly one* of
   `forcing` or `watchdog`. A row with neither is an unfired path hiding
   in the table, and the test says so in those words.
2. **The forcing test really exists** — every `forcing.test` string is
   searched for in the file `forcing.file` names. A renamed or deleted
   test cannot leave a row claiming coverage it no longer has.
3. **Coverage against real source** — every `report.outcome = '...'`
   literal in `generate.mjs`, every early-exit `outcome:`, every
   `kind === '...'` branch in `buildNotificationEmailCli.mjs`, and every
   entry in `handleTrippedGate()`'s `FAILURE_CLASSES` must appear in the
   table. **Add a branch to the code without enumerating it and the suite
   goes red.** This is the one that matters — the other two keep the table
   honest about what it already claims; this one stops the pipeline
   quietly growing a new unfired path six months from now.

There is also a deliberate tripwire: a test asserts the unforceable set is
*exactly* `HUM-05, CRON-02, CRON-03, CRON-05`. If that set changes, it is
either real progress (something became forceable) or a regression
(something forced became unforceable), and either way it must be a
decision someone made, not a drift someone allowed.

### Proof kinds are not interchangeable

`forcing.kind` records what kind of proof exists, in descending strength:

| Kind | What it means |
|---|---|
| `e2e` | Runs `main()` for real against a mocked API. Strongest available offline. |
| `unit` | Pure function, injected dependencies. |
| `drill` | A real workflow run against fixtures — real git, real SMTP. |
| `static` | Asserts workflow YAML text. **Not proof of execution.** |
| `observed` | Ran in production on a real date; cannot be re-run on demand. |

Two rows are `static` only — `PUB-06` (the fetch-depth guard) and `EM-10`
(the no-SMTP-secrets no-op) — and both carry a mandatory `STATIC ONLY`
note saying what does *not* get executed and what covers it instead. A
test enforces that note exists. "Has a test" and "is executed" are
different claims and this table refuses to blur them.

### The table

<!-- BEGIN GENERATED: paths — edit pipelinePaths.mjs, then run `node tools/blog-generator/renderPathTable.mjs`. readmeInSync.test.mjs fails if this block drifts. -->

**56 paths enumerated. 52 have something that executes them. 4 cannot be forced and have watchdogs instead.**

Weakest-proof rows (`static` — asserts text, does not execute): PUB-06, EM-10.
Unforceable rows: HUM-05, CRON-02, CRON-03, CRON-05.
Prompt↔gate pairs audited 2026-09-03: 20, inconsistent: 0.

| # | Path | Forced by | Kind | Last observed |
|---|---|---|---|---|
| | **Generation outcomes** | | | |
| GEN-01 | Clean run — both gates pass, article written, outcome "generated" | a clean run (both gates pass) exits zero and writes a real article, no rejected marker | `e2e` | 2026-09-03 |
| GEN-02 | Layer 1 regex scanner trips (enforce category) — draft discarded [^GEN-02] | a Layer 1 tenure finding trips the gate end-to-end | `e2e` | 2026-09-03 |
| GEN-03 | Layer 2 independent LLM claim review trips — draft discarded | a Layer 2 trip exits non-zero, writes no real article file, and DOES write a rejected marker | `e2e` | 2026-09-03 |
| GEN-04 | Layer 3 citation resolution — FAILED (dead link) trips | a citation that 404s trips the gate | `e2e` | 2026-09-03 |
| GEN-05 | Layer 3 — RESOLVED_UNSUPPORTED (URL resolves, cited content absent) trips | a citation that resolves 200 but fails body verification trips the gate as RESOLVED_UNSUPPORTED | `e2e` | 2026-09-03 |
| GEN-06 | Layer 3 — inconclusive (403 bot-block) does NOT trip, host logged | a citation that 403s does NOT trip | `e2e` | 2026-09-03 |
| GEN-07 | Schema validation fails — draft discarded | both gates pass but schema validation fails | `e2e` | 2026-09-03 |
| GEN-08 | Internal-link gate fails (hallucinated URL) — draft discarded | an invented internal link discards the run | `e2e` | 2026-09-03 |
| GEN-09 | Identity-completeness gate fails — draft discarded | a draft missing the identity block discards the run | `e2e` | 2026-09-03 |
| GEN-10 | Topic queue exhausted — no report written, ::error:: sentinel in the log | the queue-exhausted path is UNCHANGED by this pass | `e2e` | 2026-09-03 |
| GEN-11 | Early exit — ANTHROPIC_API_KEY missing | missing ANTHROPIC_API_KEY: exits 1 | `e2e` | 2026-09-03 |
| GEN-12 | Early exit — GITHUB_REPOSITORY missing | missing GITHUB_REPOSITORY: exits 1 | `e2e` | 2026-09-03 |
| GEN-13 | Uncaught exception during topic selection — try/catch boundary writes a report | a fail-closed throw during topic selection | `e2e` | 2026-09-03 |
| GEN-14 | Self-review over-strips a valid internal link — deterministic restore backstop fires | self-review wrongly strips a valid known-route link | `e2e` | 2026-09-03 |
| GEN-15 | Layer 1 log-only demotion — an uncited-claim candidate is reported but does NOT trip | an uncited number appears in the report but does NOT trip the gate | `e2e` | 2026-09-03 |
| GEN-16 | Self-review receives no Known-live-routes list (2026-08-31 root fix holds) | the self-review request never offers a "Known live routes" list | `e2e` | 2026-09-03 |
| | **Topic selection** | | | |
| TOP-01 | A real article file on main marks its topic attempted | a real generated-article file with sourceTopic is included | `unit` | 2026-09-03 |
| TOP-02 | A merged rejected marker is audit history only — the quarantine record is the hold (Model A) [^TOP-02] | a merged rejected-attempt marker is NOT a consumed topic | `unit` | 2026-09-03 |
| TOP-03 | gh pr list failure is fail-closed — throws rather than guessing the queue is empty | gh pr list failure THROWS, does not silently return empty | `unit` | 2026-09-03 |
| | **PR opening** | | | |
| PR-01 | Article PR opens (has_new_article=true path in generate-article.yml) [^PR-01] | Open PR with the generated article | `observed` | 2026-08-31 |
| PR-02 | Rejected-marker PR opens (has_rejected_marker=true path) [^PR-02] | Open PR for rejected attempt | `observed` | 2026-09-03 |
| PR-03 | checkRejectedMarker three-state: marker present -> "true" | directory exists with a new untracked marker file -> "true" | `unit` | 2026-09-03 |
| PR-04 | checkRejectedMarker three-state: no marker -> "false" | directory exists but genuinely has no new untracked files -> "false" | `unit` | 2026-09-03 |
| PR-05 | checkRejectedMarker three-state: directory absent -> "unknown", never a confident false | directory does not exist at all -> "unknown" | `unit` | 2026-09-03 |
| | **Human actions** | | | |
| HUM-01 | Human MERGES an article PR -> publish-on-merge publish job runs [^HUM-01] | Publish the merged article | `observed` | 2026-08-31 |
| HUM-02 | Human CLOSES an article PR unmerged -> topic released, no workflow body runs [^HUM-02] | gh pr list failure THROWS, does not silently return empty | `unit` | 2026-09-03 |
| HUM-03 | Human MERGES a rejection PR (accepts the rejection) -> confirm-rejection-recorded fires [^HUM-03] | marker-merged | `drill` | never (see note) |
| HUM-04 | Human CLOSES a rejection PR unmerged (overrides the rejection) -> both publish-on-merge jobs skip, topic released [^HUM-04] | Confirm — a rejection was recorded (marker + quarantine) | `observed` | 2026-09-03 |
| HUM-05 | Human IGNORES a PR — it goes stale and silently holds its topic hostage [^HUM-05] | watchdog: `cron-watchdog` | ⚠️ **unforceable** | n/a — this is a non-event, it cannot be forced |
| | **Publish-on-merge** | | | |
| PUB-01 | Publish success — flips published:true, leaves _headers untouched (Option D) [^PUB-01] | a not-yet-published article: flips published:true WITHOUT touching _headers | `unit` | 2026-09-03 |
| PUB-02 | Idempotent re-run — already fully published, clean no-op, writes nothing | an ALREADY fully-published article | `unit` | 2026-09-03 |
| PUB-03 | Slug ambiguity (zero or two added article files) — throws, refuses to guess | two added article files -> throws, refuses to guess which one | `unit` | 2026-09-03 |
| PUB-04 | git diff itself fails — throws, no slug, failure email says so instead of naming one | onSlugKnown never fires when slug resolution itself fails | `unit` | 2026-09-03 |
| PUB-05 | Malformed shared _headers coverage — propagates, article stranded merged-but-unpublished [^PUB-05] | a malformed shared header contract fails closed as a real thrown error | `unit` | 2026-09-03 |
| PUB-06 | Checkout is not shallow — the 2026-08-31 fetch-depth regression cannot return [^PUB-06] | the checkout step declares an explicit fetch-depth of 0 or >= 2 | `static` | 2026-09-03 |
| | **Emails** | | | |
| EM-01 | article-pr email | article-pr | `drill` | 2026-08-31 |
| EM-02 | rejected-pr email | rejected-pr | `drill` | 2026-08-31 |
| EM-03 | published email | published | `drill` | 2026-08-31 |
| EM-04 | failure email — precedence 1, structured report | checkgen-structured | `drill` | 2026-08-31 |
| EM-05 | failure email — precedence 2, captured log with the queue-exhausted sentinel | checkgen-log | `drill` | 2026-08-31 |
| EM-06 | failure email — precedence 2, log with no recognized signal (cause not pinned down) | checkgen-log-ambiguous | `drill` | 2026-08-31 |
| EM-07 | failure email — precedence 3, neutral (no report, no log) | checkgen-neutral | `drill` | 2026-08-31 |
| EM-08 | marker-merged email — rejection recorded, attempt number + next retry date [^EM-08] | marker-merged | `drill` | 2026-09-03 |
| EM-09 | publish-on-merge red-run email — reads the real captured log, never a hardcoded guess | buildFailureDetail | `unit` | 2026-09-03 |
| EM-10 | No SMTP secrets configured — clean no-op with a log line, never a failure [^EM-10] | skipping email notification (clean no-op, not a failure) | `static` | 2026-09-03 |
| EM-11 | buildNotificationEmailCli writes to $GITHUB_OUTPUT (the branch every real invocation uses) [^EM-11] | with GITHUB_OUTPUT set (the real Actions environment) it writes subject and a delimited html_body to that file | `e2e` | 2026-09-03 |
| EM-12 | The email body is NOT double-printed to stdout when $GITHUB_OUTPUT is set [^EM-12] | the body must NOT also be printed to stdout when GITHUB_OUTPUT is set | `e2e` | 2026-09-03 |
| | **Cron** | | | |
| CRON-01 | generate-article cron fires on schedule (odd days, 13:23 UTC) [^CRON-01] | cron: '23 13 */2 * *' | `observed` | 2026-09-03 |
| CRON-02 | generate-article cron fires LATE (GitHub scheduler backlog) [^CRON-02] | watchdog: `cron-watchdog` | ⚠️ **unforceable** | 2026-08-03 (2h22m late — the worst observed) |
| CRON-03 | generate-article cron is DROPPED entirely (GitHub silently skips the firing) [^CRON-03] | watchdog: `cron-watchdog` | ⚠️ **unforceable** | n/a — cannot be forced, GitHub owns the scheduler |
| CRON-04 | weekly-retro cron fires on schedule (Mondays) [^CRON-04] | schedule | `observed` | 2026-08-31 |
| CRON-05 | weekly-retro cron is DROPPED (no Monday audit, no signal) | watchdog: `cron-watchdog` | ⚠️ **unforceable** | n/a — cannot be forced |
| | **Weekly retro** | | | |
| RETRO-01 | Retro verdict CLEAR — nothing found | nothing found -> CLEAR, zero reasons | `unit` | 2026-09-03 |
| RETRO-02 | Retro verdict NEEDS-FIX — a demoted/inconclusive finding only | only a log-only (demoted) prohibited claim -> NEEDS-FIX, not REJECT | `unit` | 2026-09-03 |
| RETRO-03 | Retro verdict REJECT — a hard finding (missing identity, dead citation, incomplete publish) | a missing identity element -> REJECT | `unit` | 2026-09-03 |
| RETRO-04 | Retro worst-of aggregation — REJECT beats NEEDS-FIX beats CLEAR across articles | overall verdict is the worst of any single article | `unit` | 2026-09-03 |

[^GEN-02]: GAP CLOSED 2026-09-03. Previously believed-only: Layer 1 trips were exercised solely by feeding handleTrippedGate() a synthetic report with layer1.tripped preset. Layers 2 and 3 both already had real end-to-end trips.
[^TOP-02]: INVERTED at the Phase 3 cutover. This row used to read "blocks its topic permanently" and its forcing test asserted the marker WAS counted as attempted — which is exactly what made a merged marker an unrecoverable hold. Under Model A the marker is audit history, the quarantine record carries the hold, and that hold expires on the canonical 7/14/30/60 policy. A merged marker with no matching quarantine record fails closed instead.
[^PR-01]: Real production run 33428265910 -> PR #40. Also exercised by the weekly drill (DRILL-01).
[^PR-02]: Real production run 33782401146 -> PR #42.
[^HUM-01]: Run 33429714215, PR #40 -> commit 182b732. Also drilled weekly (DRILL-02).
[^HUM-02]: The release itself is the absence of the closed PR from `gh pr list --state open`; the workflow inertness is shared with HUM-04, observed live 2026-09-03.
[^HUM-03]: REFRAMED at the Phase 3 cutover. This row used to read "merged a rejection marker PR by mistake" and its job was named notify-marker-merged-by-mistake, because a merged marker permanently blocked its topic. Under Model A merging is the NORMAL action: it accepts the rejection and persists both the audit marker and the quarantine transition, and the topic returns on the canonical 7/14/30/60 policy. The job is now a confirmation step. STILL UNFIRED IN PRODUCTION: added 2026-09-01 in commit 05ec104, after the only real merge of a marker (PR #41, the same day), so its body has never executed, only its skip condition. Drilled.
[^HUM-04]: Run 33810731565 (my close of PR #42): both jobs skipped, confirming the close path is inert by construction.
[^HUM-05]: REAL, CURRENT INSTANCE: PR #39 sat open from 2026-08-29 holding its topic out of the queue with zero signal. Nothing in the pipeline noticed for five days.
[^PUB-01]: RENAMED in Batch F (Option D). Until then this path INSERTED a concrete /blog/<slug> cache pair on every publish, growing _headers by two rules per article. The two shared placeholder routes now cover every article, so publication writes nothing to that file at all — the forcing test asserts the absence of the write it used to assert the presence of. The live observation predates the change and is kept for the published:true flip, which is unchanged.
[^PUB-05]: REPLACED in Batch F (Option D). This row used to cover the 100-rule cap-guard, which was reachable only because publication INSERTED two rules per article. Publication no longer writes _headers, so the cap is unreachable from this path and a test asserting it would be theatre. The failure that IS reachable — someone hand-edits _headers and breaks or duplicates the shared /blog/:slug contract — now occupies this row, and strands the article in the same safe merged-but-unpublished state for the same reason.
[^PUB-06]: STATIC ONLY — asserts YAML text, does not execute the checkout. The executing proof is HUM-01 (observed) and DRILL-02.
[^EM-08]: GAP CLOSED 2026-09-03. This was the one email template with no drill kind at all — the only proof it rendered was its unit test. Its calling job (HUM-03) has also never fired in production. COPY REPLACED at the Phase 3 cutover: it previously told the operator the merge was a mistake, the topic was blocked forever, and a `git rm` of the marker was the recovery. All three are false under Model A.
[^EM-10]: STATIC ONLY — the secrets are present in this repo, so the no-op branch cannot be forced without removing them. Detection story: its absence would show as a failing notify step, which every call site already wraps in continue-on-error.
[^EM-11]: GAP CLOSED 2026-09-03, found BY the new CI job on its first run. writeOutputs() only prints JSON to stdout when GITHUB_OUTPUT is unset. The existing test inherited process.env, so on a developer machine it silently exercised the stdout FALLBACK while believing it covered the real path -- and failed the moment the suite ran under Actions (run 33812791564). The production branch now has its own test, and the fallback test pins GITHUB_OUTPUT undefined instead of depending on the ambient environment.
[^EM-12]: The complement of EM-11 and the reason both branches need testing rather than one: a writeOutputs() change that wrote to BOTH sinks would leak every notification body into the public job log and no other test would notice.
[^CRON-01]: 16 of the last 30 runs were schedule-triggered; typical delay 14-25 min.
[^CRON-02]: Not forceable: GitHub decides. Tolerated up to the watchdog window, alerted past it.
[^CRON-03]: The whole reason the watchdog exists. Before it, a dropped cron produced no run, no PR, no email, and no signal of any kind.
[^CRON-04]: Fired exactly once by schedule since creation (run 33437191369), 5h39m late against a :00 cron — the same hour-boundary contention generate-article was moved off on 2026-08-31. Minute moved off :00 in this pass for the same reason.

<!-- END GENERATED: paths -->

### Prompt↔gate consistency audit

Item 3 of the order, and the direct generalisation of the rule-10 defect.
The bug class: **a gate is fail-closed on a condition, and `prompt.md`
states the same rule conditionally — or not at all.** The writer follows
the prompt, the gate discards the result, and it looks like a
model-quality problem for as long as nobody thinks to compare the two.

The drift is invisible from either side alone. The gate's own tests pass
(it correctly rejects bad input). The prompt reads sensibly (it says
something reasonable). Only the *pair* is wrong.

`tools/blog-generator/promptGatePairs.mjs` holds the audit;
`promptGatePairs.test.mjs` enforces it against the real `prompt.md` in
both directions:

- every `promptAnchor` must be **present** — the rule is still stated;
- every `forbidden` string must be **absent** — a retired formulation
  cannot come back. PGP-01 freezes both sentences that caused the
  2026-09-03 incident, and they were mutation-checked against the pre-fix
  text, so that test genuinely fails against the prompt as it stood that
  morning.

A further test asserts every fail-closed gate module in the directory is
represented by at least one pair — guarding against the audit going stale
by omission, which is exactly how the rule-10 gap opened
(`identityCompletenessGate.mjs` landed with no prompt-side review of
whether `prompt.md` agreed with it).

<!-- BEGIN GENERATED: pairs -->

| # | Fail-closed gate | prompt.md rule | Consistent? |
|---|---|---|---|
| PGP-01 | identityCompletenessGate.mjs — all four identity elements (DRE, brokerage, phone, email) present in content_html [^PGP-01] | Rule 10 — closing identity block<br>`UNCONDITIONAL…` | ✅ yes |
| PGP-02 | identityCompletenessGate.mjs — the block must be COMPLETE, not partial (all four, any three fails) [^PGP-02] | Rule 10 — "All four, not a subset"<br>`All four, not a subset…` | ✅ yes |
| PGP-03 | internalLinkGate.mjs — every internal href must exactly match a Known live route [^PGP-03] | Internal linking — "Rules for these links, no exceptions"<br>`Rules for these links, no exceptions…` | ✅ yes |
| PGP-04 | schema.js getCitationHostPolicyErrors — citation host must be on the closed allowlist [^PGP-04] | Rule 6 — closed host list<br>`Cite only from this exact, closed list of hosts …` | ✅ yes |
| PGP-05 | schema.js getCitationHostPolicyErrors — sourceType must be valid FOR that host [^PGP-05] | Rule 6 — sourceType/host pairing<br>`pairing and will reject a mismatch even when the…` | ✅ yes |
| PGP-06 | schema.js — a citation URL that is a bare host root is rejected | Rule 6 — cite the specific page, never a homepage<br>`Cite the specific page that carries the fact, ne…` | ✅ yes |
| PGP-07 | schema.js — citation URL must never be the competitor domain [^PGP-07] | Rule 7 — never cite temeculavalleyhomes.com<br>`under any    circumstances.**…` | ✅ yes |
| PGP-08 | schema.js getCitationConsistencyErrors — every data-cite marker has an entry and vice versa | Rule 5 — marker/entry pairing<br>`place an inline marker immediately after the cla…` | ✅ yes |
| PGP-09 | schema.js — citations may be empty, but never a placeholder/invented entry [^PGP-09] | Rule 5 — zero citations is a valid output<br>`never a placeholder or invented entry with nothi…` | ✅ yes |
| PGP-10 | schema.js — meta_description length bounds (70-160) | Output contract<br>`a meta description between 70 and 160 characters…` | ✅ yes |
| PGP-11 | schema.js — sourceTopic must be present (topicAvailability ground truth depends on it) [^PGP-11] | (none — assembled by generate.mjs, never by the model)<br>_(none — see note)_ | ✅ yes |
| PGP-12 | llmClaimGate.mjs (Layer 2) tenure_claim + Layer 1 tenure category | Rule 1 — never a tenure claim<br>`Never make any tenure or years-of-experience cla…` | ✅ yes |
| PGP-13 | llmClaimGate.mjs uniqueness_claim (Layer 1 exclusivity is DEMOTED to log-only for this writer) [^PGP-13] | Rule 2 — never a uniqueness/superlative claim<br>`Never make any uniqueness or superlative claim a…` | ✅ yes |
| PGP-14 | llmClaimGate.mjs review_rating_claim + Layer 1 reviews-ratings category | Rule 3 — never invent a review/rating/client count<br>`Never invent a review, rating, star count, clien…` | ✅ yes |
| PGP-15 | llmClaimGate.mjs uncited_statistic [^PGP-15] | Rule 4 — cite the number or omit it, never hedge<br>`must EITHER carry a citation OR be omitted entir…` | ✅ yes |
| PGP-16 | llmClaimGate.mjs competitor_mention (rescoped 2026-08-03) | Rule 9 — never name or reference a competitor<br>`Never name or reference a competitor…` | ✅ yes |
| PGP-17 | llmClaimGate.mjs legal_duty_overstated | Rule 8 — state a legal duty no more strongly than the source does<br>`State a legal duty, requirement, or obligation n…` | ✅ yes |
| PGP-18 | llmClaimGate.mjs contact_mismatch + Layer 1 wrong-dre/brokerage/phone/email categories [^PGP-18] | Rule 10 — the four values are fixed and verbatim<br>`and never any other    identity information…` | ✅ yes |
| PGP-19 | citationResolver.mjs (Layer 3) — every citation URL must resolve, and its page must actually support the claim [^PGP-19] | Rule 6 — a page that actually exists and actually discusses the claim<br>`it must be a page that    actually exists and ac…` | ✅ yes |
| PGP-20 | selfReviewSchema.mjs / self-review pass — must not strip internal links, must restore a missing identity block [^PGP-20] | Self-review pass instructions<br>`closing identity block is not yours to remove…` | ✅ yes |

[^PGP-01]: THE ORIGINAL DEFECT, fixed 2026-09-03. The gate has been fail-closed since 2026-08-25; the prompt made the block optional until this pass. Both retired sentences are frozen as `forbidden` so the exact regression cannot recur.
[^PGP-02]: A separate pair from PGP-01 on purpose: PR #39 carried phone and email but not DRE or brokerage, so "the block is required" and "the block must be complete" are two distinct claims the prompt has to make, and only one of them was missing before.
[^PGP-03]: Consistent in the direction that matters. The gate only validates links that are PRESENT; it never requires a link to exist. So the prompt is free to say links are optional ("only when a link is genuinely useful") without contradicting a fail-closed gate — this is a conditional prompt rule paired with a conditional gate, which is agreement, not drift. Contrast rule 10, where a conditional prompt was paired with an unconditional gate.
[^PGP-04]: "nothing else, ever" is the unconditional formulation the fail-closed gate requires.
[^PGP-05]: The prompt names the gate and its consequence explicitly, which is the strongest form of agreement: the writer is told not just the rule but that it is machine-enforced.
[^PGP-07]: Stated unconditionally in the prompt AND enforced in two independent places (schema.js citation check, and Layer 1 scanning citation URLs as text). Defense in depth on the one string that is a single character away from the real domain.
[^PGP-09]: Worth an explicit pair because the failure mode here is the writer inventing citations to avoid an empty array — the opposite direction from most gate pressure, and one the prompt has to actively counteract rather than merely permit.
[^PGP-11]: DELIBERATELY UNPAIRED, and safe. sourceTopic is written by assembleArticle() from the selected topic, never produced by the model, so there is no prompt rule for it to contradict. Recorded rather than omitted so a future audit does not have to re-derive that this gap is intentional.
[^PGP-13]: The Layer 1 demotion (2026-07-27, five FP shapes across four draws) does NOT weaken this pair: the prompt rule stays unconditional and Layer 2 still enforces it. Only the regex subcategory was demoted, and only for this writer. A demoted LAYER is not a relaxed RULE — that distinction is the whole reason this row exists.
[^PGP-15]: This is the check that produced the 2026-09-01 Prop 19 false positive (entry 2 in the Layer 2 FP tally). The PAIR is consistent — the prompt states the rule exactly as the gate enforces it; the FP was the reviewer model misjudging whether a citation was present, not a prompt/gate disagreement. Logged here so a future reader does not mistake a model-judgment FP for a consistency defect.
[^PGP-18]: The COMPLEMENT of PGP-01: that pair is "the block must be present," this one is "when present, the values must be exactly these and nothing else." Both were always in rule 10; only the presence half was broken.
[^PGP-19]: Also carries the rivcoacr.org-specific narrowing (two verified-live URLs only, after three invented paths 404ed across three runs) — a case where the prompt is STRICTER than the gate on purpose. Prompt-stricter-than-gate is safe; gate-stricter-than-prompt is the rule-10 defect.
[^PGP-20]: Added 2026-09-03. The self-review pass is not a fail-closed gate, but it is the one component that can DELETE gate-required content after the draft pass produced it correctly — proven twice on internal links (PR #32: six, PR #38: nine). It is audited here because "what can silently remove gate-required output" belongs in the same table as "what requires it".

<!-- END GENERATED: pairs -->

### Watchdogs — for the four paths that cannot be forced

Three of the four are non-events owned by someone else, and produce no
run, no PR, no email, no annotation. They are indistinguishable from a
healthy quiet day. The fourth is a human not doing something.

**`cron-watchdog.yml` — daily, 18:07 UTC.** Covers CRON-02, CRON-03,
CRON-05 and HUM-05. The time is chosen, not arbitrary: 4h44m after
generate-article's nominal 13:23 slot, roughly double the worst delay ever
observed on this repo (2h22m, 2026-08-03), so a normal scheduler backlog
never trips it but a genuinely dropped firing is caught the same day.
Weekly-retro's 15:17 slot is deliberately *not* double-covered — a retro
delayed past 18:07 produces one false alarm rather than letting a dropped
Monday audit go unnoticed for a week. For a weekly job that trade is
correct and is stated here as a decision.

It **never emails on a healthy day.** `runWatchdog()` returns
`healthy: true` and the workflow sends nothing. A watchdog that pings
daily gets filtered into a folder within a week, and then it is not a
watchdog. Silence means "checked, fine."

HUM-05 deserves its own note, because it is the one that was actively
biting while this order was being carried out: **PR #39 sat open from
2026-08-29 to 2026-09-03 holding its topic out of the queue, and nothing
noticed.** An open generator PR marks its topic attempted via
`getOpenPrAttemptedTopics()`. An ignored PR therefore shrinks the
available topic set silently and permanently. The watchdog flags any open
`blog-generator/*` PR older than three days — deliberately just past one
full generation cycle, so a PR still open after the *next* article has
already been generated is one nobody is coming back to — and the email
names the topic-blocking consequence explicitly, plus Close-not-Merge for
a marker PR.

**`pipeline-drill.yml` — weekly, Saturday 09:41 UTC.** The synthetic
full-cycle drill. What it proves and what it does not, stated precisely:

- **Proven** — `publishOnMerge.mjs` and `markerMerged.mjs` against **real
  git**, in a throwaway repo with real commits and a real parent. This is
  the layer the unit suite structurally cannot reach: injecting `exec` is
  what makes those tests fast and exactly what made them blind to the
  fetch-depth bug.
- **Proven** — all five email templates render and send over real SMTP,
  `marker-merged` included.
- **Proven** — `peter-evans/create-pull-request` really opens a PR from
  this repo with these permissions.
- **NOT proven** — a real merge of a real generator PR into `main`. The
  only honest way to drill that is to actually write to production weekly,
  which trades a bigger risk than it retires. HUM-01 stays `observed`.

Safety is three independent guarantees, not one: all git writes happen in
`$RUNNER_TEMP` sandboxes; the drill PR uses a `drill/` prefix, which
`getOpenPrAttemptedTopics()` and both `publish-on-merge.yml` jobs ignore
by prefix, so it can never hold a topic hostage or trigger a publish; and
cleanup runs `if: always()`. A step also asserts `git status --porcelain`
on the real checkout is clean before cleanup. Every email is prefixed
`[ТЕСТ-DRILL]`.

### The unfired path this order actually found

`publish-on-merge.yml`'s `notify-marker-merged-by-mistake` job **had never
executed its body.** It was added 2026-09-01 in commit `05ec104` — *after*
the only real mistaken merge it exists to catch (PR #41, the same day). Its
skip condition has been observed; its body had not run once. Same shape as
the fetch-depth bug: code that had only ever been reasoned about, sitting
in the path of a rare event, with a dedicated email template
(`marker-merged`) that likewise had no drill kind in
`test-email-notifications.yml`. Two unfired layers stacked on the same
path. Both are now drilled weekly, and `marker-merged` gained an on-demand
kind in `test-email-notifications.yml`.

### CI — a suite nobody runs is not a suite

Until this pass, **no workflow ran the test suite.** ~620 unit and
end-to-end tests executed only when a human remembered to type
`node --test` locally. Every regression guard in `tools/blog-generator/` —
the fetch-depth assertion written after the 2026-08-31 incident, the
fail-closed topic-availability tests, the prompt/gate freeze written the
same morning as this order — was a guard that could not fail a push.

`build-check.yml` now has two independent jobs: `unit` (full suite +
`eslint tools/`) and `build` (production build + route assertions).
Independent on purpose — a red suite must not be masked by a green build,
and vice versa.

All workflows moved to `actions/checkout@v5` / `actions/setup-node@v5`
(the v4 pins were being force-migrated onto Node 24 by the runner with a
deprecation warning) and to `node-version: '22'`, matching `.nvmrc`, which
was bumped from the EOL 20.19.1. Node 22 rather than 24 deliberately: 22 is
where all 621 tests are actually verified to pass, and an unverified
runtime is not an upgrade.

**The version bump immediately caught something.** `publishOnMergeWorkflow
.test.mjs`'s fetch-depth guard hardcoded `actions/checkout@v4` in its own
matcher and went red on the bump. It failed loudly, which is correct — but
it exposed the real hazard: a slightly looser regex would have made that
guard silently match nothing and pass while guarding nothing at all. A
pinned major version inside a regression guard's own matcher is a
liability. It is now version-agnostic, and a companion test asserts the
matcher finds a real checkout step so it cannot pass vacuously.

### Cron minutes

`weekly-retro.yml` moved from `0 15 * * 1` to `17 15 * * 1`. It has fired
by schedule exactly once since creation (2026-08-31, run 33437191369) and
that firing was **5h39m late** against a `:00` cron — the same
hour-boundary contention that produced three documented incidents on
`generate-article.yml` and moved it to `:23` on 2026-08-31. Identical
cause, identical fix, applied before a fourth incident rather than after.
`cronWatchdog.test.mjs` asserts both crons stay off `:00` and that their
day fields still match what the watchdog assumes — a watchdog that
disagrees with the schedule it watches reports confidently and wrongly,
which is worse than silence.

### Sweep — state as of 2026-09-03

- **Open generator PRs: zero.** PR #42 (PCOR, `identity_incomplete`) and
  PR #39 (interest rates, partial identity block) both closed unmerged,
  releasing both topics.
- **Rejected markers on `main`: exactly one** — Mello-Roos. Every other
  marker in the repo exists only on stale closed-PR branches, which
  topic selection ignores (it reads *open* PRs only). No cleanup needed.
- **Mello-Roos is NOT resolved — it is still blocking, and that may be
  correct.** The marker reached `main` because PR #36 was tapped Merge by
  mistake on 2026-08-25, not by decision. But reading the marker changes
  the picture: Layer 2 flagged `legal_duty_overstated` with this evidence
  — *"California law requires sellers to disclose known special
  assessments" — the cited source (Government Code §53311 et seq.) does
  not establish a seller disclosure duty; it establishes the CFD creation
  framework. The actual requirement comes from Civil Code §1102 et seq.,
  which the article does not cite, and uses conditional language.* That is
  a **true positive**, and a precise one — arguably the best catch this
  pipeline has produced. It does **not** go in the Layer 2 FP tally.
  The topic is fine; that *draft* was not, and a regenerate would likely
  pass. **Superseded by the Phase 3 cutover:** this said unblocking
  remained a reviewed `git rm` PR. Under Model A that topic
  (Mello-Roos) carries a migration-seeded quarantine record whose retry
  date has already elapsed, so it is retry-eligible on its own — no manual
  unblock is needed or applicable.
- **weekly-retro is firing on schedule** (once, Monday 2026-08-31, 5h39m
  late). Cron minute fixed and watchdog coverage added, above.

### What remains unforceable, and how each is detected

Stated plainly, because the honest list is the point of the exercise:

| Path | Why it cannot be forced | Detection |
|---|---|---|
| CRON-02 | GitHub decides when a schedule fires. | `cron-watchdog`, daily 18:07 UTC |
| CRON-03 | A dropped firing produces no artifact of any kind. | `cron-watchdog`, daily 18:07 UTC |
| CRON-05 | Same, for the Monday retro. | `cron-watchdog`, daily 18:07 UTC |
| HUM-05 | A human not acting is a non-event. | `cron-watchdog`, open `blog-generator/*` PR older than 3 days |
| HUM-01 (partial) | A real merge to `main` can only be drilled by writing to production. | `observed` (2026-08-31) + the drill's real-git slug resolution |
| EM-10 (partial) | The no-SMTP branch needs the secrets removed to reach. | `static` + every call site is `continue-on-error` |

After this order, failures still happen — GitHub will still drop crons.
The claim is narrower and it is the one that matters: **nothing fails
silently, and nothing fails twice.**

## Acceptance discipline for the rollout itself

**The first THREE articles this pipeline ever produces get a full manual
read, end to end, by a human — regardless of what both gates say.**
Gate-clean is not the same as compliant; the 2026-07-26 audit proved that
directly (a real claim survived in 25/25 of a corpus until a human read
caught the pattern the scanner missed). Both gates existing does not retire
this requirement — it's a floor under the rollout, not a step that gets
skipped once the gates look reliable.

**Owner override, on the record (2026-07-27):** the blog relaunched with
only 1 of these 3 supervised reads complete, not 3. Stan reviewed article
1 (HOA fees) directly on a real Cloudflare preview deployment
(fc6ed1fd.igor-r.pages.dev — routes, footnotes, citations, JSON-LD, all
verified against the actual build, not a mockup) and made the call to
publish rather than wait for articles 2 and 3. This is a **stated
decision, not an oversight or a quietly-dropped requirement**: the gate
existed, was known, and was deliberately overridden by the person with
the authority to accept that risk. Articles 2 and 3 still each need their
own full manual read before merging — that part of the discipline
continues, just as PRs onto an already-live blog instead of as a
pre-launch condition.

**Owner-delegated reads, on the record (2026-07-27):** the supervised reads
for article 2 (PR #12) and article 3 (PR #17) — the two still outstanding
after the owner-override above — were delegated to the assistant rather
than performed by Stan directly. Same class of decision as the override
itself: **a stated decision by the person with the authority to make it,
not a dropped requirement.** The read still had to be real, not a rubber
stamp — full checklist, findings reported before merging, a STOP instead
of a merge if either article failed it.

**Owner-delegated read, article 6 (2026-08-01):** the first article
generated after the cron decision above — "What to Expect During Escrow
When Buying a Home" (PR #22) — was also delegated. Same standing rule:
real read (see commit `5a657be`), not a rubber stamp, gated on passing
before merge. This is the precedent the cron decision explicitly relies
on continuing for every future scheduled run, not a one-time exception.

## Site-wide fabricated-claims sweep — closed, 2026-08-03

This file is nominally the blog-generator's own README, but this entry
covers the **whole site**, not just generated articles — recorded here
because this is the only decision log this repo has, and everything else
in this multi-day sweep already lives here.

**2026-08-03 full-site fabricated-claims sweep: clean in both languages
across bundle + all static shells.** Covered, across this and the
preceding sessions: the homepage FAQ (replaced the sitewide hardcoded
FAQPage block that had no matching visible content, dropped its
"five-star reviewed" and uncited "~80% buyer-side" claims), the same two
claims cleaned from 6 more locations found while verifying (meta/OG/
Twitter descriptions, three JSON-LD schema descriptions, the `<noscript>`
fallback, `AboutGeorgePage.jsx`, a visible stat on `ContactPage.jsx`), a
named-competitor line (`ListingAlertsSection.jsx`), and the last
fabricated content on the domain — the Russian-language page's "Топ
Риэлтор" superlative badge and fabricated "5.0★ … dozens of satisfied
families" review claim, plus a stale contact email, none of which had an
English-side equivalent left to clean by the time they were found. Zero
known fabricated claims remain, verified by direct grep of the live
bundle and every static route shell, not by re-reading source and
assuming the build reflects it.

**The 5.0/17 Google-reviews badge is not part of that cleanup — it's the
inverse case, verified real, not removed.** `src/lib/reviews.js`'s
`GOOGLE_RATING`/`GOOGLE_REVIEW_COUNT` (5.0 stars, 17 reviews) and the
attributed review text in `GoogleReviews.jsx` were confirmed by the owner
against George's live Google Business listing — legitimate, source-linked,
not invented. The distinction from everything else in this sweep: those
were unsourced text with nothing behind them; this is a real number with
a real source, just not fetched live.

**Caveat, stated plainly:** hardcoded values go stale. A rating or review
count that was accurate on verification day silently drifts if the real
listing changes and nobody re-checks. This is now a standing line item in
the weekly retrospective audit (see "Automated publishing" §4, above) —
check the badge against the live listing, don't assume a 2026-07-26 (or
2026-08-03) verification date stays true forever.

## Cost

Roughly **$0.15–$0.25 per article** for the writer (`claude-sonnet-5`, two
passes: draft + self-review, ~1,800–2,200 words), plus a small additional
cost for the `claude-haiku-4-5-20251001` layer-2 review call — a fraction of
the writer cost given the model tier and that it's a single structured-
checklist call over already-generated text, not another full generation
pass.

## BLG retired as fetch-blog-data.js's active source -- 2026-07-27

**Incident:** deployment `eac8380` kept shipping a stale 2-article
`blog-articles.json` build after build. Root cause turned out to be two
separate things stacked on top of each other, not the "no API key"
hypothesis first suspected:

1. package.json's `build` script was `A && B || true && C && D && E`,
   which -- `&&`/`||` share left-to-right precedence -- parses as
   `((A && B) || true) && C && D && E`. Any failure of `A`
   (`tools/fetch-blog-data.js`) was silently swallowed by the `|| true`,
   so `vite build` ran anyway, on whatever `blog-articles.json` was
   already committed. Fixed by scoping `|| true` to only
   `generate-llms.js`, via explicit subshell grouping. See
   `tools/build-chain.test.mjs`.
2. That failure was, on this particular build, the compliance gate
   *correctly* refusing to ship a batch where 27 of 31 combined
   articles (87%) tripped the filter -- almost entirely the
   BabyLoveGrowth-sourced portion; 0 of the 4 generated articles
   tripped. That refusal was the gate doing its job; the bug was that
   its FATAL exit never surfaced (see #1).

**Decision (owner-approved):** rather than keep tuning BabyLoveGrowth's
upstream prompt against `tools/blog-compliance/`'s filter indefinitely,
BLG is retired as an active content source. `fetch-blog-data.js`'s
`main()` now takes the generated-articles-only path
(`buildAndWrite([])`) by default, regardless of whether
`BABYLOVE_API_KEY` is set or a `tools/blog-compliance/.articles-cache.json`
fixture exists on disk. The BLG fetch/fixture paths run ONLY when
`BLOG_INCLUDE_BLG` is the literal string `true`, set deliberately for a
specific build. This is a deliberate design choice, not an oversight:
retirement must not be one leftover env var away from re-entering
production -- this incident's own log was the proof it otherwise would
be. See `tools/fetch-blog-data.test.mjs` for the regression coverage.

## CLOSING ENTRY — 2026-08-03

Everything above this line documents how the system got here. This entry
is the state it was left in — after it, the system runs itself; nothing
new was built to produce this entry, only recorded, committed, and
verified.

### Final inventory

| | |
|---|---|
| Articles live | **8** |
| Topics available | **39** of 47 (~78 days runway at current cadence) |
| `_headers` rules used | **76** / 100 (~12 more articles fit, ~24 days runway — binds before the topic runway does) |
| Open PRs | **0** |
| Test count | **342** / 342 passing |
| Cron schedule | `0 14 */2 * *` — every other day, 14:00 UTC / 7:00 AM Pacific (PDT) |
| Next scheduled run | **Wednesday, 2026-08-05, 14:00 UTC / 7:00 AM PDT** |

Deploy state at close: commit `68cde16` on both `temeculavalleyhomes.us`
and `igor-r.pages.dev` (`version.json` identical on both hosts, `dirty:
false`, `buildEnv: cf-pages`). Local `main`, `origin/main`, and the
deployed commit are the same commit. Bundle: `index-3a825d3d.js` /
`index-e4f8b727.css`.

**Left deliberately untracked, not part of this session's work:** five
paths were untracked in git status before this session's first message
and remain so — `.github/workflows/conversion-monitor.yml`,
`tools/blog-compliance/run-acceptance-scan.mjs`,
`tools/blog-compliance/write-acceptance-fixture.mjs`,
`tools/blog-generator/dry-run-topic-selection.mjs` (used read-only,
extensively, throughout this session's queue checks — genuinely useful,
not touched), and `tools/monitor/`. No context on their completeness or
intended scope; committing someone else's in-progress work without that
context risks shipping something premature or broken. Not mine to decide
finished.

### Standing operations

**SUPERSEDED 2026-08-31 — this subsection is a snapshot of 2026-08-03,
kept for history.** "Auto-publishes vs. holds" below describes a
mechanism retired 2026-08-31; see "How this actually works today" at the
top of this file for current, canonical behavior. The prediction in that
paragraph ("zero have been silent so far") turned out to hold for the
mechanism's entire lifetime, not just at this snapshot — see "Automated
publishing"'s new superseded-banner for the finding that closed it out:
zero silent publishes ever happened, project-wide.

**Every other day, 14:00 UTC:** `generate-article.yml` fires (workflow_dispatch
also stays available any time). One topic is generated, self-reviewed, and
run through three gates (regex scanner, independent LLM claim review,
citation URL resolution).

**Auto-publishes vs. holds:** a run merges and publishes itself **only**
when every gate came back perfectly silent — zero findings anywhere,
including log-only ones, zero self-review corrections, every citation
resolved. Any finding at all, however minor, opens a PR and holds for a
supervised human read, exactly as it always has. Six real generation
attempts since automated publishing was enabled; zero have been silent so
far (self-review has caught a real issue — an uncited number, a broken
citation URL — on every one) — the hold path is proven live, the
auto-merge execution path is proven by unit test and by manual exercise
of the identical commands, not yet by a live silent trigger.

**Weekly retrospective audit** (compensating control for the one thing
pre-merge review no longer covers on a silent run): full six-category
read of everything auto-published that week, report-only, same verdict
scale as every article read this project has ever done. Now explicitly
includes: re-checking the Google-reviews badge (`src/lib/reviews.js`)
against George's live listing. Stan's manual fallback (Mondays) or
delegatable the same way individual reads have been.

**Queue-exhausted signal:** if `topics.json` ever runs dry, the run fails
loud — `process.exitCode = 1` plus a `::error::` GitHub Actions annotation
— never a silent green no-op. Distinguishable from a gate trip (which
opens a rejected-attempt PR) and from a real failure (generic `FATAL`
error, no annotation) by the Monday-morning signal table in the
"Automated publishing" section above.

**Three thresholds that need future action, none urgent, none silent:**

1. **`_headers` cap — RESOLVED by Batch F (Option D), no longer a
   threshold.** This read "closest, ~24 days out; 76/100 rules, 2 rules per
   article, ~12 articles of headroom left" while every publish inserted a
   concrete pair. Option D replaced all per-slug article rules with two
   shared `/blog/:slug` placeholders: the file is a fixed **12 rules**,
   publication adds none, and the count no longer grows with the article
   count at all. The dead-BabyLoveGrowth `noindex` block referenced here
   was already removed 2026-08-13. Nothing about this threshold is
   pending.
2. **Topic runway — ~78 days out.** 39 of 47 topics available. Restock
   `topics.json` before it closes; the queue-exhausted signal above is the
   backstop if this estimate is wrong, not the plan.
3. **Node.js 20 deprecation warning** on every GitHub Actions run
   (`actions/checkout@v4`, `actions/setup-node@v4` — currently forced onto
   Node 24 by GitHub, still working, but flagged in every run's
   annotations). No functional impact yet; a `node-version: '20'` bump in
   both workflow files is the eventual fix, not urgent, not silent —
   it's been sitting in the annotations of every single run this whole
   project.

## Pipeline stall diagnosis + self-review reporting fix — 2026-08-07

The two scheduled runs after the 2026-08-03 closing entry above (Aug 5,
Aug 7 — both fired, delayed by GitHub's own scheduler jitter, not skipped)
each generated a genuinely clean article and correctly held for a human
read. Diagnosis, verdict, and delegated-read authorization all happened in
one session; recorded here rather than editing the 2026-08-03 entry above,
which stays as the snapshot it was at the time.

**Verdict: working as designed, not a bug.** Every merged article PR back
to #8 was merged by `drstas-cyber` (human), zero by `github-actions[bot]`
— the auto-merge path has never executed in production, not once since it
shipped. Root cause traced to source, not assumed: `computeAllSilent()`
requires `selfReview.violationsFound.length === 0`, and the self-review
model doesn't reliably return `[]` on a clean draft — PR #27 (2026-08-07)
shows a genuinely clean draft reported back as a 1-item
`violations_found` array whose text was narration ("draft was already
clean, returned unchanged"), not a real correction. Indistinguishable
from a real 1-item correction by length alone, so `computeAllSilent`
correctly-by-construction still held the PR — for the wrong apparent
reason, forcing a human to read the actual content to tell the two cases
apart.

**Both held PRs read and merged.** PR #26 ("Preparing Your Temecula Home
for Sale," `how-to-prepare-a-home-for-sale-temecula`) — self-review's 5
claimed corrections independently re-verified as actually landed in
`content_html`, not just trusted; citations independently re-checked
against the correct Civil Code sections (1102.6 for the TDS form itself,
not the bare scope-only 1102 that tripped article 8). PR #27 ("Timing the
Sale of Your Home," `best-time-to-sell-a-home-temecula`) — the "clean"
narration confirmed true by reading the actual content, not by trusting
the mislabeled count. Both PASS, no content edits needed. Merged, published
(`setPublished.mjs` + `headersCacheEntry.mjs`), live-swept via the actual
deployed bundle and `_headers` response, not just source review. Now
**10** articles live, **80**/100 `_headers` rules used.

### The fix — structural, not another prompt instruction

`REVIEW_TOOL`'s schema (`generate.mjs`) now has two required fields
instead of one:

- `draft_was_clean` (boolean) — the model's explicit clean/not-clean
  verdict.
- `violations_found` (array) — unchanged in shape, but its description now
  demands "one entry per ACTUAL CHANGE MADE... never narration, never
  confirmations of cleanliness."

`selfReviewSchema.mjs`'s `validateSelfReview()` enforces the one rule this
whole fix exists for, in code, not in a prompt instruction hoped to hold:
`draft_was_clean: true` REQUIRES `violations_found` to be exactly `[]`.
Any mismatch is flagged as an explicit inconsistency (`report.selfReview.valid
=== false`) — this does **not** discard the run the way a gate trip or a
schema-invalid article does; the article still gets written and opens a
normal PR (a self-review reporting glitch says nothing about whether the
draft itself is fine — PR #27's wasn't). It only ever keeps
`computeAllSilent()` (`autoPublishGate.mjs`, updated to read
`draftWasClean === true` AND an empty array, both — "never guess which
field to believe") from misreading an inconsistent report as silent.
`render-report-md.mjs` renders the mismatch as its own distinct,
impossible-to-miss state in the PR body, instead of looking identical to
an ordinary correction list the way it did for PR #27.

**Proved red first, per the discipline this fix itself asked for:**
`selfReviewSchema.test.mjs` (new, 9 tests) and the "self-review:
draftWasClean + violationsFound" block added to `autoPublishGate.test.mjs`
cover exactly the three cases from the diagnosis — clean (`true` + `[]`) →
silent-eligible; narrated-clean (`true` + 1 item, the PR #27 shape) →
flagged mismatch, held; real correction (`false` + 1 item, the PR #26
shape) → held, same as always. Each file also keeps its "prove it red"
regression block: a naive `violations_found.length`-only check cannot
tell the narrated-clean case apart from a real correction — both just
look like "1 item" — demonstrating why `draft_was_clean` is a necessary
second field, not a redundant one. Full repo test suite (same scope as
the 2026-08-03 closing entry's "342/342" figure): **362/362** passing,
verified by actually running `node --test` against every `*.test.mjs` in
the repo, not assumed from the individual files run in isolation.
`npm run build` verified clean locally too.

**Acceptance check (standing rule invoked): the next article this
pipeline generates gets a full human read regardless of what `allSilent`
says** — same discipline as the `competitor_mention` scope fix above,
applied here because this changes self-review/generation behavior. The
auto-merge control-flow code was already correct by construction before
this fix (a genuinely silent run still required zero findings); what
changes is the self-review model's ability to accidentally report a
false negative on "was this clean," so the next run's silence (if any)
needs a deliberate human look before it's trusted to gate unattended
publishing again.

## Internal linking + validated link gate — 2026-08-08 (Batch B, Part 3)

From the 2026-08-07 AI SEO audit's RISK #3 (zero contextual internal
links sitewide). `prompt.md` gained a new "Internal linking" section:
articles SHOULD (not MUST) include 1–3 contextual internal links, chosen
only from a "Known live routes" list injected into the per-run user
message (`tools/blog-generator/knownRoutes.mjs` — built from
`seo-prerender.js`'s `ROUTES` plus every published article in
`blog-articles.json`, deliberately NOT from `slugs.js`'s
`getKnownSlugs()`, which includes 28 retired BabyLoveGrowth slugs that
aren't live under this pipeline). `internalLinkGate.mjs`'s
`validateInternalLinks()` enforces this in code after generation, same
"never trust the prompt instruction alone" discipline as the self-review
fix immediately above — a hallucinated internal URL discards the run
with the same `handleTrippedGate` mechanism a schema-invalid draft
already used, new `failureClass: 'internal_link_invalid'`.

**Acceptance check (standing rule invoked): the next article this
pipeline generates gets a full human read regardless of what `allSilent`
says** — both the prompt and generation/validation behavior changed.
Confirm on that read: any internal links present are genuinely relevant
(not forced in), every internal URL actually resolves live, no invented
URL survived, and no unsupported claim was introduced in the sentence
around a link.

## Self-review never validated internal links — fixed 2026-08-12

**Superseded 2026-08-31 — see "Self-review no longer validates internal
links — root-fixed 2026-08-31" below, past the next entry.** This fix and
the 2026-08-19 one after it both mitigated symptoms of the same root
cause; kept for decision history.

Real incident, both real runs since internal linking shipped: PR #28
(2026-08-09) and PR #29 (2026-08-11) each stripped every internal link the
draft pass had added, self-review reporting things like *"no known live
routes were provided for this run to validate against"* — which was true
from the self-review call's own point of view, but not because the list
didn't exist. Root cause traced to source: `selfReview()` in `generate.mjs`
never received `knownRoutesText` at all — only the draft pass
(`generateDraft()`) did. The self-review model had no list to check the
draft's links against, so the safe, defensible thing it could do was strip
all of them. The internal-link gate (`internalLinkGate.mjs`) never
malfunctioned — it's a fail-closed backstop for a hallucinated URL, not
meant to be the only thing standing between a draft and zero links ever
surviving, and until this fix it was carrying that job by accident.

**Fix:** `selfReview()` now takes `knownRoutesText` (already computed once
per run, same value injected into the draft pass) and appends the same
"Known live routes" list to its own user message. `prompt.md`'s self-review
pass instructions gained a new paragraph: keep a link verbatim only if its
URL is an exact match for an entry on the list; strip any that aren't
(replacing the link markup with its plain anchor text, never deleting the
surrounding sentence); report each stripped link as a `violations_found`
entry. Explicitly told not to strip out of caution or "clean up" a link
that already matches. (Also fixed in the same edit: the self-review call's
hardcoded instruction referenced "the six hard rules" — stale, prompt.md
has had ten since rule 8 and rule 9 were added; corrected to "ten" while
already touching that line.)

**What proves this, and what doesn't.** No live `ANTHROPIC_API_KEY` was
available to re-run the actual model against the fixed prompt and confirm
its real link-keeping judgment — same limit this file already states for
every other prompt/self-review change (see "Why seven layers," Layer 2,
and the `competitor_mention` fix above). What's proven instead: the
self-review API call now genuinely includes the list (a plumbing test
asserting the request body contains `Known live routes` and a real route
URL, which would have failed against the pre-fix code — it didn't exist to
send), and that when self-review's output already contains links matching
known routes, they survive intact into the written article
(`generate.test.mjs`, "self-review — internal-link validation"). The
internal-link gate's own existing tests (immediately above this in the
test file) already covered the fail-closed backstop for an invented link
making it through regardless of what self-review does with it — unchanged
by this fix.

**Acceptance check (standing rule invoked): the next article this pipeline
generates gets a full human read regardless of what `allSilent` says** —
self-review's actual behavior on internal links changed. Confirm on that
read: any links self-review kept are genuine exact matches to real known
routes (not something that merely looks close), and no link that should
have survived was stripped anyway.

## The 2026-08-12 fix above wasn't enough — self-review still over-strips, fixed deterministically 2026-08-19

**Real incident, live production:** PR #32 (Paloma Del Sol, 2026-08-17) —
the first real run after the 2026-08-12 fix above shipped — still stripped
six internal links, including two to real, live articles (`redhawk-...`
and `wolf-creek-...`), each citing "did not exactly match a Known live
route (extra trailing slash / mismatch)" as the reason. Verified directly
against the actual `Known live routes` text that run received: both the
draft's link and the corresponding list entry were byte-identical, trailing
slash and all. The 2026-08-12 fix correctly closed "the model had no list"
— but link-URL matching was, and still is, an LLM judgment call under that
fix, not a deterministic one, and the model can misjudge an exact match
even with the list sitting right in front of it. Caught during a
supervised read (this run wasn't perfectly silent — 10 self-review
corrections — so it held for one regardless); the article itself was fine
and got published as-is with the links manually understood to be lost, not
restored at the time.

**Fix:** link-URL validation no longer depends on the self-review model
getting a string-comparison right. `internalLinkRestore.mjs` (new,
pure, matching this directory's existing gate/helper pattern) runs
deterministically in `generate.mjs`, between `selfReview()` and
`assembleArticle()`: for every anchor in the *draft* whose href is an
exact match (via `internalLinkGate.mjs`'s own `normalize()`, now exported
so both files share one definition) to a known route, if that anchor is
missing from self-review's output, restore it — but only when unambiguous
(the anchor's exact text survives as a single, not-already-anchored
occurrence in the reviewed HTML). Anything ambiguous — text reworded away,
text appearing more than once, an already-different anchor sitting where
the old one was — is left alone and logged, never guessed at.
`internalLinkGate.mjs`'s fail-closed gate is unchanged and still runs
after this: this fix only ever adds back a link the draft already had and
the known-routes list already vouches for, never keeps something invalid.

**Deliberately narrow, by design:** this does NOT change what happens when
self-review correctly strips a genuinely invalid link (an invented slug,
a wrong domain) — those still get stripped and stay stripped. It only
recovers the "good link, wrongly removed" case the 2026-08-17 incident
actually was.

**What proves this:** 12 unit tests (`internalLinkRestore.test.mjs`)
covering the restore case (including the real redhawk/wolf-creek shape),
the correct-strip-stays-stripped case, the already-intact no-op case, root-
relative hrefs, and three distinct "don't guess" cases (ambiguous duplicate
text, reworded-away text, text already re-anchored to something else) —
each proven red first (module didn't exist) before the implementation
existed to make them pass. Plus one full-pipeline test in `generate.test.mjs`
("link-restore backstop — the real PR #32 bug, reproduced end-to-end")
using a real router with genuinely different draft/self-review mock
responses (unlike `mockAnthropicRouter`, which shares one `contentHtml`
between both passes) — proves the wiring actually fires inside `main()`,
not just the module in isolation. 31/31 `generate.test.mjs` tests passing
(up from 30), full blog-generator suite green, full build verified.

**Acceptance check:** same standing rule as 2026-08-12 — the next article
this pipeline generates gets a full human read regardless of `allSilent`,
specifically checking that any restored link is genuinely correct (points
at the right, relevant route) and that the restore log (printed by
`generate.mjs`, not currently surfaced in the PR body) doesn't show any
`skipped` entries that should have been restorable.

**SUPERSEDED 2026-08-31 — see the entry immediately below.** Both this
fix and the 2026-08-12 one above mitigated symptoms, not the cause. PR
#38 (2026-08-27) proved the pattern hadn't actually stopped: 9 links
stripped, 8 restored by this mechanism, the one miss traced to self-review
REWORDING the surrounding sentence rather than a URL judgment at all.
`internalLinkRestore.mjs` itself is NOT removed as of 2026-08-31 — it
stays wired in as defense-in-depth pending proof of the root fix below —
but self-review no longer has any reason to invoke the failure mode this
entry documents.

## Self-review no longer validates internal links — root-fixed 2026-08-31 (owner ruling item 2, manual-publish formalization)

**Supersedes both entries immediately above.** Two prior fixes (2026-08-12:
give self-review the Known live routes list; 2026-08-19:
`internalLinkRestore.mjs`, a deterministic backstop) each mitigated a
symptom without fixing the actual cause. The pattern repeated a third
time: PR #38 (2026-08-27) stripped 9 links, the backstop restored 8, and
the one miss wasn't even a URL-matching failure — self-review had
reworded the surrounding sentence, leaving no exact anchor text for the
backstop's deliberately-conservative restore logic to find. Three real
incidents (2026-08-09/11, 2026-08-17, 2026-08-27), two prior fixes, the
same failure class every time: **asking an LLM to re-judge exact URL
string equality is unreliable, even with the list in hand, even after
being told twice how to do it more carefully.**

**Root fix:** stop asking. `selfReview()` (`generate.mjs`) no longer
receives the `Known live routes` list at all, and its user-message
instruction changed from "validate every internal link... strip any that
aren't" to "leave every internal link EXACTLY as it appears — do not
re-validate, strip, or re-wrap any of them." `prompt.md`'s self-review
pass instructions carry the matching change: the old "Validate internal
links against the list" paragraph is replaced with "Do not touch internal
links during self-review," explicitly citing both prior incidents as the
reason self-review's own judgment is not trusted for this anymore (the
old paragraph is kept in a collapsed `<details>` block for history, marked
"no longer in effect"). The draft pass is UNCHANGED — it still receives
the list and is still instructed to choose only from it; only self-review
lost the (redundant, unreliable) re-validation responsibility.
`internalLinkGate.mjs` (deterministic, not a second LLM judgment call)
remains the real backstop for a genuinely wrong URL from the draft pass
itself.

**`internalLinkRestore.mjs` is explicitly NOT removed in this pass** —
marked "pending removal" in its own header comment and at its call site in
`generate.mjs`, kept wired in as defense-in-depth until the root fix
proves out against real runs. Removing a safety net in the same commit
that introduces the thing it's supposed to backstop would mean a single
bad live run has nothing left to catch it.

**Tests:** two new in `generate.test.mjs`'s "self-review no longer
re-validates internal links" block, confirmed failing before the prompt
change (the self-review request still offered the list) — one proving the
self-review request carries no `Known live routes` list while the draft
pass still does, one a real multi-link fixture (a static-page link and a
blog-article link) proving zero `violations_found` entries and zero
restore actions when self-review correctly leaves links untouched. The
pre-existing 2026-08-12 regression test (asserting self-review DID
receive the list) is inverted and kept as the guard that the list must
never come back.

**PROOF, unlike everything else in the 2026-08-31 manual-publish
formalization pass: this cannot be proven by test alone.** Self-review is
a live model call; no test can prove what the real model will do on a
real draft. Success = the next real cron run's `violations_found`
containing zero link-related entries — checked run over run, not assumed
from the code change alone. If it recurs even once, the deterministic
backstop is still there to catch it, but the root fix would need
revisiting, not just re-trusting.

## Article-shape checks hold a draft for review — 2026-12-03

**What happened.** The first supervised run after the self-review fix
(run 47103394832, PR #103) was perfectly silent and auto-merged with 13
internal links and about 1,030 words. `prompt.md` asked for 1–3 links and
1,800–2,200 words. Nothing measured either, so nothing held it. (The owner
read the article and kept it published.)

**What changed.**

1. `articleShape.mjs` measures the final article: internal links (counted
   exactly as `internalLinkGate.mjs` counts them) and words. More than
   **6** links, or fewer than **1,000** words, is a finding.
2. A finding **holds** the draft; it never rejects it. The article is
   written and its PR opens as usual. `computeAllSilent()` gained one
   condition (`report.shape.findings` empty, fails closed if absent), so
   the auto-merge step is skipped and the "held for review" email is sent.
3. `prompt.md` now says "up to 6 internal links, never more"; zero stays
   valid. The two sentences added on 2026-12-03 that said `.us` links were
   "wanted" now carry the limit in the same sentence.
4. The PR body no longer says "Still requires a human Merge to publish" on
   a silent run. It says the workflow auto-merges, and that a still-open
   PR means the auto-merge step failed.

**How the thresholds were chosen** (owner decision, against the 47
articles generated to date): 38 of 47 have 6 or fewer internal links, 41
of 47 have 1,000 or more words, 32 of 47 pass both. The word floor is a
floor, not the target: no article has reached 1,800 words (range
873–1,408, median 1,116), so a floor at the target would hold every run.
PR #103 itself clears the word floor; the link check is what would have
held it.

**Did the 2026-12-03 prompt wording cause the 13 links?** Not shown. High
counts predate it (10, 15, 26 and 11 in October; 10 on 2026-12-02), and
one run after the change proves nothing either way. Reworded regardless.

**Acceptance.** `prompt.md` changed again, so its standing rule applies:
one supervised article, full manual read.


## Self-review confused the site's own domain with the competitor — fixed 2026-12-03

**What happened.** Six article PRs in a row (#90, #93–#97) were held, and the
blog published nothing for twelve days. All three compliance layers were
clean on every one. Five of the six were held by the same mistake: the
self-review pass read the site's own domain, `temeculavalleyhomes.us`, as
the rule-7 competitor, `temeculavalleyhomes.com`.

- **#90, #96** — it stripped every internal link and rewrote the anchor
  text as plain prose. `internalLinkRestore.mjs` ran, and skipped all of
  them ("text not found unwrapped in reviewed html"): it can only re-wrap
  anchor text that survives verbatim, and the text had been rewritten.
- **#93, #95, #97** — it changed nothing, but reported 1–2
  `violations_found` entries that were notes about the links
  (`draft_was_clean: false`, consistent, so `validateSelfReview` passed).
  Each was held as "N correction(s)" for an edit that never happened.

**What changed.**

1. `prompt.md` (rule 7, "Internal linking", and the self-review section),
   the `REVIEW_TOOL` schema description and the self-review user message
   now say it outright: `.us` is George's own site and links to it are
   wanted; only `.com` is barred.
2. `reconcileSelfReviewWithDraft()` in `selfReviewSchema.mjs` compares the
   article self-review returned with the draft it was given. Identical →
   zero corrections, and whatever the model listed is kept in
   `report.selfReview.noOpEntries` (rendered in the PR body as "Not
   counted"). Different → the entries stand; and if the model claimed a
   clean draft while the text changed, the run is held as an unreported
   edit. That second direction is stricter than before.
3. `computeAllSilent()` is not touched. It reads the same two fields; they
   now describe what happened to the text.

**Not changed, deliberately.** `internalLinkRestore.mjs` is as it was. Why
it could not help #90/#96 is pinned by a characterization test
(`selfReviewOwnDomain.test.mjs`) so the limitation is on record before
anyone decides what to do about it.

**Consequence to know about.** A run that is gate-clean and whose
self-review returns the draft unchanged now qualifies as perfectly silent
and auto-merges, even if the model wrote notes. #93, #95 and #97 would
have auto-merged under this change.

**Acceptance.** This edits `prompt.md`, so the standing rule at the top of
that file applies: one supervised article, full manual read, before
further unattended runs are trusted.

Fixtures: `fixtures/self-review/pr-90.json`, `pr-93.json`, `pr-96.json` —
real `violations_found` and real reviewed articles; each file's
`_provenance` block says what is verbatim and what the pipeline did not
keep.


## Batch-build compliance filter didn't know about the generator's own demotion — fixed 2026-08-12

Real incident, discovered mid-publish while clearing the 2026-08-09/11
generator queue: "seller-closing-costs-explained" (PR #28) had a clean
Layer 1 report at generation time (`tripped: false`) because
`exclusivity:superlative` is demoted to log-only for this generator's own
articles (see "Layer 1's real-world hit rate," above) — the sentence *"this
is best done with input from your agent and escrow officer"* matched
`SUPERLATIVE_TRIGGER_PATTERN` ("best" within the context window of
"agent"), same idiom-shape gap as the already-documented "best interest"
false positive, just a sentence the narrow idiom exclusion didn't cover.
The article was merged and `published: true` on the strength of that clean
report. But `tools/fetch-blog-data.js`'s `runComplianceFilter()` — the
separate batch-build filter that actually decides what ends up in
`blog-articles.json` — called `scanArticle(a)` with **no options** for
every article regardless of source, so the same finding full-enforce-
tripped there and silently excluded the article from every build. The only
visible trace was one `console.log` line ("EXCLUDED: ...") indistinguishable
from every other routine finding log line in the same run — `published:
true`, a merged PR, and the article never actually live, with nothing
anywhere loud enough to say so.

**Fix, two parts, both required — a filter fix alone would have left the
same class of bug possible under a different disguise:**

1. **Demotion parity.** `runComplianceFilter()` now scopes
   `GENERATOR_LOG_ONLY_FINDING_KEYS` per article via a new
   `isGeneratedArticle()` predicate (`loadGenerated.js` — an article "is
   generated" if it carries a non-empty `sourceTopic`, the same field
   `schema.js` already requires on every article `generate.mjs` produces
   and BabyLoveGrowth articles never have). A generated article gets
   `scanArticle(a, { logOnlyFindingKeys: GENERATOR_LOG_ONLY_FINDING_KEYS })`
   — the exact same call generate.mjs's own `runGates()` already makes at
   generation time; a BabyLoveGrowth article always gets `scanArticle(a)`
   with no options, byte-identical to every build before this change —
   "unaffected by construction, not just by measurement," same discipline
   `GENERATOR_LOG_ONLY_FINDING_KEYS`'s own header comment already states
   for the demotion generally. **Proven, not assumed:** re-run against the
   real, gitignored 28-article frozen BabyLoveGrowth fixture
   (`.articles-cache.json`, the same one this file's prior
   "reverifications" entries used) — all 28 confirmed true BLG shape (no
   `sourceTopic`), 27/28 tripped both before and after this change, zero
   delta. Not committed as an automated test (the fixture itself is
   deliberately gitignored — see `fixture.js`'s header comment — so a
   permanent test depending on it would throw for anyone, including CI,
   without that exact local file); recorded here per this project's
   existing "reverifications" convention instead. Portable, permanent
   regression coverage for the same guarantee lives in
   `fetch-blog-data.test.mjs`'s "demotion parity" describe block, using
   the real seller-closing-costs-explained sentence directly.

2. **The invariant that makes this class of bug impossible to reintroduce
   silently**, because a filter fix only closes the one gap found today —
   `assertNoGeneratedArticleSilentlyDropped()` (new file,
   `tools/silentDropGuard.mjs`, matching `checkRejectedMarker.mjs` /
   `checkAllSilent.mjs` / `internalLinkGate.mjs`'s pattern: single-purpose,
   pure, unit-tested in isolation). Called from `buildAndWrite()` right
   before `writeArticles()`: every generated article that survived
   `mergeArticleSources()` (i.e., wasn't already dropped by a legitimate,
   already-loudly-logged slug collision) must be present in the final
   written array, by slug — if not, **the build fails loudly**
   (`blogComplianceFatal`, same mechanism the trip-rate-exceeded guard
   already uses), naming every missing article by title and slug, before
   `writeArticles()` is ever called (so the previous good
   `blog-articles.json` is left on disk untouched, not overwritten with a
   silently-incomplete one). **Proven RED first**, per this project's own
   discipline: the exact new integration test
   (`fetch-blog-data.test.mjs`, "silent-drop guard, full pipeline") was run
   against the code with the guard's call site commented out — it failed
   (`exit 0`, no FATAL, the drop genuinely silent), confirming the test
   actually catches the bug rather than trivially passing; re-enabled, the
   same test is green. That integration test spawns the real script
   against the real repo with one synthetic published-but-tripping article
   temporarily written into the real `generated-articles/` directory
   (cleaned up in a `finally`, verified gone by a following test) — the
   same "never mocked, prove the actual default path in this actual repo"
   discipline this file's existing tests already use.

Both fixes shipped together, same commit discipline as the
`competitor_mention` fix and the internal-linking fix above: a filter
change and a control-flow invariant are two different classes of risk, and
landing them separately would have left a window where the invariant
didn't exist yet to catch a *different* silent-drop cause.

**Acceptance check:** no prompt or generation-time behavior changed here —
this is entirely inside the build-time batch filter, downstream of
`generate.mjs`. The existing "next article gets a full human read" standing
rule from the two entries above already covers the next real run; this fix
doesn't independently trigger a new one. `seller-closing-costs-explained`
itself was already fixed and re-verified live the same day (reworded "best
done" → "most accurately done," no claim changed) — see the live-sweep
record for 2026-08-12 for the deploy details.

## Identity completeness gate — 2026-08-25 (hardening batch, after PR #35)

**Second real identity-block incident, this one an omission rather than a
wrong value.** PR #35 ("Living in Vail Ranch," 2026-08-23) shipped a closing
paragraph that named George and linked to `/contact/` but dropped
DRE#/brokerage/phone/email entirely — every other published article closes
with the full block. Both compliance gates came back clean (`tripped:
false`); neither was ever designed to catch this, because
`findWrongIdentity()` (`tools/blog-compliance/scan.js`) only ever compares a
*present* DRE/brokerage/phone/email against the reference and flags a
mismatch — it was never asked "is the block there at all." Caught only by
the supervised human PR read (see the Aug 21/23 held-PR read record), fixed
on the PR branch before merge, not waved through. Two real occurrences of
an identity-block gap now (the first being wrong-not-missing, the
motivating case for `findWrongIdentity()` itself) is a pattern, not a
one-off — made structural rather than relying on a third human catch.

**What shipped:**

- `findIdentityCompletenessErrors(article)` (`tools/blog-compliance/scan.js`,
  colocated with `REFERENCE` and `findWrongIdentity()` so there is exactly
  one source of truth for what "correct identity" means) — checks
  `content_html` for all four reference elements independently and returns
  one error string per missing one. Checked against **raw** `content_html`,
  not `htmlToText()`'s stripped output, so a phone/email present only inside
  an `href` (`tel:`/`mailto:`) still counts; phone matching strips every
  digit out of the whole document and checks for the reference number as a
  contiguous substring, tolerant of any formatting without a second phone
  pattern list to keep in sync with `PHONE_PATTERN`.
- Deliberately **not** folded into `scanArticle()`'s own findings/tripped —
  "a genuinely clean article" (`scan.test.mjs`) has zero identity mentions
  at all and must keep passing unchanged; a BabyLoveGrowth-shaped article is
  never contractually required to carry this exact block. Opt-in only, by
  construction, same discipline `GENERATOR_LOG_ONLY_FINDING_KEYS` already
  established for the exclusivity demotion.
- `tools/blog-generator/identityCompletenessGate.mjs` — the generator-
  specific caller, mirroring `internalLinkGate.mjs`'s exact shape
  (`{valid, errors}`) and placement in the pipeline. Wired into
  `generate.mjs` immediately after the internal-link gate, before the
  article is ever written to disk, with its own `failureClass`
  (`identity_incomplete`) alongside `schema_invalid` and
  `internal_link_invalid` in `handleTrippedGate()`'s `FAILURE_CLASSES` set —
  same fail-closed discard/hold path as every other structural gate: a
  draft missing any of the four elements never reaches `outcome:
  'generated'`, writes a rejected-attempt marker (now carrying
  `identityErrors` alongside `schemaErrors`/`internalLinkErrors`), and opens
  the standard rejected-attempt PR.
- **Not** folded into `validateArticleSchema()` (`schema.js`) directly —
  considered and rejected: `schema.test.mjs`'s `validArticle()` fixture and
  roughly twenty per-test `content_html` overrides exist to test citation
  shape/host-policy/marker-consistency, none of them about identity: folding
  the check in there would have forced every one of those tests to start
  carrying identity-block filler text with zero connection to what they
  actually verify. A standalone gate module keeps that blast radius at
  zero — the same reason `internalLinkGate.mjs` isn't inside `schema.js`
  either.
- **Red-first, verified:** `scan.test.mjs` and
  `identityCompletenessGate.test.mjs` were written and confirmed failing
  (the function didn't exist yet) before implementation; both include a
  regression fixture reproducing PR #35's exact real omission verbatim in
  shape (names George, links to `/contact/`, carries none of the four
  elements) and assert it flags all four. `generate.test.mjs` gained a full
  `main()`-level "identity-incomplete discard" describe block mirroring the
  existing schema-invalid/internal-link-invalid ones exactly (both a
  discard case and a passes-cleanly case). Full repo suite green after:
  **451/451** (`node --test` across every `*.test.mjs` under `tools/`).

**Acceptance check:** no prompt or generation behavior changed beyond adding
this fourth structural gate — the standing "next article gets a full human
read" discipline from earlier entries isn't independently re-triggered by
this change alone, since it doesn't touch the writer prompt or either
compliance gate's judgment. Not yet exercised against a live model call
(no `ANTHROPIC_API_KEY` in this session) — proven by test, same disclosed
limit this file's own "Why seven layers" section already states about any
gate before its first real run.

## Weekly retrospective, real — 2026-08-25 (hardening batch, item 2/3)

The compensating control §4 of "Automated publishing" above had committed
to since 2026-08-03 — a standing weekly six-category read of everything
auto-published that week — had, per git history, **never actually run
once** in the ~3 weeks since the decision. This entry closes that gap:
real implementation, plus a one-time catch-up backfill covering everything
currently live.

**Re-based 2026-08-31:** with the auto-publish path this audit originally
compensated for now retired (see "Automated publishing," above), this job
continues unchanged — same schedule, same six categories, same scope,
same rollback line — as the standing content-quality audit for
**everything this pipeline has published, full stop**, not specifically a
control for a gap that no longer exists. Nothing below needed to change
except the reason it exists.

### The ongoing job

`.github/workflows/weekly-retro.yml` — Monday, 15:00 UTC / 8am Pacific
(`workflow_dispatch` also available). Scope is **everything published in
the prior 7 days**, determined from git ground truth
(`tools/blog-generator/retroPublishLog.mjs`, parsing `blog: publish`/
`blog: auto-publish` commit subjects on `main`) — deliberately **not**
`jsonLd.datePublished`, which is generation time and can sit days before
the actual publish flip on a held PR (exactly PR #34/#35's own shape:
generated 2026-08-21/23, published 2026-08-25).

Four of the six categories are fully deterministic, reusing existing,
already-tested infrastructure rather than re-implementing a judgment call
this pipeline already made once (`tools/blog-generator/retroAudit.mjs`):

- **identity block** — `findIdentityCompletenessErrors()` (item 1, above)
  plus `scanArticle()`'s wrong-dre/wrong-brokerage/wrong-phone/wrong-email
  findings — catches both a missing block and a wrong one.
- **prohibited claims** — `scanArticle()`, same generator demotion options
  `generate.mjs`'s own Layer 1 already uses.
- **stats-vs-citations** — `findUncitedClaims()` (log-only candidates) plus
  a **live re-resolution of every citation URL**
  (`citationResolver.mjs`) — a genuine re-check, not a replay: a citation
  that resolved at generation time can rot (page moved, statute
  renumbered) by the time the retro runs weeks later.
- **quality/rendering** — `evaluatePublishStatus()`
  (`publishStatusReport.mjs`, already built for exactly this) plus its own
  live serve check.

The remaining two need judgment a regex cannot supply:
**fabricated speech** and **misattributed quotes** — a fresh, independent
LLM call (`retroClaimGate.mjs`), same "different model, structured
tool-use" discipline as Layer 2, asking a narrower pair of questions than
Layer 2 ever did (Layer 2 runs pre-publish and never asked about fabricated
speech at all). If `ANTHROPIC_API_KEY` is ever unset, this is **never**
silently treated as clean — every article in scope gets an explicit
`NEEDS-FIX` reason saying the check was skipped, so a missing secret shows
up loud in the report, exactly the same "don't parse logs, don't guess"
discipline this pipeline already applies everywhere else.

Per-article verdict is `CLEAR` / `NEEDS-FIX` / `REJECT`
(`computeArticleVerdict()`, pure, unit-tested independently of the I/O
around it): `REJECT` is reserved for a genuine defect on a page real
visitors are reading right now (missing/wrong identity, a real Layer-1
trip, a dead/unsupported citation, fabricated speech, a misattributed
quote, an incomplete publish sequence, or a failed live check);
`NEEDS-FIX` is real signal at lower severity (a demoted finding, an
uncited-claim candidate, an inconclusive/bot-blocked citation, or a check
this environment couldn't run). The report — rendered by
`renderRetroReport.mjs` — is **committed to `docs/retros/` regardless of
outcome**, same "a gate trip is not silent" rule as the rejected-attempt
marker mechanism: evidence must never disappear just because the run found
something. The job itself goes red ("loud if it finds anything," per
instruction) whenever any article has any finding at all, `NEEDS-FIX`
included, not just on `REJECT`.

### The backfill — 2026-08-03 → 2026-08-25

`docs/retros/2026-08-03-to-2026-08-25-backfill.md` — the one-time catch-up
for everything owed since the 2026-08-03 decision, covering all 17 live
articles (not a 7-day window; the ongoing job is what's scoped that way
going forward). Run for real against this repo, not a dry run:

- **Found and fixed a real live defect**: `seller-closing-costs-explained`
  (PR #28, published 2026-08-13) carried **zero** of DRE/brokerage/phone/
  email anywhere in `content_html`, despite naming George twice — a
  **third** real occurrence of the identity-omission gap item 1 above made
  structural, this one already live before that gate existed. Fixed in the
  same session: standard identity paragraph added, `dateModified` bumped,
  rebuilt, re-verified, deployed.
- **Found and fixed a false positive in item 1's own new gate**: two
  already-published articles write the DRE number as `DRE: 02034120` (a
  colon), a real live form the identity regex didn't yet tolerate (`#` or
  nothing, not `:`) — caught by running the backfill against real content
  instead of only synthetic fixtures, fixed with a widened regex and a
  regression test using the real colon-separated shape.
- **fabricated speech / misattributed quotes**: no `ANTHROPIC_API_KEY` in
  this session, so the automated LLM check couldn't run across all 17 —
  disclosed as its own finding per article, not silently skipped as clean.
  3 of 17 spot-checked by hand instead (chosen for risk diversity: the
  highest-citation-count article, a citation-free neighborhood guide, and
  the article the automated pass had just flagged for a real defect) — all
  three clear. The other 14 are not re-read blind; the backfill report
  documents each one's original supervised or owner-delegated read record
  (commit references) instead, per this project's own "owner-delegated
  reads" precedent — re-reading 14 articles with no new signal to act on
  would be busywork, not diligence, when the actual open gap (identity
  completeness) was already checked directly against all 17.
- **Final state**: 0 unresolved REJECTs, 1 disclosed standing gap (the
  LLM check pending a live run with the real secret, which the ongoing
  Monday job now provides automatically going forward).

### Not yet exercised

Same disclosed limit as item 1's own closing note: neither `retroClaimGate.mjs`
nor the ongoing workflow has run yet against a live model call in
production — proven by test and by the backfill's real (non-mocked)
citation-resolution and live-serve checks, not yet by a real Monday
firing. The first real scheduled (or manually dispatched) run is that
proof, same as every other gate in this pipeline before its own first
live run.

## Publish-on-merge — 2026-08-25 (hardening batch, item 3/3)

Before this, merging a held (non-silent) generator PR only did half the
job — the article landed on `main`, still `published: false`, and a human
had to remember to run the rest of the sequence by hand afterward in a
separate terminal session (`setPublished.mjs`, `headersCacheEntry.mjs`,
`fetch-blog-data.js`, commit, push — exactly what happened for PR #34/#35
earlier the same day this item was built). `.github/workflows/
publish-on-merge.yml` closes that gap: **the merge itself** now triggers
the full sequence automatically, whoever merges it and from wherever
(explicitly including the GitHub mobile app, which can't run a terminal).

### Scope and trigger

`pull_request: types: [closed]`, gated `if: github.event.pull_request.merged
== true && startsWith(github.event.pull_request.head.ref,
'blog-generator/auto-')` — real-article PRs only, never a
`blog-generator/rejected-*` marker PR (nothing to publish there). Fires for
a perfectly-silent PR too (the event doesn't distinguish who/what merged
it), which is exactly what the idempotency guarantee below exists for.

### The sequence — `tools/blog-generator/publishOnMerge.mjs`

1. **Determine the slug** from the merge commit itself
   (`getMergedArticleSlug()` — `git diff --name-only --diff-filter=A
   <sha>~1 <sha> -- src/data/generated-articles/`, excluding `.rejected/`)
   rather than trusting the PR title/body — ground truth from the actual
   diff, same "derive, don't trust a stored label" discipline as
   `topicAvailability.mjs`. Fail-closed on 0 or >1 added article files;
   never guesses. (`~1`, not `^`, for the parent ref — `^` is a cmd.exe
   escape character and gets mangled by `execSync`'s default shell on
   Windows even though the real runtime is `ubuntu-latest`; found by
   actually running this against real merge commits during development,
   not assumed.)
2. **IDEMPOTENT by construction, not a special-cased flag**:
   `evaluatePublishStatus()` (`publishStatusReport.mjs`, already built for
   exactly this) checks real repo state first. Already fully published
   (this workflow re-firing for the same PR; historically also possible if
   the since-retired auto-publish path had already handled it, see
   "Automated publishing" above) → clean no-op, nothing written, nothing
   committed. The one write this
   script can make already goes through a function that's itself a no-op
   at the target state (`setPublishedInJson`'s `changed` flag) — re-running
   this workflow twice for the same PR is always safe.
3. **`published: true`** — `setPublishedInJson()` (reused directly,
   unmodified, from `setPublished.mjs`).
4. **Shared `_headers` coverage — VALIDATED, never written** (Batch F,
   Option D) — `validateBlogArticleCacheCoverage()` from
   `headersCacheEntry.mjs`. Publication adds nothing to `public/_headers`:
   the two `/blog/:slug` placeholder rules already cover every present and
   future article, so the rule count is fixed at 12 no matter how many
   articles publish. If that shared contract is missing, duplicated, or
   carries the wrong `Cache-Control`, this script throws BEFORE flipping
   `published: true`. It propagates to a non-zero exit, which fails the
   workflow step before any commit/push (bash's default `-e`), leaving the
   article merged on `main` but `published: false` — a safe,
   visibly-incomplete state requiring a human to notice the red run and
   repair `_headers` by hand.
5. **Regenerate `blog-articles.json`** — `node tools/fetch-blog-data.js`,
   a separate workflow step gated on `already_complete == 'false'`. Not
   strictly required for the live site, since Cloudflare Pages' own build
   re-runs `fetch-blog-data.js` fresh on every deploy anyway, but it's the
   established human-publish-sequence convention this workflow is
   explicitly automating, per instruction: "flip + _headers + regenerate +
   push."
6. **One atomic commit, push** — the merge itself is the human decision,
   there's no separate judgment call to represent as two commits.

### GITHUB_TOKEN cascade note

This push uses the default `GITHUB_TOKEN`. GitHub does not trigger OTHER
workflows' `push:` triggers from a `GITHUB_TOKEN`-authored push
(loop-prevention, by design) — so this commit does **not** automatically
re-run `build-check.yml` the way a normal human push would. The site still
updates correctly (Cloudflare Pages' GitHub App integration is a separate
mechanism, not a `GITHUB_TOKEN`-triggered workflow, and deploys regardless)
— what's missing is the automatic post-publish build confirmation a human
push gets for free. Residual risk is low (`blog-articles.json`'s
regeneration is deterministic, already covered by
`fetch-blog-data.test.mjs`, and the shared-coverage validation above is
the one way this write path is known to fail) but not zero. If this ever needs closing, the
fix is a PAT-backed push instead of `GITHUB_TOKEN` — not something to
silently assume is already covered.

### First live firing (2026-08-30/31): 0-for-1, three fixes

This workflow fired for real for the first time on PR #38 (2026-08-30,
run 33363712388) and failed. It had never once completed a publish before
that night, and because it only ever runs post-merge (`on: pull_request:
types: [closed]`), ordinary CI on a branch/PR never exercises it — exactly
why the bug below went undetected through the workflow's entire existence
until it actually mattered.

**Root cause.** The checkout step declared `ref: main` with no
`fetch-depth`, so `actions/checkout@v4` cloned at its default depth of 1 —
the merge commit only, no parent. `getMergedArticleSlug()` then ran
`git diff --name-only --diff-filter=A <merge-sha>~1 <merge-sha> --
src/data/generated-articles/` to find what the PR added (see the sequence
above, step 1) — but `<merge-sha>~1` doesn't exist in a depth-1 clone. Git
returned `fatal: bad revision '<sha>~1'`, `getMergedArticleSlug()` threw,
and the step exited 1 **before any write**, exactly as the publish step's
documented fail-closed behavior above promises: the article stayed merged on
`main` but `published: false` — safe, visibly incomplete, not silently
wrong. A human (this repo's recovery pass) noticed the red run and
finished the sequence by hand.

**Fix 1 — `fetch-depth: 2`.** The merge commit checked out here IS `main`'s
tip (this workflow only ever runs post-merge), so its first parent is
exactly the second commit a depth-2 clone includes — nothing this workflow
diffs is ever more than one commit back. `fetch-depth: 0` (full history)
would also fix it and is more robust against some future change to what
this workflow diffs, but costs a full clone for a need depth 2 already
covers completely — not chosen. A textual regression guard now asserts the
checkout step declares `fetch-depth: 0` or `>= 2`
(`publishOnMergeWorkflow.test.mjs`) — since ordinary CI can't exercise this
workflow's actual run, at minimum its static shape gets checked on every
PR.

**Fix 2 — the red-run email was asserting a cause it had no evidence
for.** The original notification's `--detail` was a hardcoded Russian
string written when this workflow was built (2026-08-25), guessing the
most plausible failure mode in advance: *"вероятно, превышен лимит
_headers (100 правил Cloudflare Pages)"* ("probably the _headers 100-rule
limit"). That guess was frozen into the workflow file itself, to be sent
on **every** future red run regardless of what actually happened. On this
workflow's first real failure, it was wrong — the cause was the
shallow-checkout bug above, and `_headers` was sitting at 44/100, nowhere
near the cap. **This is the finding most worth writing down**: a
monitoring path that guesses is worse than one that reports nothing,
because it spends the reader's attention in the wrong direction — a human
reading "probably the _headers cap" goes and checks `_headers` first,
finds nothing wrong, and has learned nothing about the real problem.
Replaced with `buildFailureDetail()` (`publishOnMerge.mjs`, tested in
`publishOnMerge.test.mjs`): the publish step now runs with `set -o
pipefail` and pipes its output through `tee /tmp/publish-on-merge.log` (
`pipefail` is what makes the step still fail on `node`'s exit code through
the pipe — verified directly: `false | tee x` alone exits 0, `set -o
pipefail; false | tee x` exits 1 — without it a real failure would report
green), and the failure-email step reads that log
(`--detail-log=/tmp/publish-on-merge.log`) instead of asserting a fixed
string. `buildFailureDetail()` reports the real captured error verbatim
(capped at 2000 chars, keeping the tail — the actual thrown error is
almost always the last thing in the log, not the `npm ci` noise at the
top), with exactly one named exception: the 100-rule cap-guard error,
detected by its stable `HEADERS_CAP_EXCEEDED` code. **That detection is
dormant as of Batch F** — nothing in the publication path writes
`_headers` any more, so nothing can throw it. It is kept rather than
deleted so a future change that reintroduces a writer for that file is
already wired for diagnosis; it is not evidence that article publication
can still hit the cap. An empty or unreadable log
gets the neutral *"publish sequence failed after merge; the article is
merged on main but published:false — see the run log"* — no cause named,
because none is known.

**Fix 3 — the alert couldn't name the stranded article.** Because last
night's failure happened inside `getMergedArticleSlug()` itself, `steps.
publish.outputs.slug` was never set, and the email could only point at a
PR number. Traceable by hand for one stranded article; not for several
during a backfill. `runPublishOnMerge()` now takes an `onSlugKnown`
callback, fired the moment the slug resolves — before any read/write work
— and the CLI wires it straight to `$GITHUB_OUTPUT` (`slug=<slug>`), so a
LATER failure (the shared-coverage throw, or anything else past that point)
still leaves the slug behind for the failure email. The workflow always
passes `--slug="${{ steps.publish.outputs.slug }}"` (possibly empty)
rather than omitting the flag, so `buildNotificationEmailCli.mjs` can tell
"resolved to nothing" apart from "this caller has no slug concept at all"
(`generate-article.yml`'s unrelated generic-failure path, which never
passes `--slug` and is completely unaffected — see `buildFailureEmail`'s
three-way `slug` contract: `undefined` omits the line, `null`/empty says
*"slug could not be determined; the failure occurred before the article
was identified,"* a real string names it). That sentence is itself
diagnostic: it tells the reader the failure was early, in slug resolution,
not in the write phase.

**What's proven by test vs. not.** All three fixes are proven by unit/
regression test only — `publishOnMergeWorkflow.test.mjs` (the fetch-depth
guard, confirmed failing against the pre-fix file before this was
written), `publishOnMerge.test.mjs` (`onSlugKnown` fires before any write
and survives a later throw; `buildFailureDetail`'s three branches), and
`notificationEmail.test.mjs` (`buildFailureEmail`'s three-way `slug`
contract) — plus the idempotency path (`evaluatePublishStatus`) was
re-verified by hand to still no-op cleanly against the already-published
new-construction article. **Re-running the failed run
(33363712388) would prove nothing** — a `pull_request` re-run uses the
workflow file as it existed at the triggering ref, not this fix, so that
was deliberately not attempted. First real proof is the next generator PR
this workflow fires against for real — same disclosed limit this file
already applies to every gate before its first live firing (see this
workflow's own "0-for-1" opening line above, now closed by this entry, and
open again for whatever the next thing it hasn't yet seen turns out to
be).

### PR body: preview link + gate summary at top

A separate, small piece, wired into `generate-article.yml` itself (not
`publish-on-merge.yml`) — added specifically so a human deciding whether
to merge from the GitHub mobile app doesn't have to scroll a long report
first. Right after PR creation, a new step polls the commit's "Cloudflare
Pages" check-run (`updatePrPreviewLink.mjs`'s `pollForCheckRunSummary()`,
up to 5 minutes) and, once it completes, extracts the **Branch Preview
URL** from its HTML summary (`previewUrlExtract.mjs` —
`extractBranchPreviewUrl()`, built against a real captured summary from
PR #35's own check-run, not guessed from Cloudflare's docs; the branch URL
is stable across every push to the same branch, unlike the per-commit hash
URL, which would go stale on the next review-and-edit commit). Prepends
that link plus a one-line gate summary
(`gateSummaryLine.mjs` — "Perfectly silent" or "Layer 1: clean · Layer 2:
clean · Layer 3: TRIPPED · Self-review: 2 correction(s)") inside a marked
HTML-comment block (`buildUpdatedPrBody()`) — idempotent, replacing rather
than stacking a second block if the PR gets edited and this ever ran
twice.

No GitHub Deployments API entry exists for Cloudflare's integration on
this repo (checked directly: `repos/{owner}/{repo}/deployments` returns
`[]`), so the check-run's own HTML output is the only reachable source for
this URL — there's no structured API field to read instead.

**Deliberately never a gate**: `continue-on-error: true` on the calling
workflow step, and the script itself catches its own top-level errors and
exits 0 either way (see `updatePrPreviewLink.mjs`'s header comment). A
network hiccup or a future change to Cloudflare's summary HTML shape costs
a human the top-of-body convenience, never the underlying report — the
full detailed gate report is always still the rest of the body underneath.

### First live test

Not yet exercised against a real merge — the next held PR merged (from the
GitHub mobile app, per the instruction that specifically asked for this)
is the first real end-to-end proof, same disclosed-limit pattern as items
1 and 2 above. Proven so far: `getMergedArticleSlug()` and
`pollForCheckRunSummary()`/`extractBranchPreviewUrl()` were run for real
against this repo's actual merge commits and actual Cloudflare Pages
check-runs during development (not mocked), and the full orchestration
(`runPublishOnMerge()`) is unit-tested including the idempotent-no-op path
verified against this session's own already-published articles.

## Email notifications — 2026-08-25

Four triggers across `generate-article.yml` and `publish-on-merge.yml`,
each sending an HTML email via Gmail SMTP. **Non-gating everywhere**: every
notify step sets `continue-on-error: true`, and the composite action
itself (`.github/actions/notify-email/`) has its own internal guard as a
second, independent layer — a missing secret or an SMTP failure can never
fail or block the pipeline.

### Setup — two secrets, set by the repo owner

```
gh secret set NOTIFY_SMTP_USERNAME --repo drstas-cyber/IGOR_r
gh secret set NOTIFY_SMTP_PASSWORD --repo drstas-cyber/IGOR_r
```

Each prompts for the value interactively (safer than `--body "..."` on the
command line, which leaves the value in shell history) — paste and press
Enter/Ctrl-D. `NOTIFY_SMTP_USERNAME` is the sending Gmail address (also
used as the `from:`). `NOTIFY_SMTP_PASSWORD` is a **Gmail App Password**
(Google Account → Security → 2-Step Verification → App passwords) — not
the regular account password; Gmail's SMTP no longer accepts a bare
account password for third-party auth.

**STOP-note, stated exactly as instructed:** until both secrets exist,
every notify step no-ops cleanly — a log line
(`[notify-email] NOTIFY_SMTP_USERNAME/NOTIFY_SMTP_PASSWORD not set --
skipping...`), never a failure, never a red step. Nothing else in either
workflow is affected either way.

### Mechanism

[`dawidd6/action-send-mail`](https://github.com/dawidd6/action-send-mail)
— chosen because it's a maintained, widely-used thin SMTP wrapper
purpose-built for exactly this (Actions has no built-in mail primitive),
needs no extra runtime, and supports Gmail SMTP with an app password
directly. `smtp.gmail.com:465`, `secure: true`.

Wrapped in a local composite action, `.github/actions/notify-email/`,
rather than repeating the same ~15 lines at all 8 call sites (4 triggers ×
2 non-published-path workflows, plus the manual test workflow) — one
place owns the "check secrets, no-op cleanly, else send" logic.

### Recipient — one-line change to add George

Single recipient today: `drstas@gmail.com`, the composite action's own
`to:` input **default** (`.github/actions/notify-email/action.yml`). None
of the 8 call sites pass `to:` explicitly — they all fall through to that
one default — so adding George's address later really is a one-line
change: edit that one `default:` value (e.g. to
`drstas@gmail.com,george@...`), nowhere else.

### The four triggers

1. **Article PR opened** (`generate-article.yml`) — `📝 Новая статья ждёт
   проверки: <title>`. Body: first paragraph of the article
   (`extractFirstParagraphText()`, plain text, truncated at a word
   boundary), the Cloudflare Pages preview link (reused directly from the
   "Update PR body" step's own already-polled result — one poll, two
   consumers, not a second poll), the one-line gate summary
   (`gateSummaryLine.mjs`, reused from item 3), and the PR link (tap it to
   open the PR and merge from the phone).

   **UPDATED 2026-08-31:** this used to be gated on `all_silent !=
   'true'`, on the reasoning that a perfectly-silent run's PR opened and
   auto-merged/auto-published within the same job run, seconds apart, so
   "a new article awaits your review" would have been actively misleading
   by the time the email could be read. That auto-publish path is retired
   (see "Automated publishing," now superseded) — every real article PR
   now gets exactly this one notification regardless of `allSilent`,
   because it genuinely does await review; there's no longer a separate
   silent-publish trigger to avoid double-notifying about.

2. **Rejected-attempt PR opened** (`generate-article.yml`) — `⛔ Статья
   отклонена воротами: <topic>`. Body: the failure class
   (`deriveFailureClassLabel()` — schema_invalid / internal_link_invalid /
   identity_incomplete / gate_trip, mirroring `handleTrippedGate()`'s own
   classification), a condensed findings summary
   (`summarizeRejectionFindings()`, capped at 8 lines — non-demoted Layer 1
   findings, every true Layer 2 checklist flag with its evidence, Layer 3
   failed/unsupported citations, schema/internal-link/identity errors —
   demoted/log-only Layer 1 findings deliberately excluded, since they
   didn't cause the rejection), and the PR link.

3. **Publish completed** — `✅ Опубликовано: <title>`. **UPDATED
   2026-08-31:** fires from `publish-on-merge.yml`'s own publish step
   only, now the sole publish mechanism (only when `already_complete ==
   'false'` there — the idempotent no-op path sends nothing, correctly,
   since nothing was actually published that run); the silent
   auto-publish step in `generate-article.yml` this used to also fire from
   is retired. Body: the live URL and the `publishStatusReport` verdict
   (`evaluatePublishStatus()`, reused directly — `--skip-live`
   equivalent, i.e. the three LOCAL checks only, not a synchronous live
   fetch immediately after a push that may not have propagated yet; the
   live URL is included so Stan can tap through and check himself).

4. **Red runs** — subject prefix as of 2026-08-31 depends on
   `failureClass` (`buildFailureEmail`'s `no_article` → `🔴 Сбой
   генерации: <reason>`, unchanged; `article_stranded` → `🟠 Статья
   существует, но не опубликована: <reason>` — see the notification-
   hardening pass's decision record below for why the subject needed to
   distinguish "nothing was produced" from "an article exists but didn't
   go live"). Two independent call sites: `generate-article.yml` (gated on
   `failure()` AND neither PR type having opened — a gate trip/schema/
   link/identity discard already gets its own trigger-2 email; this
   specifically covers the failure modes that leave no PR at all, e.g.
   queue-exhausted, a missing `ANTHROPIC_API_KEY`, an uncaught exception,
   or generation succeeding but a LATER step failing) and
   `publish-on-merge.yml` (gated on `failure()` generally, always
   `failureClass=article_stranded` — that workflow only ever runs
   post-merge, so an article always already exists by the time it can
   fail). Body: as of 2026-08-31, a structured-first detail — see
   `checkGenerateFailureReason.mjs` (generate-article's side) and
   `buildFailureDetail` (publish-on-merge's side) in the notification-
   hardening pass's decision record below; both replaced an earlier
   hardcoded guess that turned out wrong on its actual first live firing.

### Content pipeline

`tools/blog-generator/notificationEmail.mjs` — four pure, unit-tested
builder functions (`buildArticlePrEmail`, `buildRejectedPrEmail`,
`buildPublishedEmail`, `buildFailureEmail`), plus the two extraction/
condensing helpers above. `buildNotificationEmailCli.mjs` is the thin,
untested-by-design glue (matching this repo's "pure core, thin I/O shell"
split everywhere else) — reads the relevant JSON/args per `--kind=`,
calls the right builder, writes `subject`/`html_body` to `$GITHUB_OUTPUT`
(the multiline body uses GitHub's own random-delimiter heredoc syntax, so
the body text itself can never collide with and truncate the block). Never
throws past its own top-level catch — a bug here costs a missing email,
never a red pipeline, same guarantee `updatePrPreviewLink.mjs` (item 3)
already established for the exact same class of convenience feature.

### Test path

`.github/workflows/test-email-notifications.yml` — `workflow_dispatch`
only, with a `kind` input (`all` or one specific template). Writes
synthetic report fixtures (one pointed at a real, already-published,
never-modified article file for the article-pr template's first-paragraph
extraction; a real already-published slug for the published template —
read-only throughout, safe to run any time) and runs the exact same
build-and-send path as production, with a `[ТЕСТ]` subject prefix so a
real test email is never mistaken for a real pipeline notification. Proves
two different things depending on whether the secrets exist yet: **before**
they exist, it proves the no-op behavior (a clean log line, no failure);
**after**, it proves the whole path end-to-end including real SMTP
delivery — the templates were all rendered and verified locally against
these exact fixtures during development (see the CLI's own stdout capture
in this session's record), and this workflow is the same path, running in
the real CI environment.

**The real end-to-end (a genuine cron-triggered or merge-triggered email)
waits for the two secrets plus the next real cron/merge event** — not yet
exercised in production, same disclosed-limit pattern as items 1-3 of the
prior hardening batch before their own first live runs.
