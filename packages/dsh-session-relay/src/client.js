/**
 * Client half of the session-relay plugin.
 *
 * ESM source: `client.js` next to this package's manifest is the bundled
 * artifact that `dsh.client` points at. Three modules live beside this entry —
 * `shared/`, `fork/` and `recap/` — and `gate/import_rules.mjs` forbids the two
 * feature modules from importing each other.
 *
 * Skeleton only: the slot registrations land here once the modules exist.
 */

export const inject = []

/**
 * Mount the Client half.
 * @param ctx - Client context.
 */
export function apply(ctx) {
  void ctx
}
