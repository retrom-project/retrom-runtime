export const majiroTextEncodings = ["auto", "cp932", "gbk", "utf-8"] as const;
export type MajiroTextEncoding = (typeof majiroTextEncodings)[number];
