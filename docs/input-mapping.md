# Standard gamepad and touch input

Browser standard buttons 0/1/2/3 are bottom/right/left/top (Xbox A/B/X/Y,
PlayStation Cross/Circle/Square/Triangle). Libretro slots B=0, A=8, Y=1 and
X=9 describe RetroPad positions. Core actions must be checked separately;
Nintendo letters, Sony positions and Sega A/B/C are different conventions.
Every physical button has one native destination. Keyboard bindings stay
independent. The host does not remap core inputs.

NES (Nestopia/FCEUmm), digital Arcade (FBNeo, FBAlpha 0.2.97.44,
FBA2012 CPS1/CPS2, MAME2003/Plus) and SAME CD-i (`same_cdi`) also accept the
standard controller's left stick as D-pad directions. The shared EmulatorJS
polling adapter merges the
stick with the physical D-pad before dispatching button transitions. Either
source can hold a direction without the other source's release cancelling it.
When the sources disagree on an axis, the physical D-pad has priority; the
other axis can still form a diagonal. Stick activation is 0.5 and release is
0.35, preventing center drift and threshold jitter. Consumed left axes are
zeroed so they cannot also trigger a second native input. Right-stick and
face-button bindings stay unchanged. Disconnection supplies one neutral sample
before removal so EmulatorJS releases held controls.

This conversion is scoped to those digital layouts. Analog console controls
(including N64, Dreamcast and PlayStation) retain their existing axes. The
independent MAME current Arcade adapter already accepts both the left stick
and D-pad, with D-pad priority per axis, and aligns its Player 1 keyboard
(`W/S/A/D` directions, `J/K/L/I` face buttons, `U/O` L/R shoulders, `5` coin,
`1` start) and 16-button standard gamepad RetroPad bindings with FBNeo without
forwarding raw MAME keyboard events (preserving host shortcuts and keeping
non-arcade MAME computer targets on raw keyboard passthrough).

| Core group | Bottom / right / left / top native slots | Policy |
| --- | --- | --- |
| FBNeo, FBA CPS1/CPS2, MAME2003/Plus, MAME Current Arcade, Supermodel; EJS PSX/PSP | 0 / 8 / 1 / 9 | Native positions; fixes both reversed face pairs |
| Flycast, NeoCD, Daphne, DOSBox Pure, PUAE, O2EM | 0 / 8 / 1 / 9 | Existing native positions retained |
| Atari800/XEGS/5200, Channel F, HatariB, VICE | 0 / 8 / 1 / 9 | Primary native action on bottom |
| NGP, SMSPlus, ProSystem, Stella2014, EightyOne, Theodore | 0 / 8 / 9 / 1 | Primary/secondary actions; unavailable slots are left unbound by EJS |
| N64 | 0 / 1 / unavailable / unavailable | Native N64 A/B; C buttons remain on the right stick |
| Nintendo and other letter-oriented cores | 8 / 0 / 9 / 1 | A/B/X/Y letter convention retained |
| Genesis Plus GX/GX Wide/PicoDrive (MD/CD/32X) | 1 / 0 / 10 / 9 | A/B/X/Y; C on R1 (8), Z on L1 (11) |
| Same Sega cores with SMS/SG/GG content | 0 / 8 / unavailable / unavailable | Native Button 1/2; selected from the content URL extension |
| Saturn | 1 / 0 / 9 / 10 | A/B/X/Y; C on R1 (8), Z on L1 (11) |
| 3DO | 1 / 0 / 8 / unavailable | Native A/B/C |
| SAME CD-i | 1 / 0 / 8 / unavailable | Native CD-i Button 1 / Button 2 / Button 3 (`1+2` chord) per `cdimono1.cfg`; dead slot 9 left unbound |
| PX68K | 0 / 8 / 9 / 1 | TRIG1/TRIG2 with the core's default VbtnSwap=0 |
| MKXP XP/VX/VX Ace | A / B / X / Y | Explicit RetroArch bindings: RGSS Confirm / Cancel / Shift / auxiliary X |

MKXP reads the keyboard directly with desktop mkxp-z's RGSS defaults: arrows
move; Enter, Space and Z confirm (Z is A and C confirms on XP); Escape, X and
numpad 0 cancel; Left Shift, A, S, D, Q and W are RGSS A/X/Y/Z/L/R. RetroArch's
player-1 keyboard RetroPad and lightgun binds are cleared so no key also reaches
the game through a second, conflicting RetroPad mapping.

Native Targets opt into the shared on-screen gamepad with a layout and, when
needed, their actual input window. TIC-80 and MKXP use STANDARD, PPSSPP uses PSP
(D-pad, analog stick, Sony face labels, L/R and Start/Select), KiriKiri uses
POINTER (directions and confirmation/cancel), and Apple2JS uses JOYSTICK in its
nested frame. RPG Maker MV/MZ run the same module through their isolated input
bridge. On touch-first devices (no hover, coarse pointer), it is a
standard-mapping pad merged into slot 0 (OR-ed with a physical player 1 pad)
before the host input filter, so suppression and Select+Start chords apply to
it, and each core keeps its own gamepad mapping (MKXP: A confirm, B cancel).
Each finger owns one control; the D-pad has a central dead zone and diagonals.
Both digital and analog sticks use the EmulatorJS-style translucent red circular
base and half-size red cap. The cap follows its owning touch within the base;
release, cancellation, blur and hiding recentre it without changing input mapping.
Control placement follows the EmulatorJS provider frame so every core presents
the stick and buttons in the same place: the 100px stick (inside a 125px touch
zone) is centred 72.5px from
the left edge and 132.5px above the bottom; 50px face buttons form a 40px diamond
centred 75px from the right edge and 135px above the bottom (a two-button pad
places the lower button down-left of the right one, as EmulatorJS does); menu
buttons sit 60px and shoulder buttons 255px above the bottom. Side and bottom
anchors grow with the safe-area insets. The J2ME landscape joystick uses the same
132.5px centre height and keeps its phone keypad layout.
Using a physical controller temporarily hides it until the next touch. The Host
passes `touchGamepadEnabled` before mount and can use `getTouchGamepad()` to change
the preference after mount. Explicitly disabling the pad releases all virtual
input; touching the game cannot re-enable it. Pause and Host suppression release
virtual input without changing that preference. Cursor polling reads the merged
physical/touch source without advancing the Host chord filter.

The Host also passes `touchStickMode` before mount. In the default `FLOATING` mode the touch-down point becomes the
stick centre: the first contact carries no direction, directions come from the finger's travel (D-pad dead zone a
quarter of the radius, analog dead zone 15%), and the centre follows the finger past the rim. A floating stick also
accepts touches in a lower-left zone, `min(40%, 50% - 64px)` wide and 65% high, placed beneath every control so
buttons and the centre Select/Start row keep their touches; a zone touch drives the nearest visible stick. Layouts
that read touches on the game surface (`POINTER`, RPG Maker, TyranoScript and EmulatorJS touch-screen handhelds)
float only within the stick itself. EmulatorJS's own D-pad and nipplejs zones are claimed in the capture phase in
floating mode and driven through `simulateInput`; mouse input keeps the native controls. `FIXED` keeps the previous
resting-centre behaviour.

Additional adapters select data-only profiles from the same module:

| Core / Target | Virtual controls |
| --- | --- |
| FAKE-08 | Directions, A/B and a native Start/menu button |
| WASM-4 | Directions and two action buttons |
| NXEngine / OpenBOR | Directions, A/B/X/Y, L/R and Start/Select |
| ONScripter Yuri | Analog directions, confirmation and menu/back |
| EasyRPG (RPG Maker 2000/2003) | Directions and A/B/X/Y through the existing native controller input |
| GBE+ (Pokémon Mini) | Directions, A/B/C, Shake and Power through the existing Mini key mapping |
| WebMSX | Directions and A/B/X/Y mapped by the existing bridge to Space/Escape/X/Enter |
| SiglusEngine | Analog directions for fine cursor movement, confirmation and menu/back through the shared pointer cursor |
| Butterscotch (GameMaker) | Directions, A/B/X/Y, L/R and Start/Select forwarded to the Worker |
| MAME PV-1000 | Directions, A/B and Select/Start through the existing native MAME input mapper |
| MAME SG-1000 | Directions via Arrow keys, A/B via Left Control/Left Alt and hardware Pause via 1; no parallel native joystick presses |
| MAME ColecoVision | Directions, A/B and numeric 1/2 (the existing pad's Start/Select bindings) |
| MAME Current Arcade | Directions, A/B/X/Y, L/R, Coin and Start in both main-thread and Worker adapters |
| SamCoupeWeb | Directions, confirmation/back and a separate Space/fire action through its Arrow/Enter/Escape/Space bridge in the nested game/input window |
| TyranoScript | Analog pointer movement and left/right mouse confirmation/menu through the shared cursor inside its isolated page |
| MAME Apple II+ / IIe | Analog joystick and native A/B; separate Space, Enter, Escape and 1 controls through the existing machine input mapper |
| MAME Acorn Atom | Directions through the existing semicolon/period/Z/X keyboard mapping, Space/Enter, Escape, Shift and REPT (Right Control) |
| NP2kai (PC-98) | Directions, Space/Escape/Z/X and Enter through the existing PC-98 keyboard mapper |
| PX68K (X68000) | Directions, A/B/X/Y, L/R and Start/Select through the native joypad mapper; no parallel synthetic keyboard actions |
| jsbeeb (BBC Micro) | Directions, Return and Space in the actual nested game/input frame using its existing BBC keyboard mappings |
| Ruffle (Flash) | Directions, A/B/X/Y and Enter through the existing keyboard mapper or the optional shared gamepad cursor |
| ScummVM | Analog movement through SDL's native virtual mouse, A/B mouse actions and Start for the native global menu |

Profiles select standard button indices, labels and positions; they do not own
rendering or pointer handlers. Existing layouts retain their default controls.
Touching a virtual control focuses its input realm before applying the press,
so returning from the Host toolbar also resumes cores that guard input on focus.
Pointer-locked cores may refuse explicit pointer capture; expected capture
failures do not abort virtual controls, and window-level pointer release/cancel
still clears held input. Already-cancelled pointers cannot start a new press.
When pointer lock zeros touch PointerEvent coordinates, the same control state
uses the real TouchEvent coordinates and releases the mouse lock on a virtual
press so the Host toolbar stays reachable. Game-surface touches keep their native behavior.
ONS uses the existing analog-to-arrow adapter for directions. Its confirmation
and menu controls feed only the native SDL standard-controller A/B bindings
(Return/Escape); they do not also synthesize keyboard or mouse clicks.
RPG Maker MZ uses the same isolated `SET_TOUCH_GAMEPAD` command as MV. The Host
continues to own per-core visibility preferences, including the shared
`rpgmaker` preference for both engines.
TyranoScript uses the same shared isolated touch module and `SET_TOUCH_GAMEPAD`
control. It applies the Host's initial preference before mount completes and
replays the last acknowledged preference when the game reloads its title page.
Pause and Host input suppression release controls without changing that preference.
Its virtual pad feeds a dedicated shared cursor source and hits the DOM element
under the cursor (ignoring the virtual control overlay), so image-based title/choice buttons work even in engines with
no arrow-key navigation. Virtual A/B dispatch only mouse actions; they are not
also projected through the native keyboard/gamepad mapping. Physical gamepads
and real keyboard input keep their existing engine mappings.
If a Tyrano engine replaces jQuery's click helper with its mobile tap helper,
the cursor sends a single `tap` activation instead of `click`, using that engine
API relationship rather than a game identity or user-agent special case.
The ColecoVision layout exposes the existing standard pad's numeric 1/2 shortcuts;
it does not provide the controller's entire numeric keypad.
Ruffle retains its optional Provider cursor API: with the cursor disabled, the
virtual A/B/X/Y send Space/Escape/X/Enter. With the cursor enabled, its owned
directions and A/B go to the shared mouse cursor and are filtered out of the
keyboard mapper, so one virtual press cannot also send a keyboard action.
Computer layouts cover the existing controller mappings rather than a complete
keyboard. Apple II software must read its emulated joystick to use the analog
control; Atom BASIC programs can still require a keyboard RUN command.

Same-origin background checkpoint exports release held controls while retaining the previous
layout visibility, so automatic native saves do not make the controls blink or
show a paused game's pad. The Host keeps its toolbar toggle in place while busy.

Blur, hiding the page or exit release every held control. MKXP samples the frame's filtered Gamepad API
through `Module.retromGamepadNavigator`, because its core module runs in the
Provider realm.

Theodore's Fire is native B=0; native Y=1 moves its virtual keyboard. Space
is native A=8. PC88 continues to use native Start=3 for Return on the bottom
button, with native A=8 (X key) on physical Start.

Touch labels use the same native actions, rather than the generic EJS Xbox
labels on Nintendo/letter cores. Explicit layouts cover Azahar, all three NDS
cores, Arduboy, Duck Hunt LCD, Supervision, Gearboy, Lutro, PrBoom, SAME CD-i,
Intellivision, Fuse, CPC, Vectrex, Thomson and PC88. CPC distinguishes Fire
1/2/3 and Space; Vectrex uses numbered buttons; SAME CD-i exposes `1`, `2`
and `1+2` on slots 1, 0 and 8 (omitting unmapped slot 9). Native NDS settings retain
stylus, analog sticks and triggers independently of the touch layout.

Fuse's native A is Fire and B is Up. FreeIntv's A/B are left/right actions.
These retain their entity mappings; only misleading touch labels change. The
independent native MAME, PPSSPP, PCSX2 and Play! adapters retain their existing
correct mappings.

Input regressions exercise press/release, uniqueness, primary actions and
platform distinctions. Browser verification also executes the fixed EJS
versions' standard GamepadHandler, control-slot filtering and touch handlers,
including touchcancel. Product input checks must use the actual selected
Provider module and native core, not just a settings-array assertion.

Sources: fixed fork input descriptors and implementations in the Provider
source catalog; [Libretro joypad definitions](https://github.com/libretro/libretro-common/blob/master/include/libretro.h),
[FreeIntv controls](https://github.com/libretro/FreeIntv#retropad-mapping),
[Fuse controls](https://docs.libretro.com/library/fuse/#controllers-usage).
