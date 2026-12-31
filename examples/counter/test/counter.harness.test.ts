import { expect, test } from "bun:test";
import { EXIT_CODES, renderApp, TenunTestError } from "@tenunjs/testkit";
import { CounterScreen } from "../src/screens/counter.screen";

const hash = (sceneJson: string) => `sha256:${new Bun.CryptoHasher("sha256").update(sceneJson).digest("hex")}`;

test("counter increments through the host and produces a receipt for the committed bytes", () => {
  const t = renderApp(CounterScreen);
  try {
    const initialCommit = t.sceneJson();
    t.expectText("0");
    expect(t.inspect().targets.map(({ label }) => label)).toEqual(["Decrease", "Increase", "Reset"]);
    t.press("Increase");
    t.expectText("1");
    expect(t.inspect().texts).not.toContain("0");

    const lastCommit = t.sceneJson();
    expect(lastCommit).not.toBe(initialCommit);
    const { ops, taps, semantics } = JSON.parse(lastCommit);
    expect(JSON.parse(JSON.stringify(t.receipt()))).toEqual({
      schema: "tenun.test-receipt/1",
      steps: [
        { verb: "expectText", target: "0", ok: true },
        { verb: "press", target: "Increase", ok: true },
        { verb: "expectText", target: "1", ok: true },
      ],
      scene: { route: "Counter", hash: hash(lastCommit), ops: ops.length, taps: taps.length, semantics: semantics.nodes.length },
      error: null,
      exitCode: EXIT_CODES.OK,
    });
  } finally {
    t.dispose();
  }
});

test("a missing press target throws a diagnostic backed by the last commit", () => {
  const t = renderApp({ initial: "counter", screens: { counter: CounterScreen } });
  try {
    const before = t.sceneJson();
    let failure: unknown;
    try {
      t.press("No such button");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(TenunTestError);
    if (!(failure instanceof TenunTestError)) throw new Error("expected TenunTestError");
    expect(failure.code).toBe("TENUN_TEST_TARGET_NOT_FOUND");
    expect(failure.candidates).toEqual(["Decrease", "Increase", "Reset"]);
    expect(failure.hint).toContain("semanticsId");
    expect(failure.route).toBe("counter");
    expect(failure.sceneHash).toBe(hash(before));
    expect(t.sceneJson()).toBe(before);
    expect(JSON.parse(JSON.stringify(t.receipt()))).toMatchObject({
      error: failure.toJSON(),
      exitCode: EXIT_CODES.FAILURE,
      steps: [{ verb: "press", target: "No such button", ok: false }],
    });
  } finally {
    t.dispose();
  }
});
