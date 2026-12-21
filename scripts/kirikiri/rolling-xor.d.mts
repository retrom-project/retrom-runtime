export interface RollingXorProfile { table: Uint8Array; xorConstant?: number }
export function discoverRollingProfiles(input: Uint8Array): RollingXorProfile[];
export function createRollingFilter(profile: RollingXorProfile): {
  unchangedSeed(seed: number): boolean;
  apply<T extends Uint8Array>(bytes: T, seed: number, offset?: number): T;
};
