import {describe, expect, it} from "vitest";
import {GamepadPortRouter, type GamepadSnapshot} from "./gamepad-routing.js";
import {RuntimeGamepadFilter} from "./gamepad-filter.js";

function makePad(
  index: number,
  options: {id?: string; pressed?: number[]; axes?: number[]} = {},
): GamepadSnapshot {
  const pressedSet = new Set(options.pressed ?? []);
  return {
    id: options.id ?? `Pad ${index}`,
    index,
    connected: true,
    timestamp: 100,
    mapping: "standard",
    axes: options.axes ?? [0, 0, 0, 0],
    buttons: Array.from({length: 17}, (_, i) => ({
      pressed: pressedSet.has(i),
      touched: pressedSet.has(i),
      value: pressedSet.has(i) ? 1 : 0,
    })),
  };
}

describe("GamepadPortRouter", () => {
  it("routes physical gamepads via explicit, null, and auto assignments", () => {
    const router = new GamepadPortRouter();
    router.setPortRouting({
      gamepadAssignments: {0: null, 1: 0, 2: "auto", 3: "auto"},
    });
    const physical = [makePad(0, {pressed: [0]}), makePad(1, {pressed: [1]})];
    const snapshot = router.inspect(physical);
    expect(snapshot.portGamepads).toEqual([null, 0, 1, null]);

    const routed = router.route(physical, null, null, 200);
    expect(routed[0]).toBeNull();
    expect(routed[1]?.index).toBe(1);
    expect(routed[1]?.buttons[0]?.pressed).toBe(true);
    expect(routed[2]?.index).toBe(2);
    expect(routed[2]?.buttons[1]?.pressed).toBe(true);
    expect(routed[3]).toBeNull();
  });

  it("remaps W3C standard buttons and axes per port without cross-port interference", () => {
    const router = new GamepadPortRouter();
    router.setInputMapping({
      ports: {
        0: {
          gamepad: {
            south: [{kind: "button", index: 1}],
            east: [{kind: "button", index: 0}],
            dpad_right: [{kind: "axis", index: 0, dir: 1}],
            lstick_up: [{kind: "button", index: 4}],
          },
        },
        1: {
          gamepad: {
            south: [{kind: "button", index: 2}],
            west: [],
          },
        },
      },
    });
    const physical = [
      makePad(0, {pressed: [1, 4], axes: [0.9, 0, 0, 0]}),
      makePad(1, {pressed: [2]}),
    ];
    const routed = router.route(physical, null, null, 300);
    expect(routed[0]?.buttons[0]?.pressed).toBe(true);
    expect(routed[0]?.buttons[1]?.pressed).toBe(false);
    expect(routed[0]?.buttons[15]?.pressed).toBe(true);
    expect(routed[0]?.axes[1]).toBe(-1);

    expect(routed[1]?.buttons[0]?.pressed).toBe(true);
    expect(routed[1]?.buttons[2]?.pressed).toBe(false);
  });

  it("isolates remoteOwnedPorts by skipping auto-assignment and respecting suppressRemoteSlots", () => {
    const physical = [makePad(0, {pressed: [0]}), makePad(1, {pressed: [1]})];
    const remotePad = makePad(1, {id: "Remote P2", pressed: [3]}) as unknown as Gamepad;

    const nativeRouter = new GamepadPortRouter({suppressRemoteSlots: false});
    nativeRouter.setPortRouting({remoteOwnedPorts: [1]});
    const nativeOut = nativeRouter.route(physical, null, [null, remotePad], 400);
    expect(nativeOut[0]?.id).toBe("Pad 0");
    expect(nativeOut[1]?.id).toBe("Remote P2");
    expect(nativeOut[2]?.id).toBe("Pad 1");

    const ejsRouter = new GamepadPortRouter({suppressRemoteSlots: true});
    ejsRouter.setPortRouting({remoteOwnedPorts: [1]});
    const ejsOut = ejsRouter.route(physical, null, [null, remotePad], 400);
    expect(ejsOut[0]?.id).toBe("Pad 0");
    expect(ejsOut[1]).toBeNull();
    expect(ejsOut[2]?.id).toBe("Pad 1");
  });

  it("emits a single neutral release frame when a port loses its gamepad assignment", () => {
    const router = new GamepadPortRouter();
    router.setPortRouting({gamepadAssignments: {0: 0}});
    const active = router.route([makePad(0, {pressed: [0]})], null, null, 100);
    expect(active[0]?.buttons[0]?.pressed).toBe(true);

    router.setPortRouting({gamepadAssignments: {0: null}});
    const releaseFrame = router.route([makePad(0, {pressed: [0]})], null, null, 120);
    expect(releaseFrame[0]).not.toBeNull();
    expect(releaseFrame[0]?.buttons[0]?.pressed).toBe(false);

    const nextFrame = router.route([makePad(0, {pressed: [0]})], null, null, 140);
    expect(nextFrame[0]).toBeNull();
  });

  it("preserves remote-owned ports while suppressing local ports in RuntimeGamepadFilter", () => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: 0, suppressInput: true});
    const remoteP2 = makePad(1, {id: "Remote P2", pressed: [0]}) as unknown as Gamepad;
    filter.setRemoteGamepads(() => [null, remoteP2]);
    filter.setPortRouting({remoteOwnedPorts: [1]});

    const output = filter.filter([makePad(0, {pressed: [0]})], 100);
    expect(output[0]?.buttons[0]?.pressed).toBe(false);
    expect(output[1]?.buttons[0]?.pressed).toBe(true);
  });

  it("preserves live remote pads during suppression even before remoteOwnedPorts is populated", () => {
    const filter = new RuntimeGamepadFilter({activeGamepadIndex: 0, suppressInput: true});
    const remoteP2 = makePad(1, {id: "Remote P2", pressed: [0, 1]}) as unknown as Gamepad;
    filter.setRemoteGamepads(() => [null, remoteP2]);

    const output = filter.filter([makePad(0, {pressed: [0, 1]})], 100);
    expect(output[0]?.buttons[0]?.pressed).toBe(false);
    expect(output[0]?.buttons[1]?.pressed).toBe(false);
    expect(output[1]?.buttons[0]?.pressed).toBe(true);
    expect(output[1]?.buttons[1]?.pressed).toBe(true);
  });
});
