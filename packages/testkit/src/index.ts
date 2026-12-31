import { createHash } from "node:crypto";
import type { ScreenDefinition } from "@tenunjs/core";
import {
  ApplicationRuntime, ApplicationRuntimeError, installHostHandoff,
  type ApplicationRuntimeOptions, type DisplayListScene, type DisplayOp,
} from "@tenunjs/widgets";

/** Receipt status vocabulary, not Bun's process exit status. */
export const EXIT_CODES = { OK: 0, FAILURE: 1, USAGE: 2, ENVIRONMENT: 90 } as const;

export type RenderOptions = Omit<ApplicationRuntimeOptions, "screens" | "initial" | "theme"> &
  Partial<Pick<ApplicationRuntimeOptions, "theme">>;
export type TestAppConfig = Pick<ApplicationRuntimeOptions, "screens" | "initial"> & RenderOptions;

type Step = { verb: "press" | "expectText"; target: string; ok: boolean };
type SceneSummary = { route: string; hash: string; ops: number; taps: number; semantics: number };
type ErrorCode =
  | "TENUN_TEST_TARGET_NOT_FOUND"
  | "TENUN_TEST_TARGET_AMBIGUOUS"
  | "TENUN_TEST_TEXT_NOT_FOUND"
  | "TENUN_TEST_DISPATCH_REJECTED";

type Diagnostic = {
  readonly code: ErrorCode;
  readonly message: string;
  readonly hint: string;
  readonly candidates: readonly string[];
  readonly route: string;
  readonly sceneHash: string;
  readonly step: number;
  readonly runtimeCode?: ApplicationRuntimeError["code"];
};

export class TenunTestError extends Error {
  constructor(private readonly diagnostic: Diagnostic, options?: ErrorOptions) {
    super(diagnostic.message, options);
    this.name = "TenunTestError";
  }

  get code() { return this.diagnostic.code; }
  get hint() { return this.diagnostic.hint; }
  get candidates() { return this.diagnostic.candidates; }
  get route() { return this.diagnostic.route; }
  get sceneHash() { return this.diagnostic.sceneHash; }

  toJSON(): Diagnostic {
    return { ...this.diagnostic, candidates: [...this.candidates] };
  }
}

function pressTargets(scene: DisplayListScene) {
  const tapIds = new Set(scene.taps.filter((tap) => tap.action === "tap").map((tap) => tap.payload.id));
  return (scene.semantics?.nodes ?? []).flatMap((node) => {
    const tapId = node.actions?.find((action) => action.name === "press")?.tapId;
    return !node.state?.disabled && tapId !== undefined && tapIds.has(tapId)
      ? [{ semanticsId: node.id, label: node.label, tapId }]
      : [];
  });
}

function collectOpText(ops: readonly DisplayOp[], texts: Set<string>): void {
  for (const op of ops) {
    if (op.op === "text") texts.add(op.text);
    if (op.op === "scroll-region") collectOpText(op.ops, texts);
  }
}

export function renderApp(screenOrApp: ScreenDefinition<any, any> | TestAppConfig, options?: RenderOptions) {
  let config: TestAppConfig;
  if ("screens" in screenOrApp) {
    config = screenOrApp;
  } else {
    const initial = ("name" in screenOrApp ? screenOrApp.name : screenOrApp.controller.name) || "screen";
    config = { initial, screens: { [initial]: screenOrApp } };
  }
  const runtimeOptions = { ...config, ...options };
  const app = new ApplicationRuntime({
    ...runtimeOptions,
    theme: runtimeOptions.theme ?? {},
    viewport: runtimeOptions.viewport ?? (runtimeOptions.designWidth === undefined
      ? { width: 390, height: 844 }
      : undefined),
  });

  // installHostHandoff synchronously sends the initial commit or throws.
  let committed!: { json: string; scene: DisplayListScene; summary: SceneSummary };
  let handoff: ReturnType<typeof installHostHandoff>;
  try {
    handoff = installHostHandoff({
      app,
      commit(json) {
        const scene = JSON.parse(json) as DisplayListScene;
        // Route is not on the wire at this base; sample it at commit, not receipt time.
        // No acknowledged scene generation is exposed here. Binding taps waits for #307.
        committed = {
          json,
          scene,
          summary: {
            route: app.route(),
            hash: `sha256:${createHash("sha256").update(json, "utf8").digest("hex")}`,
            ops: scene.ops.length,
            taps: scene.taps.length,
            semantics: scene.semantics?.nodes.length ?? 0,
          },
        };
      },
    });
  } catch (error) {
    app.dispose();
    throw error;
  }
  const steps: Step[] = [];
  let firstError: Diagnostic | null = null;

  function inspect() {
    const { scene, summary } = committed;
    const texts = new Set<string>();
    for (const node of scene.semantics?.nodes ?? []) {
      if (node.label !== undefined) texts.add(node.label);
      if (node.value !== undefined) texts.add(node.value);
    }
    collectOpText(scene.ops, texts);
    return { route: summary.route, texts: [...texts], targets: pressTargets(scene) };
  }

  function fail(code: ErrorCode, message: string, hint: string, candidates: string[], cause?: unknown): never {
    const { route, hash } = committed.summary;
    const diagnostic = new TenunTestError({
      code, message, hint, candidates, route, sceneHash: hash, step: steps.length + 1,
      ...(cause instanceof ApplicationRuntimeError ? { runtimeCode: cause.code } : {}),
    }, { cause });
    firstError ??= diagnostic.toJSON();
    throw diagnostic;
  }

  function step(verb: Step["verb"], target: string, run: () => void): void {
    let ok = false;
    try {
      run();
      ok = true;
    } finally {
      steps.push({ verb, target, ok });
    }
  }

  return {
    press(labelOrId: string) {
      step("press", labelOrId, () => {
        const targets = pressTargets(committed.scene);
        const matches = targets.filter(({ label, semanticsId }) => label === labelOrId || semanticsId === labelOrId);
        const input = `press(${JSON.stringify(labelOrId)})`;
        if (matches.length === 0) {
          fail("TENUN_TEST_TARGET_NOT_FOUND", `${input}: no pressable target with that label or id`,
            "Use a candidate label or a semanticsId from inspect().targets.",
            targets.map(({ label, semanticsId }) => label || semanticsId));
        }
        if (matches.length > 1) {
          fail("TENUN_TEST_TARGET_AMBIGUOUS", `${input}: multiple pressable targets match`,
            "Use a unique semanticsId from inspect().targets.", matches.map(({ semanticsId }) => semanticsId));
        }
        try {
          handoff.dispatch("TAP", JSON.stringify({ id: matches[0]!.tapId }));
        } catch (cause) {
          fail("TENUN_TEST_DISPATCH_REJECTED", `${input}: ${cause instanceof Error ? cause.message : String(cause)}`,
            "Check the action and layout; this was a synchronous host dispatch failure.", [], cause);
        }
      });
    },
    expectText(text: string) {
      step("expectText", text, () => {
        const { texts } = inspect();
        if (!texts.includes(text)) {
          fail("TENUN_TEST_TEXT_NOT_FOUND", `expectText(${JSON.stringify(text)}): no exact text match`,
            "Check the committed text in candidates or inspect().texts.", texts);
        }
      });
    },
    inspect,
    sceneJson: () => committed.json,
    receipt() {
      return {
        schema: "tenun.test-receipt/1" as const,
        steps: steps.map((entry) => ({ ...entry })),
        scene: { ...committed.summary },
        error: firstError && { ...firstError, candidates: [...firstError.candidates] },
        exitCode: steps.some((entry) => !entry.ok) ? EXIT_CODES.FAILURE : EXIT_CODES.OK,
      };
    },
    dispose() {
      handoff.dispose();
      app.dispose();
    },
  };
}
