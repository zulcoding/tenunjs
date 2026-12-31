/**
 * SPIKE ONLY (skia-proof-20270101, zulcoding fork branch).
 * Emits real display-list scene JSON for the canonical Counter app and
 * the Gallery home screen, through the same path the hosts consume:
 * mountScreen(view) -> layoutScreen(theme, tree, viewport).
 * Usage: bun spikes/skia-proof-20270101/gen-scenes.ts <out-dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { layoutScreen } from "../../packages/widgets/src/index";
import { mountScreen } from "../../examples/test-support/src/index";
import { CounterScreen } from "../../examples/counter/src/screens/counter.screen";
import { appTheme } from "../../examples/counter/src/theme";
import { HomeScreen } from "../../examples/gallery/src/screens/home.screen";
import { galleryTheme } from "../../examples/gallery/src/theme";

const outDir = process.argv[2] ?? "skia-proof-out";
mkdirSync(outDir, { recursive: true });

// Phone-like viewport in design units; the Skia render runs at 2x.
const viewport = { width: 390, height: 844 };

function opSummary(scene: { ops: Array<Record<string, unknown>> }) {
  const counts: Record<string, number> = {};
  const walk = (ops: Array<Record<string, unknown>>, prefix: string) => {
    for (const op of ops) {
      const kind = prefix + String(op.op);
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (Array.isArray(op.ops)) {
        walk(op.ops as Array<Record<string, unknown>>, "scroll-region/");
      }
    }
  };
  walk(scene.ops, "");
  const shadowOps = JSON.stringify(scene.ops).match(/"shadow"/g)?.length ?? 0;
  return { total: scene.ops.length, counts, shadowOps };
}

async function main() {
  const summary: Record<string, unknown> = { viewport };

  // Counter: drive the real actions (increment x3) before rendering.
  const counter = mountScreen(CounterScreen);
  await counter.press("increment");
  await counter.press("increment");
  await counter.press("increment");
  const counterTree = counter.render();
  if (!counterTree) throw new Error("counter view() returned null");
  const counterScene = layoutScreen(appTheme, counterTree, viewport).scene;
  writeFileSync(join(outDir, "counter-scene.json"), JSON.stringify(counterScene, null, 2));
  summary.counter = {
    state: counter.state,
    designWidth: counterScene.designWidth,
    contentHeight: counterScene.contentHeight,
    background: counterScene.background,
    taps: counterScene.taps.length,
    ...opSummary(counterScene as never),
  };

  // Gallery home: rich hub (gradient hero, list tiles, avatars).
  // Authored at the framework DESIGN_WIDTH 720 (display-list default);
  // at 390 its hero/tile text overflows in the SCENE itself (layout,
  // not painter) — render at its design width for a fair Skia proof.
  const galleryViewport = { width: 720, height: 1280 };
  const gallery = mountScreen(HomeScreen, { services: { navigate: () => {} } });
  const galleryTree = gallery.render();
  if (!galleryTree) throw new Error("gallery view() returned null");
  const galleryScene = layoutScreen(galleryTheme, galleryTree, galleryViewport).scene;
  writeFileSync(join(outDir, "gallery-home-scene.json"), JSON.stringify(galleryScene, null, 2));
  summary.galleryHome = {
    designWidth: galleryScene.designWidth,
    contentHeight: galleryScene.contentHeight,
    background: galleryScene.background,
    taps: galleryScene.taps.length,
    ...opSummary(galleryScene as never),
  };

  writeFileSync(join(outDir, "scene-summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

await main();
