export const qlieTextEncodings = ["auto", "gbk", "sjis", "utf8"] as const;
export type QlieTextEncoding = (typeof qlieTextEncodings)[number];
