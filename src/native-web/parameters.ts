export type NativeRpgParameters = {
  sessionId: string;
  bridgeProfile: "RPGMV" | "RPGMZ";
  uniqueOrigin: string;
  overlayRoot?: string | null;
};
