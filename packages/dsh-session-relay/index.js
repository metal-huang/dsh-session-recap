/**
 * Host half of the session-relay plugin.
 *
 * Everything the browser cannot reach lives here: reading session logs and
 * lineage through `ctx.sessionQuery`, calling the model through `ctx.llm`,
 * persisting recap cards through `ctx.storageDomain`, and the single HTTP route
 * the Client half posts to.
 *
 * Skeleton only. `shared/`, `fork/` and `recap/` under `src/` are the three
 * modules docs/handover.md §5 defines; `gate/import_rules.mjs` enforces their
 * dependency direction from the first line of code that lands in them.
 */

export const name = '@local/dsh-session-relay'

/**
 * Mount the Host half.
 *
 * No service is listed in a top-level `inject` yet: cordis fails the whole
 * runtime when a required service is absent, so each capability is claimed
 * through a nested `ctx.inject(['service'], …)` as the module that needs it is
 * written.
 * @param ctx - Host context.
 */
export function apply(ctx) {
  // Recap route, fork lineage reader and branch naming land here.
  void ctx
}
