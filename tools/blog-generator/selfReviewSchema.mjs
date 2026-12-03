// Validates the self-review tool call's own internal consistency --
// structural, not prompt-hopeful (owner decision, 2026-08-07, see
// tools/blog-generator/README.md "Self-review reporting fix"). Extracted
// into its own file matching checkRejectedMarker.mjs's pattern:
// single-purpose, unit-tested in isolation, not inline logic a
// future reader has to untangle from generate.mjs's main().
//
// Root cause this exists to fix: the self-review tool schema used to have
// one field, violations_found, with a free-text instruction ("empty array
// if the draft was already clean") the model was expected to just follow.
// It didn't always: PR #27 (2026-08-07) shows a genuinely clean draft
// reported back as violations_found: ["No hard-rule violations found ...
// Draft was already clean ... returned unchanged"] -- a narration
// masquerading as a 1-item correction list. autoPublishGate.mjs's
// selfReviewSilent check (violationsFound.length === 0) correctly held
// that PR for a human read, for the wrong reason: it looked like a real
// correction, not a reporting quirk, and a human had to read the actual
// content_html to discover the two were the same "nothing changed" case
// dressed up two different ways in adjacent runs' reports (PR #26 legitimately
// found and fixed 3 real issues; PR #27's "correction" was nothing at all).
//
// Fix: two fields now, draft_was_clean (boolean) and violations_found
// (array), with an explicit code-enforced consistency rule instead of a
// hoped-for prompt instruction -- "structural not prompt-hopeful" per the
// owner's own framing of this fix. draft_was_clean=true paired with a
// non-empty violations_found is flagged HERE, deterministically, as a
// schema-validation failure -- never silently trusted, never guessed at.
// This does not discard the run (see generate.mjs -- the article still
// gets a real PR); it only ever affects report.selfReview.valid, which
// autoPublishGate.mjs reads to keep the run from being misclassified as
// silent.
export function validateSelfReview(reviewed) {
  const errors = [];

  if (!reviewed || typeof reviewed !== 'object') {
    return { valid: false, errors: ['self-review output is not an object'] };
  }

  if (typeof reviewed.draft_was_clean !== 'boolean') {
    errors.push(`draft_was_clean must be a boolean, got: ${JSON.stringify(reviewed.draft_was_clean)}`);
  }

  if (!Array.isArray(reviewed.violations_found)) {
    errors.push(`violations_found must be an array, got: ${JSON.stringify(reviewed.violations_found)}`);
  }

  // The one rule this whole file exists to enforce: draft_was_clean=true
  // REQUIRES an empty array. Only checked once both fields are confirmed
  // to be the right shape above -- a malformed report already fails for
  // that reason and doesn't need a second, possibly-confusing error about
  // a mismatch that can't even be evaluated yet.
  if (
    reviewed.draft_was_clean === true &&
    Array.isArray(reviewed.violations_found) &&
    reviewed.violations_found.length > 0
  ) {
    errors.push(
      `draft_was_clean is true but violations_found has ${reviewed.violations_found.length} entr${reviewed.violations_found.length === 1 ? 'y' : 'ies'} -- these two fields disagree about whether the draft was clean. Fails closed: never guess which field to believe, hold for a human read. Reported entries: ${JSON.stringify(reviewed.violations_found)}`,
    );
  }

  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------
// reconcileSelfReviewWithDraft (2026-12-03) -- "a correction that changes
// no text is not a correction."
//
// Why this exists: validateSelfReview() above only checks the model's two
// report fields against EACH OTHER. It never checks either against the
// one thing that is not an opinion: whether the article self-review handed
// back actually differs from the draft it was given. Three PRs in a row
// showed that gap is real:
//
//   PR #93 (2026-11-24), #95 (2026-11-27), #97 (2026-12-02) -- self-review
//   returned the draft byte-for-byte unchanged, with draft_was_clean=false
//   and 1-2 violations_found entries that were pure narration ("links left
//   exactly as drafted", "No rule 1-10 content violations found
//   otherwise"). The two fields agreed with each other, so the report was
//   "valid", and every one of them was held as "N correction(s)" for an
//   edit that never happened.
//
// This is the same PR #27 failure the two-field schema was built for, one
// level down: the model can narrate into violations_found AND set
// draft_was_clean=false consistently. No further field asked of the model
// can fix that -- so stop asking the model and compare the texts.
//
// What it does, deterministically:
//   - Compares every article field of the draft against the same field of
//     the RAW self-review output (before internalLinkRestore runs -- a
//     link self-review stripped and the backstop then restored is still a
//     real self-review edit and still counts).
//   - Nothing changed  -> the run reports draftWasClean=true and
//     violationsFound=[]. Whatever the model wrote is kept verbatim in
//     noOpEntries for the audit trail, and is never counted.
//   - Something changed -> the model's entries stand exactly as reported.
//     If the model CLAIMED a clean draft (or listed nothing) while the
//     text did change, that is an unreported edit: fails closed --
//     draftWasClean=false, valid=false, with an explicit error naming the
//     changed fields. This direction is stricter than before, not looser.
//
// What it deliberately does NOT do: it does not try to decide which of
// several entries are "real" when the text did change (PR #94 mixed real
// edits with narration in one entry -- no code can split that honestly).
// Any change at all keeps every entry and holds the PR.
//
// computeAllSilent() is untouched by this. It still demands
// draftWasClean === true and zero violations; this function only makes
// those two inputs describe what actually happened to the text.
//
// Pure, no I/O. `fields` is the list of article keys to compare
// (generate.mjs passes ARTICLE_TOOL_SCHEMA's own property names, so the
// comparison can never drift from the schema).
// ---------------------------------------------------------------------
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

export function changedArticleFields(draft, reviewed, fields) {
  return (fields || []).filter((f) => canonical(draft?.[f]) !== canonical(reviewed?.[f]));
}

export function reconcileSelfReviewWithDraft({ draft, reviewed, fields }) {
  const base = validateSelfReview(reviewed);
  const reported = Array.isArray(reviewed?.violations_found) ? reviewed.violations_found : [];

  // Nothing to compare against, or a malformed report: change nothing,
  // pass the existing validation result through. Never infer "clean" from
  // a comparison that could not actually be made.
  if (!draft || typeof draft !== 'object' || !reviewed || typeof reviewed !== 'object' || !Array.isArray(fields) || fields.length === 0) {
    return {
      draftWasClean: reviewed?.draft_was_clean,
      violationsFound: reported,
      noOpEntries: [],
      changedFields: null,
      valid: base.valid,
      errors: base.errors,
    };
  }

  const changedFields = changedArticleFields(draft, reviewed, fields);

  if (changedFields.length === 0) {
    // The article is identical to the draft. There were, as a matter of
    // fact, zero corrections -- whatever the report fields say.
    return {
      draftWasClean: true,
      violationsFound: [],
      noOpEntries: reported,
      changedFields,
      valid: true,
      errors: [],
    };
  }

  const errors = [...base.errors];
  if (reviewed.draft_was_clean === true || reported.length === 0) {
    errors.push(
      `self-review changed the article (${changedFields.join(', ')}) but reported no correction (draft_was_clean=${JSON.stringify(reviewed.draft_was_clean)}, ${reported.length} entr${reported.length === 1 ? 'y' : 'ies'}). Fails closed: an unreported edit holds for a human read.`,
    );
  }

  return {
    draftWasClean: false,
    violationsFound: reported,
    noOpEntries: [],
    changedFields,
    valid: errors.length === 0,
    errors,
  };
}
