# Lifters Ledger

Lifters Ledger is a strength-training system of record that lifters use through their AI assistant. These
are the words it uses for what a lifter does, what a program asks for, and what Lifters Ledger promises
about the record. Each entry says what a thing is, not how it is built.

## Exercises

**Exercise**:
One distinct movement in the catalog, such as the barbell bench press or the dumbbell bench press.
Two movements are different exercises when their loads aren't comparable.
_Avoid_: lift, movement (as a name for a catalog entry). "Lift" is fine in conversation.

**Alias**:
Another name that means exactly one exercise. A name that could mean two exercises is not an
alias; it gets candidates and a question.
_Avoid_: nickname, synonym

**Catalog version**:
The edition of the exercise catalog in force when something was recorded. Exercise identities never
change between editions, but a name's meaning can, so each record keeps the edition it was made
under.
_Avoid_: catalog revision

**Substitution**:
A ranked suggestion of exercises that could replace one, for a stated reason (equipment, fatigue,
discomfort, skill). A substitution changes nothing and never carries a load over.
_Avoid_: alternative, replacement (for the suggestion itself)

**Swap**:
Replacing one exercise with another in a single workout session. The replacement takes over the
slot's targets for that session only; the program is unchanged, and sets already logged stay with
the original exercise.
_Avoid_: substitution (for the act), program edit

## Workouts and sets

**Workout session**:
One workout as it was performed, on one local date. It is either ad hoc or started from a
template. Its status is one of:
- **in progress**: still being logged
- **completed**: finished as intended
- **partial**: finished, but some planned work was skipped
- **abandoned**: stopped early

A lifter has at most one program workout in progress at a time; ad hoc sessions can run alongside.
_Avoid_: workout (alone, when it could mean the template), session (alone, when it could mean the
sign-in)

**Exercise occurrence**:
One exercise as performed within one workout session. Sets belong to an occurrence. An occurrence
started from a template points at the slot whose targets it follows. It is never a planned or
scheduled workout.
_Avoid_: occurrence (alone), scheduled occurrence, entry

**Set**:
One continuous bout of an exercise, recorded with its reps, load, effort and type. Anything not
stated is unknown, never zero. A correction makes a new revision and keeps the old one; a set
logged by mistake is voided, not erased.
_Avoid_: rep (for the bout), round

**Work set**:
A set that counts toward a prescription: a working, top, back-off, AMRAP or failure set, completed
and not voided. Warm-ups, drop sets, myo-reps, clusters and sets of unknown type don't count. The
rule lives in `src/domain/work-sets.ts`.
_Avoid_: hard set, effective set

**Warm-up**:
A set done to prepare for work sets. It never counts as work.
_Avoid_: ramp set, feeder set

**Load**:
The weight on a set: a value, a unit (lb or kg) and a load basis. A missing value or unit stays
unknown.
_Avoid_: weight (when the basis matters), resistance

**Load basis**:
What the load number measures: the total external load, per hand, per side, added to bodyweight,
assistance, a machine's display number, bodyweight only, or unknown. Loads on different bases
aren't comparable.
_Avoid_: load type, weight mode

**RIR**:
Reps in reserve: how many more reps the lifter believes they could have done. It is a self-report,
noisy by about a rep.
_Avoid_: reps left, buffer

**RPE**:
Rating of perceived exertion, out of 10. It is stored with the scale it was given on, because an
RPE on the RIR-based scale and an RPE on another scale don't mean the same thing.
_Avoid_: effort (when RIR is meant), intensity

## Programs

**Program**:
A lifter's plan of training, as a series of program versions. A lifter has at most one active
program.
_Avoid_: plan (for the stored thing), routine, split

**Program version**:
One fixed revision of a program. It never changes once activated; an edit makes a new version.
Sessions started from it keep its targets forever.
_Avoid_: program revision, draft

**Program preview**:
A proposed program or edit, shown for review before anything is committed. Only activation, with
its confirmation, turns a preview into a program version.
_Avoid_: draft, pending program

**Template**:
One named workout within a program version, such as "Upper A". It holds an ordered list of slots.
_Avoid_: day, workout (for the plan), session

**Slot**:
One place in a template: the exercise to do there, its role (main or accessory) and its
prescription.
_Avoid_: exercise (for the place), line

**Prescription**:
The targets a slot sets: the number of work sets, a rep range, an RIR target and a rest range.
Lifters Ledger never prescribes a weight.
_Avoid_: target (alone), plan

**Rotation**:
How Lifters Ledger picks the next workout: the template after the one most recently started from the
program, whatever the calendar says. A missed day shifts the rotation; nothing doubles up.
_Avoid_: schedule, calendar, scheduled occurrence

**Goal**:
What the lifter is training for: hypertrophy, strength or general. Programs and substitutions use
the same three words. "General strength" and "manual" are older names for strength and general.
_Avoid_: objective, focus (for this setting)

**Preset**:
A named style of programming that a lifter chooses, such as balanced hypertrophy, low-volume
high-effort, strength emphasis, or manual. Each preset is labelled default, opt-in or manual.
_Avoid_: method, brand or person names ("Heavy Duty", "RP")

**Kind of equipment**:
One of five words a lifter uses for what carries the load: barbell, dumbbell, machine, cable or
bodyweight. Coarser than an equipment item (a "machine" is any of thirty). A lifter's preferred
kinds are taken wherever one fits a slot of a generated program.
_Avoid_: modality, implement (outside the code), equipment type

**Variation**:
Another generated program from the same answers: the same layout and targets, with other lifts
where the choice was close. Sets can differ where the session's time is tight. Variation 0 is the
standard plan; a number always gives the same plan. It is chosen when a program is drafted, never
rotated week to week. **Another version** of a draft (the preview card's second button) is the
next variation whose lifts differ from it, drafted from the answers that draft was made with; the
draft it replaces is closed.
_Avoid_: shuffle, randomize, rotation

**Policy**:
The versioned set of rules and numbers behind a preset or a decision. A program version records the
policy version it was generated under.
_Avoid_: algorithm, settings

## Evidence

**Evidence**:
A study, position stand or practitioner method that Lifters Ledger has read and appraised. A practitioner
method is recorded for lineage and is never evidence on its own.
_Avoid_: research, source (alone), science

**Claim**:
One statement a policy relies on, with its claim basis and the evidence behind it.
_Avoid_: rule, fact, finding

**Claim basis**:
How well a claim is supported:
- **empirical**: a reviewed study supports it directly
- **coaching inference**: a reasonable step beyond what a study tested
- **product default**: a number Lifters Ledger chose, adjustable, not evidence
- **hypothesis**: experimental, to be validated before it is trusted

_Avoid_: confidence (that rates evidence, not claims), evidence level

## The record

**Stated reference**:
What a lifter says they currently lift for an exercise: a load and reps, and when they did it if
they said. One per exercise; stating again replaces it. It is a statement, not a set: it is in no
workout, no count and no history, and start guidance uses it only for an exercise with no logged
work sets.
_Avoid_: starting weight (for the record), estimated max, baseline, PR

**Receipt**:
Lifters Ledger's record that one write committed, and what it committed. Only a receipt makes "saved" true.
_Avoid_: confirmation, acknowledgement, success message

**Operation ID**:
The identifier the caller gives a write so that a retry returns the original receipt instead of
writing twice. It is unique per lifter and per tool.
_Avoid_: request ID, idempotency key

**Confirmation**:
A short-lived, single-use token that Lifters Ledger issues for one lifter and one intent, such as
activating a previewed program or closing the account. The destructive step needs it back. A
confirmation that is wrong, someone else's, for another intent, expired or already used is
**stale**, and the step changes nothing.
_Avoid_: receipt, approval, consent

Note: a stale confirmation always carries `STALE_CONFIRMATION` in the error details. The top-level
code differs by tool, as a kept contract: `INVALID_INPUT` for `account_delete`, `STALE_PREVIEW`
for `program_activate` (`src/storage/confirmations.ts`).

## Accounts and access

**Account closure**:
What deleting an account does at once: the account is closed, every connected AI client is signed
out, and nothing can be read or written. The data waits for the grace period, then is purged.
_Avoid_: deletion (when the data is still there), deactivation

**Purge**:
The permanent removal of all of a closed account's data, after a 7-day grace period. It cannot be
undone.
_Avoid_: deletion (alone), wipe, erase

**Restore**:
Signing in again during the grace period, while still on the allowlist, which reopens a closed
account with everything intact.
_Avoid_: undelete, recover, reactivate

**Allowlist**:
The list of people allowed to use Lifters Ledger during the closed beta. It is checked at sign-in and on
every request, so removing someone cuts them off at once.
_Avoid_: whitelist, invite list, beta list
