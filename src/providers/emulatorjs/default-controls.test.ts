import {describe, expect, it} from "vitest";
import {createRetromDefaultControls, emulatorPointerOptions} from "./default-controls.js";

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
});
