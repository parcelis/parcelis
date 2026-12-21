# Shared required fields and active validation · #604

## Goal

Give people a consistent way to see what a form needs, correct mistakes as they type, and recover from a failed save without losing work. Give developers one implementation of that behavior for pages, drawers, dialogs and inline editors.

[Issue #604](https://github.com/parcelis/parcelis/issues/604) delivers the shared components, form integration, two working examples, tests and documentation. The [project README](https://github.com/orgs/parcelis/projects/2) defines the interaction contract. The remaining migrations belong to #605–#615. Existing forms change only when they adopt the pattern or share a migrated component.

**Proposed pilots** are the note composer and editor (#615) and the two-step tenant drawer (#607). Notes exercises a single text field with multiple submit buttons. Tenants exercises create/edit differences, dependent fields, step navigation and duplicate-email recovery. Confirm these choices with the issue owners before editing shared drawers. Track the covered paths on both issues and leave their remaining work open.

## Required changes

| Area                      | Implementation                                                                                                                                                                                                | Boundary                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Shared UI                 | Add field, label and error primitives in `packages/ui/src/components/form-field.tsx`. Export through `packages/ui/src/index.ts`.                                                                              | Accessible presentation only. Existing controls keep their current defaults.                                                 |
| Web forms                 | Add a typed `useParcelisForm` hook and field binding under `apps/web/components/forms/`. Put pure conversion, error and path helpers in `apps/web/lib/`.                                                      | React Hook Form owns editable values, touched state, errors and submission. Feature components own navigation and mutations. |
| Validation                | Reuse Zod schemas from `packages/schemas/src`. Extract a shared predicate where a refinement also drives required state.                                                                                      | Keep the accepted payloads, defaults, transformations and API rules stable.                                                  |
| Dependencies              | Add `react-hook-form` and `@hookform/resolvers` to `apps/web/package.json` with pnpm. Check compatibility with the installed React and Zod 4 versions. Commit the generated lockfile with the implementation. | Keep both libraries out of UI, API and schemas. Reuse the existing Zod dependency.                                           |
| Feature integration       | Migrate the two pilots and update every caller affected by a prop change.                                                                                                                                     | Preserve permissions, pending states, upload behavior, cache refreshes and existing success flows.                           |
| Verification and guidance | Add focused helper and browser tests, update contributor instructions and dependency records, and publish the corresponding user guide changes.                                                               | Verify behavior before other feature branches copy the pattern.                                                              |

## How to apply the pattern to another section

1. Find all routes, drawers, dialogs and inline actions that create or edit the record. Trace each action from its submit handler to its shared schema and router. Start with the feature issue’s inventory, which was written against `92a49d6`. Check current code before relying on it.
2. List the visible controls, context values, defaults and conditional fields for each action. Decide how an empty control maps to the payload. Record any UI, Zod or server disagreement in the feature issue before changing behavior.
3. Initialize one form per independent editing session with its schema, initial values and action context. Use a typed field path for each binding. Use `register` for native inputs and `Controller` for controlled widgets. Forward the ref to the focusable element.
4. Wrap each input in the shared field. Supply its label, required state, hint, section and any dependent paths. Use the same required state for the visible marker and accessibility attributes.
5. Connect every way to submit, including Enter and footer actions, to the same handler. Use step validation for Next, full validation for final Save and the existing draft contract for autosave. Preserve the server as the final authority.
6. Replace the old local validation, error flags and focus logic once the new path covers them. Keep feature-specific behavior such as payment eligibility, image upload or record selection in the feature.
7. Test create and edit together, including alternate entry points. Update the feature inventory, behavior tests and user guide. Report remaining forms explicitly.

For example, a future invoice editor can bind `items.2.description` to the third row’s description if that is the current schema path. The shared field associates the label and error. The editor supplies the row identity and knows how to reveal it. The schema decides whether the value is valid.

## Repository impact and migration map

The direct impact of #604 extends beyond the two pilot files. The shared notes drawer appears in properties, units, tenants, applications, leases, invoices and maintenance. The tenant drawer also opens inside lease creation. Verify those consumers without migrating the surrounding forms. The other changes below are follow-up work.

| Issue                                                   | Area                                  | Adoption and compatibility checks                                                                                                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [#605](https://github.com/parcelis/parcelis/issues/605) | Properties                            | Coordinate the shared `PropertyDrawer` with #606. The drawer expects a unit while the schema defaults to an empty array. Preserve the UI policy pending a documented decision.                                                       |
| [#606](https://github.com/parcelis/parcelis/issues/606) | Units                                 | Share bindings between embedded rows and standalone create/edit. Validate supplied rows, preserve zero and keep errors with the correct row after deletion or reordering.                                                            |
| [#607](https://github.com/parcelis/parcelis/issues/607) | Tenants                               | Reuse the pilot for all drawer callers. Audit the separate emergency-contact action, where first name is required even though the tenant form allows an empty contact.                                                               |
| [#608](https://github.com/parcelis/parcelis/issues/608) | Accounts, profiles and authentication | Keep registration confirmation as an explicit form rule. Exclude confirmation from the registration payload. Preserve sign-in and edit-specific requirements.                                                                        |
| [#609](https://github.com/parcelis/parcelis/issues/609) | Leases                                | Separate wizard steps, direct create, incomplete draft updates and finalization. Allow zero draft shares where permitted. Validate completed allocations before finalization and send only the existing ID and revision to finalize. |
| [#610](https://github.com/parcelis/parcelis/issues/610) | Invoices                              | Bind repeated charges and aggregate errors. Preserve permitted zero rates and totals, optional descriptions and server balance checks.                                                                                               |
| [#611](https://github.com/parcelis/parcelis/issues/611) | Payments                              | Reject blank and zero payment amounts. Preserve payer selection, reversal rules and server eligibility feedback. Avoid inventing a reference field.                                                                                  |
| [#612](https://github.com/parcelis/parcelis/issues/612) | Maintenance                           | Revalidate unit choices after property changes. Preserve requester context, optional scheduling and upload constraints.                                                                                                              |
| [#613](https://github.com/parcelis/parcelis/issues/613) | Applications                          | Document the stricter create-address UI versus optional schema address. Agree how to handle blank income before replacing the current blank-to-zero conversion. Explicit zero remains valid.                                         |
| [#614](https://github.com/parcelis/parcelis/issues/614) | Organization settings                 | Derive SMTP password requirements from the selected configuration and saved-password state. Keep the router check and never prefill a stored secret.                                                                                 |
| [#615](https://github.com/parcelis/parcelis/issues/615) | Notes, feedback and inventory         | Extend the note pilot to remaining feedback flows. Check screenshot validation and review all editable surfaces for omissions.                                                                                                       |

Maintain a checklist in #615 with route or caller, action, component, schema, owning issue, migration status and verification. Search for forms, submit handlers, mutation buttons and inline editing state, then walk navigation and permission-specific entry points. Give each uncovered form an owner or a reason it is inapplicable. Keep automatic single-choice selection and Tab navigation coordinated with [#475](https://github.com/parcelis/parcelis/issues/475).

**Unchanged by default.** No database migration, seed, worker, job, email, storage, authorization, REST or tRPC contract changes are planned. Avoid global CSS overrides and a root-level form provider. Check that modules imported by the API remain free of React and browser dependencies. A newly discovered domain rule needs a separate decision, explicit contract tests and applicable API documentation.

## Implementation sequence

### 1. Establish the baseline and field rules

- Confirm pilot ownership, review current schemas and record the existing create/edit payloads and success paths. Include blank optional values, unchanged edits and server failures. Use these examples to compare the migrated payloads.
- Install with `pnpm --filter @parcelis/web add react-hook-form @hookform/resolvers`. Review the lockfile and update `DEPENDENCIES.md` with purpose and scope.
- Define typed metadata keyed by the form input paths. Allow an explicit boolean or a predicate of current values, action and context. Keep the label text in the feature. Avoid trying to infer requiredness by inspecting Zod internals.
- When a condition is shared, export a pure predicate from `@parcelis/schemas` and call it from the existing refinement and the UI. For example, the tenant reason is required for REVIEW. Test that extraction leaves accepted inputs and issue paths unchanged.

| Value kind                       | Rendering and conversion rule                                                                                                                                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Required user input              | Show a small muted `* (REQUIRED)`. Accept a valid prefill without forcing an edit. A UI prefill alone does not make the schema field optional.                                                  |
| Optional string                  | Leave unmarked. Convert blank optional email or minimum-length strings to omission only when omission is allowed. Validate populated values.                                                    |
| Nullable or cleared field        | Send explicit `null` where the key must be present or clearing requires it. Preserve the distinction between clearing and leaving an edit unchanged.                                            |
| Defaulted or supplied by the app | Omit to invoke a Zod default where appropriate. Validate IDs, revision, subject and context with the payload. Leave hidden, disabled and automatically satisfied fields unmarked.               |
| Boolean or number                | Preserve `false` and allowed `0`. Detect blanks before conversion. Reject malformed values and non-finite numbers. A required boolean does not imply consent must be true.                      |
| Date or currency                 | Retain partial text while editing. Use the existing date-only or instant semantics and currency units of the action. Convert once, reject invalid precision and test date boundaries and cents. |
| Conditional or repeated value    | Recompute required state when dependencies change. Remove obsolete errors. Preserve or omit inactive values according to the action. Validate each supplied row and any array-wide rules.       |

Audit whitespace separately. Follow each schema’s existing trimming behavior. Record gaps where whitespace passes a nonempty rule and obtain agreement before strengthening shared contracts.

### 2. Build accessible shared fields

- Compose the existing `Label`, `Input`, `Textarea`, selects and other Parcelis controls. Use stable unique IDs for the control, hint and message. Connect `htmlFor` and merge existing `aria-describedby` IDs with the error ID only while the message exists.
- Render the marker beside the label, hide redundant decorative text from assistive technology and expose native `required` or an appropriate `aria-required`. Use `fieldset` and `legend` for grouped choices. Avoid forcing a required boolean checkbox to be checked.
- Use `noValidate` on the form so native popups cannot bypass the shared experience. Set `aria-invalid` only for displayed errors. Show a short corrective message below the control and a red outline with a distinct visible focus indicator. Preserve hint text and announce changes without duplicate live announcements.
- Use existing tokens and Flexbox. Test wrapping, light and dark modes, keyboard focus and drawer scrolling. Keep styles scoped to opted-in fields.

### 3. Implement validation timing, navigation and recovery

Use `useForm` with `zodResolver`, `mode: "onTouched"`, `reValidateMode: "onChange"` and `shouldUnregister: false` for retained steps. Separate raw input and parsed output types with `z.input` and `z.output` where transforms differ. Apply adapters before parsing. Submit parsed output once. Never send form-only metadata.

| Event                                               | Expected result                                                                                                                                                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open or load a record                               | Initialize from one stable snapshot. Show required markers immediately. Leave initial values visually neutral.                                                                                                   |
| Leave a field                                       | Mark it touched and validate. Show “Enter an email address.” for an empty required email and a format-specific message for malformed input.                                                                      |
| Edit after blur or failed submission                | Revalidate on change, including fields revealed by a failed Next. Clear corrected errors promptly.                                                                                                               |
| Change a dependency                                 | Recompute affected rules and revalidate affected paths. Keep newly applicable untouched fields neutral until blur or an attempted action. Clear errors that no longer apply.                                     |
| Next or forward step selection                      | Validate the current step and its cross-field rules. Track attempted paths explicitly because a step trigger alone does not mark them touched. Block advancement on error. Allow Back without discarding values. |
| Final Save                                          | Validate all applicable steps, reveal all errors and focus the first. Prevent duplicate requests while pending. Keep invalid actions available so the user can discover errors.                                  |
| Draft or autosave                                   | Run the dedicated draft schema. Preserve incomplete data and revisions. Do not mark final fields touched or block saves on final-only rules.                                                                     |
| Close, reopen, change record or finish successfully | Reset values from the intended snapshot, touched state, attempted paths, client and server errors, pending focus and mutation state. Ignore stale responses. Avoid resetting dirty inputs on background refetch. |

**Step validation.** Use named paths with `trigger` for simple steps. Where final-only requirements would suppress step refinements, compose a step schema from shared rules. Keep attempted-step state separate from final submit state. Test a cross-field rule while an unrelated required field is still empty.

**Focus and compound controls.** Disable automatic error focus when using the shared focus coordinator. Resolve the first actionable error in visual order. Reveal its tab, step or collapsed parent, wait for its control ref to mount, then focus and scroll within the correct container. Keep focus inside the drawer. If no field is actionable, focus the form alert. A date picker, address widget, upload or checkbox group counts as one logical field. Check focus after it settles, including owned portal content, before reporting blur. Test mouse selection, Escape and Tab out.

**Nested fields.** Use `useFieldArray` with stable row keys and current indexed paths. Map Zod path segments to registered names, handle array-level messages at the group, and recompute paths after row operations. Reject stale server paths after reorder unless the submitted row can be identified safely.

**Server failures.** The current formatter in `apps/api/src/router/trpc.ts` exposes `data.reason`. Reuse existing typed reasons and feature guards where available. Map known errors to registered paths with `setError` and route them through the same focus logic. Clear field-specific server feedback when its submitted value changes. Keep unrelated edits intact. Use a safe form-level message for unknown, inaccessible or non-field errors. Never display raw database errors, stack traces or untrusted paths. Preserve input and allow retry.

### 4. Deliver the simple pilot in Notes

- In `apps/web/components/notes-drawer.tsx`, bind the composer and active inline editor as independent forms. Use `createNoteInputSchema` with the existing subject and `updateNoteInputSchema` with the note ID. Keep the drawer session token outside the payload.
- Validate the trimmed body against the existing 1–5,000 character rule. If the subject union produces a root error for a body failure, reuse a shared body schema for field feedback and validate the complete subject on submit.
- Route both the send icon and footer action through the same create handler. Remove invalid-only disabling for blank drafts and edits. Keep permission and pending restrictions. Preserve multiline typing.
- Retain session guards and success invalidation. Clear only the submitted draft on success. Canceling an edit must leave the composer intact. Test a late response after switching subjects and smoke-test all seven subject types.

### 5. Deliver the complex pilot in Tenants

- Update `apps/web/components/tenant-drawer.tsx` and its callers in `tenant-record-drawer.tsx` and `apps/web/app/(authenticated)/{tenants/page,tenants/[id]/page,leases/new/page}.tsx`. Move live scalar values out of the parent `form` / `onFormChange` loop into one form instance. Pass stable defaults, record identity, assessment snapshot and submission callbacks. Keep image lifecycle and mutation ownership intact.
- Use `createTenantInputSchema` for creation and `updateTenantInputSchema` for updates. Preserve `toTenantUpdateInput` semantics by adapting before validation, including ID and omitting unchanged assessments. Keep raw display values available on failure. Ensure create never sends edit-only fields.
- Validate names, email, applicable statuses and assessment on Next or forward navigation. Accept existing status prefills. Leave phone and the tenant’s emergency-contact fields optional. Validate the complete payload on Save. Preserve image selection while navigating steps.
- Replace manual `validateRentAgain` state with the shared REVIEW rule. Switching away from REVIEW removes the required marker and stale missing-reason error. Keep applicable length and null rules.
- Preserve `isDuplicateTenantEmailError` handling. A failed save from Emergency Contact returns to Tenant Details, focuses email and retains all values. Suppress stale errors for a different email or record. Keep the existing edit-email recovery action useful.
- Verify tenant creation from the lease wizard returns the created tenant without resetting the surrounding lease draft. Avoid nested HTML forms or submit propagation into the wizard.

## Verification and release

### Automated and manual checks

| Coverage                 | Evidence required                                                                                                                                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure helpers             | Add `apps/web/lib/form-validation.test.ts` so the existing web test glob discovers it. Cover omission vs null, zero vs blank, false, dates, currency, metadata, paths, stale responses and safe errors.                                                                                   |
| Notes                    | Extend `tests/e2e/property-notes.spec.ts` for blur, live correction, both submit buttons, whitespace, over-limit text, successful create/edit, failed retry and session reset.                                                                                                            |
| Tenants                  | Extend `tests/e2e/tenant-rerental-ui.spec.ts` and `tests/e2e/lease-tenants.spec.ts`. Cover untouched Next, conditional reason, back navigation, duplicate email, changed record and lease draft preservation. Assert invalid actions make no mutation and valid actions make exactly one. |
| Shared edge cases        | Exercise a real compound widget and a repeated-row form in a test-only fixture if the pilots lack them. Check internal focus, portal exit, collapsed sections, removal/reorder and array errors. Avoid exposing a production demo route.                                                  |
| Accessibility and layout | Walk each pilot using keyboard and a screen reader. Check accessible names, required state, linked hints/errors, announcements, focus order and scroll. Verify light/dark modes, narrow mobile and desktop, loading, empty, failed and pending states.                                    |
| Regression boundaries    | Compare before/after payloads. Smoke-test an unmigrated form for unchanged behavior. If schemas change, run API consumer tests for unchanged acceptance, authorization and organization boundaries where relevant.                                                                        |

Run from the repository root with local services and the documented test prerequisites. Record failures and skipped checks in the PR.

```sh
pnpm --filter @parcelis/email --filter @parcelis/jobs build
pnpm --filter @parcelis/ui typecheck
pnpm --filter @parcelis/web typecheck
pnpm --filter @parcelis/web test
pnpm --filter @parcelis/api test
pnpm exec playwright test tests/e2e/property-notes.spec.ts tests/e2e/tenant-rerental-ui.spec.ts tests/e2e/lease-tenants.spec.ts
pnpm lint
pnpm typecheck
pnpm build
git diff --check
```

Include new browser specs in the focused run. Run `pnpm test:scripts` for CI parity and `pnpm test:e2e` before wider adoption. Verify changed schema exports with the schemas package type check and consuming apps.

### Documentation and handoff

- [ ] Update `CONTRIBUTING.md` with the adoption checklist, a working pilot reference, adapter examples and field ownership. Update `DEPENDENCIES.md` with the new direct dependencies.
- [ ] In [parcelis-docs](https://github.com/parcelis/parcelis-docs), follow its repository instructions. Document the marker, blur and correction behavior, blocked Next/Save and recovery in the Platform User Guide and relevant Notes and Tenants guides. Describe only migrated surfaces. Run the docs checks and link both PRs using the exact application PR URL in the companion PR.
- [ ] If an approved public contract change becomes necessary, run `pnpm --filter @parcelis/api generate:openapi`, update `docusaurus-site/static/openapi/parcelis.openapi.json`, regenerate API pages and verify the docs build. Otherwise leave generated references untouched.
- [ ] Review README and architecture impact. The proposed opt-in pattern leaves setup, service boundaries and public workflows outside the pilots unchanged. Keep the detailed convention in contributor guidance.
- [ ] Attach verification results, before/after examples, outstanding decisions and the remaining migration inventory. Confirm both pilots satisfy the project contract before rolling out further.
- [ ] If a regression appears, revert the affected pilot and its caller changes together. Keep shared exports while any consumer depends on them. Remove unused dependencies only after checking all imports. No data rollback is expected.
