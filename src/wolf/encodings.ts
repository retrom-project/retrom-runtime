export const wolfTextEncodings = ["auto", "gbk", "shift-jis", "utf-8"] as const;
export type WolfTextEncoding = (typeof wolfTextEncodings)[number];
