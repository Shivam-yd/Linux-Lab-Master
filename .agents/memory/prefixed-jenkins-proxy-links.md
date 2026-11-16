---
name: Prefixed Jenkins proxy links
description: Why embedded Jenkins console navigation must preserve the configured URL prefix
---

Embedded Jenkins instances use `--prefix=/jenkins`, but some Jenkins pages can emit root-relative links such as `/job/...` instead of `/jenkins/job/...`. The lab proxy must normalize those request paths, redirects, HTML/JavaScript links, and CSS `url(/...)` assets through both `/jenkins` and the outer lab proxy path. Already-prefixed `/api/labs/...` URLs must not be rewritten a second time. Do not broadly rewrite relative `href`, `src`, `action`, or `fetch()` values: Jenkins' New Item/configuration pages depend on their original page-relative resolution. Root-relative rewriting must only target quoted URL values, never JavaScript regex literals or slash fragments concatenated into relative URLs.

**Why:** A page can load successfully while a later action such as Console Output returns Jenkins' own 404 because only the initial prefixed URL was routed correctly. Conversely, forcing every relative URL to the proxy prefix breaks dynamic Jenkins pages such as New Item and can leave a blank body. Rewriting every slash after `=` or `(` can also corrupt JavaScript regex literals, preventing Jenkins bundles from parsing at all.

**How to apply:** When changing the UI proxy, test initial login, New Item's `itemCategories` bootstrap, post-login redirects, job pages, build pages, and console output; preserve handling for prefixed, root-relative, absolute, and relative URLs. Canonicalize a bare `/jenkins` redirect/request to `/jenkins/`, including its query string.

Do not rewrite arbitrary quoted root-relative JavaScript fragments.

**Why:** Jenkins prepends its base URL to `jenkins.get("/i18n/...")` and Stapler appends `"/render"` to a bound endpoint. Rewriting those fragments duplicates the outer proxy path. Jenkins scripts can remain browser-cached for a year, hiding a correct server fix.

**How to apply:** Restrict generic root-relative rewriting to HTML URL attributes and CSS URLs. Preserve JavaScript fragments; invalidate transformed script caches when rewriting behavior changes.

Preserve the original head metadata before Jenkins scripts run in preview iframes.

**Why:** Preview script injection before the doctype can make the browser create an implicit head and discard attributes on Jenkins' later head tag. Missing base URL and crumb metadata cause undefined URLs and CSRF failures even when raw HTTP responses look correct.

**How to apply:** Test actual iframe DOM attributes and form submission, not just fetched HTML. Restore metadata without disabling Jenkins CSRF protection.