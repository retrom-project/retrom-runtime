import {describe, expect, it} from "vitest";
import {createRetromDefaultControls, emulatorPointerOptions} from "./default-controls.js";
import {emulatorVirtualControls} from "./virtual-controls.js";

describe("EmulatorJS default controls", () => {
  it.each(["desmume", "desmume2015"] as const)("unbinds L2 (Lid Close/Open) on %s while keeping L1/R1/R2 and stylus controls", core => {
    const controls = createRetromDefaultControls(core);
    expect(controls[0][12]).toEqual({value: ""});
    expect(controls[0][10]).toEqual({value: "", value2: "LEFT_TOP_SHOULDER"});
    expect(controls[0][11]).toEqual({value: "", value2: "RIGHT_TOP_SHOULDER"});
    expect(controls[0][13]).toEqual({value: "", value2: "RIGHT_BOTTOM_SHOULDER"});
    expect(controls[0][14]).toEqual({value: "", value2: "LEFT_STICK"});
    expect(controls[0][15]).toEqual({value: "", value2: "RIGHT_STICK"});
    expect(controls[0][20]).toEqual({value: "", value2: "RIGHT_STICK_X:+1"});
    expect(controls[0][8]).toEqual({value: "k", value2: "BUTTON_1"});
    const allGamepadBindings = Object.values(controls[0]).map(binding => binding.value2).filter(Boolean);
    expect(allGamepadBindings).not.toContain("LEFT_BOTTOM_SHOULDER");
    expect(emulatorPointerOptions(core)).toEqual({
      desmume_pointer_device_r: "emulated",
      desmume_pointer_colour: "red",
    });
  });

  it.each(["melonds", "azahar", "pcsx_rearmed", "snes9x"] as const)("retains L2 gamepad binding on %s", core => {
    const controls = createRetromDefaultControls(core);
    expect(controls[0][12]).toEqual({value: "", value2: "LEFT_BOTTOM_SHOULDER"});
    expect(emulatorPointerOptions(core)).toEqual({});
  });

  it("maps SAME CD-i gamepad and virtual touch buttons to native CD-i slots 1/0/8 and drops dead slot 9", () => {
    const controls = createRetromDefaultControls("same_cdi");
    expect(controls[0][1]).toEqual({value: "l", value2: "BUTTON_1"});
    expect(controls[0][0]).toEqual({value: "j", value2: "BUTTON_2"});
    expect(controls[0][8]).toEqual({value: "k", value2: "BUTTON_3"});
    expect(controls[0][9]).toEqual({value: "i"});
    const allGamepadBindings = Object.values(controls[0]).map(binding => binding.value2).filter(Boolean);
    expect(allGamepadBindings).not.toContain("BUTTON_4");
    expect(new Set(allGamepadBindings).size).toBe(allGamepadBindings.length);

    const virtual = emulatorVirtualControls("same_cdi") ?? [];
    const faceButtons = virtual.filter(control => control.id.startsWith("native_"));
    expect(faceButtons).toEqual([
      expect.objectContaining({id: "native_1", text: "1", input_value: 1, left: 40, top: 80, fontSize: 30}),
      expect.objectContaining({id: "native_0", text: "2", input_value: 0, left: 81, top: 40, fontSize: 30}),
      expect.objectContaining({id: "native_8", text: "1+2", input_value: 8, left: 0, top: 40, fontSize: 15}),
    ]);
  });
});
