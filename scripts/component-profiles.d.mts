export function loadComponentProfiles(input: {
  repositoryRoot: string;
  providerId: "retrom-runtime" | "emulatorjs";
  pfbCandidate?: boolean;
}): Promise<Uint8Array>;
