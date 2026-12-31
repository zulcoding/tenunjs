# `@tenunjs/testkit` — private spike

Design proof for [#110](https://github.com/ther12k/tenunjs/issues/110), not a published API. It wraps `ApplicationRuntime` and `installHostHandoff` without changing either. The counter test uses the real example screen and dispatches the host `TAP` verb, not a direct call to the screen's action.

```ts
import { renderApp } from "@tenunjs/testkit";

const t = renderApp(CounterScreen);
try {
  t.expectText("0");
  t.press("Increase");
  t.expectText("1");
  console.log(JSON.stringify(t.receipt()));
} finally {
  t.dispose();
}
```

- `renderApp(screenOrApp, options?)`: accepts a screen (route from its screen/controller name, or `screen`) or an application runtime config (`screens` and `initial`, not a JSX root). Options override the config. Defaults: 390 × 844 viewport (unless using `designWidth`) and `{}` theme, which uses the layout engine's built-in defaults. Pass your app's theme for theme-specific tests.
- `press(labelOrId)`: exact label or semantic node id match on the last committed scene. Only enabled semantic `press` actions backed by a `tap` region qualify; duplicate matches fail rather than choosing one. Success means synchronous dispatch returned, not that async work settled.
- `expectText(text)`: exact match on a committed semantics label/value or display-list text op, including nested scroll ops. This asserts scene content, not on-screen visibility or pixel output.
- `inspect()`: `{ route, texts, targets }` with deduplicated text and press targets (`semanticsId`, `label` if present, `tapId`). `sceneJson()` returns the raw string captured by the commit sink. `dispose()` unsubscribes the handoff and disposes the runtime.

## Receipt and diagnostics

`receipt()` returns a JSON-ready `tenun.test-receipt/1` object:

| Field | Value |
| --- | --- |
| `schema` | `"tenun.test-receipt/1"` |
| `steps` | Ordered `{ verb, target, ok }` entries for `press` / `expectText`, including throws |
| `scene` | `{ route, hash, ops, taps, semantics }` for the latest commit; route is sampled inside the sink because the wire scene has no route field |
| `error` | `null` or the first failure's serialized `TenunTestError` |
| `exitCode` | `0` (`EXIT_CODES.OK`) or `1` (`EXIT_CODES.FAILURE`) for the recorded steps |

`scene.hash` is `sha256:<hex>` over the exact UTF-8 commit JSON, not a re-render or normalized scene. `ops` counts top-level ops, `taps` counts tap regions (including other gestures), and `semantics` counts nodes.

Each verb failure throws a `TenunTestError` with `code`, `message`, `hint`, `candidates`, `route`, `sceneHash`, and one-based `step` in its JSON. Codes are `TENUN_TEST_TARGET_NOT_FOUND` (candidates are pressable labels, or ids for unlabeled targets), `TENUN_TEST_TARGET_AMBIGUOUS`, `TENUN_TEST_TEXT_NOT_FOUND`, and `TENUN_TEST_DISPATCH_REJECTED` (includes `runtimeCode` if the cause is an `ApplicationRuntimeError`). Catch a failure to collect its receipt. Startup errors propagate as-is, before there is a harness to query.

`EXIT_CODES` follows the Tenun CLI's `0`/`1`/`2` convention and the device runner's `90` precedent. `2` (`USAGE`) and `90` (`ENVIRONMENT`) are reserved for a future runner. This spike neither sets process status nor writes files; the receipt does not certify unrelated Bun assertions or async errors.

## Deliberately deferred until after #307

No `type`, `advance`/fake clock, or golden diff/update API. This base exposes commit bytes but no acknowledged scene generation to bind a TAP to; inspection and receipts omit generation rather than inventing a counter. The spike does not prove stale-generation rejection.

## Run the targeted proof

```sh
# From the repository root, after bun install --frozen-lockfile:
bun test examples/counter/test/counter.harness.test.ts examples/counter/test/counter.screen.test.ts
```
