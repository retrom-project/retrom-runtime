export const j2meScreenSizes = [
  "128x128",
  "128x160",
  "176x208",
  "176x220",
  "240x240",
  "240x320",
  "320x240",
  "360x640",
  "640x360",
] as const;

export type J2meScreenSize = (typeof j2meScreenSizes)[number];
export type J2meViewport = {width: number; height: number};

export function parseJ2meScreenSize(value: J2meScreenSize): J2meViewport {
  const [width, height] = value.split("x").map(Number);
  return {width, height};
}

export type J2meParameters = {
  sessionId: string;
  contentDigest: string;
  jarSizeBytes: number;
  jarUrl: string;
  runtimeBaseUrl: string;
  viewport?: J2meViewport | null;
};
