export const wolfTextEncodings = ["auto", "big5", "gbk", "shift-jis", "utf-8"] as const;
export type WolfTextEncoding = (typeof wolfTextEncodings)[number];
