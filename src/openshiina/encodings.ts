export const openshiinaTextEncodings = ["auto", "big5", "cp932", "gbk", "utf8"] as const;
export type OpenShiinaTextEncoding = (typeof openshiinaTextEncodings)[number];
