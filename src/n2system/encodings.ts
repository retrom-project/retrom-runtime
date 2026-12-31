export const n2systemTextEncodings = ["auto", "gbk", "sjis", "utf8"] as const;
export type N2SystemTextEncoding = (typeof n2systemTextEncodings)[number];
