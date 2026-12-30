# Design rules

The gate uses the look chosen for G532: version A of the Home prototypes, with poimo's light palette. Signing layout on a phone follows the later signing build. This file is the rule set for every page.

A change to a page, a style, or how a page behaves is always planned with a required code review. The review reads this file at the pull request's head and checks the changed pages at 1280 px and at 375 px, in English and in Spanish.

## Look

- One light palette. Page `#fafafa`, surface `#ffffff`, subtle `#f4f4f5`, ink `#18181b`, secondary `#3f3f46`, muted `#71717a`, border `#e4e4e7`, strong border `#d4d4d8`.
- Danger text `#b91c1c`. Success `#166534`. State dots: received `#16a34a`, pending `#d97706`, example `#71717a`.
- Type is the system UI stack. Body 14/20. Meta 13/18. Page title 24/32, weight 600.
- Controls use a 6 px radius. Panels use 8 px. Spacing follows a 4 px unit.
- List rows keep padding inside the panel. A panel, a heading, a form and a button next to each other keep a gap. A row button does not break inside a word.
- The menu is a row of tabs on a wide screen and a bottom Menu control at 375 px. The owner sees Home, Projects, People, Your account and Activity. Anyone else sees Home and Your account.

## Actions

- At most one primary button on a page. Other actions are secondary.
- Sign out is a secondary button on Your account.
- A risky action sits apart from ordinary actions and says what will happen before the passkey is asked for. The later builds add those sentences. Until then the existing button names stay.

## Plan text

- Plan text, including a goal title, is never styled as the gate's own words and never used as a heading.
- Mark unusual characters with the gate's markers first, then shorten. Never cut a marker in half.
- A title always sits next to the project, the goal and the version.
- An empty title uses the gate's own words.

## Dates

- Every visible date uses one helper. The server writes a `<time>` value in UTC and labels it UTC.
- The gate's own script turns that value into the browser's language and time zone.
- Signed bytes and downloads stay unchanged.

## Keyboard and checks

- Every control is reachable from the keyboard. Focus is visible.
- Check each changed page at 1280 px and at 375 px, in English and in Spanish. The page must not scroll sideways.
- Home lists the 20 most recent signatures the person can still open. Examples say Example only.
