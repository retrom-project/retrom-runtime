export const bgiTextEncodings = ["auto", "cp932", "gbk", "utf-8"] as const;
export type BgiTextEncoding = (typeof bgiTextEncodings)[number];
