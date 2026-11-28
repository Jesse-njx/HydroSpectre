# HydroSpectre threat model

Scope: the web SPA, the FastAPI service, the database, run artifacts, bundled fixtures and the optional LLM provider. The deployment target is a local demo or a single-host Docker Compose stack.

## Assets

- **AI provider key** (`AI_API_KEY`): finite credits. It lives in the server env only.
- **Session tokens and `SESSION_SECRET`.**
- **Workspace data**: scenarios, runs, comparisons, reports and the audit log.
- **Integrity of scientific claims**: numbers must not be fabricated or mislabelled.
- **Availability of the demo**: CPU-bound solver jobs.

## Trust boundaries

1. Browser to API (`/api/v1`, same origin). Everything from the browser is untrusted.
2. API to LLM provider (HTTPS). The model output is untrusted.
3. API to the filesystem (fixtures and artifacts). Paths are server-generated only.
4. Fixture build scripts to the internet. These run only offline by a developer, and the raw downloads are checksummed in `provenance.json`.

## Threats and mitigations

| Threat | Mitigation | Verified by |
|---|---|---|
| Session theft or fixation | `secrets.token_urlsafe(32)` tokens with only the sha256 stored; HttpOnly, SameSite=Lax cookie (Secure on https); 12 h expiry; logout revokes | `test_demo_login_sets_httponly_cookie_and_logout_revokes` |
| CSRF | All POSTs need `X-CSRF-Token` = HMAC(secret, token hash) and an allowed `Origin` | `test_csrf_and_origin_required_for_writes`, `test_demo_login_rejects_unknown_role_and_foreign_origin` |
| Privilege escalation (viewer runs jobs, non-admin resets) | `require_role` / `writer(min_role)` dependencies on every state-changing route; roles are checked server-side (the UI only mirrors them) | `test_roles_enforced_on_backend`, `test_viewer_write_actions_are_forbidden`, E2E viewer test (403) |
| IDOR / BOLA across workspaces | Every query is filtered by `workspace_id` through an `owned()` helper; foreign IDs return 404 (not 403) | `test_other_workspace_cannot_read_or_use_resources`, `test_context_from_other_workspace_is_rejected` |
| Brute force and abuse | Login limiter (20/min per IP), AI limiter (12/min), per-session AI cap, per-workspace active-job cap, per-user daily job cap, max SSE connections per user, 256 KB request body limit (413) | `test_demo_login_is_rate_limited`, `test_request_body_size_limit` (quotas: code review only) |
| Resource exhaustion through the solver | Pydantic ranges (duration, frame interval, D, k, intensity, radius); the CFL-derived dt bounds the substep count; job timeout; bounded worker pool; no user code or expressions accepted | `test_scenario_validation_errors`, `test_out_of_range_parameters_are_rejected_not_clamped`, `test_timestep_respects_stability_limit` |
| Duplicate submissions | `Idempotency-Key` bound to user + route + body hash: a replay returns the same job, a different body returns 409 | `test_idempotency_key_returns_same_job_and_conflicts_on_new_body` |
| Path traversal | Imagery, media, frame and report paths are resolved from DB IDs and server constants; media keys are validated against a manifest | `test_imagery_has_provenance_and_media_has_no_traversal` |
| SSRF via data-source registration | Admin only, `https://` URLs only, stored as metadata, **never fetched by the server** | `test_admin_can_register_https_source_only` |
| Prompt injection or tool abuse via the LLM | Whitelisted tools with strict Pydantic schemas; unknown tools and arguments are dropped; role checks; write tools need explicit user confirmation; the model gets no URLs, SQL or shell; descriptions are built from stored stats and an LLM "polish" is discarded if any number changes | `test_live_mode_validates_tool_calls_and_blocks_unknown_tools`, `test_viewer_write_actions_are_forbidden`, `test_polish_rejects_changed_numbers` |
| Secret leakage | The key is only read from the env and never logged; Problem Details do not include stack traces or paths; `.env` is gitignored and chmod 600; the build fails if `.env` secret values appear in `dist/` (`check-bundle-secrets.mjs`) | `pnpm check:bundle-secrets`, `test_health_ready_capabilities` |
| Error-message information leaks | Global handlers return RFC 9457 JSON with a `request_id` only | `test_unauthenticated_requests_get_problem_details` |
| CSV / formula injection in reports | Cells that start with `= + - @` and are not numbers are prefixed with `'` | `test_report_csv_cells_are_formula_safe` |
| XSS | React escaping; no `dangerouslySetInnerHTML` for untrusted text; marker HTML only uses fixture station codes; nginx CSP `default-src 'self'` (compose) | code review |
| Clickjacking / sniffing | `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy` (API middleware and nginx) | `test_health_ready_capabilities` (nosniff); other headers: code review |
| Mislabelled science (integrity) | Data-mode badges (measured / derived / simulated / cached / illustrative); below-detection readings are `null` and flagged; fixed colour scales; percent change only where the baseline is above 0; LIMITATIONS embedded in every report | `test_observations_are_real_and_paginated`, `test_comparison_source_reduction_is_exactly_proportional`, screenshot review |

## Residual risks and known gaps

- **Demo login is passwordless by design** (labelled sample roles). Disable it with `DEMO_LOGIN_ENABLED=false` for anything public. No real identity provider is integrated.
- **The rate limiters are in memory** and reset on restart; they are per process and not shared across replicas.
- **The in-process executor loses running jobs on restart.** They are marked failed on the next start.
- **SQLite is single-instance.** Postgres is supported via compose, but the compose stack was not built during development.
- **No CSP header in the Vite dev server.** The CSP is applied by nginx in the compose stack only.
- **`pip-audit` was not run** because it is not installed; `pnpm audit` reports no known vulnerabilities.
- **Browser speech recognition may send audio to the browser vendor.** The UI asks for consent before enabling it.
