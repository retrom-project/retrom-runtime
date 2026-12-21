export const livenyanTextEncodings = ["auto", "gbk", "sjis", "utf8"] as const;
export type LivenyanTextEncoding = (typeof livenyanTextEncodings)[number];
export const livenyanTextCodepageBytes = 131072;
