export const nexasTextEncodings = ["auto", "big5", "cp932", "gbk", "utf8"] as const;
export type NexasTextEncoding = (typeof nexasTextEncodings)[number];
